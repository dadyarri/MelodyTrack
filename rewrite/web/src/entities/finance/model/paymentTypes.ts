export type PaymentServiceOption = { id: string; name: string; unitPrice: number };
export type PaymentPrice = {
  serviceId: string;
  serviceName: string;
  effectiveFrom: string;
  amount: number;
};
export type ClientPayment = {
  id: string;
  clientId: string;
  serviceId: string;
  serviceName: string;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  paidAt: string;
  comment: string | null;
};
export type ClientPaymentPage = {
  items: ClientPayment[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  historyIsComplete: boolean;
  /** Local cache freshness marker used to keep acknowledged offline projections until this snapshot catches up. */
  offlineSnapshotAt?: number;
};
export type PaymentOptions = {
  paidAt: string;
  services: PaymentServiceOption[];
  priceHistory?: PaymentPrice[];
};
export type NewPaymentCommand = {
  commandId: string;
  clientId: string;
  serviceId: string;
  quantity: number;
  expectedUnitPrice: number;
  paidAt: string;
  comment: string | null;
};
