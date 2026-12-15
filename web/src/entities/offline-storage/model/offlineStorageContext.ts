import { createContext, useContext } from "react";

type Status = "idle" | "checking" | "unlocked" | "blocked" | "error";
export type State = { staffId: string | null; status: Status; error: string | null };
export type Authentication = { source: "credential" | "restore" };
export type OfflineStorageContextValue = State & {
  authenticate(staffId: string, context: Authentication): void;
  clear(): void;
  logout(): Promise<void>;
  get(id: string): Promise<unknown | undefined>;
  put(
    id: string,
    value: unknown,
    kind: "pending" | "cache" | "applied" | "conflict",
    options?: { pinned?: boolean },
  ): Promise<void>;
  remove(id: string): Promise<void>;
  revokeClientAccess(): Promise<void>;
  configureClientWriteAccess(allowed: boolean): Promise<void>;
};
export const OfflineStorageContext = createContext<OfflineStorageContextValue | null>(null);

export const useOfflineStorage = () => useContext(OfflineStorageContext);
