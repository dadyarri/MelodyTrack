export type TimeWindow = { startsAt: string; endsAt: string };
export type WeekdaySchedule = {
  weekday: number;
  dayOff: boolean;
  windows: TimeWindow[];
};
export type ScheduleException = {
  date: string;
  dayOff: boolean;
  windows: TimeWindow[];
};
export type ScheduleBreak = {
  weekday: number | null;
  date: string | null;
  startsAt: string;
  endsAt: string;
};
export type WorkingSchedule = {
  days: WeekdaySchedule[];
  exceptions: ScheduleException[];
  breaks: ScheduleBreak[];
};
