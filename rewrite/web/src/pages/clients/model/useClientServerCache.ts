import { useCallback, useRef, useState } from "react";
import {
  type DirectoryQuery,
  directoryPageWithoutBalances,
  getClientDirectory,
  getClientDirectoryOptions,
  readDirectoryOptions,
  readDirectoryPage,
} from "@/entities/client-directory";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { getClientCard, readCard } from "@/features/edit-client";
import { usePaymentOffline } from "@/features/payment-offline";
import { toApiError } from "@/shared/api";
import { type CacheRead, readWithServerCache } from "@/shared/offline/serverCache";

export function directoryCacheKey(query: DirectoryQuery): string {
  return `server-cache:clients:page:${JSON.stringify([
    query.q.trim(),
    query.archive,
    query.sourceId || "",
    query.withoutSource,
    query.sort,
    query.page,
    query.pageSize,
  ])}`;
}
export const optionsCacheKey = "server-cache:clients:options";
export const cardCacheKey = (id: string) => `server-cache:clients:card:${id}`;
type ReadState = Omit<CacheRead<unknown>, "value"> & { requestStartedAt: number };

export function useClientServerCache() {
  const { request, staff } = useStaffSession();
  const storage = useOfflineStorage();
  const { getBalanceGeneration, confirmClientBalanceRefresh } = usePaymentOffline();
  const get = storage?.get;
  const put = storage?.put;
  const revoke = storage?.revokeClientAccess;
  const ready = storage?.status === "unlocked" && storage.staffId === staff?.staffId;
  const canReadFinance =
    staff?.permissions.some(
      (grant) =>
        grant.permission === "financeRead" &&
        grant.allowed &&
        grant.dataScope === "available" &&
        grant.timeScope === "any",
    ) === true;
  const [states, setStates] = useState<Record<string, ReadState>>({});
  const readStates = useRef(new WeakMap<object, ReadState>());
  const versions = useRef(new Map<string, number>());
  const cached = useCallback(
    async <T>(
      key: string,
      load: () => Promise<T>,
      read: (value: unknown) => T,
      signal: AbortSignal,
      cacheValue?: (value: T) => unknown,
      afterServer?: (value: T) => Promise<void>,
    ) => {
      const version = (versions.current.get(key) ?? 0) + 1;
      versions.current.set(key, version);
      const requestStartedAt = Date.now();
      let result: CacheRead<T>;
      try {
        result = await readWithServerCache(
          ready && get && put ? { get, put } : null,
          key,
          load,
          read,
          signal,
          cacheValue,
        );
      } catch (error) {
        if (toApiError(error).status === 403) await revoke?.();
        if (!signal.aborted && versions.current.get(key) === version) {
          setStates((current) => {
            const next = { ...current };
            delete next[key];
            return next;
          });
        }
        throw error;
      }
      signal.throwIfAborted();
      if (result.source === "server" && !result.cacheError) await afterServer?.(result.value);
      if (versions.current.get(key) === version) {
        const state = {
          source: result.source,
          receivedAt: result.receivedAt,
          cacheError: result.cacheError,
          requestStartedAt,
        };
        if (result.value && typeof result.value === "object")
          readStates.current.set(result.value, state);
        setStates((current) => ({ ...current, [key]: state }));
      }
      return result.value;
    },
    [ready, get, put, revoke],
  );
  const directory = useCallback(
    (query: DirectoryQuery, signal: AbortSignal) => {
      const balanceGeneration = getBalanceGeneration();
      return cached(
        directoryCacheKey(query),
        () => request((api, token) => getClientDirectory(api, token, query), signal),
        (value) => {
          const page = readDirectoryPage(value);
          return canReadFinance ? page : directoryPageWithoutBalances(page);
        },
        signal,
        (page) => (canReadFinance ? page : directoryPageWithoutBalances(page)),
        canReadFinance
          ? (page) =>
              confirmClientBalanceRefresh(
                page.items.map((client) => client.id),
                balanceGeneration,
              )
          : undefined,
      );
    },
    [cached, request, canReadFinance, getBalanceGeneration, confirmClientBalanceRefresh],
  );
  const options = useCallback(
    (signal: AbortSignal) =>
      cached(
        optionsCacheKey,
        () => request(getClientDirectoryOptions, signal),
        readDirectoryOptions,
        signal,
      ),
    [cached, request],
  );
  const card = useCallback(
    (id: string, signal: AbortSignal) =>
      cached(
        cardCacheKey(id),
        () => request((api, token) => getClientCard(api, token, id), signal),
        readCard,
        signal,
      ),
    [cached, request],
  );
  const getReadState = useCallback((value: object) => readStates.current.get(value), []);
  return { directory, options, card, states, getReadState };
}
