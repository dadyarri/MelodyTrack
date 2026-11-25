import { describe, expect, it } from "vitest";
import {
  type CatalogueCommand,
  type CatalogueQueue,
  catalogueCommandPayload,
  isCatalogueQueue,
  matchesCatalogueCommandPayload,
  projectCatalogueEntries,
  samePayload,
  validateCatalogueCommandInput,
} from "./catalogueOffline";

const original = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Рекомендация",
  isUsed: false,
};
function change(patch: Partial<CatalogueCommand> = {}): CatalogueCommand {
  return {
    schemaVersion: 1,
    ownerStaffId: "staff-a",
    commandId: "019a0000-0000-7000-8000-000000000001",
    aggregateId: original.id,
    type: "client-sources",
    operation: "update",
    base: original,
    entry: { ...original, name: "Выставка" },
    createdAt: 1,
    status: "pending",
    ...patch,
  };
}
function queue(command = change()): CatalogueQueue {
  return {
    schemaVersion: 1,
    ownerStaffId: "staff-a",
    commands: [command],
    acceptedCommandIds: [command.commandId],
    acceptedPayloads: { [command.commandId]: catalogueCommandPayload(command) },
  };
}

describe("Catalogue offline commands", () => {
  it("reads a persisted pending edit of an imported UUIDv4 entry", () => {
    expect(isCatalogueQueue(queue(), "staff-a")).toBe(true);
  });

  it("keeps legacy contact kinds valid and rejects unknown contact icons", () => {
    const oldKind = {
      id: "20000000-0000-4000-8000-000000000001",
      name: "Телефон",
      format: "phone",
      isArchived: false,
      hasBeenUsed: true,
    };
    const command = change({
      type: "contact-kinds",
      aggregateId: oldKind.id,
      base: oldKind as unknown as CatalogueCommand["base"],
      entry: { ...oldKind, name: "Мессенджер" } as unknown as CatalogueCommand["entry"],
    });
    expect(isCatalogueQueue(queue(command), "staff-a")).toBe(true);
    expect(() =>
      validateCatalogueCommandInput({
        ...command,
        entry: {
          ...oldKind,
          name: "Мессенджер",
          icon: "unknown",
        } as unknown as CatalogueCommand["entry"],
      }),
    ).toThrow();
    expect(() =>
      validateCatalogueCommandInput({
        ...command,
        entry: {
          ...oldKind,
          name: "Мессенджер",
          conversion: "sms",
        } as unknown as CatalogueCommand["entry"],
      }),
    ).toThrow();
    expect(() =>
      validateCatalogueCommandInput({
        ...command,
        entry: {
          ...oldKind,
          name: "Мессенджер",
          conversion: "email",
        } as unknown as CatalogueCommand["entry"],
      }),
    ).toThrow();
  });

  it("matches normalized default icons to legacy payloads and keeps legacy receipts readable", () => {
    const legacyKind = {
      id: "20000000-0000-4000-8000-000000000001",
      name: "Телефон",
      format: "phone",
      isArchived: false,
      hasBeenUsed: true,
    };
    const legacyCommand = change({
      type: "contact-kinds",
      aggregateId: legacyKind.id,
      base: legacyKind as unknown as CatalogueCommand["base"],
      entry: { ...legacyKind, name: "Рабочий телефон" } as unknown as CatalogueCommand["entry"],
    });
    const saved = queue(legacyCommand);
    saved.acceptedPayloads[legacyCommand.commandId] = JSON.stringify([
      legacyCommand.type,
      legacyCommand.operation,
      legacyCommand.entry,
      legacyCommand.base,
    ]);

    expect(
      samePayload(legacyCommand, {
        ...legacyCommand,
        entry: {
          ...legacyKind,
          name: "Рабочий телефон",
          icon: "phone",
          conversion: "phone",
        } as unknown as CatalogueCommand["entry"],
        base: {
          ...legacyKind,
          icon: "phone",
          conversion: "phone",
        } as unknown as CatalogueCommand["base"],
      }),
    ).toBe(true);
    expect(
      samePayload(legacyCommand, {
        ...legacyCommand,
        entry: {
          ...legacyKind,
          name: "Рабочий телефон",
          icon: "telegram",
          conversion: "phone",
        } as unknown as CatalogueCommand["entry"],
      }),
    ).toBe(false);
    expect(
      samePayload(legacyCommand, {
        ...legacyCommand,
        entry: {
          ...legacyKind,
          name: "Рабочий телефон",
          icon: "phone",
          conversion: "telegram",
        } as unknown as CatalogueCommand["entry"],
      }),
    ).toBe(false);
    expect(isCatalogueQueue(saved, "staff-a")).toBe(true);
  });

  it("rejects another account and a future schema without interpreting the queue", () => {
    const saved = queue();
    expect(isCatalogueQueue(saved, "staff-b")).toBe(false);
    expect(isCatalogueQueue({ ...saved, schemaVersion: 2 }, "staff-a")).toBe(false);
    expect(saved.commands).toHaveLength(1);
  });

  it("keeps receipts with explicit default icons valid before and after delivery", () => {
    const kind = {
      id: "20000000-0000-4000-8000-000000000001",
      name: "Телефон",
      format: "phone" as const,
      icon: "phone" as const,
      isArchived: false,
      hasBeenUsed: true,
    };
    const command = change({
      type: "contact-kinds",
      aggregateId: kind.id,
      entry: { ...kind, name: "Рабочий телефон" } as CatalogueCommand["entry"],
      base: kind as CatalogueCommand["base"],
    });
    const receipt = JSON.stringify([command.type, command.operation, command.entry, command.base]);
    const saved = queue(command);
    saved.acceptedPayloads[command.commandId] = receipt;

    expect(isCatalogueQueue(saved, "staff-a")).toBe(true);
    expect(
      matchesCatalogueCommandPayload(receipt, {
        ...command,
        entry: { ...kind, name: "Рабочий телефон", conversion: "phone" },
        base: { ...kind, conversion: "phone" },
      }),
    ).toBe(true);
    expect(
      matchesCatalogueCommandPayload(receipt, {
        ...command,
        entry: { ...kind, name: "Рабочий телефон", conversion: "telegram" },
      }),
    ).toBe(false);
    saved.commands = [];
    expect(isCatalogueQueue(saved, "staff-a")).toBe(true);
    expect(saved.acceptedPayloads[command.commandId]).toBe(receipt);
  });

  it("rejects a command whose payload differs from its durable receipt", () => {
    const saved = queue();
    const command = saved.commands[0];
    if (!command) throw new Error("Missing queued command");
    command.entry = { ...original, name: "Другое название" };
    expect(isCatalogueQueue(saved, "staff-a")).toBe(false);
  });

  it("keeps an applied receipt valid after removing the pending command", () => {
    const saved = queue();
    saved.commands = [];
    expect(isCatalogueQueue(saved, "staff-a")).toBe(true);
  });

  it("projects consecutive edits without changing the last server snapshot", () => {
    const first = change();
    const second = change({
      commandId: "019a0000-0000-7000-8000-000000000002",
      base: first.entry,
      entry: { ...original, name: "Сайт" },
    });
    const snapshot = [original];
    expect(projectCatalogueEntries("client-sources", snapshot, [first, second])).toEqual([
      second.entry,
    ]);
    expect(snapshot).toEqual([original]);
  });

  it("shows an entry again when its queued deletion is rejected", () => {
    const deletion = change({ operation: "delete", entry: original });
    expect(projectCatalogueEntries("client-sources", [original], [deletion])).toEqual([]);
    expect(
      projectCatalogueEntries("client-sources", [original], [{ ...deletion, status: "rejected" }]),
    ).toEqual([original]);
  });

  it("rejects archive commands for client sources", () => {
    expect(() => validateCatalogueCommandInput(change({ operation: "archive" }))).toThrow();
  });

  it("projects expense category deletes and rejects deletion of a used category", () => {
    const category = { ...original, isUsed: false };
    const deletion = change({
      type: "expense-categories",
      operation: "delete",
      base: category,
      entry: category,
    });

    expect(projectCatalogueEntries("expense-categories", [category], [deletion])).toEqual([]);
    expect(() =>
      validateCatalogueCommandInput({
        ...deletion,
        base: { ...category, isUsed: true },
        entry: { ...category, isUsed: true },
      }),
    ).toThrow();
    expect(() =>
      validateCatalogueCommandInput({
        ...deletion,
        operation: "archive",
      }),
    ).toThrow();
  });

  it("rejects unknown fields in an expense category queue entry", () => {
    const category = { ...original, isUsed: false };
    const command = change({
      type: "expense-categories",
      base: category,
      entry: { ...category, name: "Другое" },
    });
    command.entry = { ...category, name: "Другое", extra: true } as typeof command.entry;
    const saved = queue(command);
    expect(isCatalogueQueue(saved, "staff-a")).toBe(false);
  });
});
