import { ApiError, isAbortError, isObject, toApiError } from "@/shared/api";

export type ServerCacheStorage = {
  get(id: string): Promise<unknown>;
  put(id: string, value: unknown, kind: "cache"): Promise<void>;
};
export type CacheRead<T> = {
  value: T;
  source: "server" | "cache";
  receivedAt: number;
  cacheError: boolean;
};

/** Cache envelopes and command records deliberately use separate namespaces. */
export async function readWithServerCache<T>(
  storage: ServerCacheStorage | null,
  key: string,
  load: () => Promise<T>,
  read: (value: unknown) => T,
  signal: AbortSignal,
  cacheValue: (value: T) => unknown = (value) => value,
): Promise<CacheRead<T>> {
  signal.throwIfAborted();
  let value: T;
  try {
    value = await load();
  } catch (error) {
    const failure = toApiError(error);
    if (isAbortError(error) || failure.status !== 0 || !failure.transient) throw error;
    signal.throwIfAborted();
    if (!storage) throw error;
    const saved = await storage.get(key);
    signal.throwIfAborted();
    if (saved === undefined)
      throw new ApiError("Эти данные ещё не загружены на устройство. Подключитесь к сети.", 0);
    if (
      !isObject(saved) ||
      saved.schemaVersion !== 1 ||
      typeof saved.receivedAt !== "number" ||
      !Number.isFinite(new Date(saved.receivedAt).getTime()) ||
      saved.receivedAt <= 0
    )
      throw new ApiError("Не удалось прочитать локальные данные. Подключитесь к сети.", 0);
    return {
      value: read(saved.value),
      source: "cache",
      receivedAt: saved.receivedAt,
      cacheError: false,
    };
  }
  signal.throwIfAborted();
  const receivedAt = Date.now();
  let cacheError = storage === null;
  if (storage) {
    try {
      const previous = await storage.get(key);
      signal.throwIfAborted();
      // Future envelopes belong to a newer application and must survive an older tab.
      if (previous !== undefined) {
        if (
          !isObject(previous) ||
          previous.schemaVersion !== 1 ||
          typeof previous.receivedAt !== "number" ||
          !Number.isFinite(new Date(previous.receivedAt).getTime()) ||
          previous.receivedAt <= 0
        )
          throw new Error("Unsupported cache envelope");
        read(previous.value);
      }
      await storage.put(key, { schemaVersion: 1, receivedAt, value: cacheValue(value) }, "cache");
    } catch {
      signal.throwIfAborted();
      cacheError = true;
    }
  }
  signal.throwIfAborted();
  return { value, source: "server", receivedAt, cacheError };
}
