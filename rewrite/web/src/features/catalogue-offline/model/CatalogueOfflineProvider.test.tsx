import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogueOfflineKey } from "@/entities/catalogues/model/catalogueOffline";
import type { ContactKind } from "@/entities/catalogues/model/catalogues";
import { CatalogueOfflineProvider, useCatalogueOffline } from "./CatalogueOfflineProvider";

const storage = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  get: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/entities/offline-storage", () => ({
  useOfflineStorage: () => ({
    staffId: "staff-a",
    status: "unlocked",
    get: storage.get,
    put: storage.put,
    remove: storage.remove,
  }),
}));
vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({ staff: { staffId: "staff-a", role: "superuser" }, status: "offline" }),
}));

const commandId = "019a0000-0000-7000-8000-000000000001";
const entry = { id: "10000000-0000-4000-8000-000000000001", name: "Выставка", isUsed: false };
const draft = {
  schemaVersion: 1,
  ownerStaffId: "staff-a",
  type: "client-sources",
  commandId,
  id: entry.id,
  base: null,
  name: entry.name,
  format: "phone",
};
const input = {
  commandId,
  type: "client-sources" as const,
  operation: "create" as const,
  entry,
  base: null,
};
const draftKey = "catalogue-work:draft:client-sources";
const locksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
const wrapper = ({ children }: { children: ReactNode }) => (
  <CatalogueOfflineProvider>{children}</CatalogueOfflineProvider>
);

describe("Catalogue queue persistence", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    storage.records.clear();
    storage.get.mockImplementation(async (key: string) =>
      structuredClone(storage.records.get(key)),
    );
    storage.put.mockImplementation(async (key: string, value: unknown) => {
      storage.records.set(key, structuredClone(value));
    });
    storage.remove.mockImplementation(async (key: string) => {
      storage.records.delete(key);
    });
    let lock = Promise.resolve<unknown>(undefined);
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, _options: unknown, work: () => unknown) => {
          const task = lock.catch(() => undefined).then(work);
          lock = task;
          return task;
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    if (locksDescriptor) Object.defineProperty(navigator, "locks", locksDescriptor);
    else Reflect.deleteProperty(navigator, "locks");
  });

  it("refuses to enqueue a draft changed by another tab before the queue lock is acquired", async () => {
    storage.records.set(draftKey, draft);
    const hook = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    storage.records.set(draftKey, { ...draft, name: "Более новая правка" });

    await act(async () => {
      await expect(hook.result.current.enqueue(input, draft)).rejects.toThrow("другой вкладке");
    });

    expect(storage.records.has(catalogueOfflineKey)).toBe(false);
    expect(storage.records.get(draftKey)).toMatchObject({ name: "Более новая правка" });
  });

  it("reuses an accepted command and refuses to change its payload after remount", async () => {
    storage.records.set(draftKey, draft);
    const first = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(first.result.current.ready).toBe(true));
    await act(async () => {
      await first.result.current.enqueue(input, draft);
    });
    first.unmount();
    const second = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(second.result.current.ready).toBe(true));

    await act(async () => {
      await second.result.current.enqueue(input, draft);
    });
    await act(async () => {
      await expect(
        second.result.current.enqueue(
          { ...input, entry: { ...entry, name: "Другое название" } },
          draft,
        ),
      ).rejects.toThrow("другого изменения");
    });

    expect(second.result.current.commands).toHaveLength(1);
    expect(second.result.current.commands[0]).toMatchObject({ commandId, entry });
  });

  it("enqueues a legacy contact draft after default icons are normalized", async () => {
    const contactId = "20000000-0000-4000-8000-000000000001";
    const legacyBase: Omit<ContactKind, "icon" | "conversion"> = {
      id: contactId,
      name: "Телефон",
      format: "phone",
      isArchived: false,
      hasBeenUsed: true,
    };
    const normalizedBase: ContactKind = { ...legacyBase, icon: "phone", conversion: "phone" };
    const legacyDraft = {
      schemaVersion: 1,
      ownerStaffId: "staff-a",
      type: "contact-kinds",
      commandId,
      id: contactId,
      base: legacyBase,
      name: "Рабочий телефон",
      format: "phone",
    };
    storage.records.set("catalogue-work:draft:contact-kinds", legacyDraft);
    const hook = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    await act(async () => {
      await hook.result.current.enqueue(
        {
          commandId,
          type: "contact-kinds",
          operation: "update",
          base: normalizedBase,
          entry: {
            ...normalizedBase,
            name: "Рабочий телефон",
          },
        },
        {
          ...legacyDraft,
          icon: "phone",
          conversion: "phone",
          base: { ...legacyBase, icon: "phone", conversion: "phone" },
        },
      );
    });

    expect(hook.result.current.commands).toHaveLength(1);
    expect(hook.result.current.commands[0]?.entry).toMatchObject({ icon: "phone" });
  });
});
