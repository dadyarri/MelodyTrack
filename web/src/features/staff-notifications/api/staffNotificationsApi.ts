import { apiOptions, type applicationApi, invalidResponse, isObject } from "@/shared/api";
import type { StaffNotification, StaffNotificationEventKind } from "../ui/StaffNotificationInbox";

const eventKinds = new Set<StaffNotificationEventKind>([
  "courseAssigned",
  "homeworkAssigned",
  "topicsOpened",
  "appointmentCreated",
  "appointmentMoved",
  "appointmentCancelled",
  "calendarSeriesChanged",
  "vacationRequestChanged",
  "vacationChanged",
  "workingScheduleChanged",
  "workingScheduleRequestCreated",
]);
const uuid =
  /^(?!00000000-0000-0000-0000-000000000000$)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readDate(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return value;
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function readCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function readStaffNotifications(value: unknown): StaffNotification[] {
  if (!Array.isArray(value)) throw invalidResponse("notifications", "an array");
  return value.map((entry): StaffNotification => {
    const createdAt = isObject(entry) ? readDate(entry.createdAt) : undefined;
    const previousStart = isObject(entry) ? readDate(entry.previousStart) : undefined;
    const currentStart = isObject(entry) ? readDate(entry.currentStart) : undefined;
    const readAt = isObject(entry) ? readDate(entry.readAt) : undefined;
    if (
      !isObject(entry) ||
      typeof entry.id !== "string" ||
      !uuid.test(entry.id) ||
      typeof entry.eventKind !== "string" ||
      !eventKinds.has(entry.eventKind as StaffNotificationEventKind) ||
      typeof entry.subjectId !== "string" ||
      !uuid.test(entry.subjectId) ||
      (entry.relatedId !== undefined &&
        entry.relatedId !== null &&
        (typeof entry.relatedId !== "string" || !uuid.test(entry.relatedId))) ||
      (entry.topicIds !== undefined &&
        entry.topicIds !== null &&
        (!Array.isArray(entry.topicIds) ||
          !entry.topicIds.every((id) => typeof id === "string" && uuid.test(id)))) ||
      !createdAt ||
      (!previousStart && entry.previousStart !== undefined && entry.previousStart !== null) ||
      (!currentStart && entry.currentStart !== undefined && entry.currentStart !== null) ||
      (!readAt && entry.readAt !== undefined && entry.readAt !== null)
    )
      throw invalidResponse("notifications.item", "a notification");
    const movedCount = readCount(entry.movedCount);
    const transferredCount = readCount(entry.transferredCount);
    const assignedCount = readCount(entry.assignedCount);
    const cancelledCount = readCount(entry.cancelledCount);
    if (
      entry.eventKind === "calendarSeriesChanged" &&
      (movedCount === undefined ||
        transferredCount === undefined ||
        assignedCount === undefined ||
        cancelledCount === undefined ||
        movedCount + transferredCount + assignedCount + cancelledCount === 0 ||
        Boolean(previousStart) !== Boolean(currentStart) ||
        (previousStart && movedCount === 0))
    )
      throw invalidResponse("notifications.item", "a series change summary");
    return {
      id: entry.id,
      eventKind: entry.eventKind as StaffNotificationEventKind,
      subjectId: entry.subjectId,
      ...(typeof entry.relatedId === "string" ? { relatedId: entry.relatedId } : {}),
      ...(Array.isArray(entry.topicIds) ? { topicIds: entry.topicIds as string[] } : {}),
      ...(previousStart ? { previousStart } : {}),
      ...(currentStart ? { currentStart } : {}),
      ...(movedCount !== undefined ? { movedCount } : {}),
      ...(transferredCount !== undefined ? { transferredCount } : {}),
      ...(assignedCount !== undefined ? { assignedCount } : {}),
      ...(cancelledCount !== undefined ? { cancelledCount } : {}),
      createdAt,
      ...(readAt ? { readAt } : {}),
    };
  });
}

export function getStaffNotifications(
  api: ReturnType<typeof applicationApi>,
  signal: AbortSignal,
): Promise<StaffNotification[]> {
  return api.notifications.get(apiOptions(signal)).then(readStaffNotifications);
}

export async function markStaffNotificationRead(
  api: ReturnType<typeof applicationApi>,
  notificationId: string,
  signal: AbortSignal,
): Promise<void> {
  await api.notifications.byId(notificationId).read.post(apiOptions(signal));
}
