import { useCallback, useState } from "react";
import {
  getClientSources,
  getContactKinds,
  getExpenseCategories,
  getRooms,
  getServices,
  readContactKinds,
  readExpenseCategories,
  readRooms,
  readServices,
  readSources,
} from "@/entities/catalogues/api/cataloguesApi";
import type { CatalogueType } from "@/entities/catalogues/model/catalogueOffline";
import type {
  ClientSource,
  ContactKind,
  ExpenseCategory,
  Room,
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
  const roomsAccess =
    staff?.permissions.some((grant) => grant.permission === "cataloguesManage" && grant.allowed) ??
    false;
  const canReadCatalogue = type === "rooms" ? roomsAccess : staff?.role === "superuser";
  const ready = storage?.status === "unlocked" && storage.staffId === staff?.staffId;
  const [state, setState] = useState<Omit<CacheRead<unknown>, "value"> | null>(null);
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (!canReadCatalogue) {
        setState(null);
        return [];
      }
      const read =
        type === "contact-kinds"
          ? readContactKinds
          : type === "rooms"
            ? readRooms
            : type === "expense-categories"
              ? readExpenseCategories
              : type === "services"
                ? readServices
                : readSources;
      const readSnapshot = () =>
        readWithServerCache<
          (ClientSource | ContactKind | ExpenseCategory | Room | ServiceCatalogueEntry)[]
        >(
          ready && get && put ? { get, put } : null,
          `server-cache:catalogues:${type}`,
          () => {
            const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
            return type === "contact-kinds"
              ? request(getContactKinds, requestSignal)
              : type === "rooms"
                ? request(getRooms, requestSignal)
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
    [type, request, ready, get, put, owner, canReadCatalogue],
  );
  return { load, state };
}
