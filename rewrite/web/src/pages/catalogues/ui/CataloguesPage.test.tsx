import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogueOfflineProvider } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { ApiError } from "@/shared/api";
import { Notifications } from "@/shared/ui/notifications";
import { CataloguesPage } from "./CataloguesPage";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  getClientSources: vi.fn(),
  getContactKinds: vi.fn(),
  getExpenseCategories: vi.fn(),
  createClientSource: vi.fn(),
  createContactKind: vi.fn(),
  createExpenseCategory: vi.fn(),
  updateClientSource: vi.fn(),
  updateContactKind: vi.fn(),
  updateExpenseCategory: vi.fn(),
  deleteClientSource: vi.fn(),
  deleteContactKind: vi.fn(),
  deleteExpenseCategory: vi.fn(),
  setContactKindArchived: vi.fn(),
  openCatalogueGuide: vi.fn(),
  repeatRequest: false,
  dataListeners: new Set<() => void>(),
  records: new Map<string, unknown>(),
  get: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
  status: "authenticated",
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
    staff: { role: "superuser", staffId: "staff-a" },
    status: mocks.status,
    request: mocks.request,
  }),
}));

vi.mock("@/entities/catalogues/api/cataloguesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/catalogues/api/cataloguesApi")>()),
  getClientSources: mocks.getClientSources,
  getContactKinds: mocks.getContactKinds,
  getExpenseCategories: mocks.getExpenseCategories,
  createClientSource: mocks.createClientSource,
  createContactKind: mocks.createContactKind,
  createExpenseCategory: mocks.createExpenseCategory,
  updateClientSource: mocks.updateClientSource,
  updateContactKind: mocks.updateContactKind,
  updateExpenseCategory: mocks.updateExpenseCategory,
  deleteClientSource: mocks.deleteClientSource,
  deleteContactKind: mocks.deleteContactKind,
  deleteExpenseCategory: mocks.deleteExpenseCategory,
  setContactKindArchived: mocks.setContactKindArchived,
}));

vi.mock("@/features/employee-training", () => ({
  useEmployeeTraining: () => ({ openCatalogueGuide: mocks.openCatalogueGuide }),
}));

vi.mock("@/shared/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api")>()),
  subscribeDataChanges: (listener: () => void) => {
    mocks.dataListeners.add(listener);
    return () => mocks.dataListeners.delete(listener);
  },
}));

const sources = [
  { id: "10000000-0000-4000-8000-000000000001", name: "Рекомендация", isUsed: false },
];
const kinds = [
  {
    id: "20000000-0000-4000-8000-000000000001",
    name: "Телефон",
    format: "phone" as const,
    conversion: "phone" as const,
    icon: "phone" as const,
    isArchived: false,
    hasBeenUsed: true,
  },
];
const expenseCategories = [
  { id: "30000000-0000-4000-8000-000000000001", name: "Аренда", isUsed: true },
];
const locksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");

function renderPage(path = "/catalogues/client-sources") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <CatalogueOfflineProvider>
        <CataloguesPage />
        <Notifications appearance="light" />
      </CatalogueOfflineProvider>
    </MemoryRouter>,
  );
}

describe("CataloguesPage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.repeatRequest = false;
    mocks.status = "authenticated";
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
          const work = callback ?? (optionsOrCallback as () => unknown);
          const task = lock.catch(() => undefined).then(work);
          lock = task;
          return task;
        },
      },
    });
    mocks.dataListeners.clear();
    mocks.getClientSources.mockResolvedValue(sources);
    mocks.getContactKinds.mockResolvedValue([]);
    mocks.getExpenseCategories.mockResolvedValue(expenseCategories);
    mocks.createClientSource.mockResolvedValue(undefined);
    mocks.request.mockImplementation(
      async (callback: (api: object, signal: AbortSignal) => unknown, signal?: AbortSignal) => {
        const result = await callback({}, signal ?? new AbortController().signal);
        if (mocks.repeatRequest) await callback({}, signal ?? new AbortController().signal);
        return result;
      },
    );
  });

  afterEach(() => {
    cleanup();
    if (locksDescriptor) Object.defineProperty(navigator, "locks", locksDescriptor);
    else Reflect.deleteProperty(navigator, "locks");
  });

  it("shows the selected catalogue and refreshes it after a data change", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "Источники клиентов" })).toBeTruthy();
    expect(await screen.findByRole("row", { name: /Рекомендация/ })).toBeTruthy();

    await act(async () => {
      for (const listener of mocks.dataListeners) listener();
    });

    expect(mocks.getClientSources).toHaveBeenCalledTimes(2);
  });

  it("reuses a create command id when the request callback is retried", async () => {
    mocks.repeatRequest = true;
    renderPage();

    await screen.findByRole("row", { name: /Рекомендация/ });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Добавить источник" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Добавить источник" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Название"), {
      target: { value: "Сайт" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(mocks.createClientSource).toHaveBeenCalledTimes(2));
    const [first] = required(mocks.createClientSource.mock.calls[0]).slice(2);
    const [second] = required(mocks.createClientSource.mock.calls[1]).slice(2);
    expect(first).toEqual(second);
    expect(first.commandId).toBeTruthy();
    expect(first.id).toBeTruthy();
  });

  it("submits an edited source with the version that was loaded", async () => {
    renderPage();

    await screen.findByRole("row", { name: /Рекомендация/ });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Изменить Рекомендация" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Изменить Рекомендация" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Название"), {
      target: { value: "Сайт" },
    });
    fireEvent.submit(required(dialog.querySelector("form")));

    await waitFor(() => expect(mocks.updateClientSource).toHaveBeenCalledOnce());
    expect(required(mocks.updateClientSource.mock.calls[0])[2]).toMatchObject({
      id: required(sources[0]).id,
      name: "Сайт",
      expectedName: "Рекомендация",
    });
  });

  it("opens the page guide from help", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Помощь" }));

    expect(mocks.openCatalogueGuide).toHaveBeenCalledOnce();
  });

  it("requires explicit confirmation before deleting a catalogue row", async () => {
    renderPage();
    const remove = await screen.findByRole("button", { name: "Удалить Рекомендация" });
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));

    fireEvent.click(remove);
    const popup = await screen.findByRole("dialog", { name: "Удалить «Рекомендация»?" });
    expect(mocks.deleteClientSource).not.toHaveBeenCalled();
    fireEvent.click(within(popup).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.deleteClientSource).not.toHaveBeenCalled();

    fireEvent.click(remove);
    const confirmation = await screen.findByRole("dialog", { name: "Удалить «Рекомендация»?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Удалить" }));

    await waitFor(() => expect(mocks.deleteClientSource).toHaveBeenCalledOnce());
  });

  it("disables deletion for an expense category with historical usage", async () => {
    renderPage("/catalogues/expense-categories");

    expect(await screen.findByRole("heading", { name: "Категории расходов" })).toBeTruthy();
    const remove = await screen.findByRole("button", {
      name: "Удаление недоступно: категория уже использовалась",
    });
    expect(remove).toHaveProperty("disabled", true);
    expect(remove.getAttribute("title")).toBe("Категория уже использовалась");
    expect(mocks.deleteExpenseCategory).not.toHaveBeenCalled();
  });

  it("queues a new expense category and sends it through the catalogue API", async () => {
    renderPage("/catalogues/expense-categories");

    const create = await screen.findByRole("button", { name: "Добавить категорию" });
    await waitFor(() => expect(create).toHaveProperty("disabled", false));
    fireEvent.click(create);
    fireEvent.change(await screen.findByLabelText("Название"), {
      target: { value: "Материалы" },
    });
    fireEvent.submit(required(screen.getByRole("dialog").querySelector("form")));

    await waitFor(() => expect(mocks.createExpenseCategory).toHaveBeenCalledOnce());
    expect(required(mocks.createExpenseCategory.mock.calls[0])[2]).toMatchObject({
      name: "Материалы",
      id: expect.any(String),
      commandId: expect.any(String),
    });
  });

  it("archives a contact kind with its expected current state", async () => {
    mocks.getContactKinds.mockResolvedValue(kinds);
    renderPage("/catalogues/contact-kinds");

    const archive = await screen.findByRole("button", { name: "Архивировать Телефон" });
    await waitFor(() => expect(archive).toHaveProperty("disabled", false));
    fireEvent.click(archive);

    await waitFor(() => expect(mocks.setContactKindArchived).toHaveBeenCalledOnce());
    const call = required(mocks.setContactKindArchived.mock.calls[0]);
    expect(call[2]).toBe(required(kinds[0]).id);
    expect(call[4]).toBe(true);
    expect(call[5]).toBe(false);
  });

  it("keeps the format field disabled after a contact kind has been used", async () => {
    mocks.getContactKinds.mockResolvedValue(kinds);
    renderPage("/catalogues/contact-kinds");

    const edit = await screen.findByRole("button", { name: "Изменить Телефон" });
    await waitFor(() => expect(edit).toHaveProperty("disabled", false));
    fireEvent.click(edit);

    expect(await screen.findByRole("combobox", { name: "Формат контакта" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("combobox", { name: "Иконка типа контакта" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("combobox", { name: "Преобразование контакта" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("resets an incompatible conversion when the format changes before use", async () => {
    renderPage("/catalogues/contact-kinds");
    const create = await screen.findByRole("button", { name: "Добавить вид контакта" });
    await waitFor(() => expect(create).toHaveProperty("disabled", false));
    fireEvent.click(create);

    const format = await screen.findByRole("combobox", { name: "Формат контакта" });
    expect(screen.getByRole("combobox", { name: "Преобразование контакта" }).textContent).toContain(
      "Телефон",
    );
    fireEvent.click(format);
    const email = await screen.findByRole("option", { name: "Email" });
    fireEvent.pointerDown(email, { pointerType: "mouse" });
    fireEvent.click(email);

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Преобразование контакта" }).textContent,
      ).toContain("Email"),
    );
  });

  it("restores a draft after the page is reopened without submitting it", async () => {
    const page = renderPage();
    const create = await screen.findByRole("button", { name: "Добавить источник" });
    await waitFor(() => expect(create).toHaveProperty("disabled", false));
    fireEvent.click(create);
    fireEvent.change(await screen.findByLabelText("Название"), { target: { value: "Выставка" } });
    await waitFor(() =>
      expect(mocks.records.get("catalogue-work:draft:client-sources")).toMatchObject({
        name: "Выставка",
      }),
    );

    page.unmount();
    renderPage();
    const resume = await screen.findByRole("button", { name: "Продолжить черновик" });
    await waitFor(() => expect(resume).toHaveProperty("disabled", false));
    fireEvent.click(resume);

    expect(await screen.findByLabelText("Название")).toHaveProperty("value", "Выставка");
    expect(mocks.createClientSource).not.toHaveBeenCalled();
  });

  it("keeps an offline create queued across remounts and sends it after reconnecting", async () => {
    mocks.status = "offline";
    mocks.records.set("server-cache:catalogues:client-sources", {
      schemaVersion: 1,
      receivedAt: 1,
      value: sources,
    });
    mocks.getClientSources.mockRejectedValue(new ApiError("Нет связи"));
    const page = renderPage();
    const create = await screen.findByRole("button", { name: "Добавить источник" });
    await waitFor(() => expect(create).toHaveProperty("disabled", false));
    fireEvent.click(create);
    fireEvent.change(await screen.findByLabelText("Название"), { target: { value: "Выставка" } });
    fireEvent.submit(required(screen.getByRole("dialog").querySelector("form")));
    await screen.findByRole("row", { name: /Выставка.*В очереди/ });
    expect(mocks.createClientSource).not.toHaveBeenCalled();
    const saved = structuredClone(mocks.records.get("catalogue-work:queue"));

    page.unmount();
    mocks.status = "authenticated";
    mocks.getClientSources.mockResolvedValue(sources);
    renderPage();

    await waitFor(() => expect(mocks.createClientSource).toHaveBeenCalledOnce());
    expect(saved).toMatchObject({
      commands: [{ commandId: required(mocks.createClientSource.mock.calls[0])[2].commandId }],
    });
    await waitFor(() =>
      expect(mocks.records.get("catalogue-work:queue")).toMatchObject({ commands: [] }),
    );
  });

  it("keeps the draft and does not send a command when the queue cannot be written", async () => {
    mocks.put.mockImplementation(async (key: string, value: unknown) => {
      if (key === "catalogue-work:queue") throw new Error("Storage unavailable");
      mocks.records.set(key, structuredClone(value));
    });
    renderPage();
    const create = await screen.findByRole("button", { name: "Добавить источник" });
    await waitFor(() => expect(create).toHaveProperty("disabled", false));
    fireEvent.click(create);
    fireEvent.change(await screen.findByLabelText("Название"), { target: { value: "Выставка" } });
    fireEvent.submit(required(screen.getByRole("dialog").querySelector("form")));

    await screen.findByText("Storage unavailable");
    expect(mocks.records.get("catalogue-work:draft:client-sources")).toMatchObject({
      name: "Выставка",
    });
    expect(mocks.createClientSource).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Название")).toHaveProperty("value", "Выставка");
  });

  it("shows a conflict and reloads the current entry after the user discards it", async () => {
    mocks.updateClientSource.mockRejectedValue(new ApiError("Конфликт", 409));
    renderPage();
    const edit = await screen.findByRole("button", { name: "Изменить Рекомендация" });
    await waitFor(() => expect(edit).toHaveProperty("disabled", false));
    fireEvent.click(edit);
    fireEvent.change(await screen.findByLabelText("Название"), { target: { value: "Выставка" } });
    fireEvent.submit(required(screen.getByRole("dialog").querySelector("form")));
    const discard = await screen.findByRole("button", { name: "Отказаться от изменения" });
    await waitFor(() => expect(discard).toHaveProperty("disabled", false));

    fireEvent.click(discard);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Отказаться" }));

    await screen.findByRole("row", { name: /Рекомендация/ });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Очередь изменений" })).toBeNull(),
    );
    expect(mocks.updateClientSource).toHaveBeenCalledOnce();
  });
});
