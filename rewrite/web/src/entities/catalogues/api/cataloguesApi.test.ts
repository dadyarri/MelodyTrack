import { afterEach, describe, expect, it, vi } from "vitest";
import { applicationApi } from "@/shared/api";
import { getServices, readContactKinds, readServices } from "./cataloguesApi";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readContactKinds", () => {
  it("defaults missing legacy icons and conversions from format and rejects unknown values", () => {
    const entries = ["phone", "email", "link"].map((format, index) => ({
      id: `20000000-0000-4000-8000-00000000000${index + 1}`,
      name: format,
      format,
      isArchived: false,
      hasBeenUsed: false,
    }));

    expect(readContactKinds(entries).map(({ icon, conversion }) => [icon, conversion])).toEqual([
      ["phone", "phone"],
      ["mail", "email"],
      ["link", "link"],
    ]);
    expect(() => readContactKinds([{ ...entries[0], icon: "unknown" }])).toThrow();
    expect(() => readContactKinds([{ ...entries[0], conversion: "sms" }])).toThrow();
    expect(() => readContactKinds([{ ...entries[1], conversion: "phone" }])).toThrow();
  });
});

describe("readServices", () => {
  it("logs the failed schema path and expectation without response values", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const service = {
      name: "synthetic-private-name",
      durationMinutes: "synthetic-private-value",
      prices: [],
    };

    expect(() => readServices([service])).toThrow();

    expect(log).toHaveBeenCalledExactlyOnceWith(
      "[API parser] Invalid response",
      {
        location: "services[].durationMinutes",
        expected: "number: 30, 45, 60, 90 or 120",
      },
      expect.any(Error),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-private");
  });

  it("reads server price history and rejects invalid service facts", () => {
    const service = {
      id: "30000000-0000-4000-8000-000000000001",
      name: "Массаж",
      publicName: null,
      durationMinutes: 60,
      isConsultation: false,
      isArchived: false,
      canArchive: false,
      archiveBlockedReason: "Архивирование недоступно до подключения занятий, серий и оплат.",
      revision: 2,
      prices: [{ effectiveFrom: "2026-01-01T00:00:00Z", amount: 3500 }],
    };

    expect(readServices([service])).toEqual([service]);
    expect(
      readServices([
        {
          ...service,
          prices: [{ effectiveFrom: new Date("2026-01-01T00:00:00Z"), amount: 3500 }],
        },
      ]),
    ).toEqual([
      {
        ...service,
        prices: [{ effectiveFrom: "2026-01-01T00:00:00.000Z", amount: 3500 }],
      },
    ]);
    expect(() => readServices([{ ...service, revision: 0 }])).toThrow();
    expect(() => readServices([{ ...service, durationMinutes: "60" }])).toThrow();
    expect(() => readServices([{ ...service, publicName: 42 }])).toThrow();
    expect(
      readServices([{ ...service, canArchive: undefined, archiveBlockedReason: undefined }])[0],
    ).toMatchObject({
      canArchive: false,
      archiveBlockedReason: "Архивирование недоступно до подключения занятий, серий и оплат.",
    });
    const consultation = {
      ...service,
      isConsultation: true,
      prices: [...service.prices, { effectiveFrom: "2026-02-01T00:00:00Z", amount: 0 }],
    };
    expect(readServices([consultation])).toEqual([consultation]);
  });
});

describe("getServices", () => {
  it("reads optional public names and price dates through the generated Kiota client", async () => {
    const service = {
      id: "30000000-0000-4000-8000-000000000001",
      name: "Услуга",
      publicName: null,
      durationMinutes: 60,
      isConsultation: false,
      isArchived: false,
      canArchive: false,
      archiveBlockedReason: "Архивирование недоступно до подключения занятий, серий и оплат.",
      revision: 2,
      prices: [{ effectiveFrom: "2026-01-01T00:00:00Z", amount: 3500 }],
    };
    const namedService = {
      ...service,
      id: "30000000-0000-4000-8000-000000000002",
      publicName: "Публичное название",
      prices: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify([service, namedService]), {
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    const services = await getServices(applicationApi(), new AbortController().signal);

    expect(services).toEqual([
      {
        ...service,
        prices: [{ effectiveFrom: "2026-01-01T00:00:00.000Z", amount: 3500 }],
      },
      namedService,
    ]);
  });
});
