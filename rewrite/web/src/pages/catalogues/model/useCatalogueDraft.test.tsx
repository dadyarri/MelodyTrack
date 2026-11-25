import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCatalogueDraft, useCatalogueDraft } from "./useCatalogueDraft";

const storage = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  get: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/entities/offline-storage", () => ({
  useOfflineStorage: () => ({
    staffId: "staff-a",
    status: "unlocked",
    get: storage.get,
    put: storage.put,
    remove: storage.remove,
  }),
}));
vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({ staff: { staffId: "staff-a", role: "superuser" } }),
}));

const key = "catalogue-work:draft:client-sources";
const locksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");

describe("Catalogue drafts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    storage.records.clear();
    storage.get.mockImplementation(async (id: string) => structuredClone(storage.records.get(id)));
    storage.put.mockImplementation(async (id: string, value: unknown) => {
      storage.records.set(id, structuredClone(value));
    });
    storage.remove.mockImplementation(async (id: string) => {
      storage.records.delete(id);
    });
    let lock = Promise.resolve<unknown>(undefined);
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, work: () => unknown) => {
          const task = lock.catch(() => undefined).then(work);
          lock = task;
          return task;
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    if (locksDescriptor) Object.defineProperty(navigator, "locks", locksDescriptor);
    else Reflect.deleteProperty(navigator, "locks");
  });

  it("preserves a draft saved by another tab and refuses to submit the stale draft", async () => {
    const first = renderHook(() => useCatalogueDraft("client-sources"));
    const second = renderHook(() => useCatalogueDraft("client-sources"));
    await waitFor(() =>
      expect(first.result.current.loaded && second.result.current.loaded).toBe(true),
    );
    act(() => first.result.current.begin(null));
    await act(async () => {
      await first.result.current.flush();
    });
    act(() => first.result.current.update({ name: "Выставка" }));
    await act(async () => {
      await first.result.current.flush();
    });

    act(() => second.result.current.begin(null));
    await act(async () => {
      await expect(second.result.current.flush()).rejects.toThrow("другой вкладке");
    });

    expect(storage.records.get(key)).toMatchObject({ name: "Выставка" });
    await expect(second.result.current.clear()).rejects.toThrow("другой вкладке");
    expect(storage.records.get(key)).toMatchObject({ name: "Выставка" });
  });

  it("preserves a future draft and prevents a new form from replacing it", async () => {
    const future = { schemaVersion: 2, ownerStaffId: "staff-a" };
    storage.records.set(key, future);
    const hook = renderHook(() => useCatalogueDraft("client-sources"));
    await waitFor(() => expect(hook.result.current.error).toBeTruthy());

    act(() => hook.result.current.begin(null));

    expect(hook.result.current.open).toBe(false);
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.records.get(key)).toEqual(future);
  });

  it("finishes queued autosaves after navigating away from the editor", async () => {
    const hook = renderHook(() => useCatalogueDraft("client-sources"));
    await waitFor(() => expect(hook.result.current.loaded).toBe(true));
    act(() => hook.result.current.begin(null));
    await act(async () => {
      await hook.result.current.flush();
    });
    let release!: () => void;
    const held = navigator.locks.request(
      "melodytrack.catalogue-work:staff-a",
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await waitFor(() => expect(release).toBeTypeOf("function"));

    act(() => hook.result.current.update({ name: "Выставка" }));
    hook.unmount();
    release();
    await held;

    await waitFor(() => expect(storage.records.get(key)).toMatchObject({ name: "Выставка" }));
  });

  it("rejects a draft owned by another account", () => {
    expect(() =>
      readCatalogueDraft(
        { schemaVersion: 1, ownerStaffId: "staff-b" },
        "client-sources",
        "staff-a",
      ),
    ).toThrow();
  });

  it("reads an expense category draft without a contact format", () => {
    const draft = {
      schemaVersion: 1,
      ownerStaffId: "staff-a",
      type: "expense-categories",
      commandId: "019a0000-0000-7000-8000-000000000001",
      id: "10000000-0000-4000-8000-000000000001",
      base: null,
      name: "Материалы",
    };

    expect(readCatalogueDraft(draft, "expense-categories", "staff-a")).toEqual(draft);
    expect(() =>
      readCatalogueDraft({ ...draft, format: "phone" }, "expense-categories", "staff-a"),
    ).toThrow();
  });

  it("defaults legacy contact icon and conversion from format and rejects unknown values", () => {
    const draft = {
      schemaVersion: 1,
      ownerStaffId: "staff-a",
      type: "contact-kinds",
      commandId: "019a0000-0000-7000-8000-000000000001",
      id: "20000000-0000-4000-8000-000000000001",
      base: null,
      name: "Почта",
      format: "email",
    };

    expect(readCatalogueDraft(draft, "contact-kinds", "staff-a")).toMatchObject({
      icon: "mail",
      conversion: "email",
    });
    expect(() =>
      readCatalogueDraft({ ...draft, icon: "unknown" }, "contact-kinds", "staff-a"),
    ).toThrow();
    expect(() =>
      readCatalogueDraft({ ...draft, conversion: "phone" }, "contact-kinds", "staff-a"),
    ).toThrow();
  });
});
