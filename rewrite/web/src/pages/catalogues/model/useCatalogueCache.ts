import { useCallback, useState } from "react";
import {
  getClientSources,
  getContactKinds,
  getExpenseCategories,
  getServices,
  readContactKinds,
  readExpenseCategories,
  readServices,
  readSources,
} from "@/entities/catalogues/api/cataloguesApi";
import type { CatalogueType } from "@/entities/catalogues/model/catalogueOffline";
import type {
  ClientSource,
  ContactKind,
  ExpenseCategory,
  ServiceCatalogueEntry,
} from "@/entities/catalogues/model/catalogues";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { type CacheRead, readWithServerCache } from "@/shared/offline/serverCache";

export function useCatalogueCache(type: CatalogueType) {
  const { staff, request } = useStaffSession();
  const storage = useOfflineStorage();
  const get = storage?.get;
  const put = storage?.put;
  const owner = staff?.staffId;
  const ready = storage?.status === "unlocked" && storage.staffId === staff?.staffId;
  const [state, setState] = useState<Omit<CacheRead<unknown>, "value"> | null>(null);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const read =
        type === "contact-kinds"
          ? readContactKinds
          : type === "expense-categories"
            ? readExpenseCategories
            : type === "services"
              ? readServices
              : readSources;
      const readSnapshot = () =>
        readWithServerCache<
          (ClientSource | ContactKind | ExpenseCategory | ServiceCatalogueEntry)[]
        >(
          ready && get && put ? { get, put } : null,
          `server-cache:catalogues:${type}`,
          () => {
            const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
            return type === "contact-kinds"
              ? request(getContactKinds, requestSignal)
              : type === "expense-categories"
                ? request(getExpenseCategories, requestSignal)
                : type === "services"
                  ? request(getServices, requestSignal)
                  : request(getClientSources, requestSignal);
          },
          read,
          signal,
        );
      // Serialize complete reads with delivery so an older GET cannot overwrite an acknowledged change.
      const result =
        ready && owner && navigator.locks?.request
          ? await navigator.locks.request(
              `melodytrack.catalogue-work:${owner}`,
              { signal },
              readSnapshot,
            )
          : await readSnapshot();
      signal.throwIfAborted();
      setState({
        source: result.source,
        receivedAt: result.receivedAt,
        cacheError: result.cacheError,
      });
      return result.value;
    },
    [type, request, ready, get, put, owner],
  );
  return { load, state };
}
