import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffIdentity } from "@/shared/api";
import { rememberOfflineIdentity } from "./offlineIdentity";
import { StaffSessionProvider } from "./StaffSessionProvider";
import { useStaffSession } from "./staffSessionContext";

const gates = vi.hoisted(() => ({ blocked: false, deleted: false, exists: true }));
vi.mock("@/shared/offline", () => ({
  hasOfflineVault: async () => gates.exists,
  isOfflineVaultBlocked: async () => gates.blocked,
  needsOfflineVaultDeletion: async () => gates.deleted,
}));
const identity: StaffIdentity = {
  staffId: "019a2c63-8c00-7000-8000-000000000001",
  login: "staff.demo",
  role: "teacher",
  permissions: [],
};
const wrapper = ({ children }: { children: ReactNode }) => (
  <StaffSessionProvider>{children}</StaffSessionProvider>
);
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  localStorage.clear();
  gates.blocked = false;
  gates.deleted = false;
  gates.exists = true;
  rememberOfflineIdentity(identity);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("offline session startup", () => {
  it("opens the saved account without granting an API session", async () => {
    const { result } = renderHook(useStaffSession, { wrapper });
    await waitFor(() => expect(result.current.status).toBe("offline"));

    const send = vi.fn();
    await expect(result.current.request(send, new AbortController().signal)).rejects.toMatchObject({
      status: 0,
    });

    expect(result.current.staff).toEqual(identity);
    expect(send).not.toHaveBeenCalled();
    expect(localStorage.getItem("melodytrack.offline.identity.v1")).not.toContain("Token");
  });

  it.each([401, 403, 429, 503])(
    "does not substitute a saved account for HTTP %s",
    async (status) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status })));
      const { result } = renderHook(useStaffSession, { wrapper });

      await act(() => result.current.restoreSession());

      expect(result.current.staff).toBeNull();
      expect(result.current.status).not.toBe("offline");
    },
  );

  it.each(["blocked", "deleted", "exists"] as const)("honors the durable %s gate", async (gate) => {
    gates[gate] = gate !== "exists";
    const { result } = renderHook(useStaffSession, { wrapper });

    await act(() => result.current.restoreSession());

    expect(result.current.staff).toBeNull();
  });

  it("closes the saved account on offline logout", async () => {
    const { result, unmount } = renderHook(useStaffSession, { wrapper });
    await waitFor(() => expect(result.current.status).toBe("offline"));

    await act(() => result.current.signOut());
    unmount();
    const reopened = renderHook(useStaffSession, { wrapper });
    await act(() => reopened.result.current.restoreSession());

    expect(reopened.result.current.staff).toBeNull();
    expect(localStorage.getItem("melodytrack.offline.identity.v1")).toBeNull();
  });

  it("keeps the offline account across document teardown", async () => {
    const first = renderHook(useStaffSession, { wrapper });
    await waitFor(() => expect(first.result.current.status).toBe("offline"));
    first.unmount();

    const second = renderHook(useStaffSession, { wrapper });

    await waitFor(() => expect(second.result.current.status).toBe("offline"));
    expect(second.result.current.staff).toEqual(identity);
  });

  it("does not open a previous account after the cookie identifies another employee", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          json({
            staffId: "another-staff",
            accessToken: "test-access",
            refreshToken: "test-refresh",
            expiresIn: 300,
          }),
        )
        .mockRejectedValue(new TypeError("Failed to fetch")),
    );
    const { result } = renderHook(useStaffSession, { wrapper });

    await act(() => result.current.restoreSession());

    expect(result.current.staff).toBeNull();
    expect(localStorage.getItem("melodytrack.offline.identity.v1")).toBeNull();
  });

  it("honors a logout marker even when a saved identity remains", async () => {
    localStorage.setItem(`melodytrack.offline.blocked:${identity.staffId}`, "1");
    const { result } = renderHook(useStaffSession, { wrapper });

    await act(() => result.current.restoreSession());

    expect(result.current.staff).toBeNull();
  });

  it("closes an open account on a durable account change without BroadcastChannel", async () => {
    const { result } = renderHook(useStaffSession, { wrapper });
    await waitFor(() => expect(result.current.status).toBe("offline"));

    act(() => {
      rememberOfflineIdentity({ ...identity, staffId: "another-staff" });
      window.dispatchEvent(new StorageEvent("storage", { key: "melodytrack.offline.identity.v1" }));
    });

    expect(result.current.staff).toBeNull();
    expect(localStorage.getItem("melodytrack.offline.identity.v1")).toContain("another-staff");
  });

  it.each(["{", '{"version":2,"staff":{}}', '{"version":1,"staff":{}}'])(
    "does not interpret an unknown or malformed identity snapshot %s",
    async (stored) => {
      localStorage.setItem("melodytrack.offline.identity.v1", stored);
      const { result } = renderHook(useStaffSession, { wrapper });

      await act(() => result.current.restoreSession());

      expect(result.current.staff).toBeNull();
    },
  );

  it("closes offline access when reconnection reports an ended session", async () => {
    const { result } = renderHook(useStaffSession, { wrapper });
    await waitFor(() => expect(result.current.status).toBe("offline"));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 401 })));

    act(() => window.dispatchEvent(new Event("online")));

    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    expect(result.current.staff).toBeNull();
    expect(localStorage.getItem("melodytrack.offline.identity.v1")).toBeNull();
  });

  it("revalidates the cookie and replaces permissions when connectivity returns", async () => {
    const { result } = renderHook(useStaffSession, { wrapper });
    await waitFor(() => expect(result.current.status).toBe("offline"));
    const current = { ...identity, role: "administrator" };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          json({
            staffId: identity.staffId,
            accessToken: "test-access",
            refreshToken: "test-refresh",
            expiresIn: 300,
          }),
        )
        .mockResolvedValueOnce(json(current)),
    );

    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(result.current.status).toBe("authenticated"));

    expect(result.current.staff).toEqual(current);
    expect(localStorage.getItem("melodytrack.offline.identity.v1")).not.toContain("test-access");
  });
});
