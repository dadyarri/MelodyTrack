import {
  apiOptions,
  type applicationApi,
  invalidResponse,
  isObject,
  readPasskeyChallenge,
} from "@/shared/api";

type Api = ReturnType<typeof applicationApi>;

export type SecuritySession = {
  id: string;
  createdAt: string;
  refreshExpiresAt: string;
  isCurrent: boolean;
  revoked: boolean;
};

export type SecurityProfile = {
  hasPassword: boolean;
  authenticatorEnabled: boolean;
  secondFactorEnabled: boolean;
  passkeys: string[];
  sessions: SecuritySession[];
};

function text(value: unknown): string {
  if (typeof value !== "string" || !value) throw invalidResponse();
  return value;
}

function date(value: unknown): string {
  const timestamp = value instanceof Date ? value : new Date(text(value));
  if (!Number.isFinite(timestamp.getTime())) throw invalidResponse();
  return timestamp.toISOString();
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw invalidResponse();
  return value;
}

export function readSecurityProfile(value: unknown): SecurityProfile {
  if (!isObject(value) || !Array.isArray(value.passkeys) || !Array.isArray(value.sessions))
    throw invalidResponse();
  return {
    hasPassword: boolean(value.hasPassword),
    authenticatorEnabled: boolean(value.authenticatorEnabled),
    secondFactorEnabled: boolean(value.secondFactorEnabled),
    passkeys: value.passkeys.map(text),
    sessions: value.sessions.map((session: unknown) => {
      if (!isObject(session)) throw invalidResponse();
      return {
        id: text(session.id),
        createdAt: date(session.createdAt),
        refreshExpiresAt: date(session.refreshExpiresAt),
        isCurrent: boolean(session.isCurrent),
        revoked: boolean(session.revoked),
      };
    }),
  };
}

export async function getSecurity(api: Api, signal: AbortSignal): Promise<SecurityProfile> {
  return readSecurityProfile(await api.auth.staff.security.get(apiOptions(signal)));
}

export async function changePassword(
  api: Api,
  values: { oldPassword?: string; newPassword: string },
  signal: AbortSignal,
) {
  await api.auth.staff.security.password.put(values, apiOptions(signal));
}

export async function beginAuthenticator(api: Api, signal: AbortSignal) {
  const value = await api.auth.staff.security.authenticator.optionsPath.post(apiOptions(signal));
  if (!value) throw invalidResponse();
  return { challenge: text(value.challenge), secret: text(value.authenticatorSecret) };
}

export async function confirmAuthenticator(
  api: Api,
  values: { challenge: string; code: string },
  signal: AbortSignal,
) {
  await api.auth.staff.security.authenticator.confirm.post(values, apiOptions(signal));
}

export async function disableAuthenticator(api: Api, code: string, signal: AbortSignal) {
  await api.auth.staff.security.authenticator.delete({ code }, apiOptions(signal));
}

export async function setSecondFactor(api: Api, enabled: boolean, signal: AbortSignal) {
  await api.auth.staff.security.secondFactor.put({ enabled }, apiOptions(signal));
}

export async function beginPasskey(api: Api, signal: AbortSignal) {
  return readPasskeyChallenge(
    await api.auth.staff.security.passkeys.optionsPath.post(apiOptions(signal)),
  );
}

export async function completePasskey(
  api: Api,
  values: { challenge: string; response: Record<string, unknown> },
  signal: AbortSignal,
) {
  await api.auth.staff.security.passkeys.complete.post(
    { challenge: values.challenge, response: { additionalData: values.response } },
    apiOptions(signal),
  );
}

export async function removePasskey(api: Api, credentialId: string, signal: AbortSignal) {
  await api.auth.staff.security.passkeys.byCredentialId(credentialId).delete(apiOptions(signal));
}

export async function revokeSession(api: Api, sessionId: string | null, signal: AbortSignal) {
  if (sessionId) {
    await api.auth.staff.sessions.bySessionId(sessionId).delete(apiOptions(signal));
  } else {
    await api.auth.staff.sessions.delete(apiOptions(signal));
  }
}
