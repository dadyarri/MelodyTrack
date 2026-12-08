export type BalanceTransferDraft = {
  sourceServiceId: string;
  targetServiceId: string;
  quantity: string;
  mode: "quantity" | "amount";
  customAmount: string;
  targetClientId: string;
  targetClientName: string;
  comment: string;
};

export function readBalanceTransferDraft(
  value: unknown,
  currentClientId: string,
  currentClientName: string,
): BalanceTransferDraft | null {
  if (!value || typeof value !== "object") return null;
  const draft = value as Record<string, unknown>;
  const stringField = (key: string, fallback: string): string =>
    typeof draft[key] === "string" ? (draft[key] as string) : fallback;
  if (
    (draft.mode !== undefined && draft.mode !== "quantity" && draft.mode !== "amount") ||
    (draft.targetClientId !== undefined && typeof draft.targetClientId !== "string") ||
    (draft.targetClientName !== undefined && typeof draft.targetClientName !== "string")
  )
    return null;
  return {
    sourceServiceId: stringField("sourceServiceId", ""),
    targetServiceId: stringField("targetServiceId", ""),
    quantity: stringField("quantity", "1"),
    mode: draft.mode === "amount" ? "amount" : "quantity",
    customAmount: stringField("customAmount", ""),
    targetClientId: stringField("targetClientId", currentClientId),
    targetClientName: stringField("targetClientName", currentClientName),
    comment: stringField("comment", ""),
  };
}
