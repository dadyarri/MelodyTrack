import type { applicationApi } from "@/shared/api";
import { apiOptions, invalidResponse, isObject } from "@/shared/api";

type Api = ReturnType<typeof applicationApi>;
export type PaymentHistoryItem = {
  id: string;
  version: number;
  clientId: string;
  clientName: string;
  serviceId: string;
  serviceName: string;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  paidAt: string;
  comment: string | null;
};
export type PaymentHistoryPage = {
  items: PaymentHistoryItem[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
};
export type PaymentHistoryQuery = {
  q: string;
  serviceId: string;
  from: string;
  to: string;
  sort: string;
  page: number;
  pageSize: number;
};
export type PaymentHistoryOptions = { services: { id: string; name: string }[] };
export type PaymentPrice = {
  serviceId: string;
  serviceName: string;
  effectiveFrom: string;
  amount: number;
};
export type EditablePayment = PaymentHistoryItem & { version: number };
export type PaymentEditOptions = {
  payment: EditablePayment;
  clientOptions: { id: string; name: string }[];
  clientOptionsHasMore: boolean;
  services: { id: string; name: string }[];
  quote: { serviceId: string; paidAt: string; unitPrice: number | null } | null;
  priceHistory?: PaymentPrice[];
};
export type PaymentEditOptionsQuery = {
  q?: string;
  serviceId?: string;
  paidAt?: string;
};
export type PaymentUpdateCommand = {
  commandId: string;
  expectedVersion: number;
  clientId: string;
  serviceId: string;
  quantity: number | null;
  paidAt: string;
  comment: string;
  expectedUnitPrice: number | null;
};

function text(value: unknown): string {
  if (typeof value !== "string" || !value) throw invalidResponse();
  return value;
}
function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalidResponse();
  return value;
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidResponse();
  return value;
}
function date(value: unknown): string {
  const parsed = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) throw invalidResponse();
  return parsed.toISOString();
}

export function readPaymentHistoryPage(value: unknown): PaymentHistoryPage {
  if (!isObject(value) || !Array.isArray(value.items)) throw invalidResponse();
  return {
    items: value.items.map((raw: unknown): PaymentHistoryItem => {
      if (!isObject(raw)) throw invalidResponse();
      const quantity = raw.quantity == null ? null : number(raw.quantity);
      const unitPrice = raw.unitPrice == null ? null : number(raw.unitPrice);
      if ((quantity === null) !== (unitPrice === null)) throw invalidResponse();
      const version = number(raw.version);
      if (!Number.isInteger(version) || version < 1) throw invalidResponse();
      return {
        id: text(raw.id),
        version,
        clientId: text(raw.clientId),
        clientName: text(raw.clientName),
        serviceId: text(raw.serviceId),
        serviceName: text(raw.serviceName),
        quantity,
        unitPrice,
        amount: number(raw.amount),
        paidAt: date(raw.paidAt),
        comment: nullableText(raw.comment),
      };
    }),
    page: number(value.page),
    pageSize: number(value.pageSize),
    totalCount: number(value.totalCount),
    totalPages: number(value.totalPages),
  };
}

export function readPaymentEditOptions(value: unknown): PaymentEditOptions {
  if (
    !isObject(value) ||
    !isObject(value.payment) ||
    !Array.isArray(value.clientOptions) ||
    typeof value.clientOptionsHasMore !== "boolean" ||
    !Array.isArray(value.services)
  )
    throw invalidResponse();
  const raw = value.payment;
  const quantity = raw.quantity == null ? null : number(raw.quantity);
  const unitPrice = raw.unitPrice == null ? null : number(raw.unitPrice);
  const payment: EditablePayment = {
    id: text(raw.id),
    clientId: text(raw.clientId),
    clientName: text(raw.clientName),
    serviceId: text(raw.serviceId),
    serviceName: text(raw.serviceName),
    quantity,
    unitPrice,
    amount: number(raw.amount),
    paidAt: date(raw.paidAt),
    comment: nullableText(raw.comment),
    version: number(raw.version),
  };
  if (!Number.isInteger(payment.version) || payment.version < 1) throw invalidResponse();
  const clientOptions = value.clientOptions.map((item: unknown) => {
    if (!isObject(item)) throw invalidResponse();
    return { id: text(item.id), name: text(item.name) };
  });
  if (!clientOptions.some((item) => item.id === payment.clientId)) throw invalidResponse();
  const services = value.services.map((item: unknown) => {
    if (!isObject(item)) throw invalidResponse();
    return { id: text(item.id), name: text(item.name) };
  });
  const priceHistory: PaymentPrice[] =
    value.priceHistory === undefined
      ? []
      : (() => {
          if (!Array.isArray(value.priceHistory)) throw invalidResponse();
          return value.priceHistory.map((item: unknown) => {
            if (!isObject(item)) throw invalidResponse();
            const amount = number(item.amount);
            if (amount < 0) throw invalidResponse();
            return {
              serviceId: text(item.serviceId),
              serviceName: text(item.serviceName),
              effectiveFrom: date(item.effectiveFrom),
              amount,
            };
          });
        })();
  let quote: PaymentEditOptions["quote"] = null;
  if (value.quote !== null && value.quote !== undefined) {
    if (!isObject(value.quote)) throw invalidResponse();
    // Kiota deserializes a null object property as an empty model.
    if (Object.keys(value.quote).length > 0) {
      quote = {
        serviceId: text(value.quote.serviceId),
        paidAt: date(value.quote.paidAt),
        unitPrice: value.quote.unitPrice == null ? null : number(value.quote.unitPrice),
      };
    }
  }
  return {
    payment,
    clientOptions,
    clientOptionsHasMore: value.clientOptionsHasMore,
    services,
    quote,
    priceHistory,
  };
}

export async function getPaymentHistory(
  api: Api,
  signal: AbortSignal,
  query: PaymentHistoryQuery,
): Promise<PaymentHistoryPage> {
  const result = await api.payments.get({
    ...apiOptions(signal),
    queryParameters: {
      q: query.q || undefined,
      serviceId: query.serviceId || undefined,
      from: query.from || undefined,
      to: query.to || undefined,
      sort: query.sort,
      page: query.page,
      pageSize: query.pageSize,
    },
  });
  if (!result) throw invalidResponse();
  return readPaymentHistoryPage(result);
}

export async function getPaymentHistoryOptions(
  api: Api,
  signal: AbortSignal,
): Promise<PaymentHistoryOptions> {
  const result = await api.payments.optionsPath.get(apiOptions(signal));
  if (!isObject(result) || !Array.isArray(result.services)) throw invalidResponse();
  return {
    services: result.services.map((raw: unknown) => {
      if (!isObject(raw)) throw invalidResponse();
      return { id: text(raw.id), name: text(raw.name) };
    }),
  };
}

export async function getPaymentEditOptions(
  api: Api,
  signal: AbortSignal,
  paymentId: string,
  query: PaymentEditOptionsQuery = {},
): Promise<PaymentEditOptions> {
  const result = await api.payments.byPaymentId(paymentId).editOptions.get({
    ...apiOptions(signal),
    queryParameters: {
      q: query.q || undefined,
      serviceId: query.serviceId || undefined,
      paidAt: query.paidAt ? new Date(query.paidAt) : undefined,
    },
  });
  if (!result) throw invalidResponse();
  const options = readPaymentEditOptions(result);
  if (options.payment.id !== paymentId) throw invalidResponse();
  return options;
}

export async function updatePayment(
  api: Api,
  signal: AbortSignal,
  paymentId: string,
  command: PaymentUpdateCommand,
): Promise<void> {
  await api.payments
    .byPaymentId(paymentId)
    .put({ ...command, paidAt: new Date(command.paidAt) }, apiOptions(signal));
}

export async function deletePayment(
  api: Api,
  signal: AbortSignal,
  paymentId: string,
  command: { commandId: string; expectedVersion: number },
): Promise<void> {
  await api.payments.byPaymentId(paymentId).delete(command, apiOptions(signal));
}
