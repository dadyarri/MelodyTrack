import { afterEach, describe, expect, it, vi } from "vitest";
import { applicationApi } from "@/shared/api";
import {
  beginAuthenticator,
  changePassword,
  readSecurityProfile,
  revokeSession,
} from "./securityApi";

afterEach(() => vi.unstubAllGlobals());

describe("security settings API", () => {
  it("reads Kiota dates and distinguishes the current and revoked sessions", () => {
    const date = new Date("2026-11-30T10:00:00Z");
    const profile = readSecurityProfile({
      hasPassword: false,
      authenticatorEnabled: true,
      secondFactorEnabled: true,
      passkeys: ["credential"],
      sessions: [
        { id: "session", createdAt: date, refreshExpiresAt: date, isCurrent: true, revoked: false },
      ],
    });
    expect(profile.sessions[0]).toEqual({
      id: "session",
      createdAt: date.toISOString(),
      refreshExpiresAt: date.toISOString(),
      isCurrent: true,
      revoked: false,
    });
    expect(profile.hasPassword).toBe(false);
  });

  it("rejects incomplete security state rather than allowing credential removal", () => {
    expect(() => readSecurityProfile({ passkeys: [], sessions: [] })).toThrow();
  });

  it("sets a first password without sending an old password", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response("{}", {
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await changePassword(
      applicationApi("access"),
      { newPassword: "test-password" },
      new AbortController().signal,
    );
    expect(fetch.mock.calls[0]?.[0]).toContain("/api/auth/staff/security/password");
    const options = fetch.mock.calls[0]?.[1] as RequestInit;
    expect(options.method).toBe("PUT");
    expect(await new Response(options.body).json()).toEqual({ newPassword: "test-password" });
  });

  it("uses the generated authenticator options route", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          challenge: "test-challenge",
          authenticatorSecret: "test-secret",
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(
      beginAuthenticator(applicationApi("access"), new AbortController().signal),
    ).resolves.toEqual({ challenge: "test-challenge", secret: "test-secret" });
    expect(fetch.mock.calls[0]?.[0]).toContain("/api/auth/staff/security/authenticator/options");
  });

  it("revokes all sessions through the collection route", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await revokeSession(applicationApi("access"), null, new AbortController().signal);
    expect(fetch.mock.calls[0]?.[0]).toMatch(/\/api\/auth\/staff\/sessions$/);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "DELETE" });
    expect(fetch).toHaveBeenCalledOnce();
  });
});
