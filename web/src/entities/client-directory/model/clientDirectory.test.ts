import { DateOnly } from "@microsoft/kiota-abstractions";
import { describe, expect, it } from "vitest";
import {
  directoryPageWithoutBalances,
  readDirectoryOptions,
  readDirectoryPage,
} from "./clientDirectory";

describe("client directory response", () => {
  it("preserves selected contact icons in options and supplies defaults for old caches", () => {
    const kinds = readDirectoryOptions({
      sources: [],
      contactKinds: [
        { id: "telegram", name: "Telegram", format: "link", icon: "telegram", isArchived: false },
        { id: "email", name: "Почта", format: "email", isArchived: false },
      ],
    }).contactKinds;

    expect(kinds.map((kind) => kind.icon)).toEqual(["telegram", "mail"]);
    expect(() =>
      readDirectoryOptions({
        sources: [],
        contactKinds: [{ ...kinds[0], icon: "unknown" }],
      }),
    ).toThrow();
  });

  it("keeps an absent source and empty contacts while representing a missing balance as unavailable", () => {
    const value = readDirectoryPage({
      items: [
        {
          id: "client-a",
          firstName: "Анна",
          lastName: "Учебная",
          middleName: null,
          sourceId: null,
          sourceName: null,
          birthdate: DateOnly.parse("2001-05-06"),
          createdAt: new Date("2026-10-10T22:00:00Z"),
          isArchived: false,
          contacts: [],
        },
      ],
      page: 1,
      pageSize: 20,
      totalCount: 1,
      totalPages: 1,
    });

    expect(value.items[0]).toMatchObject({
      sourceName: null,
      contacts: [],
      birthdate: "2001-05-06",
      createdAt: "2026-10-10T22:00:00.000Z",
    });
    expect(value.items[0]?.balance).toBeNull();
    expect(value.items[0]?.lastAttendedAt).toBeNull();
    expect(value.items[0]?.nextAppointmentAt).toBeNull();
    expect(value.items[0]).not.toHaveProperty("lifecycle");
  });

  it("reads appointment dates from HTTP and cached snapshots and rejects invalid dates", () => {
    const item = {
      id: "client-a",
      firstName: "Анна",
      lastName: "Учебная",
      birthdate: null,
      createdAt: "2026-10-10T22:00:00Z",
      isArchived: false,
      contacts: [],
      lastAttendedAt: new Date("2026-12-01T09:00:00Z"),
      lastAttendedAppointmentId: "meeting-a",
      nextAppointmentAt: "2026-12-20T09:00:00Z",
      nextAppointmentId: "meeting-b",
    };
    const page = { items: [item], page: 1, pageSize: 10, totalCount: 1, totalPages: 1 };
    const result = readDirectoryPage(page);
    expect(result.items[0]).toMatchObject({
      lastAttendedAt: "2026-12-01T09:00:00.000Z",
      lastAttendedAppointmentId: "meeting-a",
      nextAppointmentAt: "2026-12-20T09:00:00Z",
      nextAppointmentId: "meeting-b",
    });
    expect(readDirectoryPage(result)).toEqual(result);
    expect(() =>
      readDirectoryPage({ ...page, items: [{ ...item, nextAppointmentAt: "bad" }] }),
    ).toThrow();
    expect(() =>
      readDirectoryPage({ ...page, items: [{ ...item, lastAttendedAt: new Date("bad") }] }),
    ).toThrow();
  });

  it("keeps the live balance in memory but removes it from a directory cache snapshot", () => {
    const page = readDirectoryPage({
      items: [
        {
          id: "client-a",
          firstName: "Анна",
          lastName: "Учебная",
          middleName: null,
          sourceId: null,
          sourceName: null,
          birthdate: null,
          createdAt: "2026-10-10T22:00:00Z",
          isArchived: false,
          contacts: [],
          balance: {
            amount: 1200,
            services: [
              {
                serviceId: "service-a",
                serviceName: "Гитара",
                amount: 1200,
                coveredAppointments: 1,
                remainder: 200,
                topUpAmount: 800,
                usesPreviousPrice: true,
                currentPriceAppointments: 0,
                previousPriceAppointments: 1,
              },
            ],
          },
        },
      ],
      page: 1,
      pageSize: 10,
      totalCount: 1,
      totalPages: 1,
    });

    expect(page.items[0]?.balance?.amount).toBe(1200);
    expect(page.items[0]?.balance?.services[0]).toMatchObject({
      coveredAppointments: 1,
      remainder: 200,
      topUpAmount: 800,
      usesPreviousPrice: true,
      currentPriceAppointments: 0,
      previousPriceAppointments: 1,
    });
    expect(directoryPageWithoutBalances(page).items[0]?.balance).toBeNull();
  });

  it("rejects inconsistent pagination instead of presenting a partial result as complete", () => {
    expect(() =>
      readDirectoryPage({ items: [], page: 1, pageSize: 20, totalCount: 40, totalPages: 1 }),
    ).toThrow();
  });

  it("preserves every contact field, nullable comment, source, and DateOnly value", () => {
    const value = readDirectoryPage({
      items: [
        {
          id: "client-a",
          firstName: "Анна",
          lastName: "Тестова",
          middleName: "Ивановна",
          sourceId: "source-a",
          sourceName: "Рекомендация",
          birthdate: DateOnly.parse("2001-05-06"),
          createdAt: new Date("2026-10-10T22:00:00Z"),
          isArchived: true,
          contacts: [
            {
              id: "contact-phone",
              kindId: "kind-phone",
              kindName: "Телефон",
              format: "phone",
              value: "+7 (900) 123-45-67",
              comment: "Для связи утром",
              isPrimary: true,
            },
            {
              id: "contact-email",
              kindId: "kind-email",
              kindName: "Электронная почта",
              format: "email",
              value: "anna@example.test",
              comment: null,
              isPrimary: false,
            },
            {
              id: "contact-link",
              kindId: "kind-link",
              kindName: "Сайт",
              format: "link",
              value: "https://example.test",
              comment: "Профиль",
              isPrimary: false,
            },
          ],
        },
      ],
      page: 1,
      pageSize: 10,
      totalCount: 1,
      totalPages: 1,
    });

    expect(value.items[0]).toMatchObject({
      id: "client-a",
      sourceId: "source-a",
      sourceName: "Рекомендация",
      birthdate: "2001-05-06",
      createdAt: "2026-10-10T22:00:00.000Z",
      isArchived: true,
      contacts: [
        {
          id: "contact-phone",
          kindId: "kind-phone",
          kindName: "Телефон",
          format: "phone",
          value: "+7 (900) 123-45-67",
          comment: "Для связи утром",
          isPrimary: true,
        },
        {
          id: "contact-email",
          kindId: "kind-email",
          kindName: "Электронная почта",
          format: "email",
          value: "anna@example.test",
          comment: null,
          isPrimary: false,
        },
        {
          id: "contact-link",
          kindId: "kind-link",
          kindName: "Сайт",
          format: "link",
          value: "https://example.test",
          comment: "Профиль",
          isPrimary: false,
        },
      ],
    });
  });

  it("rejects invalid contact formats and missing primary flags", () => {
    const base = {
      page: 1,
      pageSize: 10,
      totalCount: 1,
      totalPages: 1,
      items: [
        {
          id: "client-a",
          firstName: "Анна",
          lastName: "Тестова",
          birthdate: null,
          createdAt: "2026-10-10T22:00:00Z",
          isArchived: false,
          contacts: [
            {
              id: "contact-a",
              kindId: "kind-a",
              kindName: "Телефон",
              format: "fax",
              value: "123",
              comment: null,
              isPrimary: true,
            },
          ],
        },
      ],
    };
    expect(() => readDirectoryPage(base)).toThrow();

    const contact = base.items[0]?.contacts[0];
    if (!contact) throw new Error("Fixture is incomplete.");
    expect(() =>
      readDirectoryPage({
        ...base,
        items: [
          {
            ...base.items[0],
            contacts: [{ ...contact, format: "phone", isPrimary: undefined }],
          },
        ],
      }),
    ).toThrow();
  });

  it("maps source and contact-kind options and rejects an invalid reference row", () => {
    expect(
      readDirectoryOptions({
        sources: [{ id: "source-a", name: "Рекомендация" }],
        contactKinds: [],
      }),
    ).toEqual({
      sources: [{ id: "source-a", name: "Рекомендация", isArchived: false }],
      contactKinds: [],
    });
    expect(
      readDirectoryOptions({
        sources: [{ id: "archived", name: "Старый источник", isArchived: true }],
        contactKinds: [],
      }).sources,
    ).toEqual([{ id: "archived", name: "Старый источник", isArchived: true }]);
    expect(() => readDirectoryOptions({ sources: [{ id: "source-a", name: "" }] })).toThrow();
  });
});
