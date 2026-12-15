import { DateOnly } from "@microsoft/kiota-abstractions";
import type { applicationApi } from "@/shared/api";
import { apiOptions, invalidResponse, isObject } from "@/shared/api";
import type { ScheduleBreak, ScheduleException, TimeWindow, WorkingSchedule } from "../model/types";

type Api = ReturnType<typeof applicationApi>;

export type WorkingScheduleEmployee = {
  staffId: string;
  name: string;
  revision: number;
  needsInitialSetup: boolean;
  schedule: WorkingSchedule | null;
};
export type WorkingScheduleRequest = {
  id: string;
  authorId: string;
  authorName: string;
  state: "pending" | "approved" | "rejected" | "withdrawn";
  comment: string;
  decisionComment: string | null;
  revision: number;
  schedule: WorkingSchedule;
};
export type WorkingSchedulesOverview = {
  ownStaffId: string;
  ownNeedsInitialSetup: boolean;
  canPrepare: boolean;
  canManage: boolean;
  availabilityCheckAvailable: boolean;
  employees: WorkingScheduleEmployee[];
  requests: WorkingScheduleRequest[];
};
export type WorkingScheduleCommand = {
  commandId: string;
  schedule: WorkingSchedule;
};
export type CreateWorkingScheduleRequestCommand = WorkingScheduleCommand & {
  id: string;
  comment: string;
};
export type EditWorkingScheduleRequestCommand = WorkingScheduleCommand & {
  expectedRevision: number;
  comment: string;
};
export type DirectWorkingScheduleCommand = WorkingScheduleCommand & { expectedRevision: number };
export type WorkingScheduleDecisionCommand = {
  commandId: string;
  expectedRevision: number;
  decisionComment?: string;
};

function text(value: unknown): string {
  if (typeof value !== "string") throw invalidResponse("workingSchedules.text", "text");
  return value;
}

function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw invalidResponse("workingSchedules.revision", "a positive revision");
  return value;
}

function employeeRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw invalidResponse("workingSchedules.employeeRevision", "a non-negative revision");
  return value;
}

function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw invalidResponse("workingSchedules.boolean", "boolean");
  return value;
}

function readWindow(value: unknown): TimeWindow {
  if (!isObject(value)) throw invalidResponse("workingSchedules.window", "a time window");
  const startsAt = text(value.startsAt);
  const endsAt = text(value.endsAt);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startsAt) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endsAt))
    throw invalidResponse("workingSchedules.window", "HH:mm times");
  return { startsAt, endsAt };
}

function readWindows(value: unknown): TimeWindow[] {
  if (!Array.isArray(value)) throw invalidResponse("workingSchedules.windows", "an array");
  return value.map(readWindow);
}

function dateOnly(value: unknown): string {
  const date = value instanceof DateOnly ? value.toString() : text(value);
  if (!dateText(date)) throw invalidResponse("workingSchedules.date", "a calendar date");
  return date;
}

function readSchedule(value: unknown): WorkingSchedule {
  if (
    !isObject(value) ||
    !Array.isArray(value.days) ||
    !Array.isArray(value.exceptions) ||
    !Array.isArray(value.breaks)
  )
    throw invalidResponse("workingSchedules.schedule", "a schedule");
  const days = value.days.map((item) => {
    if (
      !isObject(item) ||
      typeof item.weekday !== "number" ||
      !Number.isInteger(item.weekday) ||
      item.weekday < 0 ||
      item.weekday > 6
    )
      throw invalidResponse("workingSchedules.days", "weekday 0 through 6");
    return { weekday: item.weekday, dayOff: bool(item.dayOff), windows: readWindows(item.windows) };
  });
  const exceptions = value.exceptions.map((item): ScheduleException => {
    if (!isObject(item)) throw invalidResponse("workingSchedules.exceptions", "a date exception");
    return {
      date: dateOnly(item.date),
      dayOff: bool(item.dayOff),
      windows: readWindows(item.windows),
    };
  });
  const breaks = value.breaks.map((item): ScheduleBreak => {
    if (!isObject(item)) throw invalidResponse("workingSchedules.breaks", "a break");
    const weekday = item.weekday ?? null;
    const date = item.date ?? null;
    if (
      (weekday !== null &&
        (typeof weekday !== "number" ||
          !Number.isInteger(weekday) ||
          weekday < 0 ||
          weekday > 6)) ||
      (date !== null && typeof date !== "string" && !(date instanceof DateOnly))
    )
      throw invalidResponse("workingSchedules.breaks", "a weekday or date");
    const time = readWindow(item);
    return {
      weekday: weekday as number | null,
      date: date === null ? null : dateOnly(date),
      ...time,
    };
  });
  if (days.length !== 7 || new Set(days.map((day) => day.weekday)).size !== 7)
    throw invalidResponse("workingSchedules.days", "one entry for each weekday");
  for (const day of days) {
    if ((day.dayOff && day.windows.length > 0) || (!day.dayOff && day.windows.length === 0))
      throw invalidResponse("workingSchedules.days", "hours or an explicit day off");
    if (day.windows.some((window) => window.startsAt === window.endsAt))
      throw invalidResponse("workingSchedules.days", "a non-empty time range");
  }
  for (const exception of exceptions) {
    if (
      !dateText(exception.date) ||
      (exception.dayOff && exception.windows.length > 0) ||
      (!exception.dayOff && exception.windows.length === 0) ||
      exception.windows.some((window) => window.startsAt === window.endsAt)
    )
      throw invalidResponse("workingSchedules.exceptions", "a valid dated schedule exception");
  }
  for (const pause of breaks) {
    if ((pause.weekday === null) === (pause.date === null) || pause.startsAt === pause.endsAt)
      throw invalidResponse("workingSchedules.breaks", "a valid dated or weekly break");
  }
  return { days, exceptions, breaks };
}

function readEmployeeSchedule(value: unknown, employeeRevision: number): WorkingSchedule | null {
  if (
    value === null ||
    value === undefined ||
    (isObject(value) && Object.keys(value).length === 0)
  ) {
    if (employeeRevision === 0) return null;
    throw invalidResponse("workingSchedules.schedule", "a schedule for a revised employee");
  }
  return readSchedule(value);
}

function dateText(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function readWorkingSchedulesOverview(value: unknown): WorkingSchedulesOverview {
  if (!isObject(value) || !Array.isArray(value.employees) || !Array.isArray(value.requests))
    throw invalidResponse("workingSchedules.overview", "an overview");
  const employees = value.employees.map((item): WorkingScheduleEmployee => {
    if (!isObject(item)) throw invalidResponse("workingSchedules.employees", "an employee");
    const currentRevision = employeeRevision(item.revision);
    return {
      staffId: text(item.staffId),
      name: text(item.name),
      revision: currentRevision,
      needsInitialSetup: bool(item.needsInitialSetup),
      schedule: readEmployeeSchedule(item.schedule, currentRevision),
    };
  });
  const requests = value.requests.map((item): WorkingScheduleRequest => {
    if (
      !isObject(item) ||
      !["pending", "approved", "rejected", "withdrawn"].includes(String(item.state))
    )
      throw invalidResponse("workingSchedules.requests", "a request");
    return {
      id: text(item.id),
      authorId: text(item.authorId),
      authorName: text(item.authorName),
      state: item.state as WorkingScheduleRequest["state"],
      comment: text(item.comment),
      decisionComment:
        item.decisionComment === null || item.decisionComment === undefined
          ? null
          : text(item.decisionComment),
      revision: revision(item.revision),
      schedule: readSchedule(item.schedule),
    };
  });
  return {
    ownStaffId: text(value.ownStaffId),
    ownNeedsInitialSetup: bool(value.ownNeedsInitialSetup),
    canPrepare: bool(value.canPrepare),
    canManage: bool(value.canManage),
    availabilityCheckAvailable: bool(value.availabilityCheckAvailable),
    employees,
    requests,
  };
}

export async function getWorkingSchedulesOverview(api: Api, signal: AbortSignal) {
  return readWorkingSchedulesOverview(await api.workingSchedules.get(apiOptions(signal)));
}

export async function createWorkingScheduleRequest(
  api: Api,
  signal: AbortSignal,
  command: CreateWorkingScheduleRequestCommand,
) {
  await api.workingScheduleRequests.post(
    {
      commandId: command.commandId,
      id: command.id,
      comment: command.comment,
      schedule: toScheduleWire(command.schedule),
    },
    apiOptions(signal),
  );
}

export async function editWorkingScheduleRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: EditWorkingScheduleRequestCommand,
) {
  await api.workingScheduleRequests.byId(requestId).put(
    {
      commandId: command.commandId,
      expectedRevision: command.expectedRevision,
      comment: command.comment,
      schedule: toScheduleWire(command.schedule),
    },
    apiOptions(signal),
  );
}

export async function withdrawWorkingScheduleRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: { commandId: string; expectedRevision: number },
) {
  await api.workingScheduleRequests.byId(requestId).withdraw.post(command, apiOptions(signal));
}

export async function rejectWorkingScheduleRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: WorkingScheduleDecisionCommand,
) {
  await api.workingScheduleRequests.byId(requestId).reject.post(
    {
      commandId: command.commandId,
      expectedRevision: command.expectedRevision,
      decisionComment: command.decisionComment,
    },
    apiOptions(signal),
  );
}

export async function approveWorkingScheduleRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: WorkingScheduleDecisionCommand,
) {
  await api.workingScheduleRequests
    .byId(requestId)
    .approve.post(
      { commandId: command.commandId, expectedRevision: command.expectedRevision },
      apiOptions(signal),
    );
}

export async function setWorkingScheduleDirectly(
  api: Api,
  signal: AbortSignal,
  staffId: string,
  command: DirectWorkingScheduleCommand,
) {
  await api.workingSchedules.byStaffId(staffId).put(
    {
      commandId: command.commandId,
      expectedRevision: command.expectedRevision,
      schedule: toScheduleWire(command.schedule),
    },
    apiOptions(signal),
  );
}

function toScheduleWire(schedule: WorkingSchedule) {
  return {
    days: schedule.days,
    exceptions: schedule.exceptions.map((exception) => ({
      ...exception,
      date: DateOnly.parse(exception.date),
    })),
    breaks: schedule.breaks.map((pause) => ({
      ...pause,
      date: pause.date === null ? null : DateOnly.parse(pause.date),
    })),
  };
}
