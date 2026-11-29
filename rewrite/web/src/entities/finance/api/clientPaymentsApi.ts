import type { applicationApi } from "@/shared/api";
import { ApiError, apiOptions, invalidResponse, isObject } from "@/shared/api";
import type {
  ClientPayment,
  ClientPaymentPage,
  NewPaymentCommand,
  PaymentOptions,
  PaymentPrice,
} from "../model/paymentTypes";

type Api = ReturnType<typeof applicationApi>;

function requiredText(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw invalidResponse();
  return value;
}

function requiredNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidResponse();
  return value;
}

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalidResponse();
  return value;
}

function timestamp(value: unknown): string {
  const parsed = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) throw invalidResponse();
  return parsed.toISOString();
}

export function readClientPaymentOptions(value: unknown): PaymentOptions {
  if (!isObject(value) || !Array.isArray(value.services)) throw invalidResponse();
  const priceHistory: PaymentPrice[] =
    value.priceHistory === undefined
      ? []
      : (() => {
          if (!Array.isArray(value.priceHistory)) throw invalidResponse();
          return value.priceHistory.map((raw: unknown) => {
            if (!isObject(raw)) throw invalidResponse();
            const amount = requiredNumber(raw.amount);
            if (amount < 0) throw invalidResponse();
            return {
              serviceId: requiredText(raw.serviceId),
              serviceName: requiredText(raw.serviceName),
              effectiveFrom: timestamp(raw.effectiveFrom),
              amount,
            };
          });
        })();
  return {
    paidAt: timestamp(value.paidAt),
    services: value.services.map((service: unknown) => {
      if (!isObject(service)) throw invalidResponse();
      const unitPrice = requiredNumber(service.unitPrice);
      if (unitPrice <= 0) throw invalidResponse();
      return { id: requiredText(service.id), name: requiredText(service.name), unitPrice };
    }),
    priceHistory,
  };
}

export function readClientPaymentPage(value: unknown): ClientPaymentPage {
  if (
    !isObject(value) ||
    !Array.isArray(value.items) ||
    typeof value.historyIsComplete !== "boolean"
  )
    throw invalidResponse();
  return {
    items: value.items.map((entry: unknown): ClientPayment => {
      if (!isObject(entry)) throw invalidResponse();
      const quantity = entry.quantity == null ? null : requiredNumber(entry.quantity);
      const unitPrice = entry.unitPrice == null ? null : requiredNumber(entry.unitPrice);
      if ((quantity === null) !== (unitPrice === null)) throw invalidResponse();
      return {
        id: requiredText(entry.id),
        clientId: requiredText(entry.clientId),
        serviceId: requiredText(entry.serviceId),
        serviceName: requiredText(entry.serviceName),
        quantity,
        unitPrice,
        amount: requiredNumber(entry.amount),
        paidAt: timestamp(entry.paidAt),
        comment: nullableText(entry.comment),
      };
    }),
    page: requiredNumber(value.page),
    pageSize: requiredNumber(value.pageSize),
    totalCount: requiredNumber(value.totalCount),
    totalPages: requiredNumber(value.totalPages),
    historyIsComplete: value.historyIsComplete,
  };
}

export async function getClientFinancialHistory(
  api: Api,
  signal: AbortSignal,
  clientId: string,
  limit = 3,
): Promise<ClientPaymentPage> {
  const response = await api.clients.byClientId(clientId).financialHistory.get({
    ...apiOptions(signal),
    queryParameters: { limit },
  });
  if (!response) throw invalidResponse();
  return readClientPaymentPage(response);
}

export async function getClientPaymentOptions(
  api: Api,
  signal: AbortSignal,
  clientId: string,
  paidAt: string | null,
): Promise<PaymentOptions> {
  const response = await api.clients.byClientId(clientId).payments.optionsPath.get({
    ...apiOptions(signal),
    ...(paidAt ? { queryParameters: { paidAt: new Date(paidAt) } } : {}),
  });
  if (!response) throw invalidResponse();
  return readClientPaymentOptions(response);
}

export async function getPaymentCreationOptions(
  api: Api,
  signal: AbortSignal,
  paidAt: string | null,
): Promise<PaymentOptions> {
  const response = await api.payments.createOptions.get({
    ...apiOptions(signal),
    ...(paidAt ? { queryParameters: { paidAt: new Date(paidAt) } } : {}),
  });
  if (!response) throw invalidResponse();
  return readClientPaymentOptions(response);
}

export async function createClientPayment(
  api: Api,
  signal: AbortSignal,
  command: NewPaymentCommand,
): Promise<void> {
  const response = await api.clients.byClientId(command.clientId).payments.post(
    {
      commandId: command.commandId,
      serviceId: command.serviceId,
      quantity: command.quantity,
      expectedUnitPrice: command.expectedUnitPrice,
      paidAt: new Date(command.paidAt),
      comment: command.comment,
    },
    apiOptions(signal),
  );
  if (response?.id !== command.commandId)
    throw new ApiError(
      "Не удалось подтвердить результат платежа. Повторите отправку с тем же ключом.",
    );
}
