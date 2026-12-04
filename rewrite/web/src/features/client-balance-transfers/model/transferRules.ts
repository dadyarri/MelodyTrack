import type { BalanceTransferSource, BalanceTransferTarget } from "@/entities/finance";

export function calculateTransferAmount(quantity: number, unitPrice: number): number {
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    !Number.isFinite(unitPrice) ||
    unitPrice <= 0
  )
    return 0;
  return (Math.round(unitPrice * 100) * quantity) / 100;
}

export function canTransferBalance(input: {
  source: BalanceTransferSource | undefined;
  target: BalanceTransferTarget | undefined;
  quantity: number;
  comment: string;
  administrator: boolean;
}): boolean {
  const { source, target, quantity, comment, administrator } = input;
  if (
    !source ||
    !target ||
    source.serviceId === target.serviceId ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1
  )
    return false;
  const amount = calculateTransferAmount(quantity, target.unitPrice);
  return amount > 0 && amount <= source.amount && (!administrator || comment.trim().length > 0);
}
