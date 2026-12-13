import { createContext, useContext } from "react";
import type { ApiError, applicationApi, StaffFactor, StaffIdentity } from "@/shared/api";

type SessionStatus = "restoring" | "anonymous" | "authenticating" | "authenticated" | "offline";
export type FactorPresentation = { method: StaffFactor["method"]; canUsePasskey: boolean };
export type SessionState = {
  staff: StaffIdentity | null;
  status: SessionStatus;
  factor: FactorPresentation | null;
  passkeyReady: boolean;
  preparingPasskey: boolean;
  error: ApiError | null;
};
type SessionContextValue = SessionState & {
  restoreSession(): Promise<void>;
  synchronizeIdentity(signal: AbortSignal): Promise<void>;
  /** Read-only GET callback; it may run once more after an active-session refresh. */
  request<T>(
    send: (api: ReturnType<typeof applicationApi>, signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T>;
  /** Sends a mutation once; credential challenges and writes must never be replayed. */
  mutate<T>(
    send: (api: ReturnType<typeof applicationApi>, signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T>;
  /** Clears a session after a successful server-side revocation, without another logout request. */
  endRevokedSession(): void;
  signInWithPassword(login: string, password: string): Promise<void>;
  preparePasskey(): Promise<void>;
  signInWithPasskey(): Promise<void>;
  completeFactor(code: string): Promise<void>;
  completeFactorWithPasskey(): Promise<void>;
  completeRegistration(
    challenge: string,
    authenticatorCode?: string,
    passkeyResponse?: Record<string, unknown>,
  ): Promise<boolean>;
  cancelSignIn(): void;
  signOut(): Promise<void>;
  clearError(): void;
};

export const SessionContext = createContext<SessionContextValue | null>(null);

export function useStaffSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("StaffSessionProvider is required.");
  return value;
}
