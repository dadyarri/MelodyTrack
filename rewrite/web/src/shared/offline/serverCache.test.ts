import { describe, expect, it, vi } from "vitest";
import { ApiError, invalidResponse } from "@/shared/api";
import { readWithServerCache, type ServerCacheStorage } from "./serverCache";

function setup() {
  const records = new Map<string, unknown>();
  const storage = {
    get: vi.fn(async (key: string) => records.get(key)),
    put: vi.fn(async (key: string, value: unknown) => {
      records.set(key, value);
    }),
  } satisfies ServerCacheStorage;
  const read = (value: unknown) => {
    if (typeof value !== "string") throw invalidResponse();
    return value;
  };
  const signal = new AbortController().signal;
  const offline = async (): Promise<string> => {
    throw new ApiError("Нет сети");
  };
  return { records, storage, read, signal, offline };
}

describe("server response cache", () => {
  it("persists only the permitted snapshot while keeping the complete live response", async () => {
    const { records, storage, signal } = setup();
    const live = { name: "client", balance: 1200 };
    const read = (value: unknown) => value as typeof live;
    const result = await readWithServerCache(
      storage,
      "page",
      async () => live,
      read,
      signal,
      (value) => ({ ...value, balance: null }),
    );

    expect(result.value).toBe(live);
    expect(records.get("page")).toMatchObject({ value: { name: "client", balance: null } });
    const cached = await readWithServerCache(
      storage,
      "page",
      async () => {
        throw new ApiError("Нет сети");
      },
      read,
      signal,
    );
    expect(cached.value.balance).toBeNull();
  });

  it("restores a validated snapshot with its original timestamp after a network failure", async () => {
    const { storage, read, signal, offline } = setup();
    const online = await readWithServerCache(storage, "page", async () => "snapshot", read, signal);

    const result = await readWithServerCache(storage, "page", offline, read, signal);

    expect(result).toEqual({ ...online, source: "cache" });
    expect(storage.put).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 404, 429, 500, 502])("does not use a snapshot for HTTP %i", async (status) => {
    const { storage, read, signal } = setup();
    const failure = new ApiError("Отказ", status);

    await expect(
      readWithServerCache(
        storage,
        "page",
        async () => {
          throw failure;
        },
        read,
        signal,
      ),
    ).rejects.toBe(failure);

    expect(storage.get).not.toHaveBeenCalled();
  });

  it("distinguishes an unloaded query from an empty result", async () => {
    const { storage, read, signal, offline } = setup();

    await expect(readWithServerCache(storage, "missing", offline, read, signal)).rejects.toThrow(
      "ещё не загружены",
    );
  });

  it("preserves an observed access denial even when its caller is cancelled", async () => {
    const { storage, read } = setup();
    const controller = new AbortController();
    const failure = new ApiError("Отказ", 403);

    await expect(
      readWithServerCache(
        storage,
        "page",
        async () => {
          controller.abort();
          throw failure;
        },
        read,
        controller.signal,
      ),
    ).rejects.toBe(failure);

    expect(storage.get).not.toHaveBeenCalled();
  });

  it("keeps a successful server response when local persistence fails", async () => {
    const { storage, read, signal } = setup();
    storage.put.mockRejectedValue(new Error("quota"));

    const result = await readWithServerCache(storage, "page", async () => "server", read, signal);

    expect(result).toMatchObject({ value: "server", source: "server", cacheError: true });
  });

  it("preserves a future envelope instead of overwriting it", async () => {
    const { records, storage, read, signal } = setup();
    const future = { schemaVersion: 2, value: "future" };
    records.set("page", future);

    const result = await readWithServerCache(storage, "page", async () => "server", read, signal);

    expect(result.cacheError).toBe(true);
    expect(records.get("page")).toBe(future);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it.each([
    { schemaVersion: 1, receivedAt: 1, value: 42 },
    { schemaVersion: 1, receivedAt: null, value: "outdated" },
  ])("repairs an unreadable current snapshot with a fresh server response: %j", async (saved) => {
    const { records, storage, read, signal, offline } = setup();
    records.set("page", saved);

    const online = await readWithServerCache(storage, "page", async () => "fresh", read, signal);
    const cached = await readWithServerCache(storage, "page", offline, read, signal);

    expect(online.cacheError).toBe(false);
    expect(cached).toEqual({ ...online, source: "cache" });
  });

  it("rejects malformed cached data before exposing it", async () => {
    const { records, storage, read, signal, offline } = setup();
    records.set("page", { schemaVersion: 1, receivedAt: Date.now(), value: 42 });

    await expect(readWithServerCache(storage, "page", offline, read, signal)).rejects.toThrow(
      "прочитать ответ",
    );
  });

  it("does not read or write after cancellation", async () => {
    const { storage, read } = setup();
    const controller = new AbortController();

    await expect(
      readWithServerCache(
        storage,
        "page",
        async () => {
          controller.abort();
          return "late";
        },
        read,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("never modifies pending commands while refreshing a snapshot", async () => {
    const { records, storage, read, signal } = setup();
    const command = { commandId: "stable", baseState: "original" };
    records.set("new-client-command", command);

    await readWithServerCache(
      storage,
      "server-cache:clients:page:test",
      async () => "new",
      read,
      signal,
    );

    expect(records.get("new-client-command")).toBe(command);
  });

  it("does not expose another account's snapshot", async () => {
    const first = setup();
    const second = setup();
    await readWithServerCache(
      first.storage,
      "page",
      async () => "private",
      first.read,
      first.signal,
    );

    await expect(
      readWithServerCache(second.storage, "page", second.offline, second.read, second.signal),
    ).rejects.toThrow("ещё не загружены");
  });
});
