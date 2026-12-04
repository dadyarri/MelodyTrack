import { describe, expect, it } from "vitest";
import type {
  BalanceTransferSource,
  BalanceTransferTarget,
  NewBalanceTransferCommand,
} from "@/entities/finance";
import { calculateTransferAmount, canTransferBalance } from "./transferRules";
import { retryBalanceTransfer } from "./useClientBalanceTransfers";

const source: BalanceTransferSource = { serviceId: "source", serviceName: "Гитара", amount: 3000 };
const target: BalanceTransferTarget = {
  serviceId: "target",
  serviceName: "Вокал",
  unitPrice: 1500,
};
const command: NewBalanceTransferCommand = {
  commandId: "019ad000-0000-7000-8000-000000000001",
  clientId: "019ad000-0000-7000-8000-000000000002",
  sourceServiceId: source.serviceId,
  targetServiceId: target.serviceId,
  quantity: 2,
  expectedUnitPrice: target.unitPrice,
  comment: null,
};

describe("client balance transfer rules", () => {
  it("calculates target lessons at the current regular price", () => {
    expect(calculateTransferAmount(2, target.unitPrice)).toBe(3000);
  });

  it("rejects a transfer larger than the positive source balance", () => {
    expect(
      canTransferBalance({
        source: { ...source, amount: 2999 },
        target,
        quantity: 2,
        comment: "",
        administrator: false,
      }),
    ).toBe(false);
  });

  it("requires a comment for administrators and allows a blank superuser comment", () => {
    expect(
      canTransferBalance({ source, target, quantity: 2, comment: "  ", administrator: true }),
    ).toBe(false);
    expect(
      canTransferBalance({ source, target, quantity: 2, comment: "", administrator: false }),
    ).toBe(true);
  });

  it("retries with the same command ID and payload", () => {
    const queued = [{ command, status: "conflict" as const, error: "Цена изменилась" }];
    const retried = retryBalanceTransfer(queued, command.commandId);
    expect(retried).toEqual([{ command, status: "pending" }]);
    expect(retried[0]?.command.commandId).toBe(command.commandId);
  });
});
