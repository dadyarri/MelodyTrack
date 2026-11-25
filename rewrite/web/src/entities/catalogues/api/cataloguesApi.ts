import { apiOptions, type applicationApi, invalidResponse, isObject } from "@/shared/api";
import { type ContactIcon, readContactIcon } from "@/shared/lib/contact-icons";
import { type ContactConversion, readContactConversion } from "@/shared/lib/contact-links";
import type {
  ClientSource,
  ContactFormat,
  ContactKind,
  ExpenseCategory,
} from "../model/catalogues";
import { isContactConversionCompatible } from "../model/catalogues";

type Api = ReturnType<typeof applicationApi>;

function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw invalidResponse();
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw invalidResponse();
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
    return { id: text(item.id), name: text(item.name), isUsed: boolean(item.isUsed) };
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
    return { id: text(item.id), name: text(item.name), isUsed: boolean(item.isUsed) };
  });
}

export async function getClientSources(api: Api, signal: AbortSignal) {
  return readSources(await api.catalogues.clientSources.get(apiOptions(signal)));
}

export async function getExpenseCategories(api: Api, signal: AbortSignal) {
  return readExpenseCategories(await api.catalogues.expenseCategories.get(apiOptions(signal)));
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
