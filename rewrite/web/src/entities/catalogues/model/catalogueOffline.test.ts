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
const service = {
  id: "30000000-0000-4000-8000-000000000001",
  name: "Массаж",
  publicName: null,
  durationMinutes: 60,
  isConsultation: false,
  isArchived: false,
  revision: 7,
  prices: [{ effectiveFrom: "2026-01-01T00:00:00Z", amount: 3500 }],
};
const room = {
  id: "40000000-0000-4000-8000-000000000001",
  name: "Большой зал",
  comment: null,
  isUsed: true,
  isArchived: true,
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
  it.each([125, 40000, 2_147_483_645])(
    "retains a duration of %i minutes through the durable service queue",
    (durationMinutes) => {
      const command = change({
        type: "services",
        aggregateId: service.id,
        base: service,
        entry: { ...service, durationMinutes },
      });

      expect(() => validateCatalogueCommandInput(command)).not.toThrow();
      expect(isCatalogueQueue(queue(command), "staff-a")).toBe(true);
      expect(projectCatalogueEntries("services", [service], [command])).toEqual([
        { ...service, durationMinutes },
      ]);
    },
  );

  it("replays a legacy contact kind creation after default icon normalization", () => {
    const entry = {
      id: "20000000-0000-4000-8000-000000000001",
      name: "Телефон",
      format: "phone" as const,
      isArchived: false,
      hasBeenUsed: false,
    };
    const receipt = JSON.stringify(["contact-kinds", "create", entry, null]);

    expect(
      matchesCatalogueCommandPayload(receipt, {
        type: "contact-kinds",
        operation: "create",
        base: null,
        entry: { ...entry, icon: "phone" as const, conversion: "phone" as const },
      }),
    ).toBe(true);
  });

  it("reads a persisted pending edit of an imported UUIDv4 entry", () => {
    expect(isCatalogueQueue(queue(), "staff-a")).toBe(true);
  });

  it("restores a room with a new name in one command and keeps the old room until queued", () => {
    const restore: CatalogueCommand = {
      ...change(),
      type: "rooms",
      operation: "restore",
      aggregateId: room.id,
      base: room,
      entry: { ...room, name: "Зал 2", isArchived: false },
    };

    expect(() => validateCatalogueCommandInput(restore)).not.toThrow();
    expect(isCatalogueQueue(queue(restore), "staff-a")).toBe(true);
    expect(projectCatalogueEntries("rooms", [room], [restore])).toEqual([
      { ...room, name: "Зал 2", isArchived: false },
    ]);
    expect(projectCatalogueEntries("rooms", [room], [])).toEqual([room]);
  });

  it("rejects deleting an assigned room and rejects a restore that changes assignment history", () => {
    const deletion: CatalogueCommand = {
      ...change(),
      type: "rooms",
      operation: "delete",
      aggregateId: room.id,
      base: { ...room, isArchived: false },
      entry: { ...room, isArchived: false },
    };
    const restore: CatalogueCommand = {
      ...change(),
      type: "rooms",
      operation: "restore",
      aggregateId: room.id,
      base: room,
      entry: { ...room, name: "Зал 2", isArchived: false, isUsed: false },
    };

    expect(() => validateCatalogueCommandInput(deletion)).toThrow();
    expect(() => validateCatalogueCommandInput(restore)).toThrow();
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
        entry: { ...kind, name: "Рабочий телефон", conversion: "phone" as const },
        base: { ...kind, conversion: "phone" as const },
      }),
    ).toBe(true);
    expect(
      matchesCatalogueCommandPayload(receipt, {
        ...command,
        entry: { ...kind, name: "Рабочий телефон", conversion: "telegram" as const },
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

  it("keeps legacy source receipts valid and archives and restores used sources", () => {
    const legacy = { ...original, isUsed: true };
    const legacyReceipt = JSON.stringify([
      "client-sources",
      "update",
      { ...legacy, name: "Выставка" },
      legacy,
    ]);
    const edit = change({ base: legacy, entry: { ...legacy, name: "Выставка" } });
    expect(matchesCatalogueCommandPayload(legacyReceipt, edit)).toBe(true);

    const active = { ...legacy, isArchived: false };
    const archived = { ...active, isArchived: true };
    const archive = change({
      type: "client-sources",
      operation: "archive",
      base: active,
      entry: archived,
    });
    expect(() => validateCatalogueCommandInput(archive)).not.toThrow();
    expect(isCatalogueQueue(queue(archive), "staff-a")).toBe(true);
    const restore = change({
      type: "client-sources",
      operation: "restore",
      base: archived,
      entry: active,
      commandId: "019a0000-0000-7000-8000-000000000003",
    });
    expect(() => validateCatalogueCommandInput(restore)).not.toThrow();
    expect(projectCatalogueEntries("client-sources", [active], [archive, restore])).toEqual([
      active,
    ]);
  });

  it("preserves legacy category commands and projects archive and restore of used categories", () => {
    const legacy = { ...original, isUsed: true };
    expect(
      isCatalogueQueue(
        queue(change({ type: "expense-categories", base: legacy, entry: legacy })),
        "staff-a",
      ),
    ).toBe(true);
    const archived = { ...legacy, isArchived: true };
    const archive = change({
      type: "expense-categories",
      operation: "archive",
      base: legacy,
      entry: archived,
    });
    expect(() => validateCatalogueCommandInput(archive)).not.toThrow();
    expect(isCatalogueQueue(queue(archive), "staff-a")).toBe(true);
    const restore = change({
      type: "expense-categories",
      operation: "restore",
      base: archived,
      entry: { ...archived, isArchived: false },
      commandId: "019a0000-0000-7000-8000-000000000002",
    });
    expect(() => validateCatalogueCommandInput(restore)).not.toThrow();
    expect(projectCatalogueEntries("expense-categories", [legacy], [archive, restore])).toEqual([
      { ...legacy, isArchived: false },
    ]);
  });

  it("projects expense category deletes and rejects deletion of a used category", () => {
    const category = { ...original, isUsed: false, isArchived: false };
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

  it("queues a scheduled service price separately without inventing server history", () => {
    const command = change({
      type: "services",
      operation: "price",
      aggregateId: service.id,
      base: service,
      entry: service,
      servicePrice: { amount: 4000, effectiveFrom: "2027-01-01T00:00:00Z" },
    });
    const saved = queue(command);

    expect(isCatalogueQueue(saved, "staff-a")).toBe(true);
    expect(projectCatalogueEntries("services", [service], [command])).toEqual([service]);
    expect(service.prices).toEqual([{ effectiveFrom: "2026-01-01T00:00:00Z", amount: 3500 }]);
    expect(matchesCatalogueCommandPayload(saved.acceptedPayloads[command.commandId], command)).toBe(
      true,
    );
  });

  it("archives and restores services despite legacy archive-block metadata", () => {
    const archived = {
      ...service,
      isArchived: true,
      canArchive: false,
      archiveBlockedReason: "Архив недоступен",
    };
    const restored = { ...archived, isArchived: false };
    const archive = change({
      type: "services",
      operation: "archive",
      aggregateId: service.id,
      base: { ...service, canArchive: false, archiveBlockedReason: "Архив недоступен" },
      entry: archived,
    });
    expect(() => validateCatalogueCommandInput(archive)).not.toThrow();
    expect(isCatalogueQueue(queue(archive), "staff-a")).toBe(true);
    const command = change({
      type: "services",
      operation: "restore",
      aggregateId: service.id,
      base: archived,
      entry: restored,
    });

    expect(() => validateCatalogueCommandInput(command)).not.toThrow();
    expect(isCatalogueQueue(queue(command), "staff-a")).toBe(true);
    expect(projectCatalogueEntries("services", [archived], [command])).toEqual([restored]);
    expect(() =>
      validateCatalogueCommandInput({ ...command, entry: { ...restored, prices: [] } }),
    ).toThrow();
    expect(() =>
      validateCatalogueCommandInput({
        ...command,
        entry: { ...restored, name: "Подменённое имя" },
      }),
    ).toThrow();
  });

  it("accepts a local service at revision zero only for a create with its initial price", () => {
    const entry = { ...service, revision: 0, prices: [] };
    const command = change({
      type: "services",
      operation: "create",
      aggregateId: entry.id,
      base: null,
      entry,
      initialPrice: 3500,
    });

    expect(isCatalogueQueue(queue(command), "staff-a")).toBe(true);
    const { initialPrice: _initialPrice, ...withoutInitialPrice } = command;
    expect(() => validateCatalogueCommandInput(withoutInitialPrice)).toThrow();
    expect(() =>
      validateCatalogueCommandInput({
        ...command,
        entry: { ...entry, isConsultation: true },
      }),
    ).toThrow();
  });

  it("persists a consultation flag edit with paid history without changing price facts", () => {
    const base = {
      ...service,
      prices: [...service.prices, { effectiveFrom: "2026-02-01T00:00:00Z", amount: 0 }],
    };
    const command = change({
      type: "services",
      operation: "update",
      aggregateId: base.id,
      base,
      entry: { ...base, isConsultation: true },
    });

    expect(() => validateCatalogueCommandInput(command)).not.toThrow();
    expect(isCatalogueQueue(queue(command), "staff-a")).toBe(true);
    expect(() =>
      validateCatalogueCommandInput({ ...command, entry: { ...command.entry, prices: [] } }),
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
