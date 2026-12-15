import type { Vacation } from "@/entities/vacations";

/** Inputs are Moscow wall-clock values, independently of the browser timezone. */
export function vacationInstant(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59
  )
    return null;
  const date = new Date(`${value}:00+03:00`);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString();
}

export function vacationWallTime(value: string): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (name: string) => parts.find((entry) => entry.type === name)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function overlappingVacations(
  vacations: readonly Vacation[],
  startsAt: string,
  endsAt: string,
  subjectId: string,
  targetId?: string,
): Vacation[] {
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
    throw new RangeError("A valid, non-empty vacation interval is required.");
  return vacations.filter(
    (entry) =>
      !entry.isDeleted &&
      entry.id !== targetId &&
      entry.subjectId === subjectId &&
      new Date(entry.startsAt).getTime() < end &&
      start < new Date(entry.endsAt).getTime(),
  );
}

export const vacationDateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "medium",
  timeStyle: "short",
});
export const vacationPeriod = (entry: { startsAt: string; endsAt: string }) =>
  `${vacationDateFormat.format(new Date(entry.startsAt))} — ${vacationDateFormat.format(new Date(entry.endsAt))}`;
