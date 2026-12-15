import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api";
import { PaymentOfflineProvider } from "./PaymentOfflineProvider";
import { usePaymentOffline } from "./paymentOfflineContext";

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), remove: vi.fn() }));
vi.mock("@/entities/offline-storage", () => ({
  useOfflineStorage: () => ({ status: "unlocked", staffId: "staff-a", ...mocks }),
}));
vi.mock("@/entities/session", () => ({
  useStaffSession: () => ({
    staff: {
      staffId: "staff-a",
      permissions: [{ permission: "paymentRecord", allowed: true }],
    },
    status: "offline",
    request: async () => {
      throw new ApiError("Offline", 0);
    },
  }),
}));

describe("offline payment creation options", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it("recovers the previous client cache without reading edit tariff history", async () => {
    const paidAt = "2026-11-27T09:00:00.000Z";
    const options = {
      paidAt,
      services: [{ id: "service-a", name: "Гитара", unitPrice: 1000 }],
      priceHistory: [],
    };
    mocks.get.mockImplementation(async (key: string) =>
      key === `payment-offline:staff-a:server-cache:payments:create-options:client-a:${paidAt}`
        ? { schemaVersion: 1, receivedAt: Date.now(), value: options }
        : undefined,
    );
    const { result } = renderHook(usePaymentOffline, { wrapper: PaymentOfflineProvider });

    const restored = await result.current.readCreateOptions(
      paidAt,
      new AbortController().signal,
      "client-a",
    );

    expect(restored).toEqual(options);
    expect(mocks.get.mock.calls.some(([key]) => key.endsWith(":price-history:client-a"))).toBe(
      false,
    );
  });
});
