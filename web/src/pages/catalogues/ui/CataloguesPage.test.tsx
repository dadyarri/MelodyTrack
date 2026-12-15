import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogueOfflineProvider } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { ApiError } from "@/shared/api";
import { Notifications } from "@/shared/ui/notifications";
import { SyncStatusMenu } from "@/widgets/sync-status/ui/SyncStatusMenu";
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
  getRooms: vi.fn(),
  createClientSource: vi.fn(),
  createContactKind: vi.fn(),
  createExpenseCategory: vi.fn(),
  updateClientSource: vi.fn(),
  updateContactKind: vi.fn(),
  updateExpenseCategory: vi.fn(),
  deleteClientSource: vi.fn(),
  deleteContactKind: vi.fn(),
  deleteExpenseCategory: vi.fn(),
  archiveExpenseCategory: vi.fn(),
  restoreExpenseCategory: vi.fn(),
  createRoom: vi.fn(),
  updateRoom: vi.fn(),
  deleteRoom: vi.fn(),
  archiveRoom: vi.fn(),
  restoreRoom: vi.fn(),
  setContactKindArchived: vi.fn(),
  openCatalogueGuide: vi.fn(),
  repeatRequest: false,
  dataListeners: new Set<() => void>(),
  records: new Map<string, unknown>(),
  get: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
  status: "authenticated",
  role: "superuser",
  permissions: [{ permission: "cataloguesManage", allowed: true }],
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

vi.mock("@/features/payment-offline", () => ({
  usePaymentOffline: () => ({
    ready: true,
    syncing: false,
    error: null,
    commands: [],
    retry: vi.fn(),
    discard: vi.fn(),
  }),
}));

vi.mock("@/features/calendar-offline", () => ({
  useCalendarOffline: () => ({ pending: [], unknownCommand: null }),
}));

vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    staff: {
      role: mocks.role,
      staffId: "staff-a",
      permissions: mocks.permissions,
    },
    status: mocks.status,
    request: mocks.request,
  }),
}));

vi.mock("@/entities/catalogues/api/cataloguesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/entities/catalogues/api/cataloguesApi")>()),
  getClientSources: mocks.getClientSources,
  getContactKinds: mocks.getContactKinds,
  getExpenseCategories: mocks.getExpenseCategories,
  getRooms: mocks.getRooms,
  createClientSource: mocks.createClientSource,
  createContactKind: mocks.createContactKind,
  createExpenseCategory: mocks.createExpenseCategory,
  updateClientSource: mocks.updateClientSource,
  updateContactKind: mocks.updateContactKind,
  updateExpenseCategory: mocks.updateExpenseCategory,
  deleteClientSource: mocks.deleteClientSource,
  deleteContactKind: mocks.deleteContactKind,
  deleteExpenseCategory: mocks.deleteExpenseCategory,
  archiveExpenseCategory: mocks.archiveExpenseCategory,
  restoreExpenseCategory: mocks.restoreExpenseCategory,
  setContactKindArchived: mocks.setContactKindArchived,
  createRoom: mocks.createRoom,
  updateRoom: mocks.updateRoom,
  deleteRoom: mocks.deleteRoom,
  archiveRoom: mocks.archiveRoom,
  restoreRoom: mocks.restoreRoom,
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
  {
    id: "30000000-0000-4000-8000-000000000001",
    name: "Аренда",
    isUsed: true,
    isArchived: false,
  },
];
const locksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");

function renderPage(path = "/catalogues/client-sources") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <CatalogueOfflineProvider>
        <SyncStatusMenu />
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
    mocks.role = "superuser";
    mocks.permissions = [{ permission: "cataloguesManage", allowed: true }];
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
    mocks.getRooms.mockResolvedValue([]);
    mocks.restoreRoom.mockResolvedValue(undefined);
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

  it("archives and restores a used client source through the state filter", async () => {
    mocks.status = "offline";
    mocks.getClientSources.mockResolvedValue([{ ...required(sources[0]), isUsed: true }]);
    renderPage();

    expect(await screen.findByRole("row", { name: /Рекомендация/ })).toBeTruthy();
    expect(screen.getByText("Активен")).toBeTruthy();
    const archive = screen.getByRole("button", { name: "Архивировать Рекомендация" });
    await waitFor(() => expect(archive).toHaveProperty("disabled", false));
    fireEvent.click(archive);
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Архивировать «Рекомендация»?" })).getByRole(
        "button",
        { name: "Архивировать" },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Архивировать Рекомендация" })).toBeNull(),
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Состояние источников клиентов" }));
    const option = await screen.findByRole("option", { name: "Архив" });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    const restore = await screen.findByRole("button", { name: "Восстановить Рекомендация" });
    fireEvent.click(restore);

    await waitFor(() => {
      const queue = mocks.records.get("catalogue-work:queue") as {
        commands: { operation: string; entry: { isArchived?: boolean; isUsed: boolean } }[];
      };
      expect(queue.commands.map((command) => command.operation)).toEqual(["archive", "restore"]);
      expect(queue.commands[0]?.entry).toMatchObject({ isArchived: true, isUsed: true });
      expect(queue.commands[1]?.entry).toMatchObject({ isArchived: false, isUsed: true });
    });
  });

  it("lets an archived room restore resolve a name conflict by removing and retrying with a rename", async () => {
    const archivedRoom = {
      id: "40000000-0000-4000-8000-000000000001",
      name: "Большой зал",
      comment: "Второй этаж",
      isUsed: true,
      isArchived: true,
    };
    mocks.getRooms.mockResolvedValue([archivedRoom]);
    mocks.restoreRoom.mockRejectedValueOnce(new ApiError("duplicate room", 409));
    renderPage("/catalogues/rooms");

    expect(await screen.findByRole("heading", { name: "Помещения" })).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "Состояние помещений" }));
    const archived = await screen.findByRole("option", { name: "Архив" });
    fireEvent.pointerDown(archived, { pointerType: "mouse" });
    fireEvent.click(archived);
    fireEvent.click(await screen.findByRole("button", { name: "Восстановить Большой зал" }));

    const restoreDialog = await screen.findByRole("dialog", { name: "Восстановить помещение" });
    expect(within(restoreDialog).getByText(/Снятые ранее назначения не вернутся/)).toBeTruthy();
    fireEvent.change(within(restoreDialog).getByLabelText("Название"), {
      target: { value: "Большой зал 2" },
    });
    fireEvent.click(within(restoreDialog).getByRole("button", { name: "Восстановить" }));

    fireEvent.click(
      await screen.findByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    const queue = await screen.findByRole("dialog", { name: "Синхронизация" });
    expect(within(queue).getByText(/Проверьте название помещения/)).toBeTruthy();
    fireEvent.click(within(queue).getByRole("button", { name: "Отказаться от изменения" }));
    fireEvent.click(await screen.findByRole("button", { name: "Отказаться" }));
    await within(queue).findByText("Нет ожидающих изменений");
    fireEvent.click(within(queue).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        (screen.getByRole("button", { name: "Восстановить Большой зал" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Восстановить Большой зал" }));
    const retryDialog = await screen.findByRole("dialog", { name: "Восстановить помещение" });
    fireEvent.change(within(retryDialog).getByLabelText("Название"), {
      target: { value: "Большой зал 2" },
    });
    fireEvent.click(within(retryDialog).getByRole("button", { name: "Восстановить" }));

    await waitFor(() => expect(mocks.restoreRoom).toHaveBeenCalledTimes(2));
    expect(mocks.restoreRoom.mock.calls[1]?.[2]).toBe(archivedRoom.id);
    expect(mocks.restoreRoom.mock.calls[1]?.[3]).toMatchObject({
      expectedName: archivedRoom.name,
      expectedComment: archivedRoom.comment,
      expectedIsArchived: true,
      name: "Большой зал 2",
      comment: archivedRoom.comment,
    });
  });

  it("allows a staff member with CataloguesManage to create a room through the offline queue", async () => {
    mocks.role = "teacher";
    mocks.status = "offline";
    renderPage("/catalogues/rooms");

    expect(await screen.findByRole("heading", { name: "Помещения" })).toBeTruthy();
    const add = await screen.findByRole("button", { name: "Добавить помещение" });
    fireEvent.click(add);
    const dialog = await screen.findByRole("dialog", { name: "Новое помещение" });
    fireEvent.change(within(dialog).getByLabelText("Название"), {
      target: { value: "Малый зал" },
    });
    fireEvent.change(within(dialog).getByLabelText("Комментарий"), {
      target: { value: "Первый этаж" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const queue = mocks.records.get("catalogue-work:queue") as {
        commands: {
          type: string;
          operation: string;
          entry: { name: string; comment: string | null };
        }[];
      };
      expect(queue.commands).toHaveLength(1);
      expect(queue.commands[0]).toMatchObject({
        type: "rooms",
        operation: "create",
        entry: { name: "Малый зал", comment: "Первый этаж" },
      });
    });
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

  it.each([
    {
      path: "/catalogues/client-sources",
      name: "Рекомендация",
      operation: "deleteClientSource" as const,
    },
    {
      path: "/catalogues/expense-categories",
      name: "Аренда",
      operation: "deleteExpenseCategory" as const,
    },
  ])(
    "requires explicit confirmation before deleting a row in $path",
    async ({ path, name, operation }) => {
      mocks.getExpenseCategories.mockResolvedValue(
        expenseCategories.map((entry) => ({ ...entry, isUsed: false })),
      );
      renderPage(path);
      const remove = await screen.findByRole("button", { name: `Удалить ${name}` });
      await waitFor(() => expect(remove).toHaveProperty("disabled", false));

      fireEvent.click(remove);
      const popup = await screen.findByRole("dialog", { name: `Удалить «${name}»?` });
      expect(mocks[operation]).not.toHaveBeenCalled();
      fireEvent.click(within(popup).getByRole("button", { name: "Отмена" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mocks[operation]).not.toHaveBeenCalled();

      fireEvent.click(remove);
      const confirmation = await screen.findByRole("dialog", { name: `Удалить «${name}»?` });
      fireEvent.click(within(confirmation).getByRole("button", { name: "Удалить" }));

      await waitFor(() => expect(mocks[operation]).toHaveBeenCalledOnce());
    },
  );

  it("disables deletion for an expense category with historical usage", async () => {
    renderPage("/catalogues/expense-categories");

    expect(await screen.findByRole("heading", { name: "Категории расходов" })).toBeTruthy();
    const remove = await screen.findByRole("button", {
      name: "Удаление недоступно: категория уже использовалась",
    });
    expect(remove).toHaveProperty("disabled", true);
    act(() => remove.parentElement?.focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe("категория уже использовалась");
    expect(mocks.deleteExpenseCategory).not.toHaveBeenCalled();
  });

  it("archives a used category offline and restores it from the archive filter", async () => {
    mocks.status = "offline";
    renderPage("/catalogues/expense-categories");
    const archive = await screen.findByRole("button", { name: "Архивировать Аренда" });
    await waitFor(() => expect(archive).toHaveProperty("disabled", false));
    fireEvent.click(archive);
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Архивировать «Аренда»?" })).getByRole(
        "button",
        { name: "Архивировать" },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Архивировать Аренда" })).toBeNull(),
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Состояние категорий расходов" }));
    const option = await screen.findByRole("option", { name: "Архив" });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    fireEvent.click(await screen.findByRole("button", { name: "Восстановить Аренда" }));

    await waitFor(() => {
      const queue = mocks.records.get("catalogue-work:queue") as {
        commands: { operation: string; entry: { isArchived: boolean; isUsed: boolean } }[];
      };
      expect(queue.commands.map((command) => command.operation)).toEqual(["archive", "restore"]);
      expect(queue.commands[1]?.entry).toMatchObject({ isArchived: false, isUsed: true });
    });
    expect(mocks.archiveExpenseCategory).not.toHaveBeenCalled();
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

  it.each([
    { path: "/catalogues/client-sources", name: "Рекомендация" },
    { path: "/catalogues/expense-categories", name: "Аренда" },
    { path: "/catalogues/contact-kinds", name: "Телефон" },
  ])(
    "keeps the row and queue unchanged when archiving is cancelled in $path",
    async ({ path, name }) => {
      mocks.status = "offline";
      mocks.getContactKinds.mockResolvedValue(kinds);
      renderPage(path);
      const archive = await screen.findByRole("button", { name: `Архивировать ${name}` });
      await waitFor(() => expect(archive).toHaveProperty("disabled", false));

      fireEvent.click(archive);
      const confirmation = await screen.findByRole("dialog", { name: `Архивировать «${name}»?` });
      const queueBeforeCancel = mocks.records.get("catalogue-work:queue") as
        | { commands: unknown[] }
        | undefined;
      expect(queueBeforeCancel?.commands ?? []).toEqual([]);
      fireEvent.click(within(confirmation).getByRole("button", { name: "Отмена" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByRole("button", { name: `Архивировать ${name}` })).toBeTruthy();
      const queueAfterCancel = mocks.records.get("catalogue-work:queue") as
        | { commands: unknown[] }
        | undefined;
      expect(queueAfterCancel?.commands ?? []).toEqual([]);
    },
  );

  it("archives a contact kind with its expected current state", async () => {
    mocks.getContactKinds.mockResolvedValue(kinds);
    renderPage("/catalogues/contact-kinds");

    const archive = await screen.findByRole("button", { name: "Архивировать Телефон" });
    await waitFor(() => expect(archive).toHaveProperty("disabled", false));
    fireEvent.click(archive);

    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Архивировать «Телефон»?" })).getByRole(
        "button",
        { name: "Архивировать" },
      ),
    );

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
    const row = await screen.findByRole("row", { name: /Выставка/ });
    expect(within(row).queryByText("В очереди")).toBeNull();
    expect(screen.queryByText("Ожидает отправки.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Синхронизация: Нет подключения" }));
    await screen.findByText("Ожидает отправки.");
    expect(screen.queryByRole("region", { name: "Очередь изменений" })).toBeNull();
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
    await waitFor(() => expect(screen.queryByLabelText("Название")).toBeNull());
    fireEvent.click(
      await screen.findByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    const discard = await screen.findByRole("button", { name: "Отказаться от изменения" });
    await waitFor(() => expect(discard).toHaveProperty("disabled", false));

    fireEvent.click(discard);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Отказаться от изменения «Выставка»?" })).getByRole(
        "button",
        { name: "Отказаться" },
      ),
    );

    const panel = screen.getByRole("dialog", { name: "Синхронизация" });
    await within(panel).findByText("Нет ожидающих изменений");
    fireEvent.click(within(panel).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Синхронизация" })).toBeNull());
    await screen.findByRole("row", { name: /Рекомендация/ });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Очередь изменений" })).toBeNull(),
    );
    expect(mocks.updateClientSource).toHaveBeenCalledOnce();
  });
});
