import { DateOnly } from "@microsoft/kiota-abstractions";
import type { applicationApi } from "@/shared/api";
import { apiOptions, invalidResponse, isObject } from "@/shared/api";
import type { ScheduleConflictDetail } from "@/shared/api/generated/models";

type Api = ReturnType<typeof applicationApi>;

function scheduleConflictMessage(detail: ScheduleConflictDetail | null | undefined) {
  if (!detail) return null;
  const clock = (value: number) =>
    `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  const from = detail.fromMinute == null ? null : clock(detail.fromMinute);
  const to = detail.toMinute == null ? null : clock(detail.toMinute);
  const duration = detail.minutes == null ? null : `${detail.minutes} мин`;
  switch (detail.kind) {
    case "dayOff":
      return "По графику у преподавателя выходной.";
    case "beforeOpening":
      return to && duration
        ? `Занятие начинается на ${duration} раньше рабочего времени. Преподаватель работает с ${to}.`
        : null;
    case "afterClosing":
      return from && duration
        ? `Занятие заканчивается на ${duration} позже рабочего времени. Преподаватель работает до ${from}.`
        : null;
    case "gap":
      return from && to && duration
        ? `На промежуток между рабочими окнами с ${from} до ${to} приходится ${duration} занятия.`
        : null;
    case "break":
      return from && to && duration
        ? `Занятие пересекает перерыв с ${from} до ${to} на ${duration}.`
        : null;
    case "nextDay":
      if (detail.minutes === 0)
        return "Занятие заканчивается в полночь, на границе следующего дня.";
      return duration
        ? `Занятие заканчивается на следующий день, через ${duration} после полуночи.`
        : null;
    default:
      return null;
  }
}

export type CalendarParticipant = {
  clientId: string;
  clientName: string;
  status: "scheduled" | "completed" | "burned" | "cancelled";
};

export type CalendarAppointment = {
  id: string;
  startsAt: string;
  endsAt: string;
  staffId: string;
  staffName: string;
  serviceId: string;
  serviceName: string;
  isConsultation?: boolean;
  seriesWeeklyHours?: number[];
  seriesWeeklyStartMinutes?: number[];
  seriesEnded?: boolean;
  seriesEndsOn?: string;
  roomId: string | null;
  roomName: string | null;
  participants: CalendarParticipant[];
};

export type CalendarPlacement = Pick<CalendarAppointment, "startsAt" | "staffId" | "roomId">;

export async function editCalendarAppointment(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expected: CalendarPlacement,
  placement: CalendarPlacement,
): Promise<void> {
  const encode = (value: CalendarPlacement) => ({
    ...value,
    startsAt: new Date(value.startsAt),
  });
  await api.calendar.appointments.byId(id).put(
    { commandId, expected: encode(expected), placement: encode(placement) },
    apiOptions(signal, undefined, {
      "model.invalid_state:startsAt": "Перед переносом снимите результат занятия.",
      "model.invalid_state:appointment": "Занятие изменилось или недоступно. Обновите календарь.",
      "calendar.schedule_unavailable": "У преподавателя нет утверждённого графика.",
      "calendar.availability_conflict:outsideWorkingHours":
        "Время вне рабочего графика преподавателя.",
      "calendar.availability_conflict:break": "В это время у преподавателя перерыв.",
      "calendar.availability_conflict:staffVacation": "В это время у преподавателя отпуск.",
      "calendar.availability_conflict:clientVacation": "В это время у клиента отпуск.",
      "calendar.availability_conflict:staff": "У преподавателя уже есть занятие в это время.",
      "calendar.availability_conflict:client": "У клиента уже есть занятие в это время.",
      "calendar.availability_conflict:room": "Помещение уже занято в это время.",
    }),
  );
}

export async function deleteCalendarAppointment(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expected: CalendarPlacement,
): Promise<void> {
  await api.calendar.appointments.byId(id).deletion.post(
    { commandId, expected: { ...expected, startsAt: new Date(expected.startsAt) } },
    apiOptions(signal, undefined, {
      "appointment.clear_result_first":
        "Перед удалением снимите результат с действующим списанием.",
      "model.invalid_state:appointment": "Занятие изменилось. Обновите календарь перед удалением.",
    }),
  );
}

export type CalendarVacation = {
  id: string;
  startsAt: string;
  endsAt: string;
};

export type CalendarSnapshot = {
  appointments: CalendarAppointment[];
  clientVacations: CalendarVacation[];
  staffAvailability: CalendarStaffAvailability | null;
  firstHour: number;
  lastHour: number;
  hasAggregateRange: boolean;
};

export type CalendarStaffAvailability = {
  staffId: string;
  hasSchedule: boolean;
  workingHours: { startsAt: string; endsAt: string }[];
  breaks: { startsAt: string; endsAt: string }[];
  vacations: CalendarVacation[];
};

export type CalendarOption = { id: string; name: string };
export type CalendarServiceOption = CalendarOption & { durationMinutes: number };
export type CalendarOptions = {
  clients: CalendarOption[];
  services: CalendarServiceOption[];
  staff: CalendarOption[];
  rooms: CalendarOption[];
  filterClients: CalendarOption[];
  filterServices: CalendarServiceOption[];
  filterStaff: CalendarOption[];
  filterRooms: CalendarOption[];
  recentStaff: CalendarOption[];
};

export type CalendarFilter = {
  startsAt: string;
  endsAt: string;
  clientId?: string;
  staffId?: string;
  serviceId?: string;
  roomId?: string;
};

export type CreateAppointmentCommand = {
  commandId: string;
  clientIds: string[];
  serviceId: string;
  staffId: string;
  roomId: string | null;
  startsAt: string;
};

export type CalendarDraft = Omit<CreateAppointmentCommand, "commandId"> & { commandId?: string };
export type AppointmentResult = CalendarParticipant["status"];
export type SaveAppointmentResultsCommand = {
  commandId: string;
  participants: {
    clientId: string;
    expectedStatus: AppointmentResult;
    status: AppointmentResult;
  }[];
  comment?: string;
};

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw invalidResponse("calendar.text", "text");
  return value;
}

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return text(value);
}

function timestamp(value: unknown): string {
  const parsed = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()))
    throw invalidResponse("calendar.timestamp", "an ISO timestamp");
  return parsed.toISOString();
}

function readOption(value: unknown): CalendarOption {
  if (!isObject(value)) throw invalidResponse("calendar.option", "an option");
  return { id: text(value.id), name: text(value.name) };
}

export function readCalendarOptions(value: unknown): CalendarOptions {
  if (!isObject(value)) throw invalidResponse("calendar.options", "calendar options");
  if (!Array.isArray(value.services))
    throw invalidResponse("calendar.options.services", "an array");
  return {
    clients: array(value.clients).map(readOption),
    services: value.services.map((entry) => {
      const option = readOption(entry);
      if (
        !isObject(entry) ||
        typeof entry.durationMinutes !== "number" ||
        !Number.isSafeInteger(entry.durationMinutes) ||
        entry.durationMinutes < 1
      )
        throw invalidResponse("calendar.options.services", "a service duration");
      return { ...option, durationMinutes: entry.durationMinutes };
    }),
    staff: array(value.staff).map(readOption),
    rooms: array(value.rooms).map(readOption),
    filterClients: array(value.filterClients).map(readOption),
    filterServices: array(value.filterServices).map((entry) => {
      const option = readOption(entry);
      if (
        !isObject(entry) ||
        typeof entry.durationMinutes !== "number" ||
        !Number.isSafeInteger(entry.durationMinutes) ||
        entry.durationMinutes < 1
      )
        throw invalidResponse("calendar.options.filterServices", "a service duration");
      return { ...option, durationMinutes: entry.durationMinutes };
    }),
    filterStaff: array(value.filterStaff).map(readOption),
    filterRooms: array(value.filterRooms).map(readOption),
    recentStaff: array(value.recentStaff).map(readOption),
  };
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw invalidResponse("calendar.options", "an array");
  return value;
}

function readAppointment(value: unknown): CalendarAppointment {
  if (!isObject(value) || !Array.isArray(value.participants))
    throw invalidResponse("calendar.appointment", "an appointment");
  const startsAt = timestamp(value.startsAt);
  const endsAt = timestamp(value.endsAt);
  if (startsAt >= endsAt || value.participants.length < 1 || value.participants.length > 2)
    throw invalidResponse(
      "calendar.appointment",
      "a valid meeting interval and one or two participants",
    );
  if (value.isConsultation !== undefined && typeof value.isConsultation !== "boolean")
    throw invalidResponse("calendar.appointment.isConsultation", "a consultation flag");
  const seriesWeeklyHours = value.seriesWeeklyHours;
  if (
    seriesWeeklyHours != null &&
    (!Array.isArray(seriesWeeklyHours) ||
      seriesWeeklyHours.length !== 7 ||
      !seriesWeeklyHours.every((hour) => Number.isInteger(hour) && hour >= -1 && hour <= 23) ||
      !seriesWeeklyHours.some((hour) => hour >= 0))
  )
    throw invalidResponse("calendar.appointment.seriesWeeklyHours", "a weekly series schedule");
  const seriesWeeklyStartMinutes = value.seriesWeeklyStartMinutes;
  if (
    seriesWeeklyStartMinutes != null &&
    (!Array.isArray(seriesWeeklyStartMinutes) ||
      seriesWeeklyStartMinutes.length !== 7 ||
      !seriesWeeklyStartMinutes.every(
        (minute) => Number.isInteger(minute) && minute >= -1 && minute < 1440,
      ) ||
      !seriesWeeklyStartMinutes.some((minute) => minute >= 0))
  )
    throw invalidResponse(
      "calendar.appointment.seriesWeeklyStartMinutes",
      "a weekly series schedule",
    );
  return {
    id: text(value.id),
    startsAt,
    endsAt,
    staffId: text(value.staffId),
    staffName: text(value.staffName),
    serviceId: text(value.serviceId),
    serviceName: text(value.serviceName),
    ...(value.isConsultation === undefined ? {} : { isConsultation: value.isConsultation }),
    ...(seriesWeeklyHours == null ? {} : { seriesWeeklyHours }),
    ...(seriesWeeklyStartMinutes == null ? {} : { seriesWeeklyStartMinutes }),
    ...(value.seriesEnded === true ? { seriesEnded: true } : {}),
    ...(value.seriesEndsOn instanceof DateOnly || typeof value.seriesEndsOn === "string"
      ? { seriesEndsOn: value.seriesEndsOn.toString() }
      : {}),
    roomId: nullableText(value.roomId),
    roomName: nullableText(value.roomName),
    participants: value.participants.map((participant): CalendarParticipant => {
      if (!isObject(participant)) throw invalidResponse("calendar.participant", "a participant");
      const status = participant.status;
      if (
        status !== "scheduled" &&
        status !== "completed" &&
        status !== "burned" &&
        status !== "cancelled"
      )
        throw invalidResponse("calendar.participant.status", "a participant status");
      return {
        clientId: text(participant.clientId),
        clientName: text(participant.clientName),
        status,
      };
    }),
  };
}

export function readCalendarAppointment(value: unknown): CalendarAppointment {
  return readAppointment(value);
}

export function readCalendarSnapshot(value: unknown): CalendarSnapshot {
  if (
    !isObject(value) ||
    !Array.isArray(value.appointments) ||
    !Array.isArray(value.clientVacations)
  )
    throw invalidResponse("calendar.snapshot", "a calendar snapshot");
  const hasAggregateRange = value.firstHour !== undefined && value.lastHour !== undefined;
  if (
    hasAggregateRange &&
    (typeof value.firstHour !== "number" ||
      !Number.isInteger(value.firstHour) ||
      typeof value.lastHour !== "number" ||
      !Number.isInteger(value.lastHour) ||
      value.firstHour < 0 ||
      value.lastHour > 24 ||
      value.firstHour >= value.lastHour)
  )
    throw invalidResponse("calendar.range", "a valid calendar range");
  if ((value.firstHour === undefined) !== (value.lastHour === undefined))
    throw invalidResponse("calendar.range", "a complete calendar range");
  const clientVacations = value.clientVacations.map((entry): CalendarVacation => {
    if (!isObject(entry)) throw invalidResponse("calendar.vacation", "a client vacation");
    const startsAt = timestamp(entry.startsAt);
    const endsAt = timestamp(entry.endsAt);
    if (startsAt >= endsAt) throw invalidResponse("calendar.vacation", "a valid vacation interval");
    return { id: text(entry.id), startsAt, endsAt };
  });
  let staffAvailability: CalendarStaffAvailability | null = null;
  // Kiota materializes a nullable nested object as an empty object.
  if (
    value.staffAvailability !== null &&
    value.staffAvailability !== undefined &&
    !(isObject(value.staffAvailability) && Object.keys(value.staffAvailability).length === 0)
  ) {
    const availability = value.staffAvailability;
    if (
      !isObject(availability) ||
      typeof availability.hasSchedule !== "boolean" ||
      !Array.isArray(availability.workingHours) ||
      (availability.breaks !== undefined && !Array.isArray(availability.breaks)) ||
      !Array.isArray(availability.vacations)
    )
      throw invalidResponse("calendar.staffAvailability", "staff availability");
    const interval = (entry: unknown) => {
      if (!isObject(entry)) throw invalidResponse("calendar.interval", "a time interval");
      const startsAt = timestamp(entry.startsAt);
      const endsAt = timestamp(entry.endsAt);
      if (startsAt >= endsAt) throw invalidResponse("calendar.interval", "a valid time interval");
      return { startsAt, endsAt };
    };
    staffAvailability = {
      staffId: text(availability.staffId),
      hasSchedule: availability.hasSchedule,
      workingHours: availability.workingHours.map(interval),
      breaks: (availability.breaks ?? []).map(interval),
      vacations: availability.vacations.map((entry) => {
        if (!isObject(entry)) throw invalidResponse("calendar.vacation", "a staff vacation");
        return { ...interval(entry), id: text(entry.id) };
      }),
    };
  }
  return {
    appointments: value.appointments.map(readAppointment),
    clientVacations,
    staffAvailability,
    firstHour: hasAggregateRange ? (value.firstHour as number) : 10,
    lastHour: hasAggregateRange ? (value.lastHour as number) : 21,
    hasAggregateRange,
  };
}

export function readCalendarAppointments(value: unknown): CalendarAppointment[] {
  return readCalendarSnapshot(value).appointments;
}

export function isCalendarDraft(value: unknown): value is CalendarDraft {
  if (!isObject(value) || !Array.isArray(value.clientIds) || value.clientIds.length > 2)
    return false;
  if (
    value.commandId !== undefined &&
    (typeof value.commandId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value.commandId,
      ))
  )
    return false;
  if (!value.clientIds.every((id) => typeof id === "string")) return false;
  if (new Set(value.clientIds).size !== value.clientIds.length) return false;
  return (
    typeof value.serviceId === "string" &&
    typeof value.staffId === "string" &&
    (typeof value.roomId === "string" || value.roomId === null) &&
    typeof value.startsAt === "string"
  );
}

export async function getCalendar(
  api: Api,
  signal: AbortSignal,
  filter: CalendarFilter,
): Promise<CalendarSnapshot> {
  const response = await api.calendar.get({
    ...apiOptions(signal),
    queryParameters: {
      startsAt: new Date(filter.startsAt),
      endsAt: new Date(filter.endsAt),
      clientId: filter.clientId,
      staffId: filter.staffId,
      serviceId: filter.serviceId,
      roomId: filter.roomId,
    },
  });
  const snapshot = readCalendarSnapshot(response);
  if (!snapshot.hasAggregateRange)
    throw invalidResponse("calendar.range", "the shared calendar range");
  return snapshot;
}

export async function getCalendarOptions(
  api: Api,
  signal: AbortSignal,
  clientId?: string,
): Promise<CalendarOptions> {
  return readCalendarOptions(
    await api.calendar.optionsPath.get({
      ...apiOptions(signal),
      queryParameters: clientId ? { clientId } : {},
    }),
  );
}

export async function getCalendarAppointment(
  api: Api,
  signal: AbortSignal,
  id: string,
): Promise<CalendarAppointment> {
  return readCalendarAppointment(await api.calendar.appointments.byId(id).get(apiOptions(signal)));
}

const appointmentIssueMessages: Readonly<Record<string, string>> = {
  "calendar.schedule_unavailable": "У преподавателя нет утверждённого графика на выбранное время.",
  "calendar.availability_conflict": "Выбранное время недоступно.",
  "calendar.availability_conflict:outsideWorkingHours":
    "Время находится вне графика преподавателя.",
  "calendar.availability_conflict:break": "В выбранное время у преподавателя перерыв.",
  "calendar.availability_conflict:staffVacation": "У преподавателя отпуск в выбранное время.",
  "calendar.availability_conflict:clientVacation": "У клиента отпуск в выбранное время.",
  "calendar.availability_conflict:client": "У клиента уже есть занятие в выбранное время.",
  "calendar.availability_conflict:staff": "У преподавателя уже есть занятие в выбранное время.",
  "calendar.availability_conflict:room": "Помещение уже занято в выбранное время.",
  "booking.client_archived": "Архивного клиента нельзя записать на занятие.",
  "booking.service_archived": "Архивную услугу нельзя назначить новому занятию.",
  "booking.staff_unavailable": "Преподаватель недоступен для расписания.",
  "booking.room_archived": "Архивное помещение нельзя назначить новому занятию.",
  "appointment.outside_editable_month":
    "Администратор может создать запись только в текущем календарном дне или будущем.",
  "calendar.idempotency_conflict":
    "Эта команда уже отправлена с другими параметрами. Проверьте исходную запись.",
};

const appointmentResultIssueMessages: Readonly<Record<string, string>> = {
  ...appointmentIssueMessages,
  "appointment.result_in_future":
    "Завершить занятие или отметить пропуск можно после его окончания.",
  "appointment.invalid_state": "Статус участника уже изменён. Обновите календарь.",
  "appointment.outside_editable_month":
    "Исправление доступно администратору в пределах месяца занятия.",
  "catalogue.required:comment": "Укажите причину исправления результата.",
  "model.invalid_value:comment": "Укажите причину исправления результата.",
  "calendar.idempotency_conflict":
    "Не удалось подтвердить результат предыдущей отправки. Обновите календарь.",
  "finance.missing_price": "Для услуги не указана цена. Обратитесь к администратору.",
  "finance.ambiguous_coverage":
    "Не удалось однозначно определить порядок оплат. Обратитесь к администратору.",
};

export async function saveAppointmentResults(
  api: Api,
  signal: AbortSignal,
  appointmentId: string,
  command: SaveAppointmentResultsCommand,
): Promise<void> {
  const saved = await api.calendar.appointments.byId(appointmentId).results.post(
    {
      commandId: command.commandId,
      comment: command.comment,
      participants: command.participants.map((participant) => ({
        clientId: participant.clientId,
        expectedStatus: participant.expectedStatus,
        status: participant.status,
      })),
    },
    apiOptions(signal, undefined, appointmentResultIssueMessages),
  );
  if (!isObject(saved) || typeof saved.id !== "string" || saved.id.length === 0)
    throw invalidResponse("calendar.results.id", "an appointment ID");
}

export async function createAppointment(
  api: Api,
  signal: AbortSignal,
  command: CreateAppointmentCommand,
): Promise<void> {
  await api.calendar.appointments.post(
    {
      commandId: command.commandId,
      clientIds: command.clientIds,
      serviceId: command.serviceId,
      staffId: command.staffId,
      roomId: command.roomId,
      startsAt: new Date(command.startsAt),
    },
    apiOptions(signal, undefined, appointmentIssueMessages),
  );
}

export type SeriesCreationResolution = { number: number; startsAt?: Date; staffId?: string };

export type CreateSeriesCommand = Omit<CreateAppointmentCommand, "startsAt"> & {
  startsOn: string;
  endsOn: string | null;
  weeklyHours?: number[];
  weeklyStartMinutes?: number[];
  skipNumbers: number[];
  resolutions?: SeriesCreationResolution[];
};

export type SeriesConflict = {
  number: number;
  startsAt: Date;
  message: string;
  canMove: boolean;
  canReplaceStaff: boolean;
};

export type SeriesChangeCommand = {
  commandId: string;
  deleteFollowing?: boolean;
  endFrom?: string;
  targetDate?: string;
  extendThrough?: string;
  startHour?: number;
  startMinuteOfDay?: number;
  staffId?: string;
  resolutions?: { meetingId: string; startsAt?: Date; staffId?: string; skip?: boolean }[];
  previewToken?: string;
};

export async function changeCalendarSeries(
  api: Api,
  signal: AbortSignal,
  meetingId: string,
  { endFrom, targetDate, extendThrough, ...command }: SeriesChangeCommand,
) {
  const result = await api.calendar.appointments.byId(meetingId).seriesChange.post(
    {
      ...command,
      ...(endFrom ? { endFrom: DateOnly.parse(endFrom) } : {}),
      ...(targetDate ? { targetDate: DateOnly.parse(targetDate) } : {}),
      ...(extendThrough ? { extendThrough: DateOnly.parse(extendThrough) } : {}),
    },
    apiOptions(signal, undefined, {
      ...appointmentIssueMessages,
      "model.invalid_value:targetDate":
        "В недельном плане этой серии уже есть занятие в выбранный день. Выберите другой день.",
      "model.invalid_value:extendThrough": "Выберите дату позже текущей даты окончания серии.",
      "model.invalid_state:seriesConflict":
        "Доступность изменилась. Вернитесь к выбору даты и обновите предпросмотр.",
    }),
  );
  if (!result?.token || typeof result.applied !== "boolean" || !Array.isArray(result.meetings))
    throw invalidResponse("calendar.seriesChange", "a series preview");
  const meetings = result.meetings.map((row) => {
    if (!row.meetingId || !row.startsAt || !row.staffId || !row.effect)
      throw invalidResponse("calendar.seriesChange.meetings", "a dated series change");
    return {
      meetingId: row.meetingId,
      startsAt: row.startsAt,
      newStartsAt: row.newStartsAt,
      staffId: row.staffId,
      individualMove: row.individualMove,
      effect: row.effect,
      conflict: row.conflict,
      conflictMessage: scheduleConflictMessage(row.scheduleDetail),
      canSkip: row.canSkip,
      canMove: row.canMove === true,
      canReplaceStaff: row.canReplaceStaff === true,
    };
  });
  return { token: result.token, applied: result.applied, meetings };
}

const seriesIssueMessages: Readonly<Record<string, string>> = {
  ...appointmentIssueMessages,
  "model.invalid_value:weeklyHours": "В указанном периоде нет ни одного выбранного дня недели.",
  "model.invalid_state:seriesConflict":
    "Доступность одной из дат изменилась. Нажмите «Создать серию», чтобы проверить даты заново.",
};

export async function createCalendarSeries(
  api: Api,
  signal: AbortSignal,
  command: CreateSeriesCommand,
) {
  const result = await api.calendar.series.post(
    {
      ...command,
      startsOn: DateOnly.parse(command.startsOn),
      endsOn: command.endsOn === null ? null : DateOnly.parse(command.endsOn),
    },
    apiOptions(signal, undefined, seriesIssueMessages),
  );
  if (!result || !Array.isArray(result.conflicts) || typeof result.createdCount !== "number")
    throw invalidResponse("calendar.series", "a creation result");
  const conflicts = result.conflicts.map((conflict): SeriesConflict => {
    if (
      typeof conflict.number !== "number" ||
      !(conflict.startsAt instanceof Date) ||
      typeof conflict.message !== "string"
    )
      throw invalidResponse("calendar.series.conflicts", "a dated conflict");
    return {
      number: conflict.number,
      startsAt: conflict.startsAt,
      message: scheduleConflictMessage(conflict.scheduleDetail) ?? conflict.message,
      canMove: conflict.canMove === true,
      canReplaceStaff: conflict.canReplaceStaff === true,
    };
  });
  if (!result.seriesId && conflicts.length === 0)
    throw invalidResponse("calendar.series.seriesId", "a series ID or conflicts");
  return { seriesId: result.seriesId ?? null, conflicts, createdCount: result.createdCount };
}
