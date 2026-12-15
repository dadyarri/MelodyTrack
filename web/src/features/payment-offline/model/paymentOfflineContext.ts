import { createContext, useContext } from "react";
import type {
  ClientPaymentPage,
  NewPaymentCommand,
  PaymentHistoryItem,
  PaymentUpdateCommand,
  readClientPaymentOptions,
} from "@/entities/finance";
import type { CacheRead } from "@/shared/offline/serverCache";

export type PaymentDeleteCommand = {
  paymentId: string;
  commandId: string;
  expectedVersion: number;
};
export type PaymentOfflineCommand = {
  schemaVersion: 1;
  ownerStaffId: string;
  commandId: string;
  operation: "create" | "update" | "delete";
  paymentId: string;
  payload: NewPaymentCommand | PaymentUpdateCommand | PaymentDeleteCommand;
  base: PaymentHistoryItem | null;
  projection: PaymentHistoryItem | null;
  createdAt: number;
  status: "pending" | "conflict" | "rejected";
  error?: string;
};
export type ConfirmedPaymentCommand = Omit<PaymentOfflineCommand, "status" | "error"> & {
  status: "confirmed";
  confirmedAt: number;
};
export type OfflineValue = {
  ready: boolean;
  syncing: boolean;
  sendingCommandId?: string | null;
  error: string | null;
  commands: PaymentOfflineCommand[];
  confirmedCommands: ConfirmedPaymentCommand[];
  acceptedCommandIds: string[];
  revision: number;
  enqueueCreate(command: NewPaymentCommand, projection: PaymentHistoryItem): Promise<void>;
  enqueueUpdate(
    command: PaymentUpdateCommand,
    base: PaymentHistoryItem,
    projection: PaymentHistoryItem,
  ): Promise<void>;
  enqueueDelete(command: PaymentDeleteCommand, base: PaymentHistoryItem): Promise<void>;
  retry(commandId: string): Promise<void>;
  discard(commandId: string): Promise<void>;
  readCache<T>(
    key: string,
    load: () => Promise<T>,
    read: (value: unknown) => T,
    signal: AbortSignal,
  ): Promise<CacheRead<T>>;
  get(key: string): Promise<unknown | undefined>;
  put(
    key: string,
    value: unknown,
    kind?: "cache" | "pending" | "applied" | "conflict",
  ): Promise<void>;
  remove(key: string): Promise<void>;
  readClientHistory(
    clientId: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<ClientPaymentPage>;
  readCreateOptions(
    paidAt: string | null,
    signal: AbortSignal,
    legacyClientId?: string,
  ): Promise<ReturnType<typeof readClientPaymentOptions>>;
  projectClientHistory(page: ClientPaymentPage | null, clientId: string): ClientPaymentPage | null;
  hasPendingClientCommands(clientId: string): boolean;
  getBalanceGeneration(): number;
  confirmClientBalanceRefresh(clientIds: string[], observedGeneration: number): Promise<void>;
};

export const PaymentOfflineContext = createContext<OfflineValue | null>(null);

export function usePaymentOffline(): OfflineValue {
  const value = useContext(PaymentOfflineContext);
  if (!value) throw new Error("PaymentOfflineProvider is required.");
  return value;
}
