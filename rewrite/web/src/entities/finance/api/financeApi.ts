import type { applicationApi } from "@/shared/api";
import { apiOptions, invalidResponse, isObject } from "@/shared/api";

type Api = ReturnType<typeof applicationApi>;
export type FinancialBalance = {
  clientId: string;
  amount: number | null;
  historyIsComplete: boolean;
  services: { serviceId: string; serviceName: string; amount: number }[];
};
export type PaymentHistoryItem = {
  id: string;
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

function text(value: unknown): string {
  if (typeof value !== "string" || !value) throw invalidResponse();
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
      return {
        id: text(raw.id),
        clientId: text(raw.clientId),
        clientName: text(raw.clientName),
        serviceId: text(raw.serviceId),
        serviceName: text(raw.serviceName),
        quantity,
        unitPrice,
        amount: number(raw.amount),
        paidAt: date(raw.paidAt),
        comment: raw.comment == null ? null : text(raw.comment),
      };
    }),
    page: number(value.page),
    pageSize: number(value.pageSize),
    totalCount: number(value.totalCount),
    totalPages: number(value.totalPages),
  };
}

export async function getClientBalances(
  api: Api,
  signal: AbortSignal,
  clientIds: string[],
): Promise<FinancialBalance[]> {
  if (!clientIds.length) return [];
  const result = await api.clients.financialBalances.get({
    ...apiOptions(signal),
    queryParameters: { clientIds: clientIds.join(",") },
  });
  if (!isObject(result) || !Array.isArray(result.items)) throw invalidResponse();
  return result.items.map((raw: unknown) => {
    if (
      !isObject(raw) ||
      typeof raw.historyIsComplete !== "boolean" ||
      !Array.isArray(raw.services)
    )
      throw invalidResponse();
    return {
      clientId: text(raw.clientId),
      amount: raw.amount == null ? null : number(raw.amount),
      historyIsComplete: raw.historyIsComplete,
      services: raw.services.map((entry: unknown) => {
        if (!isObject(entry)) throw invalidResponse();
        return {
          serviceId: text(entry.serviceId),
          serviceName: text(entry.serviceName),
          amount: number(entry.amount),
        };
      }),
    };
  });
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
