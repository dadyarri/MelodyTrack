import { describe, expect, it } from "vitest";
import type {
  BalanceTransferSource,
  BalanceTransferTarget,
  NewBalanceTransferCommand,
} from "@/entities/finance";
import {
  calculateTransferAmount,
  canTransferBalance,
  isValidTransferAmount,
} from "./transferRules";
import { readBalanceTransferQueue, retryBalanceTransfer } from "./useClientBalanceTransfers";

const source: BalanceTransferSource = {
  serviceId: "019ad000-0000-7000-8000-000000000004",
  serviceName: "Гитара",
  amount: 3000,
};
const target: BalanceTransferTarget = {
  serviceId: "019ad000-0000-7000-8000-000000000005",
  serviceName: "Вокал",
  unitPrice: 1500,
};
const command: NewBalanceTransferCommand = {
  commandId: "019ad000-0000-7000-8000-000000000001",
  clientId: "019ad000-0000-7000-8000-000000000002",
  sourceServiceId: source.serviceId,
  targetServiceId: target.serviceId,
  targetClientId: null,
  quantity: 2,
  expectedUnitPrice: target.unitPrice,
  customAmount: null,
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
        sourceClientId: "client-1",
        targetClientId: "client-1",
        mode: "quantity",
        quantity: 2,
        customAmount: 0,
        comment: "",
        administrator: false,
      }),
    ).toBe(false);
  });

  it("requires a comment for administrators and allows a blank superuser comment", () => {
    expect(
      canTransferBalance({
        source,
        target,
        sourceClientId: "client-1",
        targetClientId: "client-1",
        mode: "quantity",
        quantity: 2,
        customAmount: 0,
        comment: "  ",
        administrator: true,
      }),
    ).toBe(false);
    expect(
      canTransferBalance({
        source,
        target,
        sourceClientId: "client-1",
        targetClientId: "client-1",
        mode: "quantity",
        quantity: 2,
        customAmount: 0,
        comment: "",
        administrator: false,
      }),
    ).toBe(true);
  });

  it("allows a custom amount across clients, including the same service", () => {
    expect(
      canTransferBalance({
        source,
        target: { ...target, serviceId: source.serviceId },
        sourceClientId: "client-1",
        targetClientId: "client-2",
        mode: "amount",
        quantity: 0,
        customAmount: 1250.5,
        comment: "",
        administrator: false,
      }),
    ).toBe(true);
    expect(
      canTransferBalance({
        source,
        target,
        sourceClientId: "client-1",
        targetClientId: "client-2",
        mode: "amount",
        quantity: 0,
        customAmount: 0.29,
        comment: "",
        administrator: false,
      }),
    ).toBe(true);
    expect(
      canTransferBalance({
        source,
        target,
        sourceClientId: "client-1",
        targetClientId: "client-2",
        mode: "amount",
        quantity: 0,
        customAmount: 1.1,
        comment: "",
        administrator: false,
      }),
    ).toBe(true);
  });

  it("keeps same-service transfers invalid for one client", () => {
    expect(
      canTransferBalance({
        source,
        target: { ...target, serviceId: source.serviceId },
        sourceClientId: "client-1",
        targetClientId: "client-1",
        mode: "amount",
        quantity: 0,
        customAmount: 100,
        comment: "",
        administrator: false,
      }),
    ).toBe(false);
  });

  it("rejects custom amounts beyond the balance, outside cents, or above the storage limit", () => {
    const base = {
      source,
      target,
      sourceClientId: "client-1",
      targetClientId: "client-2",
      mode: "amount" as const,
      quantity: 0,
      comment: "",
      administrator: false,
    };
    expect(canTransferBalance({ ...base, customAmount: source.amount + 0.01 })).toBe(false);
    expect(canTransferBalance({ ...base, customAmount: 0.009 })).toBe(false);
    expect(canTransferBalance({ ...base, customAmount: 1_000_000_000_000 })).toBe(false);
  });

  it("validates cent precision for common fractions and large amounts", () => {
    expect(isValidTransferAmount(0.29)).toBe(true);
    expect(isValidTransferAmount(1.1)).toBe(true);
    expect(isValidTransferAmount(9_999_999_999.99)).toBe(true);
    expect(isValidTransferAmount(999_999_999_999.99)).toBe(true);
    expect(isValidTransferAmount(0.009)).toBe(false);
  });

  it("rejects a quantity total above the storage limit", () => {
    expect(
      canTransferBalance({
        source: { ...source, amount: 999_999_999_999.99 },
        target: { ...target, unitPrice: 500_000_000_000 },
        sourceClientId: "client-1",
        targetClientId: "client-2",
        mode: "quantity",
        quantity: 2,
        customAmount: 0,
        comment: "",
        administrator: false,
      }),
    ).toBe(false);
  });

  it("retries with the same command ID and payload", () => {
    const queued = [{ command, status: "conflict" as const, error: "Цена изменилась" }];
    const retried = retryBalanceTransfer(queued, command.commandId);
    expect(retried).toEqual([{ command, status: "pending" }]);
    expect(retried[0]?.command.commandId).toBe(command.commandId);
  });

  it("upgrades an existing quantity queue entry with default same-client metadata", () => {
    const oldCommand = { ...command } as Record<string, unknown>;
    delete oldCommand.targetClientId;
    delete oldCommand.customAmount;
    const result = readBalanceTransferQueue(
      {
        schemaVersion: 1,
        ownerStaffId: "019ad000-0000-7000-8000-000000000003",
        items: [{ command: oldCommand, status: "pending" }],
      },
      "019ad000-0000-7000-8000-000000000003",
    );
    expect(result.items[0]?.command).toMatchObject({ targetClientId: null, customAmount: null });
  });
});
