import { isObject } from "@/shared/api";

type ReadStorage = {
  get(id: string): Promise<unknown | undefined>;
  put(id: string, value: unknown, kind: "pending"): Promise<void>;
  remove(id: string): Promise<void>;
};

type ReadQueue = {
  schemaVersion: 1;
  ownerStaffId: string;
  notificationIds: string[];
  updatedAt: number;
};

const key = (staffId: string) => `staff-notification-read-queue:${staffId}`;
const uuid =
  /^(?!00000000-0000-0000-0000-000000000000$)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readNotificationQueue(
  storage: Pick<ReadStorage, "get">,
  staffId: string,
): Promise<ReadQueue> {
  const value = await storage.get(key(staffId));
  if (value === undefined)
    return { schemaVersion: 1, ownerStaffId: staffId, notificationIds: [], updatedAt: Date.now() };
  if (
    !isObject(value) ||
    value.schemaVersion !== 1 ||
    value.ownerStaffId !== staffId ||
    !Array.isArray(value.notificationIds) ||
    !value.notificationIds.every((id) => typeof id === "string" && uuid.test(id)) ||
    typeof value.updatedAt !== "number" ||
    !Number.isFinite(value.updatedAt)
  )
    throw new Error("Не удалось прочитать очередь уведомлений.");
  return value as ReadQueue;
}

export async function enqueueNotificationRead(
  storage: Pick<ReadStorage, "get" | "put">,
  staffId: string,
  notificationId: string,
): Promise<string[]> {
  if (!uuid.test(notificationId)) throw new Error("Некорректное уведомление.");
  return withAccountLock(staffId, async () => {
    const queue = await readNotificationQueue(storage, staffId);
    if (queue.notificationIds.includes(notificationId)) return queue.notificationIds;
    const notificationIds = [...queue.notificationIds, notificationId];
    await storage.put(
      key(staffId),
      { ...queue, notificationIds, updatedAt: Date.now() },
      "pending",
    );
    return notificationIds;
  });
}

export async function acknowledgeNotificationRead(
  storage: ReadStorage,
  staffId: string,
  notificationId: string,
): Promise<string[]> {
  return withAccountLock(staffId, async () => {
    const queue = await readNotificationQueue(storage, staffId);
    const notificationIds = queue.notificationIds.filter((id) => id !== notificationId);
    if (notificationIds.length === queue.notificationIds.length) return notificationIds;
    if (notificationIds.length === 0) await storage.remove(key(staffId));
    else
      await storage.put(
        key(staffId),
        { ...queue, notificationIds, updatedAt: Date.now() },
        "pending",
      );
    return notificationIds;
  });
}

export async function drainNotificationReadQueue(
  storage: ReadStorage,
  staffId: string,
  send: (notificationId: string) => Promise<void>,
  isMissing: (error: unknown) => boolean,
  signal: AbortSignal,
): Promise<{ unavailableIds: string[]; processedCount: number; error?: unknown }> {
  const unavailableIds: string[] = [];
  let processedCount = 0;
  while (!signal.aborted) {
    const queue = await readNotificationQueue(storage, staffId);
    const notificationId = queue.notificationIds[0];
    if (!notificationId) return { unavailableIds, processedCount };
    try {
      await send(notificationId);
    } catch (error) {
      if (!isMissing(error)) return { unavailableIds, processedCount, error };
      unavailableIds.push(notificationId);
    }
    if (signal.aborted) return { unavailableIds, processedCount };
    await acknowledgeNotificationRead(storage, staffId, notificationId);
    processedCount += 1;
  }
  return { unavailableIds, processedCount };
}

function withAccountLock<T>(staffId: string, operation: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks?.request)
    throw new Error("Очередь уведомлений требует поддержки блокировок браузера.");
  return navigator.locks.request(`melodytrack-notification-read:${staffId}`, operation);
}
