import { useCallback, useEffect, useRef, useState } from "react";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { isAbortError, subscribeDataChanges, toApiError } from "@/shared/api";
import { readWithServerCache } from "@/shared/offline/serverCache";
import {
  getStaffNotifications,
  markStaffNotificationRead,
  readStaffNotifications,
} from "../api/staffNotificationsApi";
import type { StaffNotification } from "../ui/StaffNotificationInbox";
import {
  drainNotificationReadQueue,
  enqueueNotificationRead,
  readNotificationQueue,
} from "./readQueue";

const message = "Не удалось загрузить уведомления. Проверьте соединение и повторите попытку.";

export function useStaffNotifications() {
  const session = useStaffSession();
  const storage = useOfflineStorage();
  const staff = session.staff;
  const owner = staff?.staffId ?? null;
  const status = session.status;
  const supportsSafeQueue = typeof navigator !== "undefined" && Boolean(navigator.locks?.request);
  const storageReady = Boolean(
    owner && storage?.status === "unlocked" && storage.staffId === owner,
  );
  const canQueueReads = storageReady && supportsSafeQueue;
  const reportCacheErrors = storageReady || storage?.status === "error";
  const storageGet = storage?.get;
  const storagePut = storage?.put;
  const storageRemove = storage?.remove;
  const [notifications, setNotifications] = useState<StaffNotification[]>([]);
  const [pendingReadIds, setPendingReadIds] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [offlineSnapshot, setOfflineSnapshot] = useState(false);
  const generation = useRef(0);
  const accountGeneration = useRef(0);
  const loadController = useRef<AbortController | null>(null);
  const mutationController = useRef<AbortController | null>(null);
  const markController = useRef<AbortController | null>(null);
  const pumpTask = useRef(false);
  const pumpRequested = useRef(false);
  const loadRef = useRef<() => void>(() => {});
  const pumpRef = useRef<() => void>(() => {});
  const readTask = useRef<Promise<void>>(Promise.resolve());

  const refresh = useCallback(
    async (quiet = false) => {
      if (!owner || typeof session.request !== "function") {
        setLoading(false);
        return;
      }
      const account = accountGeneration.current;
      const current = ++generation.current;
      loadController.current?.abort();
      const controller = new AbortController();
      loadController.current = controller;
      if (!quiet) setLoading(true);
      try {
        if (canQueueReads && storageGet) {
          try {
            const queue = await readNotificationQueue({ get: storageGet }, owner);
            if (account === accountGeneration.current && current === generation.current)
              setPendingReadIds(new Set(queue.notificationIds));
          } catch {
            if (account === accountGeneration.current && current === generation.current)
              setQueueError("Не удалось прочитать очередь отметок прочтения.");
          }
        } else {
          setPendingReadIds(new Set());
        }
        const result = await readWithServerCache(
          storageReady && storageGet && storagePut
            ? {
                get: storageGet,
                put: (id, value, _kind) => storagePut(id, value, "cache"),
              }
            : null,
          `server-cache:staff-notifications:${owner}`,
          () =>
            session.request(
              (api, signal) => getStaffNotifications(api, signal),
              AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
            ),
          readStaffNotifications,
          controller.signal,
        );
        if (
          account !== accountGeneration.current ||
          current !== generation.current ||
          controller.signal.aborted
        )
          return;
        setNotifications(result.value);
        setReceivedAt(result.receivedAt);
        setOfflineSnapshot(result.source === "cache");
        setError(
          result.cacheError && reportCacheErrors
            ? "Не удалось сохранить снимок уведомлений."
            : null,
        );
      } catch (cause) {
        if (
          account === accountGeneration.current &&
          current === generation.current &&
          !controller.signal.aborted &&
          !isAbortError(cause)
        ) {
          const apiError = toApiError(cause);
          setOfflineSnapshot(status === "offline");
          setError(apiError.status === 401 ? "Сеанс завершён. Войдите снова." : message);
        }
      } finally {
        if (
          account === accountGeneration.current &&
          current === generation.current &&
          !controller.signal.aborted
        )
          setLoading(false);
        if (loadController.current === controller) loadController.current = null;
      }
    },
    [
      owner,
      status,
      session.request,
      storageReady,
      canQueueReads,
      reportCacheErrors,
      storageGet,
      storagePut,
    ],
  );

  const pump = useCallback(async () => {
    if (
      !owner ||
      status !== "authenticated" ||
      !canQueueReads ||
      !storageGet ||
      !storagePut ||
      !storageRemove ||
      typeof session.mutate !== "function" ||
      (typeof navigator !== "undefined" && !navigator.onLine)
    )
      return;
    if (pumpTask.current) {
      pumpRequested.current = true;
      return;
    }
    const account = accountGeneration.current;
    const controller = new AbortController();
    mutationController.current?.abort();
    mutationController.current = controller;
    pumpTask.current = true;
    try {
      const queue = await readNotificationQueue({ get: storageGet }, owner);
      if (account !== accountGeneration.current || controller.signal.aborted) return;
      setPendingReadIds(new Set(queue.notificationIds));
      const result = await drainNotificationReadQueue(
        { get: storageGet, put: storagePut, remove: storageRemove },
        owner,
        (id) =>
          session.mutate(
            (api, signal) => markStaffNotificationRead(api, id, signal),
            AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
          ),
        (cause) => !isAbortError(cause) && toApiError(cause).status === 404,
        controller.signal,
      );
      if (account === accountGeneration.current && !controller.signal.aborted) {
        if (result.processedCount > 0) await refresh(true);
        if (account !== accountGeneration.current || controller.signal.aborted) return;
        if (result.error !== undefined) {
          const apiError = toApiError(result.error);
          setQueueError(
            apiError.status === 401
              ? "Сеанс завершён. Войдите снова."
              : "Не удалось синхронизировать отметки прочтения.",
          );
        } else if (result.unavailableIds.length > 0) {
          setQueueError(
            "Часть уведомлений уже недоступна. Остальные отметки прочтения синхронизированы.",
          );
        } else setQueueError(null);
      }
    } catch {
      if (account === accountGeneration.current && !controller.signal.aborted)
        setQueueError("Не удалось синхронизировать отметки прочтения.");
    } finally {
      if (mutationController.current === controller) {
        mutationController.current = null;
        pumpTask.current = false;
        const rerun = pumpRequested.current;
        pumpRequested.current = false;
        if (rerun && account === accountGeneration.current) queueMicrotask(() => pumpRef.current());
      }
    }
  }, [
    owner,
    status,
    canQueueReads,
    storageGet,
    storagePut,
    storageRemove,
    session.mutate,
    refresh,
  ]);

  useEffect(() => {
    loadRef.current = () => void refresh();
    pumpRef.current = () => void pump();
  }, [refresh, pump]);

  useEffect(() => {
    const account = ++accountGeneration.current;
    loadController.current?.abort();
    mutationController.current?.abort();
    markController.current?.abort();
    setNotifications([]);
    setPendingReadIds(new Set());
    setMarkingId(null);
    setError(null);
    setActionError(null);
    setQueueError(null);
    setReceivedAt(null);
    setOfflineSnapshot(false);
    setLoading(Boolean(owner));
    return () => {
      if (accountGeneration.current === account) accountGeneration.current += 1;
      loadController.current?.abort();
      mutationController.current?.abort();
      markController.current?.abort();
      mutationController.current = null;
      pumpTask.current = false;
      pumpRequested.current = false;
    };
  }, [owner]);

  useEffect(() => {
    if (owner) void refresh();
    else setLoading(false);
    if (status === "authenticated" && storageReady) void pump();
  }, [owner, status, storageReady, refresh, pump]);

  useEffect(() => {
    const refreshCurrent = () => {
      loadRef.current();
      pumpRef.current();
    };
    const unsubscribe = subscribeDataChanges(refreshCurrent);
    window.addEventListener("focus", refreshCurrent);
    window.addEventListener("online", refreshCurrent);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", refreshCurrent);
      window.removeEventListener("online", refreshCurrent);
    };
  }, []);

  const markReads = useCallback(
    (ids: readonly string[]) => {
      if (!owner || ids.length === 0) return Promise.resolve();
      const account = accountGeneration.current;
      const task = readTask.current.then(async () => {
        if (account !== accountGeneration.current) return;
        setMarkingId(ids.length > 1 ? "all" : (ids[0] ?? null));
        setActionError(null);
        let markRequestController: AbortController | null = null;
        try {
          if (canQueueReads && storageGet && storagePut) {
            for (const id of ids) {
              if (account !== accountGeneration.current) return;
              const queued = await enqueueNotificationRead(
                { get: storageGet, put: storagePut },
                owner,
                id,
              );
              if (account !== accountGeneration.current) return;
              setPendingReadIds(new Set(queued));
            }
            if (status === "authenticated") void pumpRef.current();
          } else if (status === "authenticated" && typeof session.mutate === "function") {
            const controller = new AbortController();
            markRequestController = controller;
            markController.current?.abort();
            markController.current = controller;
            for (const id of ids) {
              if (account !== accountGeneration.current || controller.signal.aborted) return;
              await session.mutate(
                (api, signal) => markStaffNotificationRead(api, id, signal),
                AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
              );
              if (account !== accountGeneration.current || controller.signal.aborted) return;
              setNotifications((items) =>
                items.map((item) =>
                  item.id === id && !item.readAt
                    ? { ...item, readAt: new Date().toISOString() }
                    : item,
                ),
              );
            }
            if (account === accountGeneration.current) void refresh(true);
          } else {
            if (account === accountGeneration.current)
              setActionError(
                "Локальное защищённое хранилище недоступно. Повторите попытку после входа.",
              );
          }
        } catch (cause) {
          if (account === accountGeneration.current && !isAbortError(cause)) {
            if (canQueueReads) setQueueError("Не удалось поставить отметки прочтения в очередь.");
            else setActionError(message);
          }
        } finally {
          if (account === accountGeneration.current) setMarkingId(null);
          if (markController.current === markRequestController) markController.current = null;
        }
      });
      readTask.current = task.catch(() => {});
      return task;
    },
    [owner, canQueueReads, storageGet, storagePut, status, session.mutate, refresh],
  );
  const markRead = useCallback((id: string) => markReads([id]), [markReads]);
  const markAllRead = useCallback(
    () =>
      markReads(
        notifications
          .filter((item) => !item.readAt && !pendingReadIds.has(item.id))
          .map((item) => item.id),
      ),
    [markReads, notifications, pendingReadIds],
  );

  return {
    notifications,
    pendingReadIds,
    unreadCount: notifications.filter((item) => !item.readAt && !pendingReadIds.has(item.id))
      .length,
    loading,
    markingId,
    error,
    actionError,
    queueError,
    retryQueue: pump,
    receivedAt,
    offline: status === "offline" || offlineSnapshot,
    canQueueReads,
    refresh: () => void refresh(),
    markRead,
    markAllRead,
  };
}
