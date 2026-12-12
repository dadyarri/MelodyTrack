import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogueCommand } from "@/entities/catalogues/model/catalogueOffline";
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
    pending: [] as { state: "pending" | "conflict"; error?: string }[],
    unknownCommand: null as object | null,
  },
}));
vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({ status: state.status, staff: state.staff }),
}));
vi.mock("@/features/catalogue-offline/model/CatalogueOfflineProvider", () => ({
  useCatalogueOffline: () => state.catalogues,
}));
vi.mock("@/features/payment-offline/model/PaymentOfflineProvider", () => ({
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

describe("header synchronization menu", () => {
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

  it("includes calendar conflicts and unknown responses in sync attention", async () => {
    state.staff.permissions = [{ permission: "scheduleRead", allowed: true }];
    state.calendar.pending = [{ state: "conflict" }];
    state.calendar.unknownCommand = {};
    renderMenu();

    expect(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Синхронизация" });
    expect(
      within(panel).getByText(
        "Ответ сервера о создании занятия неизвестен. Повторите исходную команду в календаре.",
      ),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("link", { name: "Открыть календарь" }).getAttribute("href"),
    ).toBe("/calendar");
  });

  it("does not wait for calendar queue access when schedule reading is denied", () => {
    state.calendar.ready = false;
    renderMenu();
    expect(screen.getByRole("button", { name: "Синхронизация: Синхронизировано" })).toBeTruthy();
  });
});
