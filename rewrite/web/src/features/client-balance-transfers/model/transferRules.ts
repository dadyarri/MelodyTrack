import type { BalanceTransferSource, BalanceTransferTarget } from "@/entities/finance";

const maxTransferAmount = 999_999_999_999.99;

export function isValidTransferAmount(amount: number): boolean {
  return (
    Number.isFinite(amount) &&
    amount > 0 &&
    amount <= maxTransferAmount &&
    Number(amount.toFixed(2)) === amount
  );
}

export function calculateTransferAmount(quantity: number, unitPrice: number): number {
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    !Number.isFinite(unitPrice) ||
    unitPrice <= 0
  )
    return 0;
  const amount = (Math.round(unitPrice * 100) * quantity) / 100;
  return amount <= maxTransferAmount ? amount : 0;
}

export function canTransferBalance(input: {
  source: BalanceTransferSource | undefined;
  target: BalanceTransferTarget | undefined;
  sourceClientId: string;
  targetClientId: string;
  mode: "quantity" | "amount";
  quantity: number;
  customAmount: number;
  comment: string;
  administrator: boolean;
}): boolean {
  const {
    source,
    target,
    sourceClientId,
    targetClientId,
    mode,
    quantity,
    customAmount,
    comment,
    administrator,
  } = input;
  if (
    !source ||
    !target ||
    (sourceClientId === targetClientId && source.serviceId === target.serviceId)
  )
    return false;
  const amount =
    mode === "quantity" ? calculateTransferAmount(quantity, target.unitPrice) : customAmount;
  return (
    isValidTransferAmount(amount) &&
    amount <= source.amount &&
    (!administrator || comment.trim().length > 0)
  );
}
