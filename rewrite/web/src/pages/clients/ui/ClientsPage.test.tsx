import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineStorageContextValue } from "@/entities/offline-storage";
import { PaymentOfflineProvider } from "@/features/payment-offline";
import { applicationApi } from "@/shared/api";
import { Notifications } from "@/shared/ui/notifications";
import { ClientsPage } from "./ClientsPage";

const RoutedChildrenContext = createContext<ReactNode>(null);

function RoutedChildren() {
  return (
    <>
      <PaymentOfflineProvider>{useContext(RoutedChildrenContext)}</PaymentOfflineProvider>
      <Notifications appearance="light" />
    </>
  );
}

function RouterTestWrapper({ children }: { children: ReactNode }) {
  const [router] = useState(() =>
    createMemoryRouter([{ path: "*", element: <RoutedChildren /> }], {
      initialEntries: ["/clients"],
    }),
  );
  return (
    <RoutedChildrenContext.Provider value={children}>
      <RouterProvider router={router} />
    </RoutedChildrenContext.Provider>
  );
}

function render(ui: ReactNode) {
  return renderUi(ui, { wrapper: RouterTestWrapper });
}

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  openTraining: vi.fn(),
  storage: null as OfflineStorageContextValue | null,
  permissions: [
    { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
  ],
}));
vi.mock("@/entities/offline-storage", () => ({
  useOfflineStorage: () => mocks.storage,
}));
const dataChanges = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock("@/shared/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api")>()),
  subscribeDataChanges: (listener: () => void) => {
    dataChanges.listeners.add(listener);
    return () => dataChanges.listeners.delete(listener);
  },
}));
vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    request: mocks.request,
    staff: {
      staffId: "staff-a",
      permissions: mocks.permissions,
    },
  }),
}));
vi.mock("@/features/employee-training", () => ({
  useEmployeeTraining: () => ({ openClientGuide: mocks.openTraining }),
}));

const ids = {
  client: "10000000-0000-4000-8000-000000000001",
  source: "20000000-0000-4000-8000-000000000001",
  phone: "30000000-0000-4000-8000-000000000001",
  email: "30000000-0000-4000-8000-000000000002",
  link: "30000000-0000-4000-8000-000000000003",
  phoneKind: "40000000-0000-4000-8000-000000000001",
  emailKind: "40000000-0000-4000-8000-000000000002",
  linkKind: "40000000-0000-4000-8000-000000000003",
  lastAppointment: "50000000-0000-4000-8000-000000000001",
  nextAppointment: "50000000-0000-4000-8000-000000000002",
};

const client = {
  id: ids.client,
  firstName: "Анна",
  lastName: "Тестова",
  middleName: null,
  birthdate: "2001-05-06",
  sourceId: ids.source,
  sourceName: "Рекомендация",
  isArchived: false,
  createdAt: "2026-10-10T22:00:00.000Z",
  contacts: [
    {
      id: ids.phone,
      kindId: ids.phoneKind,
      kindName: "Телефон",
      format: "phone",
      value: "+7 (900) 123-45-67",
      comment: "Для связи",
      isPrimary: true,
    },
    {
      id: ids.email,
      kindId: ids.emailKind,
      kindName: "Электронная почта",
      format: "email",
      value: "anna@example.test",
      comment: null,
      isPrimary: false,
    },
    {
      id: ids.link,
      kindId: ids.linkKind,
      kindName: "Сайт",
      icon: "telegram",
      format: "link",
      value: "https://example.test/profile",
      comment: "Профиль",
      isPrimary: false,
    },
  ],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function page(items = [client], page = 1, pageSize = 10, totalCount = 25) {
  return { items, page, pageSize, totalCount, totalPages: Math.ceil(totalCount / pageSize) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mocks.storage = null;
  dataChanges.listeners.clear();
  mocks.permissions = [
    { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
  ];
  mocks.request.mockImplementation((send, signal) => send(applicationApi(), signal));
  vi.stubGlobal(
    "matchMedia",
    vi.fn((media: string) => ({
      matches: false,
      media,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      return url.pathname.endsWith("/options")
        ? jsonResponse({ sources: [{ id: ids.source, name: "Рекомендация" }], contactKinds: [] })
        : jsonResponse(
            page(
              [client],
              Number(url.searchParams.get("page") ?? 1),
              Number(url.searchParams.get("pageSize") ?? 10),
            ),
          );
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("client directory page", () => {
  it("opens a social profile from a username while showing the original value", async () => {
    const socialClient = {
      ...client,
      contacts: client.contacts.map((contact) =>
        contact.id === ids.link
          ? { ...contact, conversion: "telegram", value: "@someone" }
          : contact,
      ),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/options"))
          return jsonResponse({ sources: [], contactKinds: [] });
        return jsonResponse(
          url.pathname.endsWith(`/${ids.client}`) ? socialClient : page([socialClient]),
        );
      }),
    );
    render(<ClientsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Открыть карточку: Тестова Анна" }));

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByRole("link", { name: "@someone" }).getAttribute("href")).toBe(
      "https://t.me/someone",
    );
  });

  it("keeps contact links in the card and omits them from row actions", async () => {
    render(<ClientsPage />);
    const openCard = await screen.findByRole("button", { name: "Открыть карточку: Тестова Анна" });

    expect(screen.queryByRole("link", { name: /^Позвонить:/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Написать:/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /example\.test/ })).toBeNull();

    fireEvent.click(openCard);

    const drawer = await screen.findByRole("dialog");
    const profileLink = within(drawer).getByRole("link", { name: "https://example.test/profile" });
    expect(profileLink.getAttribute("href")).toBe("https://example.test/profile");
    const kind = within(drawer).getByText("Сайт");
    expect(kind.querySelector("svg.tabler-icon-brand-telegram")).not.toBeNull();
    expect(within(drawer).getByText("anna@example.test").getAttribute("href")).toBe(
      "mailto:anna%40example.test",
    );
  });

  it("reads previously loaded pages, cards and options after remounting without a connection", async () => {
    const records = new Map<string, unknown>();
    const storage = {
      staffId: "staff-a",
      status: "unlocked" as const,
      error: null,
      get: vi.fn(async (key: string) => records.get(key)),
      put: vi.fn(async (key: string, value: unknown) => {
        records.set(key, value);
      }),
      remove: vi.fn(),
      authenticate: vi.fn(),
      clear: vi.fn(),
      logout: vi.fn(),
      revokeClientAccess: vi.fn(),
      configureClientWriteAccess: vi.fn(),
    };
    mocks.storage = storage;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        return jsonResponse(
          path.endsWith("/options")
            ? { sources: [], contactKinds: [] }
            : path.endsWith(ids.client)
              ? client
              : page([client]),
        );
      }),
    );
    const first = render(<ClientsPage />);
    fireEvent.click(await screen.findByText("Тестова Анна"));
    await waitFor(() =>
      expect([...records.keys()].some((key) => key.endsWith(ids.client))).toBe(true),
    );
    first.unmount();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );

    render(<ClientsPage />);

    await screen.findByText(/Список на устройстве/);
    expect(screen.getByText(/Список на устройстве/).closest("[data-sonner-toast]")).toBeTruthy();
    expect(screen.getByText(/Поиск без сети может быть неполным/)).toBeTruthy();
    expect(screen.getByText(/Справочники на устройстве/)).toBeTruthy();
    fireEvent.click(await screen.findByText("Тестова Анна"));
    await screen.findByText(/Карточка на устройстве/);
    expect(screen.getByText(/Карточка на устройстве/).closest("[data-sonner-toast]")).toBeTruthy();
  });

  it("shows card write actions only for effective available grants with a supported current time scope", async () => {
    const { rerender } = render(<ClientsPage />);
    await screen.findByText("Тестова Анна");
    expect(screen.queryByRole("button", { name: "Добавить клиента" })).toBeNull();

    mocks.permissions = [
      { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
      { permission: "clientsWrite", allowed: true, dataScope: "own", timeScope: "any" },
    ];
    rerender(<ClientsPage />);
    expect(screen.queryByRole("button", { name: "Добавить клиента" })).toBeNull();

    mocks.permissions = [
      { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
      {
        permission: "clientsWrite",
        allowed: true,
        dataScope: "available",
        timeScope: "currentMonth",
      },
    ];
    rerender(<ClientsPage />);
    expect(
      ((await screen.findByRole("button", { name: "Добавить клиента" })) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("reuses create identifiers when the response is lost and the same draft is retried", async () => {
    mocks.permissions = [
      { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
      { permission: "clientsWrite", allowed: true, dataScope: "available", timeScope: "any" },
    ];
    const createBodies: Record<string, unknown>[] = [];
    let createAttempts = 0;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/options"))
        return jsonResponse({
          sources: [{ id: ids.source, name: "Рекомендация" }],
          contactKinds: [],
        });
      if (url.pathname.replace(/\/+$/, "") === "/api/clients" && init?.method === "POST") {
        createBodies.push(
          JSON.parse(await new Response(init.body).text()) as Record<string, unknown>,
        );
        createAttempts += 1;
        if (createAttempts === 1) throw new TypeError("Failed to fetch");
        return jsonResponse(
          {
            client: { ...client, contacts: [] },
            hasDuplicateContacts: false,
          },
          201,
        );
      }
      return jsonResponse(page());
    });

    render(<ClientsPage />);
    await screen.findByText("Тестова Анна");
    fireEvent.click(screen.getByRole("button", { name: "Добавить клиента" }));
    fireEvent.change(screen.getByLabelText("Фамилия"), { target: { value: "Новая" } });
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Клиент" } });
    const sourceSelects = screen.getAllByRole("combobox", { name: "Источник" });
    const editorSource = sourceSelects[sourceSelects.length - 1];
    if (!editorSource) throw new Error("Expected the client editor source selector.");
    fireEvent.click(editorSource);
    await waitFor(() => expect(editorSource.getAttribute("aria-expanded")).toBe("true"));
    fireEvent.click(await screen.findByRole("option", { name: "Рекомендация" }));
    expect(editorSource.textContent).toContain("Рекомендация");
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(createBodies).toHaveLength(1));
    await screen.findByText("Нет соединения с сервером. Повторите попытку.");

    const saveButton = await screen.findByRole("button", { name: /Сохранить/ });
    await waitFor(() => expect(saveButton.getAttribute("aria-busy")).not.toBe("true"));
    expect((saveButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(saveButton);
    await waitFor(() => expect(createBodies).toHaveLength(2));
    expect(createBodies[1]).toEqual(createBodies[0]);
    expect(createBodies[0]?.commandId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(createBodies[0]?.clientId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("updates rows in the background while preserving the search input", async () => {
    const fetchMock = vi.mocked(fetch);
    let currentClient = client;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      return url.pathname.endsWith("/options")
        ? jsonResponse({ sources: [{ id: ids.source, name: "Рекомендация" }], contactKinds: [] })
        : jsonResponse(page([currentClient]));
    });
    render(<ClientsPage />);
    await screen.findByText("Тестова Анна");
    const search = screen.getByRole("searchbox", { name: "Поиск по ФИО" });
    fireEvent.change(search, { target: { value: "Тестова" } });
    await screen.findByText("Тестова Анна");
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='false']"),
      ).not.toBeNull(),
    );

    currentClient = { ...client, firstName: "Обновлённая" };
    search.focus();
    expect(document.activeElement).toBe(search);
    await act(async () => {
      for (const listener of dataChanges.listeners) listener();
    });

    await screen.findByText("Тестова Обновлённая");
    expect(document.activeElement).toBe(search);
    expect((search as HTMLInputElement).value).toBe("Тестова");
    expect(
      screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='true']"),
    ).toBeNull();
    expect(within(screen.getByRole("region", { name: "Клиенты" })).queryByRole("alert")).toBeNull();
  });

  it("keeps an edited draft when an SSE refresh removes the client from the current result", async () => {
    mocks.permissions = [
      { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
      { permission: "clientsWrite", allowed: true, dataScope: "available", timeScope: "any" },
    ];
    let listedClients = [client];
    let detail = client;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/options"))
        return jsonResponse({
          sources: [{ id: ids.source, name: "Рекомендация" }],
          contactKinds: [],
        });
      if (url.pathname === `/api/clients/${ids.client}`) return jsonResponse(detail);
      return jsonResponse(page(listedClients, 1, 10, listedClients.length));
    });

    render(<ClientsPage />);
    await screen.findByText("Тестова Анна");
    fireEvent.click(screen.getByRole("button", { name: "Изменить карточку: Тестова Анна" }));
    const firstName = await screen.findByLabelText("Имя");
    await waitFor(() => expect((firstName as HTMLInputElement).value).toBe("Анна"));
    fireEvent.change(firstName, { target: { value: "Черновик" } });
    listedClients = [];
    detail = { ...client, firstName: "Изменено на сервере" };

    await act(async () => {
      for (const listener of dataChanges.listeners) listener();
    });

    await waitFor(() =>
      expect((screen.getByLabelText("Имя") as HTMLInputElement).value).toBe("Черновик"),
    );
    expect(screen.getByText("Карточка изменилась на сервере. Ваш ввод сохранён.")).toBeTruthy();
  });

  it("refreshes the open client and clears it when the server denies access", async () => {
    const fetchMock = vi.mocked(fetch);
    let currentClient = client;
    let denyDirectory = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/options")) return jsonResponse({ sources: [], contactKinds: [] });
      if (denyDirectory) return jsonResponse({}, 403);
      return jsonResponse(page([currentClient]));
    });
    render(<ClientsPage />);
    await screen.findByText("Тестова Анна");
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='false']"),
      ).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Тестова Анна" }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("Тестова Анна")).toBeTruthy();

    currentClient = { ...client, firstName: "Обновлённая" };
    await act(async () => {
      for (const listener of dataChanges.listeners) listener();
    });
    expect(await within(drawer).findByText("Тестова Обновлённая")).toBeTruthy();

    denyDirectory = true;
    await act(async () => {
      for (const listener of dataChanges.listeners) listener();
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Тестова Обновлённая")).toBeNull();
  });

  it("does not reuse appointment summaries after schedule access is reduced", async () => {
    const records = new Map<string, unknown>();
    const scheduledClient = {
      ...client,
      nextAppointmentAt: "2026-12-20T09:00:00Z",
      nextAppointmentId: ids.nextAppointment,
    };
    vi.mocked(fetch).mockImplementation(async (input) =>
      jsonResponse(
        new URL(String(input)).pathname.endsWith("/options")
          ? { sources: [], contactKinds: [] }
          : page([scheduledClient]),
      ),
    );
    mocks.storage = {
      staffId: "staff-a",
      status: "unlocked",
      error: null,
      get: vi.fn(async (key: string) => records.get(key)),
      put: vi.fn(async (key: string, value: unknown) => {
        records.set(key, value);
      }),
      remove: vi.fn(),
      authenticate: vi.fn(),
      clear: vi.fn(),
      logout: vi.fn(),
      revokeClientAccess: vi.fn(),
      configureClientWriteAccess: vi.fn(),
    };
    mocks.permissions.push({
      permission: "scheduleRead",
      allowed: true,
      dataScope: "available",
      timeScope: "any",
    });
    const first = render(<ClientsPage />);
    await screen.findByRole("link", { name: /^Следующая запись:/ });
    await waitFor(() =>
      expect([...records.keys()].some((key) => key.includes(":schedule:"))).toBe(true),
    );
    first.unmount();
    mocks.permissions = [
      { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "any" },
    ];
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    render(<ClientsPage />);
    await screen.findByRole("button", { name: "Повторить" });
    expect(screen.queryByText("Тестова Анна")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Расписание:/ })).toBeNull();
  });

  it("links appointment summaries and the client calendar and sends appointment sorting to HTTP", async () => {
    mocks.permissions.push({
      permission: "scheduleRead",
      allowed: true,
      dataScope: "available",
      timeScope: "any",
    });
    const scheduledClient = {
      ...client,
      lastAttendedAt: "2026-12-01T09:00:00Z",
      lastAttendedAppointmentId: ids.lastAppointment,
      nextAppointmentAt: "2026-12-20T09:00:00Z",
      nextAppointmentId: ids.nextAppointment,
    };
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      return new Response(
        JSON.stringify(
          url.pathname.endsWith("/options")
            ? { sources: [], contactKinds: [] }
            : page(
                [scheduledClient],
                Number(url.searchParams.get("page") ?? 1),
                Number(url.searchParams.get("pageSize") ?? 10),
              ),
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    render(<ClientsPage />);
    expect(
      (await screen.findByRole("link", { name: /^Последняя запись:/ })).getAttribute("href"),
    ).toBe(`/calendar?appointment=${ids.lastAppointment}`);
    expect(screen.getByRole("link", { name: /^Следующая запись:/ }).getAttribute("href")).toBe(
      `/calendar?appointment=${ids.nextAppointment}`,
    );
    expect(
      screen.getByRole("link", { name: "Расписание: Тестова Анна" }).getAttribute("href"),
    ).toBe(`/calendar?client=${ids.client}`);
    fireEvent.click(screen.getByRole("button", { name: "Сортировка: Последняя запись" }));
    await waitFor(() =>
      expect(
        requestUrls(fetchMock).some((url) =>
          url.searchParams.get("sort")?.includes("lastAttended:asc"),
        ),
      ).toBe(true),
    );
    await screen.findByRole("link", { name: /^Следующая запись:/ });
    fireEvent.click(screen.getByRole("button", { name: "Сортировка: Следующая запись" }));
    await waitFor(() =>
      expect(
        requestUrls(fetchMock).some((url) =>
          url.searchParams.get("sort")?.includes("nextAppointment:asc"),
        ),
      ).toBe(true),
    );
  });

  it("connects filters, multi-sort, paging, and client details to generated HTTP", async () => {
    const fetchMock = vi.mocked(fetch);
    render(<ClientsPage />);
    await screen.findByText("Тестова Анна");

    fireEvent.change(screen.getByRole("searchbox", { name: "Поиск по ФИО" }), {
      target: { value: "anna@example.test" },
    });
    await waitFor(() => {
      expect(
        requestUrls(fetchMock).some((url) => url.searchParams.get("q") === "anna@example.test"),
      ).toBe(true);
    });
    await screen.findByRole("button", { name: "Сортировка: ФИО" });

    fireEvent.click(screen.getByRole("combobox", { name: "Статус" }));
    const archiveOption = await screen.findByRole("option", { name: "Архив" });
    fireEvent.pointerDown(archiveOption, { pointerType: "mouse" });
    fireEvent.click(archiveOption);
    await screen.findByRole("button", { name: "Сортировка: ФИО" });
    fireEvent.click(screen.getByRole("combobox", { name: "Источник" }));
    const sourceOption = await screen.findByRole("option", { name: "Рекомендация" });
    fireEvent.pointerDown(sourceOption, { pointerType: "mouse" });
    fireEvent.click(sourceOption);
    await screen.findByRole("button", { name: "Сортировка: ФИО" });
    fireEvent.click(screen.getByRole("button", { name: "Сортировка: ФИО" }));
    await screen.findByRole("button", { name: "Сортировка: ФИО" });
    fireEvent.click(screen.getByRole("button", { name: "Сортировка: Статус" }));
    await screen.findByRole("button", { name: "Сортировка: Статус" });

    await waitFor(() => {
      const urls = requestUrls(fetchMock);
      expect(
        urls.some(
          (url) =>
            url.searchParams.get("archive") === "archived" &&
            url.searchParams.get("sourceId") === ids.source &&
            url.searchParams.get("q") === "anna@example.test" &&
            url.searchParams.get("sort") === "name:desc,status:asc" &&
            url.searchParams.get("page") === "1" &&
            url.searchParams.get("pageSize") === "10",
        ),
      ).toBe(true);
    });

    const sizeChanger = screen.getAllByRole("combobox").at(-1);
    if (!sizeChanger) throw new Error("Missing page-size selector.");
    fireEvent.click(sizeChanger);
    const sizeOption = await screen.findByRole("option", { name: "20 / страница" });
    fireEvent.pointerDown(sizeOption, { pointerType: "mouse" });
    fireEvent.click(sizeOption);
    await waitFor(() => {
      expect(requestUrls(fetchMock).some((url) => url.searchParams.get("pageSize") === "20")).toBe(
        true,
      );
      expect(
        screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='false']"),
      ).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "Страница 2" }));
    await waitFor(() => {
      expect(
        requestUrls(fetchMock).some(
          (url) =>
            url.searchParams.get("page") === "2" && url.searchParams.get("pageSize") === "20",
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Тестова Анна" }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("Тестова Анна")).toBeTruthy();
    expect(within(drawer).getByText("Для связи")).toBeTruthy();
    expect(within(drawer).getByText("anna@example.test").getAttribute("href")).toBe(
      "mailto:anna%40example.test",
    );
    expect(
      within(drawer)
        .getByRole("link", { name: /\+7 \(900\) 123-45-67/ })
        .getAttribute("href"),
    ).toBe("tel:+79001234567");
    expect(
      within(drawer)
        .getByRole("link", { name: "https://example.test/profile" })
        .getAttribute("href"),
    ).toBe("https://example.test/profile");
    expect(localStorage.length).toBe(0);
  });

  it("ignores an aborted search response that arrives after the newer result", async () => {
    const oldResponse = deferred<Response>();
    const newResponse = deferred<Response>();
    const pending: { query: string | null; signal: AbortSignal | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/options"))
          return Promise.resolve(jsonResponse({ sources: [], contactKinds: [] }));
        const query = url.searchParams.get("q");
        if (query === "старый запрос" || query === "новый запрос") {
          pending.push({ query, signal: init?.signal ?? null });
          return query === "старый запрос" ? oldResponse.promise : newResponse.promise;
        }
        return Promise.resolve(jsonResponse(page()));
      }),
    );
    render(<ClientsPage />);
    await screen.findByText("Тестова Анна");
    const search = screen.getByRole("searchbox", { name: "Поиск по ФИО" });

    fireEvent.change(search, { target: { value: "старый запрос" } });
    await waitFor(() => expect(pending.some((call) => call.query === "старый запрос")).toBe(true));
    fireEvent.change(search, { target: { value: "новый запрос" } });
    await waitFor(() => expect(pending.some((call) => call.query === "новый запрос")).toBe(true));

    const oldCall = pending.find((call) => call.query === "старый запрос");
    expect(oldCall?.signal?.aborted).toBe(true);
    const late = jsonResponse(
      page([{ ...client, id: "10000000-0000-4000-8000-000000000002", firstName: "Старый" }]),
    );
    await act(async () => {
      oldResponse.resolve(late);
      await waitFor(() => expect(late.bodyUsed).toBe(true));
    });
    expect(screen.queryByText("Тестова Старый")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='true']"),
    ).not.toBeNull();
    newResponse.resolve(
      jsonResponse(
        page([
          {
            ...client,
            id: "10000000-0000-4000-8000-000000000003",
            firstName: "Новый",
          },
        ]),
      ),
    );
    await screen.findByText("Тестова Новый");

    await waitFor(() => expect(screen.getByText("Тестова Новый")).toBeTruthy());
    expect(
      screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='false']"),
    ).not.toBeNull();
    expect(screen.queryByText("Тестова Старый")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Клиенты" })).queryByRole("alert")).toBeNull();
  });

  it("keeps rows while a different search loads or fails and retries the request", async () => {
    const fetchMock = vi.mocked(fetch);
    render(<ClientsPage />);
    await screen.findByText("Тестова Анна");
    const failedResponse = deferred<Response>();
    let failedOnce = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/options"))
        return jsonResponse({
          sources: [{ id: ids.source, name: "Рекомендация" }],
          contactKinds: [],
        });
      if (url.searchParams.get("q") === "ошибка" && !failedOnce) {
        failedOnce = true;
        return failedResponse.promise;
      }
      return jsonResponse(page());
    });

    fireEvent.change(screen.getByRole("searchbox", { name: "Поиск по ФИО" }), {
      target: { value: "ошибка" },
    });
    await waitFor(() => expect(failedOnce).toBe(true));
    expect(screen.getByRole("button", { name: "Тестова Анна" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Клиенты" })).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='true']"),
    ).not.toBeNull();
    failedResponse.resolve(jsonResponse({}, 503));
    await screen.findByText("Не удалось загрузить клиентов");
    expect(screen.getByRole("button", { name: "Тестова Анна" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(3));
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Клиенты" }).querySelector("[aria-busy='false']"),
      ).not.toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Тестова Анна" })).toBeTruthy();
  });

  it("retries failed source options without losing the client list", async () => {
    const optionRequests: string[] = [];
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/options")) {
        optionRequests.push(url.pathname);
        return jsonResponse(
          optionRequests.length === 1
            ? {}
            : { sources: [{ id: ids.source, name: "Рекомендация" }], contactKinds: [] },
          optionRequests.length === 1 ? 503 : 200,
        );
      }
      return jsonResponse(page());
    });
    render(<ClientsPage />);

    await screen.findByText("Тестова Анна");
    await screen.findByText("Не удалось загрузить источники");
    const sourceSelect = screen.getByRole("combobox", { name: "Источник" });
    fireEvent.click(sourceSelect);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("option", { name: "Без источника" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(optionRequests).toHaveLength(2));
    fireEvent.click(screen.getByRole("combobox", { name: "Источник" }));
    const sourceOption = await screen.findByRole("option", { name: "Рекомендация" });
    fireEvent.pointerDown(sourceOption, { pointerType: "mouse" });
    fireEvent.click(sourceOption);

    await waitFor(() => {
      expect(
        requestUrls(fetchMock).some((url) => url.searchParams.get("sourceId") === ids.source),
      ).toBe(true);
    });
    expect(screen.queryByText("Не удалось загрузить источники")).toBeNull();
    expect(screen.getByText("Тестова Анна")).toBeTruthy();
  });

  it("does not request the directory when the effective read grant is missing or unsupported", () => {
    mocks.permissions = [
      { permission: "clientsRead", allowed: false, dataScope: "available", timeScope: "any" },
    ];
    const denied = render(<ClientsPage />);
    expect(screen.getByText("Нет доступа к списку клиентов")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();

    denied.unmount();
    mocks.permissions = [
      { permission: "clientsRead", allowed: true, dataScope: "available", timeScope: "today" },
    ];
    render(<ClientsPage />);
    expect(
      screen.getByText("Список недоступен с текущим ограничением доступа по времени"),
    ).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["blocked", "unlocked"] as const)(
    "reads own clients from the server with %s local storage without using its snapshots",
    async (status) => {
      mocks.permissions = [
        { permission: "clientsRead", allowed: true, dataScope: "own", timeScope: "any" },
      ];
      const get = vi.fn().mockResolvedValue(undefined);
      const put = vi.fn();
      mocks.storage = {
        staffId: "staff-a",
        status,
        error: status === "blocked" ? "Local access revoked" : null,
        get,
        put,
        remove: vi.fn(),
        authenticate: vi.fn(),
        clear: vi.fn(),
        logout: vi.fn(),
        revokeClientAccess: vi.fn(),
        configureClientWriteAccess: vi.fn(),
      };

      render(<ClientsPage />);

      expect(
        await screen.findByRole("button", { name: "Открыть карточку: Тестова Анна" }),
      ).toBeTruthy();
      expect(screen.queryByText("Локальные данные закрыты. Войдите в аккаунт заново.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Новый клиент" })).toBeNull();
      expect(get).not.toHaveBeenCalledWith(expect.stringMatching(/^server-cache:clients:/));
      expect(put).not.toHaveBeenCalled();
    },
  );
});

function requestUrls(fetchMock: { mock: { calls: Parameters<typeof fetch>[] } }) {
  return fetchMock.mock.calls.map(([input]) => new URL(String(input)));
}
