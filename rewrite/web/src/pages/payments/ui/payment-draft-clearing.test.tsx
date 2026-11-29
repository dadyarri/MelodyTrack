import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaymentHistoryItem } from "@/entities/finance";
import { PaymentCreateDrawer } from "./PaymentCreateDrawer";
import { PaymentEditorDrawer } from "./PaymentEditorDrawer";

const storage = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), remove: vi.fn() }));
vi.mock("@/features/payment-offline", () => ({
  usePaymentOffline: () => ({ ready: true, ...storage }),
}));

const payment: PaymentHistoryItem = {
  id: "payment-a",
  version: 1,
  clientId: "client-a",
  clientName: "Анна Иванова",
  serviceId: "service-a",
  serviceName: "Гитара",
  quantity: 2,
  unitPrice: 1000,
  amount: 2000,
  paidAt: "2026-11-29T09:00:00.000Z",
  comment: "Исходное описание",
};

describe("payment draft clearing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    storage.put.mockResolvedValue(undefined);
    storage.remove.mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it("quotes a draft without a client and clears it without saving another draft", async () => {
    const props: ComponentProps<typeof PaymentCreateDrawer> = {
      open: true,
      clientSearchAvailable: true,
      clientOptions: [{ id: payment.clientId, name: payment.clientName }],
      clientOptionsHasMore: false,
      clientOptionsLoading: false,
      clientOptionsError: null,
      paymentOptions: {
        paidAt: payment.paidAt,
        services: [{ id: payment.serviceId, name: payment.serviceName, unitPrice: 1000 }],
      },
      paymentOptionsLoading: false,
      paymentOptionsError: null,
      canSave: true,
      saving: false,
      initialDraft: {
        commandId: null,
        clientId: "",
        clientName: "",
        serviceId: payment.serviceId,
        quantity: 2,
        paidAt: payment.paidAt,
        comment: "Черновик",
      },
      onSearchClients: vi.fn(),
      onLoadPaymentOptions: vi.fn(),
      onDraftChange: vi.fn().mockResolvedValue(undefined),
      onDraftClear: vi.fn().mockResolvedValue(undefined),
      onSave: vi.fn(),
      onClose: vi.fn(),
    };
    render(<PaymentCreateDrawer {...props} />);
    await waitFor(() =>
      expect((screen.getByLabelText("Комментарий к платежу") as HTMLInputElement).value).toBe(
        "Черновик",
      ),
    );
    expect((screen.getByLabelText("Клиент платежа") as HTMLInputElement).value).toBe("");
    expect(props.onLoadPaymentOptions).toHaveBeenCalledWith(payment.paidAt, undefined);
    expect((screen.getByLabelText("Сумма платежа") as HTMLInputElement).value).toBe(
      new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" }).format(2000),
    );
    vi.mocked(props.onDraftChange).mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Удалить черновик" }));

    await waitFor(() =>
      expect((screen.getByLabelText("Комментарий к платежу") as HTMLInputElement).value).toBe(""),
    );
    expect((screen.getByLabelText("Количество занятий") as HTMLInputElement).value).toBe("1");
    expect(props.onDraftClear).toHaveBeenCalledTimes(1);
    expect(props.onDraftChange).not.toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("deletes an edit draft and restores the original payment without submitting it", async () => {
    storage.get.mockResolvedValue({
      ...payment,
      schemaVersion: 1,
      expectedVersion: payment.version,
      commandId: "draft-command",
      dateTouched: false,
      paidAt: "2026-11-29T12:00",
      comment: "Изменённое описание",
    });
    const onSave = vi.fn();
    render(
      <PaymentEditorDrawer
        payment={payment}
        options={{
          payment,
          clientOptions: [],
          clientOptionsHasMore: false,
          services: [],
          quote: null,
        }}
        loading={false}
        error={null}
        saving={false}
        adminTodayOnly={false}
        dateScope="any"
        onReload={vi.fn()}
        onClose={vi.fn()}
        onSearchClients={vi.fn()}
        onQuoteRequest={vi.fn()}
        onSave={onSave}
      />,
    );
    await waitFor(() =>
      expect((screen.getByLabelText("Описание платежа") as HTMLInputElement).value).toBe(
        "Изменённое описание",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Удалить черновик" }));

    await waitFor(() =>
      expect((screen.getByLabelText("Описание платежа") as HTMLInputElement).value).toBe(
        payment.comment,
      ),
    );
    expect(storage.remove).toHaveBeenCalledWith("edit-draft:payment-a");
    expect(onSave).not.toHaveBeenCalled();
  });
});
