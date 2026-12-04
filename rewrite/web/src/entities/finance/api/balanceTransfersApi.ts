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
  const quantity = number(value.quantity);
  const unitPrice = number(value.unitPrice);
  const amount = number(value.amount);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || unitPrice <= 0 || amount <= 0)
    throw invalidResponse();
  if (value.comment !== null && value.comment !== undefined && typeof value.comment !== "string")
    throw invalidResponse();
  return {
    id: text(value.id),
    clientId: text(value.clientId),
    sourceServiceId: text(value.sourceServiceId),
    sourceServiceName: text(value.sourceServiceName),
    targetServiceId: text(value.targetServiceId),
    targetServiceName: text(value.targetServiceName),
    quantity,
    unitPrice,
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
      quantity: command.quantity,
      expectedUnitPrice: command.expectedUnitPrice,
      comment: command.comment,
    },
    apiOptions(signal),
  );
  const transfer = readClientBalanceTransfer(response);
  if (transfer.id !== command.commandId || transfer.clientId !== command.clientId)
    throw invalidResponse();
  return transfer;
}
