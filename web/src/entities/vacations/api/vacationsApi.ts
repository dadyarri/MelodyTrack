import { isUntypedNode } from "@microsoft/kiota-abstractions";
import type { applicationApi } from "@/shared/api";
import { apiOptions, invalidResponse, isObject } from "@/shared/api";

type Api = ReturnType<typeof applicationApi>;

export type Vacation = {
  id: string;
  subjectType: "client" | "staff";
  subjectId: string;
  startsAt: string;
  endsAt: string;
  comment: string | null;
  revision: number;
  isDeleted: boolean;
  name?: string;
};

export type VacationRequest = {
  id: string;
  authorId: string;
  state: "pending" | "approved" | "rejected" | "withdrawn";
  startsAt: string;
  endsAt: string;
  targetVacationId: string | null;
  isDeletion: boolean;
  comment: string;
  decisionComment: string | null;
  resultVacationId: string | null;
  revision: number;
  name?: string;
};

export type VacationPageQuery = {
  q: string;
  sort: readonly { key: string; direction: "asc" | "desc" }[];
  page: number;
  pageSize: number;
  subjectType: "staff" | "client";
  state: "all" | "completed" | "ongoing" | "upcoming";
};
export type VacationRequestPageQuery = Omit<VacationPageQuery, "subjectType" | "state"> & {
  state: "pending" | "approved" | "rejected" | "withdrawn" | "all";
};
export type VacationPage<T> = {
  items: T[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
};

export type VacationHistoryPeriod = { startsAt: string; endsAt: string };

export type VacationHistory = {
  sequence: number;
  commandId: string;
  actorId: string;
  actorName: string | null;
  action: string;
  at: string;
  beforePeriod: VacationHistoryPeriod | null;
  afterPeriod: VacationHistoryPeriod | null;
  comment: string | null;
  decisionComment: string | null;
};

export type CreateVacationCommand = {
  readonly commandId: string;
  readonly id: string;
  subject: { type: "client"; id: string } | { type: "staff"; id: string };
  startsAt: string;
  endsAt: string;
  comment: string;
};

export type ChangeVacationCommand = {
  readonly commandId: string;
  readonly expectedRevision: number;
  startsAt: string;
  endsAt: string;
};

export type DeleteVacationCommand = {
  readonly commandId: string;
  readonly expectedRevision: number;
};

export type VacationRequestCommand = {
  readonly commandId: string;
  readonly id: string;
  targetVacationId: string | null;
  isDeletion: boolean;
  startsAt: string | null;
  endsAt: string | null;
  comment: string;
};

export type EditVacationRequestCommand = {
  readonly commandId: string;
  readonly expectedRevision: number;
  startsAt: string | null;
  endsAt: string | null;
  comment: string | null;
};

export type VacationDecisionCommand = {
  readonly commandId: string;
  readonly expectedRevision: number;
  vacationId?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  comment?: string | null;
};

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw invalidResponse();
  return value;
}

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalidResponse();
  return value;
}

function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw invalidResponse();
  return value;
}

function timestamp(value: unknown): string {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw invalidResponse();
    return value.toISOString();
  }
  if (typeof value !== "string") throw invalidResponse();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) throw invalidResponse();
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , offset] = match;
  if (!offset) throw invalidResponse();
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    month < 1 ||
    month > 12 ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    throw invalidResponse();
  if (offset !== "Z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59))
    throw invalidResponse();
  const parsed = new Date(value);
  if (!parsed || !Number.isFinite(parsed.getTime())) throw invalidResponse();
  return parsed.toISOString();
}

function interval(
  startsAtValue: unknown,
  endsAtValue: unknown,
): { startsAt: string; endsAt: string } {
  const startsAt = timestamp(startsAtValue);
  const endsAt = timestamp(endsAtValue);
  if (startsAt >= endsAt) throw invalidResponse();
  return { startsAt, endsAt };
}

function commandDate(value: string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  return new Date(timestamp(value));
}

function period(value: unknown): VacationHistoryPeriod | null {
  if (value === null || value === undefined) return null;
  if (!isObject(value)) throw invalidResponse();
  // Kiota can materialize a nullable nested object as an empty object.
  if (Object.keys(value).length === 0) return null;
  return interval(value.startsAt, value.endsAt);
}

function actorId(value: unknown): string {
  const raw = isUntypedNode(value) ? value.getValue() : value;
  if (typeof raw === "string" && raw.length > 0) return raw;
  // StaffId is a value object in the API history projection.
  if (isObject(raw)) return text(isUntypedNode(raw.value) ? raw.value.getValue() : raw.value);
  throw invalidResponse();
}

export function readVacation(value: unknown): Vacation {
  if (!isObject(value)) throw invalidResponse();
  const subjectType = value.subjectType;
  if (subjectType !== "client" && subjectType !== "staff") throw invalidResponse();
  if (typeof value.isDeleted !== "boolean") throw invalidResponse();
  const { startsAt, endsAt } = interval(value.startsAt, value.endsAt);
  return {
    id: text(value.id),
    subjectType,
    subjectId: text(value.subjectId),
    startsAt,
    endsAt,
    comment: nullableText(value.comment),
    revision: revision(value.revision),
    isDeleted: value.isDeleted,
    ...(value.name == null ? {} : { name: text(value.name) }),
  };
}

export function readVacationRequest(value: unknown): VacationRequest {
  if (!isObject(value)) throw invalidResponse();
  const state = value.state;
  if (state !== "pending" && state !== "approved" && state !== "rejected" && state !== "withdrawn")
    throw invalidResponse();
  if (typeof value.isDeletion !== "boolean") throw invalidResponse();
  const { startsAt, endsAt } = interval(value.startsAt, value.endsAt);
  return {
    id: text(value.id),
    authorId: text(value.authorId),
    state,
    startsAt,
    endsAt,
    targetVacationId: nullableText(value.targetVacationId),
    isDeletion: value.isDeletion,
    comment: text(value.comment),
    decisionComment: nullableText(value.decisionComment),
    resultVacationId: nullableText(value.resultVacationId),
    revision: revision(value.revision),
    ...(value.name == null ? {} : { name: text(value.name) }),
  };
}

export function readVacationHistory(value: unknown): VacationHistory {
  if (!isObject(value)) throw invalidResponse();
  const sequence = revision(value.sequence);
  return {
    sequence,
    commandId: text(value.commandId),
    actorId: actorId(value.actorId),
    actorName: nullableText(value.actorName),
    action: text(value.action),
    at: timestamp(value.at),
    beforePeriod: period(value.beforePeriod),
    afterPeriod: period(value.afterPeriod),
    comment: nullableText(value.comment),
    decisionComment: nullableText(value.decisionComment),
  };
}

function readArray<T>(value: unknown, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw invalidResponse();
  return value.map(read);
}

function readPage<T>(value: unknown, read: (item: unknown) => T): VacationPage<T> {
  if (!isObject(value) || !Array.isArray(value.items)) throw invalidResponse();
  const page = revision(value.page);
  const pageSize = revision(value.pageSize);
  const totalCount = value.totalCount;
  const totalPages = value.totalPages;
  if (
    !Number.isSafeInteger(totalCount) ||
    (totalCount as number) < 0 ||
    !Number.isSafeInteger(totalPages) ||
    (totalPages as number) < 0
  )
    throw invalidResponse();
  const items = value.items.map((item) => {
    if (!isObject(item) || typeof item.name !== "string" || item.name.length === 0)
      throw invalidResponse();
    return read(item);
  });
  return {
    items,
    page,
    pageSize,
    totalCount: totalCount as number,
    totalPages: totalPages as number,
  };
}

function query(sort: VacationPageQuery["sort"]) {
  return sort.map(({ key, direction }) => `${key}:${direction}`).join(",");
}

export async function getVacationPage(api: Api, signal: AbortSignal, value: VacationPageQuery) {
  return readPage(
    await api.vacations.page.get({
      ...apiOptions(signal),
      queryParameters: {
        q: value.q,
        sort: query(value.sort),
        page: value.page,
        pageSize: value.pageSize,
        subjectType: value.subjectType,
        state: value.state,
      },
    }),
    readVacation,
  );
}

export async function getVacationRequestPage(
  api: Api,
  signal: AbortSignal,
  value: VacationRequestPageQuery,
) {
  return readPage(
    await api.vacationRequests.page.get({
      ...apiOptions(signal),
      queryParameters: {
        q: value.q,
        sort: query(value.sort),
        page: value.page,
        pageSize: value.pageSize,
        state: value.state,
      },
    }),
    readVacationRequest,
  );
}

export async function getVacations(
  api: Api,
  signal: AbortSignal,
  clientId?: string,
): Promise<Vacation[]> {
  const response = await api.vacations.get({
    ...apiOptions(signal),
    ...(clientId ? { queryParameters: { clientId } } : {}),
  });
  return readArray(response, readVacation);
}

export async function getVacationRequests(
  api: Api,
  signal: AbortSignal,
): Promise<VacationRequest[]> {
  return readArray(await api.vacationRequests.get(apiOptions(signal)), readVacationRequest);
}

export async function getVacationHistory(
  api: Api,
  signal: AbortSignal,
  vacationId: string,
): Promise<VacationHistory[]> {
  return readArray(
    await api.vacations.byId(vacationId).history.get(apiOptions(signal)),
    readVacationHistory,
  );
}

export async function getVacationRequestHistory(
  api: Api,
  signal: AbortSignal,
  requestId: string,
): Promise<VacationHistory[]> {
  return readArray(
    await api.vacationRequests.byId(requestId).history.get(apiOptions(signal)),
    readVacationHistory,
  );
}

export async function createVacation(
  api: Api,
  signal: AbortSignal,
  command: CreateVacationCommand,
) {
  await api.vacations.post(
    {
      commandId: command.commandId,
      id: command.id,
      ...(command.subject.type === "client"
        ? { clientId: command.subject.id, staffId: null }
        : { clientId: null, staffId: command.subject.id }),
      startsAt: commandDate(command.startsAt),
      endsAt: commandDate(command.endsAt),
      comment: command.comment,
    },
    apiOptions(signal),
  );
}

export async function changeVacation(
  api: Api,
  signal: AbortSignal,
  vacationId: string,
  command: ChangeVacationCommand,
) {
  await api.vacations.byId(vacationId).put(
    {
      commandId: command.commandId,
      expectedRevision: command.expectedRevision,
      startsAt: commandDate(command.startsAt),
      endsAt: commandDate(command.endsAt),
    },
    apiOptions(signal),
  );
}

export async function deleteVacation(
  api: Api,
  signal: AbortSignal,
  vacationId: string,
  command: DeleteVacationCommand,
) {
  await api.vacations
    .byId(vacationId)
    .delete(
      { commandId: command.commandId, expectedRevision: command.expectedRevision },
      apiOptions(signal),
    );
}

export async function submitVacationRequest(
  api: Api,
  signal: AbortSignal,
  command: VacationRequestCommand,
) {
  await api.vacationRequests.post(
    {
      commandId: command.commandId,
      id: command.id,
      targetVacationId: command.targetVacationId,
      isDeletion: command.isDeletion,
      startsAt: commandDate(command.startsAt),
      endsAt: commandDate(command.endsAt),
      comment: command.comment,
    },
    apiOptions(signal),
  );
}

export async function editVacationRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: EditVacationRequestCommand,
) {
  await api.vacationRequests.byId(requestId).put(
    {
      commandId: command.commandId,
      expectedRevision: command.expectedRevision,
      startsAt: commandDate(command.startsAt),
      endsAt: commandDate(command.endsAt),
      comment: command.comment,
    },
    apiOptions(signal),
  );
}

export async function withdrawVacationRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: DeleteVacationCommand,
) {
  await api.vacationRequests
    .byId(requestId)
    .withdraw.post(
      { commandId: command.commandId, expectedRevision: command.expectedRevision },
      apiOptions(signal),
    );
}

export async function rejectVacationRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: VacationDecisionCommand,
) {
  await api.vacationRequests
    .byId(requestId)
    .reject.post(decisionPayload(command), apiOptions(signal));
}

export async function approveVacationRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: VacationDecisionCommand & { vacationId: string },
) {
  await api.vacationRequests
    .byId(requestId)
    .approve.post(decisionPayload(command), apiOptions(signal));
}

export async function approveVacationChangeRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: VacationDecisionCommand,
) {
  await api.vacationRequests
    .byId(requestId)
    .approveChange.post(decisionPayload(command), apiOptions(signal));
}

export async function approveVacationDeletionRequest(
  api: Api,
  signal: AbortSignal,
  requestId: string,
  command: VacationDecisionCommand,
) {
  await api.vacationRequests
    .byId(requestId)
    .approveDeletion.post(decisionPayload(command), apiOptions(signal));
}

function decisionPayload(command: VacationDecisionCommand) {
  return {
    commandId: command.commandId,
    expectedRevision: command.expectedRevision,
    ...(command.vacationId !== undefined ? { vacationId: command.vacationId } : {}),
    ...(command.startsAt !== undefined ? { startsAt: commandDate(command.startsAt) } : {}),
    ...(command.endsAt !== undefined ? { endsAt: commandDate(command.endsAt) } : {}),
    ...(command.comment !== undefined ? { comment: command.comment } : {}),
  };
}
