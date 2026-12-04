import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceCatalogueEntry } from "@/entities/catalogues/model/catalogues";
import { CatalogueOfflineProvider } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { Notifications } from "@/shared/ui/notifications";
import { currentServicePrice, ServicesPage } from "./ServicesPage";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  getServices: vi.fn(),
  createService: vi.fn(),
  updateService: vi.fn(),
  scheduleServicePrice: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
  records: new Map<string, unknown>(),
  status: "authenticated",
  role: "superuser",
  openCatalogueGuide: vi.fn(),
}));

vi.mock("@/entities/offline-storage", () => ({
  useOfflineStorage: () => ({
    staffId: "staff-a",
    status: "unlocked",
    get: mocks.get,
    put: mocks.put,
    remove: mocks.remove,
  }),
}));
vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    staff: {
      role: mocks.role,
      staffId: "staff-a",
      permissions: [{ permission: "cataloguesManage", allowed: true }],
    },
    status: mocks.status,
    request: mocks.request,
  }),
}));
vi.mock("@/entities/catalogues/api/cataloguesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/catalogues/api/cataloguesApi")>()),
  getServices: mocks.getServices,
  createService: mocks.createService,
  updateService: mocks.updateService,
  scheduleServicePrice: mocks.scheduleServicePrice,
}));
vi.mock("@/features/employee-training", () => ({
  useEmployeeTraining: () => ({ openCatalogueGuide: mocks.openCatalogueGuide }),
}));
vi.mock("@/shared/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api")>()),
  subscribeDataChanges: () => () => undefined,
}));

const service: ServiceCatalogueEntry = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Гитара",
  publicName: null,
  durationMinutes: 60,
  isConsultation: false,
  isArchived: false,
  revision: 1,
  prices: [{ effectiveFrom: "2020-01-01T00:00:00Z", amount: 1200 }],
};
const locksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

function renderPage() {
  return render(
    <CatalogueOfflineProvider>
      <ServicesPage />
      <Notifications appearance="light" />
    </CatalogueOfflineProvider>,
  );
}

async function openNewService() {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Добавить услугу" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Добавить услугу" }));
  return screen.findByRole("dialog", { name: "Новая услуга" });
}

describe("ServicesPage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    mocks.status = "authenticated";
    mocks.role = "superuser";
    mocks.records.clear();
    mocks.get.mockImplementation(async (key: string) => mocks.records.get(key));
    mocks.put.mockImplementation(async (key: string, value: unknown) => {
      mocks.records.set(key, structuredClone(value));
    });
    mocks.remove.mockImplementation(async (key: string) => {
      mocks.records.delete(key);
    });
    let lock = Promise.resolve<unknown>(undefined);
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, optionsOrCallback: unknown, callback?: () => unknown) => {
          const task = lock
            .catch(() => undefined)
            .then(callback ?? (optionsOrCallback as () => unknown));
          lock = task;
          return task;
        },
      },
    });
    mocks.getServices.mockResolvedValue([service]);
    mocks.request.mockImplementation(
      async (callback: (api: object, signal: AbortSignal) => unknown, signal?: AbortSignal) =>
        callback({}, signal ?? new AbortController().signal),
    );
  });

  afterEach(async () => {
    await act(async () => {
      toast.dismiss();
    });
    await waitFor(() => expect(document.querySelector("[data-sonner-toast]")).toBeNull());
    cleanup();
    vi.unstubAllGlobals();
    if (locksDescriptor) Object.defineProperty(navigator, "locks", locksDescriptor);
    else Reflect.deleteProperty(navigator, "locks");
    if (scrollDescriptor)
      Object.defineProperty(HTMLElement.prototype, "scrollTo", scrollDescriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  });

  it("shows immutable price history and the price active at each boundary", async () => {
    const entry = {
      ...service,
      prices: [...service.prices, { effectiveFrom: "2099-01-01T00:00:00Z", amount: 1500 }],
    };
    mocks.getServices.mockResolvedValue([entry]);
    expect(currentServicePrice(entry, Date.parse("2098-12-31T23:59:59Z"))).toBe(1200);
    expect(currentServicePrice(entry, Date.parse("2099-01-01T00:00:00Z"))).toBe(1500);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "История цен: Гитара" }));
    const history = await screen.findByRole("dialog", { name: "Цены · Гитара" });
    expect(within(history).getByText("Запланирована")).toBeTruthy();
    expect(within(history).queryByRole("textbox")).toBeNull();
    expect(within(history).queryByRole("spinbutton")).toBeNull();
  });

  it("confirms archival and queues it offline even with an older cached prohibition", async () => {
    mocks.status = "offline";
    const legacy = {
      ...service,
      canArchive: false,
      archiveBlockedReason: "Архивирование недоступно до подключения занятий, серий и оплат.",
    };
    mocks.getServices.mockResolvedValue([legacy]);
    renderPage();

    const archive = await screen.findByRole("button", {
      name: "Архивировать Гитара",
    });
    await waitFor(() => expect(archive).toHaveProperty("disabled", false));
    fireEvent.click(archive);
    const confirmation = await screen.findByRole("dialog", { name: "Архивировать «Гитара»?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Архивировать" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Архивировать «Гитара»?" })).toBeNull(),
    );
    const queue = mocks.records.get("catalogue-work:queue") as {
      commands: { operation: string; base: ServiceCatalogueEntry; entry: ServiceCatalogueEntry }[];
    };
    expect(queue.commands).toHaveLength(1);
    expect(queue.commands[0]).toMatchObject({
      operation: "archive",
      base: { isArchived: false, revision: 1 },
      entry: { isArchived: true, revision: 1 },
    });
    expect(queue.commands[0]?.entry.prices).toEqual(service.prices);
  });

  it("confirms restoration of an archived service and queues it without changing its history", async () => {
    mocks.status = "offline";
    const archived = {
      ...service,
      isArchived: true,
      canArchive: false,
      archiveBlockedReason: "Архивирование недоступно.",
    };
    mocks.getServices.mockResolvedValue([archived]);
    renderPage();

    const state = await screen.findByRole("combobox", { name: "Состояние услуг" });
    fireEvent.click(state);
    const archivedOption = await screen.findByRole("option", { name: "Архив" });
    fireEvent.pointerDown(archivedOption, { pointerType: "mouse" });
    fireEvent.click(archivedOption);
    fireEvent.click(await screen.findByRole("button", { name: "Восстановить Гитара" }));

    const confirmation = await screen.findByRole("dialog", { name: "Восстановить «Гитара»?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Восстановить" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Восстановить «Гитара»?" })).toBeNull(),
    );

    const queue = mocks.records.get("catalogue-work:queue") as {
      commands: { operation: string; base: ServiceCatalogueEntry; entry: ServiceCatalogueEntry }[];
    };
    expect(queue.commands).toHaveLength(1);
    expect(queue.commands[0]).toMatchObject({
      operation: "restore",
      base: { isArchived: true },
      entry: { isArchived: false },
    });
    expect(queue.commands[0]?.entry.prices).toEqual(archived.prices);
    expect(mocks.createService).not.toHaveBeenCalled();
    expect(mocks.updateService).not.toHaveBeenCalled();
  });

  it("keeps an unfinished service draft after closing and reopening the page", async () => {
    const view = renderPage();
    const form = await openNewService();
    fireEvent.change(within(form).getByRole("textbox", { name: /Название/ }), {
      target: { value: "Вокал" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.unmount();
    renderPage();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Продолжить черновик" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Продолжить черновик" }));
    const reopened = await screen.findByRole("dialog", { name: "Новая услуга" });
    expect(within(reopened).getByRole("textbox", { name: /Название/ })).toHaveProperty(
      "value",
      "Вокал",
    );
    expect(mocks.createService).not.toHaveBeenCalled();
  });

  it("queues a service without a fabricated price timestamp while offline", async () => {
    mocks.status = "offline";
    renderPage();
    const form = await openNewService();
    fireEvent.change(within(form).getByRole("textbox", { name: /Название/ }), {
      target: { value: "Вокал" },
    });
    fireEvent.change(within(form).getByRole("textbox", { name: "Начальная цена, ₽" }), {
      target: { value: "900" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const queue = mocks.records.get("catalogue-work:queue") as {
      commands: { initialPrice: number; entry: ServiceCatalogueEntry }[];
    };
    expect(queue.commands).toHaveLength(1);
    expect(queue.commands[0]?.initialPrice).toBe(900);
    expect(queue.commands[0]?.entry.durationMinutes).toBe(60);
    expect(queue.commands[0]?.entry.prices).toEqual([]);
    expect(mocks.createService).not.toHaveBeenCalled();
  });

  it("preserves an exact clock duration in an offline service command", async () => {
    mocks.status = "offline";
    renderPage();
    const form = await openNewService();
    fireEvent.change(within(form).getByRole("textbox", { name: /Название/ }), {
      target: { value: "Вокал" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Минуты: 15" }));
    fireEvent.click(within(form).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const queue = mocks.records.get("catalogue-work:queue") as {
      commands: { entry: ServiceCatalogueEntry }[];
    };
    expect(queue.commands[0]?.entry.durationMinutes).toBe(75);
  });

  it("queues a future price in UTC from Moscow local time", async () => {
    mocks.status = "offline";
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Назначить цену: Гитара" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Назначить цену: Гитара" }));
    const form = await screen.findByRole("dialog", { name: "Новая цена · Гитара" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Цена, ₽" }), {
      target: { value: "1500" },
    });
    const date = within(form).getByRole("textbox", { name: "Действует с: дата" });
    fireEvent.change(date, { target: { value: "01.01.2099" } });
    fireEvent.blur(date);
    const time = within(form).getByRole("textbox", { name: "Действует с: время" });
    fireEvent.change(time, { target: { value: "12:30" } });
    fireEvent.blur(time);
    fireEvent.click(within(form).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const queue = mocks.records.get("catalogue-work:queue") as {
      commands: { servicePrice: { amount: number; effectiveFrom: string } }[];
    };
    expect(queue.commands[0]?.servicePrice).toEqual({
      amount: 1500,
      effectiveFrom: "2099-01-01T09:30:00.000Z",
    });
    expect(mocks.scheduleServicePrice).not.toHaveBeenCalled();
  });

  it("keeps a past price out of the offline queue", async () => {
    mocks.status = "offline";
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Назначить цену: Гитара" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Назначить цену: Гитара" }));
    const dialog = await screen.findByRole("dialog", { name: "Новая цена · Гитара" });
    const date = within(dialog).getByRole("textbox", {
      name: "Действует с: дата",
    }) as HTMLInputElement;
    fireEvent.change(date, { target: { value: "01.01.2020" } });
    fireEvent.blur(date);
    fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));

    expect(date.validity.valid).toBe(false);
    expect(await screen.findByText("Введите допустимую дату в формате ДД.ММ.ГГГГ.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Новая цена · Гитара" })).toBeTruthy();
    const queue = mocks.records.get("catalogue-work:queue") as { commands: unknown[] } | undefined;
    expect(queue?.commands ?? []).toEqual([]);
    expect(mocks.scheduleServicePrice).not.toHaveBeenCalled();
  });

  it("allows enabling consultation at the current zero price despite paid history", async () => {
    mocks.status = "offline";
    mocks.getServices.mockResolvedValue([
      {
        ...service,
        prices: [...service.prices, { effectiveFrom: "2021-01-01T00:00:00Z", amount: 0 }],
      },
    ]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Изменить Гитара" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Изменить Гитара" }));
    const dialog = await screen.findByRole("dialog", { name: "Изменить · Гитара" });
    const consultation = within(dialog).getByRole("combobox", { name: "Консультация" });
    expect(consultation).toHaveProperty("disabled", false);
    fireEvent.click(consultation);
    const yesOption = await screen.findByRole("option", { name: "Да" });
    fireEvent.pointerDown(yesOption, { pointerType: "mouse" });
    fireEvent.click(yesOption);
    fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.records.get("catalogue-work:queue")).toMatchObject({
      commands: [
        {
          operation: "update",
          entry: {
            isConsultation: true,
            prices: [service.prices[0], { effectiveFrom: "2021-01-01T00:00:00Z", amount: 0 }],
          },
        },
      ],
    });
  });

  it("disables price changes for a consultation", async () => {
    mocks.getServices.mockResolvedValue([
      {
        ...service,
        isConsultation: true,
        prices: [{ effectiveFrom: "2020-01-01T00:00:00Z", amount: 0 }],
      },
    ]);
    renderPage();
    expect(await screen.findByRole("button", { name: "Назначить цену: Гитара" })).toHaveProperty(
      "disabled",
      true,
    );
    const trigger = screen.getByRole("button", { name: "Назначить цену: Гитара" }).parentElement;
    if (!trigger) throw new Error("Expected disabled tooltip wrapper");
    expect(trigger.tagName).toBe("SPAN");
    expect(trigger.tabIndex).toBe(0);
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => trigger.focus());
    expect(document.activeElement).toBe(trigger);
    expect(await screen.findByRole("tooltip")).toHaveProperty(
      "textContent",
      "Консультация бесплатна",
    );
  });

  it("explains why a service with a paid current price cannot become a consultation", async () => {
    renderPage();
    const edit = await screen.findByRole("button", { name: "Изменить Гитара" });
    await waitFor(() => expect(edit).toHaveProperty("disabled", false));
    fireEvent.click(edit);
    const dialog = await screen.findByRole("dialog", { name: "Изменить · Гитара" });
    const consultation = within(dialog).getByRole("combobox", { name: "Консультация" });
    expect(consultation).toHaveProperty("disabled", true);
    if (!consultation.parentElement) throw new Error("Expected disabled tooltip wrapper");
    const trigger = consultation.parentElement;
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => trigger.focus());
    expect(await screen.findByRole("tooltip")).toHaveProperty(
      "textContent",
      "Текущая цена больше нуля",
    );
  });
});
