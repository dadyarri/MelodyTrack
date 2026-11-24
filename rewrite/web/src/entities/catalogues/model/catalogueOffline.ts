import type { ClientSource, ContactFormat, ContactKind, ExpenseCategory } from "./catalogues";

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
  return (
    ownKeys(entry, ["id", "name", "format", "isArchived", "hasBeenUsed"]) &&
    UUID.test(String(entry.id)) &&
    typeof entry.name === "string" &&
    entry.name.trim().length > 0 &&
    (entry.format === "phone" || entry.format === "email" || entry.format === "link") &&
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
      (queue.acceptedPayloads as Record<string, unknown>)[command.commandId] !==
        JSON.stringify([command.type, command.operation, command.entry, command.base])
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
  return (
    left.type === right.type &&
    left.operation === right.operation &&
    JSON.stringify(left.entry) === JSON.stringify(right.entry) &&
    JSON.stringify(left.base) === JSON.stringify(right.base)
  );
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
  return JSON.stringify([input.type, input.operation, input.entry, input.base]);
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
  isArchived: entry.isArchived,
});
export { samePayload };
