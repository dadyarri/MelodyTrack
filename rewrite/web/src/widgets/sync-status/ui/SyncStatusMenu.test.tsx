import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogueCommand } from "@/entities/catalogues/model/catalogueOffline";
import { SyncStatusMenu } from "./SyncStatusMenu";

const state = vi.hoisted(() => ({
  status: "authenticated",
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
}));
vi.mock("@/entities/session", () => ({ useStaffSession: () => ({ status: state.status }) }));
vi.mock("@/features/catalogue-offline/model/CatalogueOfflineProvider", () => ({
  useCatalogueOffline: () => state.catalogues,
}));
vi.mock("@/features/payment-offline/model/PaymentOfflineProvider", () => ({
  usePaymentOffline: () => state.payments,
}));

beforeEach(() => {
  state.status = "authenticated";
  state.catalogues.ready = true;
  state.catalogues.syncing = false;
  state.catalogues.error = null;
  state.catalogues.commands = [];
  state.payments.syncing = false;
});
afterEach(cleanup);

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
    render(<SyncStatusMenu />);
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
    const { rerender } = render(<SyncStatusMenu />);
    expect(
      screen.getByRole("button", { name: "Синхронизация: Ожидает синхронизации" }),
    ).toBeTruthy();
    state.catalogues.syncing = true;
    rerender(<SyncStatusMenu />);
    expect(screen.getByRole("button", { name: "Синхронизация: Синхронизация" })).toBeTruthy();
    state.catalogues.syncing = false;
    state.catalogues.commands = [];
    rerender(<SyncStatusMenu />);
    expect(screen.getByRole("button", { name: "Синхронизация: Синхронизировано" })).toBeTruthy();
  });

  it("keeps offline changes in the cloud menu without adding page notifications", async () => {
    queueChange();
    state.status = "offline";
    render(<SyncStatusMenu />);
    expect(screen.queryByText("Ожидает отправки.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Синхронизация: Нет подключения" }));
    const menu = await screen.findByRole("dialog", { name: "Синхронизация" });
    expect(within(menu).getByText("Выставка — создание")).toBeTruthy();
    expect(within(menu).getByText("Ожидает отправки.")).toBeTruthy();
  });

  it("does not report synchronization success when queue loading fails", async () => {
    state.catalogues.ready = false;
    state.catalogues.error = "Не удалось прочитать очередь.";
    render(<SyncStatusMenu />);
    fireEvent.click(
      screen.getByRole("button", { name: "Синхронизация: Синхронизация требует внимания" }),
    );
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Не удалось прочитать очередь.",
    );
  });
});
