import { apiOptions, type applicationApi, invalidResponse, isObject } from "@/shared/api";
import { type ContactIcon, readContactIcon } from "@/shared/lib/contact-icons";
import { type ContactConversion, readContactConversion } from "@/shared/lib/contact-links";
import type {
  ClientSource,
  ContactFormat,
  ContactKind,
  ExpenseCategory,
  Room,
  ServiceCatalogueEntry,
} from "../model/catalogues";
import { isContactConversionCompatible } from "../model/catalogues";

type Api = ReturnType<typeof applicationApi>;

function text(value: unknown, location?: string): string {
  if (typeof value !== "string" || !value.trim())
    throw invalidResponse(location, "non-empty string");
  return value;
}

function boolean(value: unknown, location?: string): boolean {
  if (typeof value !== "boolean") throw invalidResponse(location, "boolean");
  return value;
}

function format(value: unknown): ContactFormat {
  if (value !== "phone" && value !== "email" && value !== "link") throw invalidResponse();
  return value;
}

export function readSources(value: unknown): ClientSource[] {
  if (!Array.isArray(value)) throw invalidResponse();
  return value.map((item: unknown) => {
    if (!isObject(item)) throw invalidResponse();
    return {
      id: text(item.id),
      name: text(item.name),
      isUsed: boolean(item.isUsed),
      isArchived: item.isArchived === undefined ? false : boolean(item.isArchived),
    };
  });
}

export function readContactKinds(value: unknown): ContactKind[] {
  if (!Array.isArray(value)) throw invalidResponse();
  return value.map((item: unknown) => {
    if (!isObject(item)) throw invalidResponse();
    const contactFormat = format(item.format);
    const contactConversion = readContactConversion(item.conversion, contactFormat);
    if (!isContactConversionCompatible(contactFormat, contactConversion)) throw invalidResponse();
    return {
      id: text(item.id),
      name: text(item.name),
      format: contactFormat,
      conversion: contactConversion,
      icon: readContactIcon(item.icon, contactFormat),
      isArchived: boolean(item.isArchived),
      hasBeenUsed: boolean(item.hasBeenUsed),
    };
  });
}

export function readExpenseCategories(value: unknown): ExpenseCategory[] {
  if (!Array.isArray(value)) throw invalidResponse();
  return value.map((item: unknown) => {
    if (!isObject(item)) throw invalidResponse();
    return {
      id: text(item.id),
      name: text(item.name),
      isUsed: boolean(item.isUsed),
      isArchived: item.isArchived === undefined ? false : boolean(item.isArchived),
    };
  });
}

export function readRooms(value: unknown): Room[] {
  if (!Array.isArray(value)) throw invalidResponse("rooms", "array");
  return value.map((item: unknown) => {
    if (!isObject(item)) throw invalidResponse("rooms[]", "object");
    const comment = item.comment;
    if (comment !== null && comment !== undefined && typeof comment !== "string")
      throw invalidResponse("rooms[].comment", "string or null");
    return {
      id: text(item.id, "rooms[].id"),
      name: text(item.name, "rooms[].name"),
      comment: typeof comment === "string" && comment.trim() ? comment : null,
      isUsed: boolean(item.isUsed, "rooms[].isUsed"),
      isArchived: boolean(item.isArchived, "rooms[].isArchived"),
    };
  });
}

export function readServices(value: unknown): ServiceCatalogueEntry[] {
  if (!Array.isArray(value)) throw invalidResponse("services", "array");
  return value.map((item: unknown) => {
    if (!isObject(item)) throw invalidResponse("services[]", "object");
    if (!Array.isArray(item.prices)) throw invalidResponse("services[].prices", "array");
    const durationMinutes = item.durationMinutes;
    if (
      typeof durationMinutes !== "number" ||
      !Number.isInteger(durationMinutes) ||
      durationMinutes < 5 ||
      durationMinutes > 2_147_483_647 ||
      durationMinutes % 5 !== 0
    )
      throw invalidResponse("services[].durationMinutes", "positive int32 in 5-minute steps");
    if (!Number.isSafeInteger(item.revision) || Number(item.revision) <= 0)
      throw invalidResponse("services[].revision", "positive safe integer");
    const prices = item.prices.map((candidate: unknown) => {
      if (!isObject(candidate)) throw invalidResponse("services[].prices[]", "object");
      const effectiveFromValue = candidate.effectiveFrom;
      let effectiveFrom: string;
      if (effectiveFromValue instanceof Date) {
        if (!Number.isFinite(effectiveFromValue.getTime()))
          throw invalidResponse("services[].prices[].effectiveFrom", "valid Date");
        effectiveFrom = effectiveFromValue.toISOString();
      } else {
        effectiveFrom = text(effectiveFromValue, "services[].prices[].effectiveFrom");
      }
      const amount = candidate.amount;
      if (!Number.isFinite(Date.parse(effectiveFrom)))
        throw invalidResponse("services[].prices[].effectiveFrom", "valid date string");
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0)
        throw invalidResponse("services[].prices[].amount", "finite non-negative number");
      return { effectiveFrom, amount };
    });
    const isConsultation = boolean(item.isConsultation, "services[].isConsultation");
    const isArchived = boolean(item.isArchived, "services[].isArchived");
    // Kiota reads a JSON null string as undefined; local snapshots use null.
    const publicName = item.publicName ?? null;
    if (publicName !== null && typeof publicName !== "string")
      throw invalidResponse("services[].publicName", "string or null");
    return {
      id: text(item.id, "services[].id"),
      name: text(item.name, "services[].name"),
      publicName,
      durationMinutes,
      isConsultation,
      isArchived,
      canArchive:
        item.canArchive === undefined
          ? !isArchived
          : boolean(item.canArchive, "services[].canArchive"),
      ...(item.archiveBlockedReason === undefined || item.archiveBlockedReason === null
        ? {}
        : {
            archiveBlockedReason: text(
              item.archiveBlockedReason,
              "services[].archiveBlockedReason",
            ),
          }),
      revision: Number(item.revision),
      prices,
    };
  });
}

export async function getClientSources(api: Api, signal: AbortSignal) {
  return readSources(await api.catalogues.clientSources.get(apiOptions(signal)));
}

export async function getExpenseCategories(api: Api, signal: AbortSignal) {
  return readExpenseCategories(await api.catalogues.expenseCategories.get(apiOptions(signal)));
}

export async function getRooms(api: Api, signal: AbortSignal) {
  return readRooms(await api.catalogues.rooms.get(apiOptions(signal)));
}

export async function createRoom(
  api: Api,
  signal: AbortSignal,
  room: { id: string; commandId: string; name: string; comment: string | null },
) {
  await api.catalogues.rooms.post(room, apiOptions(signal));
}

export async function updateRoom(
  api: Api,
  signal: AbortSignal,
  id: string,
  room: {
    commandId: string;
    expectedName: string;
    expectedComment: string | null;
    expectedIsArchived: boolean;
    name: string;
    comment: string | null;
  },
) {
  await api.catalogues.rooms.byId(id).put(room, apiOptions(signal));
}

export async function deleteRoom(
  api: Api,
  signal: AbortSignal,
  id: string,
  expected: {
    commandId: string;
    expectedName: string;
    expectedComment: string | null;
    expectedIsArchived: boolean;
  },
) {
  await api.catalogues.rooms.byId(id).delete(expected, apiOptions(signal));
}

export async function archiveRoom(
  api: Api,
  signal: AbortSignal,
  id: string,
  expected: {
    commandId: string;
    expectedName: string;
    expectedComment: string | null;
    expectedIsArchived: boolean;
  },
) {
  await api.catalogues.rooms.byId(id).archive.post(expected, apiOptions(signal));
}

export async function restoreRoom(
  api: Api,
  signal: AbortSignal,
  id: string,
  room: {
    commandId: string;
    expectedName: string;
    expectedComment: string | null;
    expectedIsArchived: boolean;
    name: string;
    comment: string | null;
  },
) {
  await api.catalogues.rooms.byId(id).restore.post(room, apiOptions(signal));
}

export async function getServices(api: Api, signal: AbortSignal) {
  return readServices(await api.catalogues.services.get(apiOptions(signal)));
}

export async function createService(
  api: Api,
  signal: AbortSignal,
  service: {
    id: string;
    commandId: string;
    name: string;
    publicName: string | null;
    durationMinutes: number;
    isConsultation: boolean;
    initialPrice: number;
  },
) {
  await api.catalogues.services.post(service, apiOptions(signal));
}

export async function updateService(
  api: Api,
  signal: AbortSignal,
  service: {
    id: string;
    commandId: string;
    expectedRevision: number;
    name: string;
    publicName: string | null;
    durationMinutes: number;
    isConsultation?: boolean;
  },
) {
  await api.catalogues.services.byId(service.id).put(
    {
      commandId: service.commandId,
      expectedRevision: service.expectedRevision,
      name: service.name,
      publicName: service.publicName,
      durationMinutes: service.durationMinutes,
      ...(service.isConsultation !== undefined ? { isConsultation: service.isConsultation } : {}),
    },
    apiOptions(signal),
  );
}

export async function scheduleServicePrice(
  api: Api,
  signal: AbortSignal,
  id: string,
  price: {
    commandId: string;
    expectedRevision: number;
    amount: number;
    effectiveFrom: string | null;
  },
) {
  await api.catalogues.services.byId(id).prices.post(
    {
      commandId: price.commandId,
      expectedRevision: price.expectedRevision,
      amount: price.amount,
      effectiveFrom:
        price.effectiveFrom === null ? null : new Date(requireIsoDate(price.effectiveFrom)),
    },
    apiOptions(signal),
  );
}

export async function restoreService(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedRevision: number,
) {
  await api.catalogues.services
    .byId(id)
    .restore.post({ commandId, expectedRevision }, apiOptions(signal));
}

export async function archiveService(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedRevision: number,
) {
  await api.catalogues.services
    .byId(id)
    .archive.post({ commandId, expectedRevision }, apiOptions(signal));
}

function requireIsoDate(value: string): string {
  if (!Number.isFinite(Date.parse(value))) throw new Error("Некорректная дата новой цены.");
  return value;
}

export async function createExpenseCategory(
  api: Api,
  signal: AbortSignal,
  category: { id: string; name: string; commandId: string },
) {
  await api.catalogues.expenseCategories.post(category, apiOptions(signal));
}

export async function updateExpenseCategory(
  api: Api,
  signal: AbortSignal,
  category: { id: string; name: string; expectedName: string; commandId: string },
) {
  await api.catalogues.expenseCategories
    .byId(category.id)
    .put(
      { commandId: category.commandId, expectedName: category.expectedName, name: category.name },
      apiOptions(signal),
    );
}

export async function deleteExpenseCategory(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedName: string,
) {
  await api.catalogues.expenseCategories
    .byId(id)
    .delete({ commandId, expectedName }, apiOptions(signal));
}

export async function archiveExpenseCategory(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedName: string,
  expectedIsArchived: boolean,
) {
  await api.catalogues.expenseCategories
    .byId(id)
    .archive.post({ commandId, expectedName, expectedIsArchived }, apiOptions(signal));
}

export async function restoreExpenseCategory(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedName: string,
  expectedIsArchived: boolean,
) {
  await api.catalogues.expenseCategories
    .byId(id)
    .restore.post({ commandId, expectedName, expectedIsArchived }, apiOptions(signal));
}

export async function createClientSource(
  api: Api,
  signal: AbortSignal,
  source: { id: string; name: string; commandId: string },
) {
  await api.catalogues.clientSources.post(source, apiOptions(signal));
}

export async function updateClientSource(
  api: Api,
  signal: AbortSignal,
  source: { id: string; name: string; expectedName: string; commandId: string },
) {
  await api.catalogues.clientSources
    .byId(source.id)
    .put(
      { commandId: source.commandId, expectedName: source.expectedName, name: source.name },
      apiOptions(signal),
    );
}

export async function deleteClientSource(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedName: string,
) {
  await api.catalogues.clientSources
    .byId(id)
    .delete({ commandId, expectedName }, apiOptions(signal));
}

export async function archiveClientSource(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedName: string,
  expectedIsArchived: boolean,
) {
  await api.catalogues.clientSources
    .byId(id)
    .archive.post({ commandId, expectedName, expectedIsArchived }, apiOptions(signal));
}

export async function restoreClientSource(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedName: string,
  expectedIsArchived: boolean,
) {
  await api.catalogues.clientSources
    .byId(id)
    .restore.post({ commandId, expectedName, expectedIsArchived }, apiOptions(signal));
}

export async function getContactKinds(api: Api, signal: AbortSignal) {
  return readContactKinds(await api.catalogues.contactKinds.get(apiOptions(signal)));
}

export async function createContactKind(
  api: Api,
  signal: AbortSignal,
  kind: {
    id: string;
    name: string;
    format: ContactFormat;
    conversion: ContactConversion;
    icon: ContactIcon;
    commandId: string;
  },
) {
  await api.catalogues.contactKinds.post(kind, apiOptions(signal));
}

export async function updateContactKind(
  api: Api,
  signal: AbortSignal,
  kind: {
    id: string;
    name: string;
    format: ContactFormat;
    conversion: ContactConversion;
    icon: ContactIcon;
    commandId: string;
    expectedState: {
      name: string;
      format: ContactFormat;
      conversion: ContactConversion;
      icon: ContactIcon;
      isArchived: boolean;
    };
  },
) {
  await api.catalogues.contactKinds.byId(kind.id).put(
    {
      commandId: kind.commandId,
      expectedState: kind.expectedState,
      name: kind.name,
      format: kind.format,
      conversion: kind.conversion,
      icon: kind.icon,
    },
    apiOptions(signal),
  );
}

export async function setContactKindArchived(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  archived: boolean,
  expectedIsArchived: boolean,
) {
  const kind = api.catalogues.contactKinds.byId(id);
  if (archived) await kind.archive.post({ commandId, expectedIsArchived }, apiOptions(signal));
  else await kind.restore.post({ commandId, expectedIsArchived }, apiOptions(signal));
}

export async function deleteContactKind(
  api: Api,
  signal: AbortSignal,
  id: string,
  commandId: string,
  expectedState: {
    name: string;
    format: ContactFormat;
    conversion: ContactConversion;
    icon: ContactIcon;
    isArchived: boolean;
  },
) {
  await api.catalogues.contactKinds
    .byId(id)
    .delete({ commandId, expectedState }, apiOptions(signal));
}
