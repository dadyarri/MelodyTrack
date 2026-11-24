import { describe, expect, it } from "vitest";
import {
  type CatalogueCommand,
  type CatalogueQueue,
  catalogueCommandPayload,
  isCatalogueQueue,
  projectCatalogueEntries,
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

  it("rejects another account and a future schema without interpreting the queue", () => {
    const saved = queue();
    expect(isCatalogueQueue(saved, "staff-b")).toBe(false);
    expect(isCatalogueQueue({ ...saved, schemaVersion: 2 }, "staff-a")).toBe(false);
    expect(saved.commands).toHaveLength(1);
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
