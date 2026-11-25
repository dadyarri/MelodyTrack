import { readContactIcon } from "@/shared/lib/contact-icons";
import { readContactConversion } from "@/shared/lib/contact-links";
import {
  type ClientSource,
  type ContactFormat,
  type ContactKind,
  type ExpenseCategory,
  isContactConversionCompatible,
} from "./catalogues";

export type CatalogueType = "client-sources" | "contact-kinds" | "expense-categories";
export type CatalogueEntry = ClientSource | ContactKind | ExpenseCategory;
export type CatalogueOperation = "create" | "update" | "delete" | "archive" | "restore";
export type CatalogueCommandInput = {
  type: CatalogueType;
  operation: CatalogueOperation;
  entry: CatalogueEntry;
  base: CatalogueEntry | null;
  commandId?: string;
};
export type CatalogueCommand = CatalogueCommandInput & {
  schemaVersion: 1;
  commandId: string;
  ownerStaffId: string;
  aggregateId: string;
  createdAt: number;
  status: "pending" | "conflict" | "rejected";
  error?: string | undefined;
};
export type CatalogueQueue = {
  schemaVersion: 1;
  ownerStaffId: string;
  commands: CatalogueCommand[];
  acceptedCommandIds: string[];
  acceptedPayloads: Record<string, string>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ownKeys = (value: object, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

export const contactKindIcon = (entry: Pick<ContactKind, "icon" | "format">) =>
  readContactIcon(entry.icon, entry.format);
export const contactKindConversion = (entry: Pick<ContactKind, "conversion" | "format">) =>
  readContactConversion(entry.conversion, entry.format);

export function isCatalogueEntry(value: unknown, type: CatalogueType): value is CatalogueEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (type === "client-sources" || type === "expense-categories")
    return (
      ownKeys(entry, ["id", "name", "isUsed"]) &&
      UUID.test(String(entry.id)) &&
      typeof entry.name === "string" &&
      entry.name.trim().length > 0 &&
      typeof entry.isUsed === "boolean"
    );
  let iconValid = false;
  let conversionValid = false;
  if (entry.format === "phone" || entry.format === "email" || entry.format === "link") {
    try {
      readContactIcon(entry.icon, entry.format);
      iconValid = true;
    } catch {
      iconValid = false;
    }
    try {
      conversionValid = isContactConversionCompatible(
        entry.format,
        readContactConversion(entry.conversion, entry.format),
      );
    } catch {
      conversionValid = false;
    }
  }
  return (
    ownKeys(entry, ["id", "name", "format", "conversion", "icon", "isArchived", "hasBeenUsed"]) &&
    UUID.test(String(entry.id)) &&
    typeof entry.name === "string" &&
    entry.name.trim().length > 0 &&
    iconValid &&
    conversionValid &&
    typeof entry.isArchived === "boolean" &&
    typeof entry.hasBeenUsed === "boolean"
  );
}

export function isCatalogueQueue(value: unknown, ownerStaffId: string): value is CatalogueQueue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const queue = value as Record<string, unknown>;
  if (
    !ownKeys(queue, [
      "schemaVersion",
      "ownerStaffId",
      "commands",
      "acceptedCommandIds",
      "acceptedPayloads",
    ]) ||
    queue.schemaVersion !== 1 ||
    queue.ownerStaffId !== ownerStaffId ||
    !Array.isArray(queue.commands) ||
    !Array.isArray(queue.acceptedCommandIds) ||
    !queue.acceptedPayloads ||
    typeof queue.acceptedPayloads !== "object" ||
    Array.isArray(queue.acceptedPayloads)
  )
    return false;
  const accepted = new Set<string>();
  for (const id of queue.acceptedCommandIds) {
    if (
      typeof id !== "string" ||
      !UUID_V7.test(id) ||
      accepted.has(id) ||
      typeof (queue.acceptedPayloads as Record<string, unknown>)[id] !== "string"
    )
      return false;
    accepted.add(id);
  }
  if (Object.keys(queue.acceptedPayloads).length !== accepted.size) return false;
  const ids = new Set<string>();
  for (const candidate of queue.commands) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
    const command = candidate as Record<string, unknown>;
    const allowed = [
      "schemaVersion",
      "commandId",
      "ownerStaffId",
      "type",
      "operation",
      "entry",
      "base",
      "aggregateId",
      "createdAt",
      "status",
      "error",
    ];
    if (
      !ownKeys(command, allowed) ||
      command.schemaVersion !== 1 ||
      command.ownerStaffId !== ownerStaffId ||
      typeof command.commandId !== "string" ||
      !UUID_V7.test(command.commandId) ||
      ids.has(command.commandId) ||
      !accepted.has(command.commandId) ||
      (command.type !== "client-sources" &&
        command.type !== "contact-kinds" &&
        command.type !== "expense-categories") ||
      !["create", "update", "delete", "archive", "restore"].includes(String(command.operation)) ||
      !isCatalogueEntry(command.entry, command.type) ||
      !(command.base === null || isCatalogueEntry(command.base, command.type)) ||
      (command.base === null) !== (command.operation === "create") ||
      typeof command.aggregateId !== "string" ||
      command.aggregateId !== command.entry.id ||
      !Number.isSafeInteger(command.createdAt) ||
      (command.createdAt as number) <= 0 ||
      !["pending", "conflict", "rejected"].includes(String(command.status)) ||
      (command.error !== undefined && typeof command.error !== "string") ||
      !matchesCatalogueCommandPayload(
        (queue.acceptedPayloads as Record<string, string>)[command.commandId],
        command as unknown as CatalogueCommandInput,
      )
    )
      return false;
    if (command.base && command.base.id !== command.entry.id) return false;
    if (
      command.type !== "contact-kinds" &&
      (command.operation === "archive" || command.operation === "restore")
    )
      return false;
    if (
      command.type === "contact-kinds" &&
      command.operation === "archive" &&
      !(command.entry as ContactKind).isArchived
    )
      return false;
    if (
      command.type === "contact-kinds" &&
      command.operation === "restore" &&
      (command.entry as ContactKind).isArchived
    )
      return false;
    ids.add(command.commandId);
  }
  return true;
}

function samePayload(left: CatalogueCommand, right: CatalogueCommandInput): boolean {
  return catalogueCommandPayload(left) === catalogueCommandPayload(right);
}

export function sameCatalogueDraft(left: unknown, right: unknown, type: CatalogueType): boolean {
  const canonical = (value: unknown) => {
    if (type !== "contact-kinds" || !value || typeof value !== "object" || Array.isArray(value))
      return value;
    const draft = value as Record<string, unknown>;
    const normalized = canonicalContactKindValue(draft) as Record<string, unknown>;
    return normalized.base && typeof normalized.base === "object" && !Array.isArray(normalized.base)
      ? { ...normalized, base: canonicalContactKindValue(normalized.base) }
      : normalized;
  };
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

/** Applies queued intentions over the last authorized server snapshot. */
export function projectCatalogueEntries<T extends CatalogueEntry>(
  type: CatalogueType,
  serverEntries: T[],
  commands: CatalogueCommand[],
): T[] {
  const result = new Map(serverEntries.map((entry) => [entry.id, entry]));
  for (const command of commands) {
    if (command.type !== type) continue;
    if (command.operation === "delete") {
      if (command.status === "pending") result.delete(command.aggregateId);
      else if (command.base) result.set(command.aggregateId, command.base as T);
    } else {
      result.set(command.aggregateId, command.entry as T);
    }
  }
  return [...result.values()];
}

export function catalogueCommandPayload(input: CatalogueCommandInput): string {
  const entry = payloadEntry(input.type, input.entry);
  const base = input.base === null ? null : payloadEntry(input.type, input.base);
  return JSON.stringify([input.type, input.operation, entry, base]);
}

export function matchesCatalogueCommandPayload(
  receipt: string | undefined,
  input: CatalogueCommandInput,
): boolean {
  const payload = catalogueCommandPayload(input);
  if (receipt === payload) return true;
  if (input.type !== "contact-kinds" || receipt === undefined) return false;
  try {
    const stored: unknown = JSON.parse(receipt);
    if (!Array.isArray(stored) || stored.length !== 4) return false;
    const [type, operation, entry, base] = stored;
    if (
      type !== input.type ||
      operation !== input.operation ||
      !isCatalogueEntry(entry, type) ||
      !(base === null || isCatalogueEntry(base, type))
    )
      return false;
    return catalogueCommandPayload({ type, operation, entry, base }) === payload;
  } catch {
    return false;
  }
}

function payloadEntry(type: CatalogueType, value: CatalogueEntry): CatalogueEntry {
  return type === "contact-kinds" ? (canonicalContactKindValue(value) as ContactKind) : value;
}

function canonicalContactKindValue(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const entry = value as Record<string, unknown>;
  if (entry.format !== "phone" && entry.format !== "email" && entry.format !== "link") return value;
  const defaultIcon = readContactIcon(undefined, entry.format);
  const defaultConversion = readContactConversion(undefined, entry.format);
  const keepIcon = entry.icon !== undefined && entry.icon !== defaultIcon;
  const keepConversion = entry.conversion !== undefined && entry.conversion !== defaultConversion;
  if (keepIcon && keepConversion) return value;
  const canonicalEntry = { ...entry };
  if (!keepIcon) delete canonicalEntry.icon;
  if (!keepConversion) delete canonicalEntry.conversion;
  return canonicalEntry;
}

export function validateCatalogueCommandInput(input: CatalogueCommandInput): void {
  if (
    !input ||
    (input.type !== "client-sources" &&
      input.type !== "contact-kinds" &&
      input.type !== "expense-categories") ||
    !["create", "update", "delete", "archive", "restore"].includes(input.operation) ||
    !isCatalogueEntry(input.entry, input.type) ||
    !(input.base === null || isCatalogueEntry(input.base, input.type)) ||
    (input.base === null) !== (input.operation === "create") ||
    (input.base !== null && input.base.id !== input.entry.id) ||
    (input.type !== "contact-kinds" &&
      (input.operation === "archive" || input.operation === "restore")) ||
    (input.type === "expense-categories" &&
      input.operation === "delete" &&
      (input.base as ExpenseCategory | null)?.isUsed === true) ||
    (input.type === "contact-kinds" &&
      input.operation === "archive" &&
      !(input.entry as ContactKind).isArchived) ||
    (input.type === "contact-kinds" &&
      input.operation === "restore" &&
      (input.entry as ContactKind).isArchived) ||
    (input.commandId !== undefined && !UUID_V7.test(input.commandId))
  )
    throw new Error("Некорректная команда справочника.");
}

export const catalogueOfflineKey = "catalogue-work:queue";
export const catalogueDraftKeys = [
  "catalogue-work:draft:client-sources",
  "catalogue-work:draft:contact-kinds",
  "catalogue-work:draft:expense-categories",
] as const;
export const catalogueOfflineError =
  "Не удалось прочитать локальную очередь справочников. Она сохранена без изменений.";
export const catalogueNoLockError =
  "Браузер не поддерживает безопасную очередь справочников. Обновите браузер, чтобы продолжить.";
export const contactKindState = (entry: ContactKind) => ({
  name: entry.name,
  format: entry.format as ContactFormat,
  conversion: contactKindConversion(entry),
  icon: contactKindIcon(entry),
  isArchived: entry.isArchived,
});
export { samePayload };
