import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogueOfflineKey } from "@/entities/catalogues/model/catalogueOffline";
import type { ContactKind } from "@/entities/catalogues/model/catalogues";
import { CatalogueOfflineProvider } from "./CatalogueOfflineProvider";
import { useCatalogueOffline } from "./catalogueOfflineContext";

const storage = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  get: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
}));
const session = vi.hoisted(() => ({
  status: "offline" as "offline" | "authenticated",
  request: vi.fn(),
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
  useStaffSession: () => ({
    staff: {
      staffId: "staff-a",
      role: "superuser",
      permissions: [{ permission: "cataloguesManage", allowed: true }],
    },
    status: session.status,
    request: session.request,
  }),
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
    session.status = "offline";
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

  it("cancels a queue load waiting for a lock without rejecting the native callback", async () => {
    let grant!: () => Promise<void>;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, _options: unknown, work: () => Promise<unknown>) =>
          new Promise<unknown>((resolve, reject) => {
            grant = async () => {
              try {
                resolve(await work());
              } catch (cause) {
                reject(cause);
                throw cause;
              }
            };
          }),
      },
    });
    const hook = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(grant).toBeTypeOf("function"));

    hook.unmount();
    await expect(grant()).resolves.toBeUndefined();

    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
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

  it("keeps a service command pending until a post-mutation GET saves server facts", async () => {
    const serviceId = "30000000-0000-4000-8000-000000000001";
    const serviceCommandId = "019a0000-0000-7000-8000-000000000002";
    const serviceKey = "server-cache:catalogues:services";
    const serviceDraftKey = "catalogue-work:draft:services";
    const serviceDraft = {
      schemaVersion: 1,
      ownerStaffId: "staff-a",
      type: "services",
      commandId: serviceCommandId,
      id: serviceId,
      base: null,
      name: "Массаж",
      operation: "create",
      publicName: "Massage",
      durationMinutes: 60,
      isConsultation: false,
      initialPrice: 3500,
    };
    const serviceInput = {
      commandId: serviceCommandId,
      type: "services" as const,
      operation: "create" as const,
      entry: {
        id: serviceId,
        name: "Массаж",
        publicName: "Massage",
        durationMinutes: 60 as const,
        isConsultation: false,
        isArchived: false,
        revision: 0,
        prices: [],
      },
      base: null,
      initialPrice: 3500,
    };
    const serverEntry = {
      ...serviceInput.entry,
      revision: 1,
      prices: [{ effectiveFrom: "2026-11-25T10:00:00.000Z", amount: 3500 }],
    };
    const api = {
      catalogues: {
        services: {
          post: vi.fn().mockResolvedValue(undefined),
          get: vi
            .fn()
            .mockRejectedValueOnce(new Error("temporary read failure"))
            .mockResolvedValue([serverEntry]),
        },
      },
    };
    session.status = "authenticated";
    session.request.mockImplementation(
      (work: (api: unknown, signal: AbortSignal) => unknown, signal: AbortSignal) => {
        signal.throwIfAborted();
        return work(api, signal);
      },
    );
    storage.records.set(serviceDraftKey, serviceDraft);
    const hook = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    await act(async () => {
      await hook.result.current.enqueue(serviceInput, serviceDraft);
    });
    await waitFor(() =>
      expect(storage.records.get(catalogueOfflineKey)).toMatchObject({
        commands: [{ commandId: serviceCommandId, status: "pending" }],
      }),
    );
    await waitFor(() => expect(hook.result.current.commands[0]?.error).toBeTruthy());
    expect(hook.result.current.error).toBeNull();
    expect(api.catalogues.services.get).toHaveBeenCalledTimes(1);
    expect(storage.records.has(serviceKey)).toBe(false);

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() =>
      expect(storage.records.get(catalogueOfflineKey)).toMatchObject({ commands: [] }),
    );
    expect(storage.records.get(serviceKey)).toMatchObject({
      value: [
        {
          revision: 1,
          prices: serverEntry.prices,
        },
      ],
    });
    expect(api.catalogues.services.post).toHaveBeenCalledTimes(2);
  });

  it("confirms a delivered service price using a cancellable GET and clears the queue", async () => {
    const base = {
      id: "30000000-0000-4000-8000-000000000001",
      name: "Гитара",
      publicName: null,
      durationMinutes: 60 as const,
      isConsultation: false,
      isArchived: false,
      revision: 1,
      prices: [{ effectiveFrom: "2026-01-01T00:00:00.000Z", amount: 1000 }],
    };
    const serverEntry = {
      ...base,
      revision: 2,
      prices: [...base.prices, { effectiveFrom: "2026-11-26T18:00:00.000Z", amount: 1500 }],
    };
    const post = vi.fn().mockResolvedValue(undefined);
    const get = vi.fn().mockResolvedValue([serverEntry]);
    const api = {
      catalogues: { services: { byId: vi.fn().mockReturnValue({ prices: { post } }), get } },
    };
    session.status = "authenticated";
    session.request.mockImplementation(
      (work: (api: unknown, signal: AbortSignal) => unknown, signal: AbortSignal) => {
        signal.throwIfAborted();
        return work(api, signal);
      },
    );
    const hook = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    await act(async () => {
      await hook.result.current.enqueue({
        commandId,
        type: "services",
        operation: "price",
        entry: base,
        base,
        servicePrice: { amount: 1500, effectiveFrom: null },
      });
    });

    await waitFor(() =>
      expect(storage.records.get(catalogueOfflineKey)).toMatchObject({ commands: [] }),
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(storage.records.get("server-cache:catalogues:services")).toMatchObject({
      value: [serverEntry],
    });
    expect(hook.result.current.error).toBeNull();
  });

  it("restores an archived service with its expected revision and confirms it from the server", async () => {
    const base = {
      id: "30000000-0000-4000-8000-000000000002",
      name: "Гитара",
      publicName: null,
      durationMinutes: 60 as const,
      isConsultation: false,
      isArchived: true,
      canArchive: false,
      archiveBlockedReason: "Архивирование недоступно до подключения занятий, серий и оплат.",
      revision: 4,
      prices: [{ effectiveFrom: "2026-01-01T00:00:00.000Z", amount: 1000 }],
    };
    const serverEntry = { ...base, isArchived: false, revision: 5 };
    const post = vi.fn().mockResolvedValue(undefined);
    const get = vi.fn().mockResolvedValue([serverEntry]);
    const services = { byId: vi.fn().mockReturnValue({ restore: { post } }), get };
    session.status = "authenticated";
    session.request.mockImplementation(
      (work: (api: unknown, signal: AbortSignal) => unknown, signal: AbortSignal) => {
        signal.throwIfAborted();
        return work({ catalogues: { services } }, signal);
      },
    );
    const hook = renderHook(useCatalogueOffline, { wrapper });
    await waitFor(() => expect(hook.result.current.ready).toBe(true));

    await act(async () => {
      await hook.result.current.enqueue({
        commandId,
        type: "services",
        operation: "restore",
        entry: { ...base, isArchived: false },
        base,
      });
    });

    await waitFor(() =>
      expect(storage.records.get(catalogueOfflineKey)).toMatchObject({ commands: [] }),
    );
    expect(services.byId).toHaveBeenCalledWith(base.id);
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0]?.[0]).toMatchObject({ commandId, expectedRevision: 4 });
    expect(get).toHaveBeenCalledOnce();
    expect(storage.records.get("server-cache:catalogues:services")).toMatchObject({
      value: [serverEntry],
    });
    expect(hook.result.current.error).toBeNull();
  });
});
