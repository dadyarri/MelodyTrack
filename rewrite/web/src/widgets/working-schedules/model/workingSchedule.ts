import type { TimeWindow, WorkingSchedule } from "@/entities/working-schedules";

export type {
  ScheduleBreak,
  ScheduleException,
  TimeWindow,
  WeekdaySchedule,
  WorkingSchedule,
} from "@/entities/working-schedules";

export const weekdayNames = [
  "Понедельник",
  "Вторник",
  "Среда",
  "Четверг",
  "Пятница",
  "Суббота",
  "Воскресенье",
] as const;

export function emptySchedule(): WorkingSchedule {
  return {
    days: weekdayNames.map((_, weekday) => ({ weekday, dayOff: false, windows: [] })),
    exceptions: [],
    breaks: [],
  };
}

export function workingIntervals(windows: readonly TimeWindow[], breaks: readonly TimeWindow[]) {
  const orderedBreaks = [...breaks].sort((first, second) =>
    first.startsAt.localeCompare(second.startsAt),
  );
  const intervals: TimeWindow[] = [];
  for (const window of windows) {
    let startsAt = window.startsAt;
    for (const pause of orderedBreaks) {
      if (pause.startsAt >= window.endsAt) break;
      if (pause.endsAt <= startsAt) continue;
      if (pause.startsAt > startsAt) intervals.push({ startsAt, endsAt: pause.startsAt });
      startsAt = pause.endsAt;
    }
    if (startsAt < window.endsAt) intervals.push({ startsAt, endsAt: window.endsAt });
  }
  return intervals.sort((first, second) => first.startsAt.localeCompare(second.startsAt));
}

export function validateSchedule(schedule: WorkingSchedule): string | null {
  if (
    schedule.days.length !== 7 ||
    weekdayNames.some(
      (_, weekday) => schedule.days.filter((day) => day.weekday === weekday).length !== 1,
    )
  )
    return "Укажите график для каждого дня недели.";

  const ranges = [
    ...schedule.days.flatMap((day) => day.windows),
    ...schedule.exceptions.flatMap((exception) => exception.windows),
  ];
  for (const range of ranges) {
    if (!isTime(range.startsAt) || !isTime(range.endsAt))
      return "Укажите начало и окончание каждого интервала.";
    if (range.startsAt === range.endsAt) return "Начало и окончание интервала должны различаться.";
    if (range.startsAt > range.endsAt) return "Начало интервала не может быть позже окончания.";
  }
  for (const day of schedule.days) {
    if (day.dayOff && day.windows.length > 0)
      return "Для выходного дня нельзя указать рабочие интервалы.";
    if (!day.dayOff && day.windows.length === 0)
      return "Для каждого дня укажите рабочее время или отметьте «Выходной».";
  }
  for (const exception of schedule.exceptions) {
    if (!isDate(exception.date)) return "Укажите дату исключения.";
    if (exception.dayOff && exception.windows.length > 0)
      return "Для выходного дня нельзя указать рабочие интервалы.";
    if (!exception.dayOff && exception.windows.length === 0)
      return "Укажите время для исключения или отметьте «Выходной».";
  }
  for (const pause of schedule.breaks) {
    if ((pause.weekday === null) === (pause.date === null))
      return "Перерыв должен относиться к дню недели или конкретной дате.";
    if (
      pause.weekday !== null &&
      (!Number.isInteger(pause.weekday) || pause.weekday < 0 || pause.weekday > 6)
    )
      return "Выберите день недели для перерыва.";
    if (pause.date !== null && !isDate(pause.date)) return "Укажите дату перерыва.";
    if (!isTime(pause.startsAt) || !isTime(pause.endsAt) || pause.startsAt >= pause.endsAt)
      return "Укажите корректный интервал перерыва.";
  }
  return null;
}

function isTime(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
