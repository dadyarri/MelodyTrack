import { afterEach, describe, expect, it, vi } from "vitest";
import { applicationApi } from "@/shared/api";
import {
  createAppointment,
  createCalendarSeries,
  getCalendar,
  isCalendarDraft,
  readCalendarAppointments,
  readCalendarOptions,
  readCalendarSnapshot,
  saveAppointmentResults,
} from "./calendarApi";

describe("calendar appointment contract", () => {
  it.each([null, undefined, {}])(
    "reads a calendar without a selected staff member (%j)",
    (staffAvailability) => {
      expect(
        readCalendarSnapshot({ appointments: [], clientVacations: [], staffAvailability })
          .staffAvailability,
      ).toBeNull();
    },
  );

  it.each([{ hasSchedule: true }, { staffId: "staff-1" }, { workingHours: [], vacations: [] }])(
    "rejects incomplete staff availability (%j)",
    (staffAvailability) => {
      expect(() =>
        readCalendarSnapshot({ appointments: [], clientVacations: [], staffAvailability }),
      ).toThrow();
    },
  );

  it("uses a neutral fallback for old cached snapshots without shared range data", () => {
    const oldSnapshot = readCalendarSnapshot({ appointments: [], clientVacations: [] });
    expect(oldSnapshot.staffAvailability).toBeNull();
    expect(oldSnapshot).toMatchObject({ firstHour: 10, lastHour: 21, hasAggregateRange: false });
    const snapshot = readCalendarSnapshot({
      appointments: [],
      clientVacations: [],
      staffAvailability: {
        staffId: "staff-1",
        hasSchedule: true,
        workingHours: [
          { startsAt: "2026-12-10T09:00:00+03:00", endsAt: "2026-12-10T10:00:00+03:00" },
        ],
        vacations: [
          {
            id: "vacation-1",
            startsAt: "2026-12-10T10:00:00+03:00",
            endsAt: "2026-12-10T11:00:00+03:00",
          },
        ],
      },
    });
    expect(snapshot.staffAvailability?.workingHours).toEqual([
      { startsAt: "2026-12-10T06:00:00.000Z", endsAt: "2026-12-10T07:00:00.000Z" },
    ]);
    expect(snapshot.staffAvailability?.vacations[0]?.id).toBe("vacation-1");
    expect(snapshot.staffAvailability?.breaks).toEqual([]);
    expect(() =>
      readCalendarSnapshot({
        appointments: [],
        clientVacations: [],
        staffAvailability: {
          staffId: "staff-1",
          hasSchedule: true,
          vacations: [],
          workingHours: [{ startsAt: "2026-12-10T10:00:00Z", endsAt: "2026-12-10T09:00:00Z" }],
        },
      }),
    ).toThrow();
  });

  it("reads break intervals from the selected teacher's schedule", () => {
    const snapshot = readCalendarSnapshot({
      appointments: [],
      clientVacations: [],
      staffAvailability: {
        staffId: "staff-1",
        hasSchedule: true,
        workingHours: [],
        breaks: [{ startsAt: "2026-12-10T13:10:00+03:00", endsAt: "2026-12-10T13:40:00+03:00" }],
        vacations: [],
      },
    });
    expect(snapshot.staffAvailability?.breaks).toEqual([
      { startsAt: "2026-12-10T10:10:00.000Z", endsAt: "2026-12-10T10:40:00.000Z" },
    ]);
  });

  it("validates the shared calendar range independently of the returned filter results", () => {
    expect(
      readCalendarSnapshot({ appointments: [], clientVacations: [], firstHour: 8, lastHour: 22 }),
    ).toMatchObject({ firstHour: 8, lastHour: 22, hasAggregateRange: true });
    for (const [firstHour, lastHour] of [
      [-1, 10],
      [10, 10],
      [21, 25],
      [1.5, 10],
      [undefined, 12],
    ]) {
      expect(() =>
        readCalendarSnapshot({ appointments: [], clientVacations: [], firstHour, lastHour }),
      ).toThrow();
    }
  });

  it("reads one meeting with two independently scheduled clients", () => {
    const appointments = readCalendarAppointments({
      clientVacations: [],
      appointments: [
        {
          id: "appointment-1",
          startsAt: "2026-12-10T06:00:00Z",
          endsAt: "2026-12-10T07:30:00Z",
          staffId: "staff-1",
          staffName: "Преподаватель",
          serviceId: "service-1",
          serviceName: "Занятие",
          isConsultation: true,
          roomId: null,
          roomName: null,
          participants: [
            { clientId: "client-1", clientName: "Клиент 1", status: "scheduled" },
            { clientId: "client-2", clientName: "Клиент 2", status: "scheduled" },
          ],
        },
      ],
    });

    expect(appointments).toHaveLength(1);
    expect(appointments[0]?.isConsultation).toBe(true);
    expect(appointments[0]?.startsAt).toBe("2026-12-10T06:00:00.000Z");
    expect(appointments[0]?.participants.map((person) => person.clientId)).toEqual([
      "client-1",
      "client-2",
    ]);
  });

  it("rejects a response with more than two clients", () => {
    expect(() =>
      readCalendarAppointments({
        clientVacations: [],
        appointments: [
          {
            id: "appointment-1",
            startsAt: "2026-12-10T06:00:00Z",
            endsAt: "2026-12-10T07:00:00Z",
            staffId: "staff-1",
            staffName: "Преподаватель",
            serviceId: "service-1",
            serviceName: "Занятие",
            roomId: null,
            roomName: null,
            participants: [
              { clientId: "client-1", clientName: "Клиент 1", status: "scheduled" },
              { clientId: "client-2", clientName: "Клиент 2", status: "scheduled" },
              { clientId: "client-3", clientName: "Клиент 3", status: "scheduled" },
            ],
          },
        ],
      }),
    ).toThrow();
  });

  it("reads only the client vacation intervals included in the calendar snapshot", () => {
    const snapshot = readCalendarSnapshot({
      appointments: [],
      clientVacations: [
        {
          id: "vacation-1",
          startsAt: "2026-12-10T00:00:00Z",
          endsAt: "2026-12-12T00:00:00Z",
        },
      ],
    });

    expect(snapshot.clientVacations).toEqual([
      {
        id: "vacation-1",
        startsAt: "2026-12-10T00:00:00.000Z",
        endsAt: "2026-12-12T00:00:00.000Z",
      },
    ]);
    expect(() =>
      readCalendarSnapshot({
        appointments: [],
        clientVacations: [
          {
            id: "vacation-1",
            startsAt: "2026-12-12T00:00:00Z",
            endsAt: "2026-12-10T00:00:00Z",
          },
        ],
      }),
    ).toThrow();
  });
});

describe("calendar read transport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the all-staff response with null availability through Kiota", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            appointments: [],
            clientVacations: [],
            staffAvailability: null,
            firstHour: 9,
            lastHour: 21,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const snapshot = await getCalendar(applicationApi(), new AbortController().signal, {
      startsAt: "2026-12-07T00:00:00.000Z",
      endsAt: "2026-12-14T00:00:00.000Z",
    });

    expect(snapshot).toEqual({
      appointments: [],
      clientVacations: [],
      staffAvailability: null,
      firstHour: 9,
      lastHour: 21,
      hasAggregateRange: true,
    });
  });
});

describe("calendar result transport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("posts cancelled participant results through the generated route", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "50000000-0000-4000-8000-000000000001" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const appointmentId = "40000000-0000-4000-8000-000000000001";
    const command = {
      commandId: "019b0896-0000-7000-8000-000000000004",
      participants: [
        {
          clientId: "60000000-0000-4000-8000-000000000001",
          expectedStatus: "scheduled" as const,
          status: "cancelled" as const,
        },
      ],
    };

    await saveAppointmentResults(
      applicationApi(),
      new AbortController().signal,
      appointmentId,
      command,
    );

    const request = fetchMock.mock.calls[0];
    expect(request).toBeDefined();
    expect(new URL(request?.[0] as string).pathname).toBe(
      `/api/calendar/appointments/${appointmentId}/results`,
    );
    const body = new Request(request?.[0], request?.[1]);
    await expect(body.json()).resolves.toEqual(command);
  });

  it("does not treat a response without the saved appointment ID as confirmed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      saveAppointmentResults(
        applicationApi(),
        new AbortController().signal,
        "40000000-0000-4000-8000-000000000001",
        {
          commandId: "019b0896-0000-7000-8000-000000000005",
          participants: [
            {
              clientId: "60000000-0000-4000-8000-000000000001",
              expectedStatus: "scheduled",
              status: "cancelled",
            },
          ],
        },
      ),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("calendar draft contract", () => {
  it("accepts an incomplete draft with at most two distinct clients", () => {
    expect(
      isCalendarDraft({
        clientIds: ["client-1", "client-2"],
        serviceId: "",
        staffId: "",
        roomId: null,
        startsAt: "",
      }),
    ).toBe(true);
  });

  it("rejects duplicate clients in a draft", () => {
    expect(
      isCalendarDraft({
        clientIds: ["client-1", "client-1"],
        serviceId: "",
        staffId: "",
        roomId: null,
        startsAt: "",
      }),
    ).toBe(false);
  });
});

describe("calendar creation errors", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [
      "calendar.schedule_unavailable",
      null,
      "У преподавателя нет утверждённого графика на выбранное время.",
    ],
    [
      "calendar.availability_conflict",
      "outsideWorkingHours",
      "Время находится вне графика преподавателя.",
    ],
    ["calendar.availability_conflict", "client", "У клиента уже есть занятие в выбранное время."],
    [
      "appointment.outside_editable_month",
      null,
      "Администратор может создать запись только в текущем календарном дне или будущем.",
    ],
    ["unrecognized.code", "unrecognized.field", "Состояние изменилось. Повторите действие."],
    ["__proto__", "constructor", "Состояние изменилось. Повторите действие."],
  ])("explains %s without exposing server text", async (code, field, message) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            title: "private server title",
            detail: "private server detail",
            errors: [{ code, field, message: "private server message" }],
          }),
          { status: 409, headers: { "Content-Type": "application/problem+json" } },
        ),
      ),
    );

    const result = createAppointment(applicationApi(), new AbortController().signal, {
      commandId: "019b0896-0000-7000-8000-000000000001",
      clientIds: ["40000000-0000-4000-8000-000000000001"],
      serviceId: "40000000-0000-4000-8000-000000000002",
      staffId: "40000000-0000-4000-8000-000000000003",
      roomId: null,
      startsAt: "2026-12-15T09:00:00.000Z",
    });

    await expect(result).rejects.toMatchObject({ status: 409, message });
  });
});

describe("calendar series transport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([null, "2026-12-31"])("posts the selected ending (%j)", async (endsOn) => {
    const seriesId = "50000000-0000-4000-8000-000000000001";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ seriesId, conflicts: [], createdCount: 3 }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await createCalendarSeries(applicationApi(), new AbortController().signal, {
      commandId: "019b0896-0000-7000-8000-000000000001",
      clientIds: ["40000000-0000-4000-8000-000000000001"],
      serviceId: "40000000-0000-4000-8000-000000000002",
      staffId: "40000000-0000-4000-8000-000000000003",
      roomId: null,
      startsOn: "2026-12-07",
      endsOn,
      weeklyHours: [18, -1, -1, -1, -1, -1, -1],
      skipNumbers: [],
    });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const request = new Request(url, init);
    expect(new URL(request.url).pathname).toBe("/api/calendar/series");
    await expect(request.json()).resolves.toMatchObject({ startsOn: "2026-12-07", endsOn });
  });
});

describe("calendar option scopes", () => {
  it("keeps planning choices separate from read filters", () => {
    const options = readCalendarOptions({
      clients: [{ id: "create-client", name: "Клиент" }],
      services: [{ id: "create-service", name: "Урок", durationMinutes: 60 }],
      staff: [{ id: "create-staff", name: "Преподаватель" }],
      rooms: [],
      recentStaff: [],
      filterClients: [{ id: "filter-client", name: "Клиент фильтра" }],
      filterServices: [{ id: "filter-service", name: "Услуга фильтра", durationMinutes: 45 }],
      filterStaff: [{ id: "filter-staff", name: "Преподаватель фильтра" }],
      filterRooms: [],
    });

    expect(options.clients[0]?.id).toBe("create-client");
    expect(options.filterClients[0]?.id).toBe("filter-client");
    expect(options.filterServices[0]?.durationMinutes).toBe(45);
  });
});
