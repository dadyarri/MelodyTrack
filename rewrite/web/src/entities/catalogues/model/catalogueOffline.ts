import { readContactIcon } from "@/shared/lib/contact-icons";
import { readContactConversion } from "@/shared/lib/contact-links";
import {
  type ClientSource,
  type ContactFormat,
  type ContactKind,
  type ExpenseCategory,
  isContactConversionCompatible,
  type Room,
  type ServiceCatalogueEntry,
} from "./catalogues";

export type CatalogueType =
  | "client-sources"
  | "contact-kinds"
  | "expense-categories"
  | "rooms"
  | "services";
export type CatalogueEntry =
  | ClientSource
  | ContactKind
  | ExpenseCategory
  | Room
  | ServiceCatalogueEntry;
export type CatalogueOperation = "create" | "update" | "delete" | "archive" | "restore" | "price";
export type ServicePriceCommand = { amount: number; effectiveFrom: string | null };
export type CatalogueCommandInput = {
  type: CatalogueType;
  operation: CatalogueOperation;
  entry: CatalogueEntry;
  base: CatalogueEntry | null;
  servicePrice?: ServicePriceCommand;
  initialPrice?: number;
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
  if (type === "services")
    return (
      ownKeys(entry, [
        "id",
        "name",
        "publicName",
        "durationMinutes",
        "isConsultation",
        "isArchived",
        "canArchive",
        "archiveBlockedReason",
        "revision",
        "prices",
      ]) &&
      UUID.test(String(entry.id)) &&
      typeof entry.name === "string" &&
      entry.name.trim().length > 0 &&
      (entry.publicName === null || typeof entry.publicName === "string") &&
      Number.isInteger(entry.durationMinutes) &&
      Number(entry.durationMinutes) >= 5 &&
      Number(entry.durationMinutes) <= 2_147_483_647 &&
      Number(entry.durationMinutes) % 5 === 0 &&
      typeof entry.isConsultation === "boolean" &&
      typeof entry.isArchived === "boolean" &&
      (entry.canArchive === undefined || typeof entry.canArchive === "boolean") &&
      (entry.archiveBlockedReason === undefined ||
        typeof entry.archiveBlockedReason === "string") &&
      Number.isSafeInteger(entry.revision) &&
      Number(entry.revision) >= 0 &&
      Array.isArray(entry.prices) &&
      entry.prices.every(
        (price) =>
          !!price &&
          typeof price === "object" &&
          !Array.isArray(price) &&
          ownKeys(price, ["effectiveFrom", "amount"]) &&
          typeof price.effectiveFrom === "string" &&
          Number.isFinite(Date.parse(price.effectiveFrom)) &&
          typeof price.amount === "number" &&
          Number.isFinite(price.amount) &&
          price.amount >= 0,
      )
    );
  if (type === "client-sources")
    return (
      ownKeys(entry, ["id", "name", "isUsed", "isArchived"]) &&
      UUID.test(String(entry.id)) &&
      typeof entry.name === "string" &&
      entry.name.trim().length > 0 &&
      typeof entry.isUsed === "boolean" &&
      (entry.isArchived === undefined || typeof entry.isArchived === "boolean")
    );
  if (type === "expense-categories")
    return (
      ownKeys(entry, ["id", "name", "isUsed", "isArchived"]) &&
      UUID.test(String(entry.id)) &&
      typeof entry.name === "string" &&
      entry.name.trim().length > 0 &&
      typeof entry.isUsed === "boolean" &&
      (entry.isArchived === undefined || typeof entry.isArchived === "boolean")
    );
  if (type === "rooms")
    return (
      ownKeys(entry, ["id", "name", "comment", "isUsed", "isArchived"]) &&
      UUID.test(String(entry.id)) &&
      typeof entry.name === "string" &&
      entry.name.trim().length > 0 &&
      (entry.comment === null || typeof entry.comment === "string") &&
      typeof entry.isUsed === "boolean" &&
      typeof entry.isArchived === "boolean"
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
      "servicePrice",
      "initialPrice",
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
        command.type !== "expense-categories" &&
        command.type !== "rooms" &&
        command.type !== "services") ||
      !["create", "update", "delete", "archive", "restore", "price"].includes(
        String(command.operation),
      ) ||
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
      (command.type === "services" &&
        ((command.operation === "price") !== (command.servicePrice !== undefined) ||
          (command.operation === "create") !== (command.initialPrice !== undefined) ||
          !["create", "update", "price", "archive", "restore"].includes(
            String(command.operation),
          ) ||
          (command.servicePrice !== undefined && !isServicePriceCommand(command.servicePrice)) ||
          (command.initialPrice !== undefined &&
            (typeof command.initialPrice !== "number" ||
              !Number.isFinite(command.initialPrice) ||
              command.initialPrice < 0 ||
              ((command.entry as ServiceCatalogueEntry).isConsultation &&
                command.initialPrice !== 0))) ||
          !validServiceFacts(
            command.entry as ServiceCatalogueEntry,
            command.base as ServiceCatalogueEntry | null,
            command.operation as CatalogueOperation,
          ))) ||
      (command.type !== "services" &&
        (command.operation === "price" ||
          command.servicePrice !== undefined ||
          command.initialPrice !== undefined))
    )
      return false;
    if (
      command.type !== "contact-kinds" &&
      command.type !== "expense-categories" &&
      command.type !== "client-sources" &&
      command.type !== "rooms" &&
      !(
        command.type === "services" &&
        (command.operation === "archive" || command.operation === "restore")
      ) &&
      (command.operation === "archive" || command.operation === "restore")
    )
      return false;
    if (
      (command.type === "contact-kinds" ||
        command.type === "expense-categories" ||
        command.type === "client-sources" ||
        command.type === "rooms") &&
      command.operation === "archive" &&
      !(command.entry as ContactKind | ExpenseCategory | ClientSource | Room).isArchived
    )
      return false;
    if (
      command.type === "rooms" &&
      ((command.operation === "create" &&
        ((command.entry as Room).isArchived || (command.entry as Room).isUsed)) ||
        ((command.operation === "update" || command.operation === "archive") &&
          ((command.base as Room | null)?.isArchived !== false ||
            (command.entry as Room).isArchived !== (command.operation === "archive") ||
            (command.entry as Room).isUsed !== (command.base as Room).isUsed)) ||
        (command.operation === "restore" &&
          ((command.base as Room | null)?.isArchived !== true ||
            (command.entry as Room).isArchived ||
            (command.entry as Room).isUsed !== (command.base as Room).isUsed)) ||
        (command.operation === "delete" &&
          ((command.base as Room | null)?.isArchived !== false ||
            (command.base as Room).isUsed ||
            (command.entry as Room).isUsed)))
    )
      return false;
    if (
      (command.type === "contact-kinds" ||
        command.type === "expense-categories" ||
        command.type === "client-sources" ||
        command.type === "rooms") &&
      command.operation === "restore" &&
      (command.entry as ContactKind | ExpenseCategory | ClientSource | Room).isArchived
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
    } else if (type === "services" && command.operation === "price") {
      const entry = command.entry as ServiceCatalogueEntry;
      result.set(command.aggregateId, entry as T);
    } else {
      result.set(command.aggregateId, command.entry as T);
    }
  }
  return [...result.values()];
}

export function catalogueCommandPayload(input: CatalogueCommandInput): string {
  const entry = payloadEntry(input.type, input.entry);
  const base = input.base === null ? null : payloadEntry(input.type, input.base);
  const payload: unknown[] = [input.type, input.operation, entry, base];
  if (input.type === "services" && input.operation === "price") payload.push(input.servicePrice);
  if (input.type === "services" && input.operation === "create") payload.push(input.initialPrice);
  return JSON.stringify(payload);
}

export function matchesCatalogueCommandPayload(
  receipt: string | undefined,
  input: CatalogueCommandInput,
): boolean {
  const payload = catalogueCommandPayload(input);
  if (receipt === payload) return true;
  if ((input.type !== "contact-kinds" && input.type !== "services") || receipt === undefined)
    return false;
  try {
    const stored: unknown = JSON.parse(receipt);
    if (!Array.isArray(stored) || (stored.length !== 4 && stored.length !== 5)) return false;
    const [type, operation, entry, base, servicePrice] = stored;
    if (
      type !== input.type ||
      operation !== input.operation ||
      !isCatalogueEntry(entry, type) ||
      !(base === null || isCatalogueEntry(base, type)) ||
      (stored.length === 5 &&
        (type !== "services" ||
          (operation === "price" && !isServicePriceCommand(servicePrice)) ||
          (operation === "create" &&
            (typeof servicePrice !== "number" ||
              !Number.isFinite(servicePrice) ||
              servicePrice < 0)) ||
          !["create", "price"].includes(String(operation)))) ||
      (type === "services" &&
        ["price", "create"].includes(String(operation)) !== (stored.length === 5))
    )
      return false;
    return (
      catalogueCommandPayload({
        type,
        operation,
        entry,
        base,
        ...(stored.length === 5
          ? operation === "price"
            ? { servicePrice }
            : { initialPrice: servicePrice }
          : {}),
      }) === payload
    );
  } catch {
    return false;
  }
}

function payloadEntry(type: CatalogueType, value: CatalogueEntry): CatalogueEntry {
  if (type === "contact-kinds") return canonicalContactKindValue(value) as ContactKind;
  if (type === "client-sources" && !(value as ClientSource).isArchived) {
    const { id, name, isUsed } = value as ClientSource;
    return { id, name, isUsed };
  }
  return value;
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
      input.type !== "expense-categories" &&
      input.type !== "rooms" &&
      input.type !== "services") ||
    !["create", "update", "delete", "archive", "restore", "price"].includes(input.operation) ||
    !isCatalogueEntry(input.entry, input.type) ||
    !(input.base === null || isCatalogueEntry(input.base, input.type)) ||
    (input.base === null) !== (input.operation === "create") ||
    (input.base !== null && input.base.id !== input.entry.id) ||
    (input.type !== "client-sources" &&
      input.type !== "contact-kinds" &&
      input.type !== "expense-categories" &&
      input.type !== "rooms" &&
      !(
        input.type === "services" &&
        (input.operation === "archive" || input.operation === "restore")
      ) &&
      (input.operation === "archive" || input.operation === "restore")) ||
    (input.type === "expense-categories" &&
      input.operation === "delete" &&
      (input.base as ExpenseCategory | null)?.isUsed === true) ||
    (input.type === "rooms" &&
      input.operation === "delete" &&
      (input.base as Room | null)?.isUsed === true) ||
    (input.type === "rooms" &&
      ((input.operation === "create" &&
        ((input.entry as Room).isUsed || (input.entry as Room).isArchived)) ||
        ((input.operation === "update" || input.operation === "archive") &&
          ((input.base as Room | null)?.isArchived !== false ||
            (input.entry as Room).isArchived !== (input.operation === "archive") ||
            (input.entry as Room).isUsed !== (input.base as Room).isUsed)) ||
        (input.operation === "restore" &&
          ((input.base as Room | null)?.isArchived !== true ||
            (input.entry as Room).isArchived ||
            (input.entry as Room).isUsed !== (input.base as Room).isUsed)) ||
        (input.operation === "delete" &&
          ((input.base as Room | null)?.isArchived !== false ||
            (input.base as Room).isUsed ||
            (input.entry as Room).isUsed)))) ||
    ((input.type === "client-sources" ||
      input.type === "contact-kinds" ||
      input.type === "expense-categories" ||
      input.type === "rooms") &&
      input.operation === "archive" &&
      (!(input.entry as ContactKind | ExpenseCategory | Room).isArchived ||
        (input.base as ContactKind | ExpenseCategory | Room | null)?.isArchived === true)) ||
    ((input.type === "client-sources" ||
      input.type === "contact-kinds" ||
      input.type === "expense-categories" ||
      input.type === "rooms") &&
      input.operation === "restore" &&
      ((input.entry as ContactKind | ExpenseCategory | Room).isArchived ||
        (input.base as ContactKind | ExpenseCategory | Room | null)?.isArchived !== true)) ||
    (input.commandId !== undefined && !UUID_V7.test(input.commandId)) ||
    (input.type === "services" &&
      ((input.operation === "price") !== (input.servicePrice !== undefined) ||
        (input.operation === "create") !== (input.initialPrice !== undefined) ||
        !["create", "update", "price", "archive", "restore"].includes(input.operation) ||
        (input.servicePrice !== undefined && !isServicePriceCommand(input.servicePrice)) ||
        (input.initialPrice !== undefined &&
          (typeof input.initialPrice !== "number" ||
            !Number.isFinite(input.initialPrice) ||
            input.initialPrice < 0 ||
            ((input.entry as ServiceCatalogueEntry).isConsultation && input.initialPrice !== 0))) ||
        (input.servicePrice &&
          (input.entry as ServiceCatalogueEntry).isConsultation &&
          input.servicePrice.amount !== 0) ||
        !validServiceFacts(
          input.entry as ServiceCatalogueEntry,
          input.base as ServiceCatalogueEntry | null,
          input.operation,
        ))) ||
    (input.type !== "services" &&
      (input.operation === "price" ||
        input.servicePrice !== undefined ||
        input.initialPrice !== undefined))
  )
    throw new Error("Некорректная команда справочника.");
}

export function isServicePriceCommand(value: unknown): value is ServicePriceCommand {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const price = value as Record<string, unknown>;
  return (
    ownKeys(price, ["amount", "effectiveFrom"]) &&
    typeof price.amount === "number" &&
    Number.isFinite(price.amount) &&
    price.amount >= 0 &&
    (price.effectiveFrom === null ||
      (typeof price.effectiveFrom === "string" && Number.isFinite(Date.parse(price.effectiveFrom))))
  );
}

function validServiceFacts(
  entry: ServiceCatalogueEntry,
  base: ServiceCatalogueEntry | null,
  operation: CatalogueOperation,
): boolean {
  if (operation === "create")
    return base === null && entry.revision === 0 && !entry.isArchived && entry.prices.length === 0;
  if (
    !base ||
    entry.revision !== base.revision ||
    (operation !== "update" && entry.isConsultation !== base.isConsultation)
  )
    return false;
  const validArchiveState =
    operation === "restore"
      ? base.isArchived && !entry.isArchived
      : operation === "archive"
        ? !base.isArchived && entry.isArchived
        : entry.isArchived === base.isArchived;
  if (
    !validArchiveState ||
    entry.prices.length !== base.prices.length ||
    entry.canArchive !== base.canArchive ||
    entry.archiveBlockedReason !== base.archiveBlockedReason
  )
    return false;
  if (
    (operation === "restore" || operation === "archive") &&
    (entry.name !== base.name ||
      entry.publicName !== base.publicName ||
      entry.durationMinutes !== base.durationMinutes ||
      entry.isConsultation !== base.isConsultation)
  )
    return false;
  return entry.prices.every(
    (price, index) =>
      price.effectiveFrom === base.prices[index]?.effectiveFrom &&
      price.amount === base.prices[index]?.amount,
  );
}

export const catalogueOfflineKey = "catalogue-work:queue";
export const catalogueDraftKeys = [
  "catalogue-work:draft:client-sources",
  "catalogue-work:draft:contact-kinds",
  "catalogue-work:draft:expense-categories",
  "catalogue-work:draft:rooms",
  "catalogue-work:draft:services",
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
