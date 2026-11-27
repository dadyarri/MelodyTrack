import { describe, expect, it, vi } from "vitest";
import { applicationApi } from "@/shared/api";
import { getPaymentHistory, readPaymentHistoryPage } from "./financeApi";

describe("payment history response", () => {
  it("preserves optional historic quantity and unit price as unknown", () => {
    const page = readPaymentHistoryPage({
      items: [
        {
          id: "p1",
          clientId: "c1",
          clientName: "Анна Клиентова",
          serviceId: "s1",
          serviceName: "Консультация",
          quantity: null,
          unitPrice: null,
          amount: 500,
          paidAt: "2026-11-28T09:00:00Z",
          comment: null,
        },
      ],
      page: 1,
      pageSize: 10,
      totalCount: 1,
      totalPages: 1,
    });
    expect(page.items[0]).toMatchObject({
      quantity: null,
      unitPrice: null,
      amount: 500,
      clientName: "Анна Клиентова",
    });
  });

  it("rejects mismatched optional quantity and unit price", () => {
    expect(() =>
      readPaymentHistoryPage({
        items: [
          {
            id: "p1",
            clientId: "c1",
            clientName: "Клиент",
            serviceId: "s1",
            serviceName: "Услуга",
            quantity: 2,
            unitPrice: null,
            amount: 500,
            paidAt: "2026-11-28T09:00:00Z",
            comment: null,
          },
        ],
        page: 1,
        pageSize: 10,
        totalCount: 1,
        totalPages: 1,
      }),
    ).toThrow();
  });

  it("sends server filters and pagination through the Kiota API", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ items: [], page: 2, pageSize: 10, totalCount: 0, totalPages: 0 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await getPaymentHistory(applicationApi(), new AbortController().signal, {
        q: "Анна",
        serviceId: "service-1",
        from: "2026-11-01",
        to: "2026-11-30",
        sort: "amount:desc",
        page: 2,
        pageSize: 10,
      });
      const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
      expect(url.pathname).toBe("/api/payments");
      expect(url.searchParams.get("q")).toBe("Анна");
      expect(url.searchParams.get("serviceId")).toBe("service-1");
      expect(url.searchParams.get("from")).toBe("2026-11-01");
      expect(url.searchParams.get("to")).toBe("2026-11-30");
      expect(url.searchParams.get("sort")).toBe("amount:desc");
      expect(url.searchParams.get("page")).toBe("2");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
