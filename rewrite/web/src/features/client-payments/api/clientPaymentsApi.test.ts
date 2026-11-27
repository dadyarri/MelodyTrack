import { describe, expect, it, vi } from "vitest";
import type { applicationApi } from "@/shared/api";
import type { NewPaymentCommand } from "../ui/ClientPaymentsPanel";
import { createClientPayment, getClientFinancialHistory } from "./clientPaymentsApi";

const command: NewPaymentCommand = {
  commandId: "10000000-0000-4000-8000-000000000001",
  clientId: "20000000-0000-4000-8000-000000000001",
  serviceId: "30000000-0000-4000-8000-000000000001",
  quantity: 2,
  expectedUnitPrice: 1200,
  paidAt: "2026-11-27T09:00:00.000Z",
  comment: null,
};

function apiWithPaymentResponse(response: unknown) {
  const post = vi.fn().mockResolvedValue(response);
  const api = {
    clients: {
      byClientId: () => ({ payments: { post } }),
    },
  } as unknown as ReturnType<typeof applicationApi>;
  return { api, post };
}

describe("client payment API", () => {
  it("reads a payment with unknown quantity and price", async () => {
    const get = vi.fn().mockResolvedValue({
      items: [
        {
          id: "historical-a",
          clientId: command.clientId,
          serviceId: "30000000-0000-4000-8000-000000000001",
          serviceName: "Piano",
          amount: 1234.56,
          paidAt: new Date("2026-10-01T09:00:00Z"),
          comment: "source",
        },
      ],
      page: 1,
      pageSize: 10,
      totalCount: 1,
      totalPages: 1,
      historyIsComplete: false,
    });
    const api = {
      clients: { byClientId: () => ({ financialHistory: { get } }) },
    } as unknown as ReturnType<typeof applicationApi>;

    const result = await getClientFinancialHistory(
      api,
      new AbortController().signal,
      command.clientId,
    );

    expect(result.historyIsComplete).toBe(false);
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ queryParameters: { limit: 3 } }));
    expect(result.items[0]).toMatchObject({
      amount: 1234.56,
      serviceId: "30000000-0000-4000-8000-000000000001",
      serviceName: "Piano",
      quantity: null,
      unitPrice: null,
    });
  });

  it("accepts only a create response that confirms the submitted command ID", async () => {
    const { api, post } = apiWithPaymentResponse({ id: command.commandId });

    await expect(
      createClientPayment(api, new AbortController().signal, command),
    ).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0]?.[0]).toMatchObject({
      commandId: command.commandId,
      serviceId: command.serviceId,
      quantity: command.quantity,
      expectedUnitPrice: command.expectedUnitPrice,
    });
  });

  it.each([undefined, {}, { id: "40000000-0000-4000-8000-000000000001" }])(
    "treats a missing or mismatched create response as an ambiguous result",
    async (response) => {
      const { api } = apiWithPaymentResponse(response);

      await expect(
        createClientPayment(api, new AbortController().signal, command),
      ).rejects.toMatchObject({
        status: 0,
        transient: true,
      });
    },
  );
});
