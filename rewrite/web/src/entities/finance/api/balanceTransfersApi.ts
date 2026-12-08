import type { applicationApi } from "@/shared/api";
import { apiOptions, invalidResponse, isObject } from "@/shared/api";
import type {
  ClientBalanceTransfer,
  ClientBalanceTransferOptions,
  NewBalanceTransferCommand,
} from "../model/balanceTransferTypes";

type Api = ReturnType<typeof applicationApi>;

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw invalidResponse();
  return value;
}

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidResponse();
  return value;
}

function timestamp(value: unknown): string {
  const parsed = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) throw invalidResponse();
  return parsed.toISOString();
}

export function readClientBalanceTransfer(value: unknown): ClientBalanceTransfer {
  if (!isObject(value)) throw invalidResponse();
  const quantity = value.quantity == null ? null : number(value.quantity);
  const unitPrice = value.unitPrice == null ? null : number(value.unitPrice);
  const customAmount = value.customAmount == null ? null : number(value.customAmount);
  const amount = number(value.amount);
  if (
    (quantity === null) !== (unitPrice === null) ||
    (quantity === null) === (customAmount === null) ||
    (quantity !== null && (!Number.isSafeInteger(quantity) || quantity < 1)) ||
    (unitPrice !== null && unitPrice <= 0) ||
    (customAmount !== null && customAmount <= 0) ||
    amount <= 0
  )
    throw invalidResponse();
  if (value.comment !== null && value.comment !== undefined && typeof value.comment !== "string")
    throw invalidResponse();
  return {
    id: text(value.id),
    clientId: text(value.clientId),
    targetClientId: text(value.targetClientId),
    sourceClientName: text(value.sourceClientName),
    targetClientName: text(value.targetClientName),
    sourceServiceId: text(value.sourceServiceId),
    sourceServiceName: text(value.sourceServiceName),
    targetServiceId: text(value.targetServiceId),
    targetServiceName: text(value.targetServiceName),
    quantity,
    unitPrice,
    customAmount,
    amount,
    transferredAt: timestamp(value.transferredAt),
    comment: (value.comment as string | null | undefined) ?? null,
  };
}

export function readClientBalanceTransferOptions(value: unknown): ClientBalanceTransferOptions {
  if (
    !isObject(value) ||
    !Array.isArray(value.sources) ||
    !Array.isArray(value.targets) ||
    !Array.isArray(value.transfers)
  )
    throw invalidResponse();
  const sources = value.sources.map((raw: unknown) => {
    if (!isObject(raw)) throw invalidResponse();
    const amount = number(raw.amount);
    if (amount <= 0) throw invalidResponse();
    return { serviceId: text(raw.serviceId), serviceName: text(raw.serviceName), amount };
  });
  const targets = value.targets.map((raw: unknown) => {
    if (!isObject(raw)) throw invalidResponse();
    const unitPrice = number(raw.unitPrice);
    if (unitPrice <= 0) throw invalidResponse();
    return { serviceId: text(raw.serviceId), serviceName: text(raw.serviceName), unitPrice };
  });
  return {
    sources,
    targets,
    transfers: value.transfers.map(readClientBalanceTransfer),
  };
}

/** Reads a server cache written before transfers supported multiple clients and custom amounts. */
export function readCachedClientBalanceTransferOptions(
  value: unknown,
  legacyClientName: string,
): ClientBalanceTransferOptions {
  if (!isObject(value) || !Array.isArray(value.transfers)) throw invalidResponse();
  const transfers = value.transfers.map((transfer: unknown) => {
    if (!isObject(transfer) || "targetClientId" in transfer) return transfer;
    return {
      ...transfer,
      targetClientId: transfer.clientId,
      sourceClientName: legacyClientName,
      targetClientName: legacyClientName,
      customAmount: null,
    };
  });
  return readClientBalanceTransferOptions({ ...value, transfers });
}

export async function getClientBalanceTransferOptions(
  api: Api,
  signal: AbortSignal,
  clientId: string,
): Promise<ClientBalanceTransferOptions> {
  const response = await api.clients
    .byClientId(clientId)
    .balanceTransfers.optionsPath.get(apiOptions(signal));
  if (!response) throw invalidResponse();
  return readClientBalanceTransferOptions(response);
}

export async function createClientBalanceTransfer(
  api: Api,
  signal: AbortSignal,
  command: NewBalanceTransferCommand,
): Promise<ClientBalanceTransfer> {
  const response = await api.clients.byClientId(command.clientId).balanceTransfers.post(
    {
      commandId: command.commandId,
      sourceServiceId: command.sourceServiceId,
      targetServiceId: command.targetServiceId,
      targetClientId: command.targetClientId ?? null,
      quantity: command.quantity,
      expectedUnitPrice: command.expectedUnitPrice,
      customAmount: command.customAmount ?? null,
      comment: command.comment,
    },
    apiOptions(signal),
  );
  const transfer = readClientBalanceTransfer(response);
  if (
    transfer.id !== command.commandId ||
    transfer.clientId !== command.clientId ||
    transfer.targetClientId !== (command.targetClientId ?? command.clientId)
  )
    throw invalidResponse();
  return transfer;
}
