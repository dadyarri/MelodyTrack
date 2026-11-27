import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api";
import {
  type ClientPaymentPage,
  ClientPaymentsPanel,
  type PaymentOptions,
} from "./ClientPaymentsPanel";

const options: PaymentOptions = {
  paidAt: "2026-11-27T09:15:00.000Z",
  services: [{ id: "service-a", name: "Гитара", unitPrice: 1234.56 }],
};

const completePage: ClientPaymentPage = {
  items: [],
  page: 1,
  pageSize: 10,
  totalCount: 0,
  totalPages: 0,
  historyIsComplete: true,
};

function renderPanel(overrides: Partial<ComponentProps<typeof ClientPaymentsPanel>> = {}) {
  const props: ComponentProps<typeof ClientPaymentsPanel> = {
    clientId: "client-a",
    clientArchived: false,
    canRead: true,
    canRecord: true,
    adminTodayOnly: false,
    options,
    optionsLoading: false,
    page: completePage,
    loading: false,
    error: null,
    onLoadOptions: vi.fn(),
    onReload: vi.fn(),
    onCreate: vi.fn().mockResolvedValue(undefined),
    onPendingChange: vi.fn(),
    ...overrides,
  };
  return { ...render(<ClientPaymentsPanel {...props} />), props };
}

describe("client payments panel", () => {
  it("shows a payment without inventing its quantity or price", () => {
    renderPanel({
      page: {
        ...completePage,
        historyIsComplete: false,
        totalCount: 1,
        totalPages: 1,
        items: [
          {
            id: "historical-a",
            clientId: "client-a",
            serviceId: "service-a",
            serviceName: "Piano",
            quantity: null,
            unitPrice: null,
            amount: 1234.56,
            paidAt: "2026-10-01T09:00:00Z",
            comment: "Исходный комментарий",
          },
        ],
      },
    });

    expect(screen.getByText("Piano")).not.toBeNull();
    expect(screen.getByText("Исходный комментарий")).not.toBeNull();
    expect(screen.queryByText(/за занятие/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Внести платёж" })).toBeNull();
  });

  it("previews the selected service price and submits the quoted price", async () => {
    const { props } = renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Внести платёж" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Количество занятий" }), {
      target: { value: "3" },
    });

    expect(screen.getByText(/1\s?234,56\s?₽ × 3 = 3\s?703,68\s?₽/)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(props.onCreate).toHaveBeenCalledTimes(1));
    const submitted = vi.mocked(props.onCreate).mock.calls[0]?.[0];
    expect(submitted).toMatchObject({
      clientId: "client-a",
      serviceId: "service-a",
      quantity: 3,
      expectedUnitPrice: 1234.56,
      paidAt: options.paidAt,
      comment: null,
    });
    expect(submitted?.commandId).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("keeps the same command and payload for an ambiguous retry", async () => {
    const onCreate = vi.fn().mockRejectedValueOnce(new ApiError("connection lost"));
    onCreate.mockResolvedValueOnce(undefined);
    const { props } = renderPanel({ onCreate });

    fireEvent.click(screen.getByRole("button", { name: "Внести платёж" }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    const retry = await screen.findByRole("button", { name: "Повторить отправку" });
    fireEvent.click(retry);

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onCreate.mock.calls[1]?.[0]).toEqual(onCreate.mock.calls[0]?.[0]);
    expect(props.onPendingChange).toHaveBeenCalledWith(true);
    expect(props.onPendingChange).toHaveBeenLastCalledWith(false);
  });

  it("retries the original command after archive and quote changes without changing its payload", async () => {
    const onCreate = vi.fn().mockRejectedValueOnce(new ApiError("connection lost"));
    onCreate.mockResolvedValueOnce(undefined);
    const { props, rerender } = renderPanel({ onCreate });
    fireEvent.click(screen.getByRole("button", { name: "Внести платёж" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Количество занятий" }), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByRole("button", { name: "Повторить отправку" });
    const originalCommand = onCreate.mock.calls[0]?.[0];

    rerender(
      <ClientPaymentsPanel
        {...props}
        clientArchived
        options={{
          paidAt: "2026-11-28T09:15:00.000Z",
          services: [{ id: "service-a", name: "Гитара", unitPrice: 1500 }],
        }}
        optionsLoading
        page={{ ...completePage, historyIsComplete: false }}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Повторить отправку" }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onCreate.mock.calls[1]?.[0]).toEqual(originalCommand);
    expect(onCreate.mock.calls[1]?.[0]).toMatchObject({
      serviceId: "service-a",
      quantity: 2,
      expectedUnitPrice: 1234.56,
      paidAt: options.paidAt,
    });
  });

  it("requests a fresh price quote each time the payment form opens", () => {
    const { props } = renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Внести платёж" }));
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    fireEvent.click(screen.getByRole("button", { name: "Внести платёж" }));

    expect(props.onLoadOptions).toHaveBeenNthCalledWith(1, null);
    expect(props.onLoadOptions).toHaveBeenNthCalledWith(2, null);
  });

  it("does not submit with the previous quote after the selected date is cleared", () => {
    const { props } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Внести платёж" }));
    fireEvent.click(screen.getByRole("button", { name: "Дата и время платежа: дата: очистить" }));

    expect((screen.getByRole("button", { name: "Сохранить" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  it("does not submit the previous quote while a new date quote is loading", () => {
    const { props, rerender } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Внести платёж" }));
    rerender(<ClientPaymentsPanel {...props} optionsLoading />);
    const form = screen.getByRole("button", { name: "Сохранить" }).closest("form");
    if (!form) throw new Error("Payment form is missing");
    fireEvent.submit(form);

    expect(props.onCreate).not.toHaveBeenCalled();
  });

  it("shows known payments and warns when history is incomplete without offering payment entry", () => {
    const incompletePage: ClientPaymentPage = {
      ...completePage,
      items: [
        {
          id: "payment-a",
          clientId: "client-a",
          serviceId: "service-a",
          serviceName: "Гитара",
          quantity: 1,
          unitPrice: 900,
          amount: 900,
          paidAt: "2026-11-20T09:00:00.000Z",
          comment: "Оплата",
        },
      ],
      totalCount: 1,
      totalPages: 1,
      historyIsComplete: false,
    };

    renderPanel({ page: incompletePage });

    expect(screen.getByRole("status").textContent).toContain("Финансовая история неполная");
    expect(screen.getByText("Оплата")).not.toBeNull();
    expect(screen.getByText(/Гитара · 1 занятие/)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Внести платёж" })).toBeNull();
    expect(screen.queryByText(/Баланс клиента:\s*[\d\s,.]+/i)).toBeNull();
  });

  it("shows the list to read-only staff without exposing payment creation", () => {
    renderPanel({ canRecord: false, page: { ...completePage, totalCount: 20, totalPages: 7 } });

    expect(screen.getByRole("heading", { name: "Финансовая история" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Внести платёж" })).toBeNull();
    expect(screen.getByRole("button", { name: "Обновить платежи" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Дальше" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Назад" })).toBeNull();
  });

  it("requires archived clients to be restored before creating a payment", () => {
    renderPanel({ clientArchived: true });

    expect(screen.getByRole("status").textContent).toContain("Клиента нужно восстановить");
    expect(screen.queryByRole("button", { name: "Внести платёж" })).toBeNull();
  });

  it("keeps PaymentRecord-only users independent from the read list grant", () => {
    const { props } = renderPanel({ canRead: false, page: null });

    expect(screen.getByRole("button", { name: "Внести платёж" })).not.toBeNull();
    expect(screen.getByText("Нет доступа к истории платежей.")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Обновить платежи" })).toBeNull();
    expect(props.onCreate).not.toHaveBeenCalled();
  });
});
