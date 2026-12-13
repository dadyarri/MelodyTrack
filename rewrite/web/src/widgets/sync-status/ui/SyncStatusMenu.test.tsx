import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateAppointmentCommand } from "@/entities/calendar";
import type { CatalogueCommand } from "@/entities/catalogues/model/catalogueOffline";
import type { CalendarPendingCommand } from "@/features/calendar-offline";
import { SyncStatusMenu } from "./SyncStatusMenu";

const state = vi.hoisted(() => ({
  status: "authenticated",
  staff: { permissions: [] as { permission: string; allowed: boolean }[] },
  catalogues: {
    ready: true,
    syncing: false,
    error: null as string | null,
    commands: [] as CatalogueCommand[],
    retry: vi.fn(),
    discard: vi.fn(),
  },
  payments: {
    ready: true,
    syncing: false,
    error: null,
    commands: [],
    retry: vi.fn(),
    discard: vi.fn(),
  },
  calendar: {
    ready: true,
    saving: false,
    error: null as string | null,
    cacheWarning: null as string | null,
    pending: [] as CalendarPendingCommand[],
    unknownCommand: null as CreateAppointmentCommand | null,
    retry: vi.fn(async () => {}),
    discard: vi.fn(async () => {}),
  },
}));
vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({ status: state.status, staff: state.staff }),
}));
vi.mock("@/features/catalogue-offline/model/catalogueOfflineContext", () => ({
  useCatalogueOffline: () => state.catalogues,
}));
vi.mock("@/features/payment-offline", () => ({
  usePaymentOffline: () => state.payments,
}));
vi.mock("@/features/calendar-offline", () => ({
  useCalendarOffline: () => state.calendar,
}));

beforeEach(() => {
  state.status = "authenticated";
  state.staff.permissions = [];
  state.catalogues.ready = true;
  state.catalogues.syncing = false;
  state.catalogues.error = null;
  state.catalogues.commands = [];
  state.payments.syncing = false;
  state.calendar.ready = true;
  state.calendar.saving = false;
  state.calendar.error = null;
  state.calendar.cacheWarning = null;
  state.calendar.pending = [];
  state.calendar.unknownCommand = null;
  state.calendar.retry.mockClear();
  state.calendar.discard.mockClear();
});
afterEach(cleanup);

function renderMenu() {
  return render(
    <MemoryRouter>
      <SyncStatusMenu />
    </MemoryRouter>,
  );
}

function queueChange() {
  state.catalogues.commands = [
    {
      schemaVersion: 1,
      commandId: "change-a",
      ownerStaffId: "staff-a",
      aggregateId: "source-a",
      createdAt: 1,
      type: "client-sources",
      operation: "create",
      status: "pending",
      entry: { id: "source-a", name: "Выставка", isUsed: false, isArchived: false },
      base: null,
    },
  ];
}

const appointment: CreateAppointmentCommand = {
  commandId: "appointment-create",
  clientIds: ["client-a"],
  serviceId: "service-a",
  staffId: "staff-a",
  roomId: null,
  startsAt: "2026-12-14T12:00:00Z",
};

describe("header synchronization menu", () => {
  it("shows balance transfer and read receipt failures in the shared queue", async () => {
    const retryTransfer = vi.fn(async () => {});
    const retryReads = vi.fn(async () => {});
    render(
      <MemoryRouter>
        <SyncStatusMenu
          balanceTransfers={{
            error: null,
            retry: retryTransfer,
            items: [
              {
                command: {
                  commandId: "transfer-a",
                  clientId: "client-a",
                  targetClientId: null,
                  sourceServiceId: "service-a",
                  targetServiceId: "service-b",
                  quantity: 1,
                  expectedUnitPrice: 500,
                  customAmount: null,
                  comment: null,
                },
                status: "conflict",
                error: "Баланс изменился.",
              },
            ],
          }}
          notifications={{
            pendingReadIds: new Set(["notification-a"]),
            queueError: "Не удалось синхронизировать отметки прочтения.",
            canQueueReads: true,
            retryQueue: retryReads,
          }}
        />
      </MemoryRouter>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    const transfer = await screen.findByRole("article", { name: "Перенос баланса" });
    const reads = screen.getByRole("article", { name: "Отметки прочтения" });
    expect(within(transfer).getByRole("alert").textContent).toBe("Баланс изменился.");
    expect(within(reads).getByRole("alert").textContent).toBe(
      "Не удалось синхронизировать отметки прочтения.",
    );
    fireEvent.click(within(transfer).getByRole("button", { name: "Повторить" }));
    fireEvent.click(within(reads).getByRole("button", { name: "Повторить" }));
    expect(retryTransfer).toHaveBeenCalledWith("transfer-a");
    expect(retryReads).toHaveBeenCalledOnce();
  });

  it("opens a closable side panel with a concise empty state", async () => {
    renderMenu();
    const trigger = screen.getByRole("button", { name: "Синхронизация: Синхронизировано" });
    fireEvent.click(trigger);

    const panel = await screen.findByRole("dialog", { name: "Синхронизация" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(within(panel).getByRole("status").textContent).toBe("Нет ожидающих изменений");
    expect(within(panel).queryByText("Синхронизировано")).toBeNull();

    fireEvent.click(within(panel).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("distinguishes queued work, active delivery, and an empty synchronized queue", () => {
    queueChange();
    const { rerender } = renderMenu();
    expect(
      screen.getByRole("button", { name: "Синхронизация: Ожидает синхронизации" }),
    ).toBeTruthy();
    state.catalogues.syncing = true;
    rerender(
      <MemoryRouter>
        <SyncStatusMenu />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Синхронизация: Синхронизация" })).toBeTruthy();
    state.catalogues.syncing = false;
    state.catalogues.commands = [];
    rerender(
      <MemoryRouter>
        <SyncStatusMenu />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Синхронизация: Синхронизировано" })).toBeTruthy();
  });

  it("keeps offline changes in the cloud menu without adding page notifications", async () => {
    queueChange();
    state.status = "offline";
    renderMenu();
    expect(screen.queryByText("Ожидает отправки.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Синхронизация: Нет подключения" }));
    const menu = await screen.findByRole("dialog", { name: "Синхронизация" });
    expect(within(menu).getByText("Выставка — создание")).toBeTruthy();
    expect(within(menu).getByText("Ожидает отправки.")).toBeTruthy();
  });

  it("does not report synchronization success when queue loading fails", async () => {
    state.catalogues.ready = false;
    state.catalogues.error = "Не удалось прочитать очередь.";
    renderMenu();
    fireEvent.click(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Не удалось прочитать очередь.",
    );
  });

  it("shows calendar commands in the same queue and retries the original queued command", async () => {
    state.staff.permissions = [{ permission: "scheduleRead", allowed: true }];
    state.calendar.pending = [
      {
        command: appointment,
        state: "conflict",
        attempted: true,
        error: "Сервер не подтвердил результат.",
      },
    ];
    queueChange();
    renderMenu();

    expect(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Синхронизация" });
    expect(within(panel).getByRole("article", { name: "Выставка — создание" })).toBeTruthy();
    const card = within(panel).getByRole("article", { name: "Создание занятия" });
    expect(within(card).getByText("Ответ сервера неизвестен.")).toBeTruthy();
    expect(within(card).getByRole("alert").textContent).toBe("Сервер не подтвердил результат.");
    expect(within(card).queryByRole("button", { name: /Отказаться/ })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Повторить исходную команду" }));
    await waitFor(() =>
      expect(state.calendar.retry).toHaveBeenCalledExactlyOnceWith(appointment.commandId),
    );
  });

  it("opens the original calendar form for an unconfirmed online submission", async () => {
    state.staff.permissions = [{ permission: "scheduleRead", allowed: true }];
    state.calendar.unknownCommand = appointment;
    renderMenu();
    fireEvent.click(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Синхронизация" });
    expect(
      within(panel).getByRole("link", { name: "Проверить исходную команду" }).getAttribute("href"),
    ).toBe("/calendar?retryCreation=1");
  });

  it("does not wait for calendar queue access when schedule reading is denied", () => {
    state.calendar.ready = false;
    renderMenu();
    expect(screen.getByRole("button", { name: "Синхронизация: Синхронизировано" })).toBeTruthy();
  });
});
