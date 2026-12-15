export type BalanceTransferSource = {
  serviceId: string;
  serviceName: string;
  amount: number;
};

export type BalanceTransferTarget = {
  serviceId: string;
  serviceName: string;
  unitPrice: number;
};

export type ClientBalanceTransfer = {
  id: string;
  clientId: string;
  targetClientId: string;
  sourceClientName: string;
  targetClientName: string;
  sourceServiceId: string;
  sourceServiceName: string;
  targetServiceId: string;
  targetServiceName: string;
  quantity: number | null;
  unitPrice: number | null;
  customAmount: number | null;
  amount: number;
  transferredAt: string;
  comment: string | null;
};

export type ClientBalanceTransferOptions = {
  sources: BalanceTransferSource[];
  targets: BalanceTransferTarget[];
  transfers: ClientBalanceTransfer[];
};

export type NewBalanceTransferCommand = {
  commandId: string;
  clientId: string;
  sourceServiceId: string;
  targetServiceId: string;
  targetClientId?: string | null;
  quantity: number | null;
  expectedUnitPrice: number | null;
  customAmount?: number | null;
  comment: string | null;
};
