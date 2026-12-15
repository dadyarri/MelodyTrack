import { describe, expect, it } from "vitest";
import { readCachedClientBalanceTransferOptions } from "./balanceTransfersApi";

describe("balance transfer cache reader", () => {
  it("upgrades older same-client history without discarding the cached options", () => {
    const result = readCachedClientBalanceTransferOptions(
      {
        sources: [{ serviceId: "service-1", serviceName: "Гитара", amount: 2000 }],
        targets: [{ serviceId: "service-2", serviceName: "Вокал", unitPrice: 1000 }],
        transfers: [
          {
            id: "019ad000-0000-7000-8000-000000000001",
            clientId: "019ad000-0000-7000-8000-000000000002",
            sourceServiceId: "service-1",
            sourceServiceName: "Гитара",
            targetServiceId: "service-2",
            targetServiceName: "Вокал",
            quantity: 1,
            unitPrice: 1000,
            amount: 1000,
            transferredAt: "2026-12-01T10:00:00Z",
            comment: null,
          },
        ],
      },
      "Петров Пётр",
    );

    expect(result.transfers[0]).toMatchObject({
      targetClientId: "019ad000-0000-7000-8000-000000000002",
      sourceClientName: "Петров Пётр",
      targetClientName: "Петров Пётр",
      customAmount: null,
      quantity: 1,
    });
  });
});
