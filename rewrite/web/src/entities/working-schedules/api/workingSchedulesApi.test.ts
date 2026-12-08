import { DateOnly } from "@microsoft/kiota-abstractions";
import { JsonParseNode } from "@microsoft/kiota-serialization-json";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkingScheduleOverviewResponseFromDiscriminatorValue } from "@/shared/api/generated/models";
import { createWorkingScheduleRequest, readWorkingSchedulesOverview } from "./workingSchedulesApi";

const days = Array.from({ length: 7 }, (_, weekday) => ({
  weekday,
  dayOff: weekday === 6,
  windows: weekday === 6 ? [] : [{ startsAt: "22:00", endsAt: "02:00" }],
}));

function overview() {
  return {
    ownStaffId: "staff-1",
    ownNeedsInitialSetup: false,
    canPrepare: true,
    canManage: false,
    availabilityCheckAvailable: false,
    employees: [
      {
        staffId: "staff-1",
        name: "Сотрудник",
        revision: 1,
        needsInitialSetup: false,
        schedule: {
          days: days.map((day) => ({
            ...day,
            windows: day.windows.map((window) => ({ ...window })),
          })),
          exceptions: [{ date: DateOnly.parse("2027-01-02"), dayOff: true, windows: [] }],
          breaks: [
            { weekday: 0, date: null, startsAt: "12:00", endsAt: "13:00" },
            {
              weekday: null,
              date: DateOnly.parse("2027-01-02"),
              startsAt: "12:00",
              endsAt: "13:00",
            },
          ],
        },
      },
    ],
    requests: [],
  };
}

describe("working schedules API response", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads schedules with overnight windows and explicit setup availability", () => {
    const result = readWorkingSchedulesOverview(overview());

    expect(result.availabilityCheckAvailable).toBe(false);
    expect(result.employees[0]?.schedule?.days[0]?.windows[0]).toEqual({
      startsAt: "22:00",
      endsAt: "02:00",
    });
    expect(result.employees[0]?.schedule?.breaks).toHaveLength(2);
  });

  it("accepts an employee with no saved schedule and revision zero", () => {
    const initial = {
      ...overview(),
      ownNeedsInitialSetup: true,
      employees: [
        {
          staffId: "staff-1",
          name: "Сотрудник",
          revision: 0,
          needsInitialSetup: true,
          schedule: null,
        },
      ],
    };

    expect(readWorkingSchedulesOverview(initial).employees[0]).toMatchObject({
      revision: 0,
      needsInitialSetup: true,
      schedule: null,
    });
  });

  it("rejects a weekly schedule with a missing weekday", () => {
    const invalid = overview();
    const schedule = invalid.employees[0]?.schedule;
    if (!schedule) throw new Error("Missing schedule fixture");
    schedule.days.pop();
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(() => readWorkingSchedulesOverview(invalid)).toThrow(
      "Не удалось прочитать ответ сервера.",
    );
  });

  it("serializes dated request values through Kiota DateOnly", async () => {
    const post = vi.fn().mockResolvedValue(undefined);
    const api = { workingScheduleRequests: { post } } as never;
    const schedule = {
      days: days.map((day) => ({ ...day, dayOff: true, windows: [] })),
      exceptions: [{ date: "2027-01-02", dayOff: true, windows: [] }],
      breaks: [{ weekday: null, date: "2027-01-02", startsAt: "12:00", endsAt: "13:00" }],
    };

    await createWorkingScheduleRequest(api, new AbortController().signal, {
      commandId: "command-1",
      id: "request-1",
      comment: "Первичная настройка",
      schedule,
    });

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: "command-1",
        id: "request-1",
        schedule: expect.objectContaining({
          exceptions: [expect.objectContaining({ date: expect.any(DateOnly) })],
          breaks: [expect.objectContaining({ date: expect.any(DateOnly) })],
        }),
      }),
      expect.anything(),
    );
  });

  it("normalizes nullable values after generated Kiota deserialization", () => {
    const parsed = new JsonParseNode({
      ownStaffId: "019a2c63-8c00-7000-8000-000000000102",
      ownNeedsInitialSetup: true,
      canPrepare: true,
      canManage: true,
      availabilityCheckAvailable: false,
      employees: [
        {
          staffId: "019a2c63-8c00-7000-8000-000000000102",
          name: "Сотрудник",
          revision: 0,
          needsInitialSetup: true,
          schedule: null,
        },
      ],
      requests: [
        {
          id: "019a2c63-8c00-7000-8000-000000000103",
          authorId: "019a2c63-8c00-7000-8000-000000000102",
          authorName: "Сотрудник",
          state: "pending",
          comment: "Первичная настройка",
          decisionComment: null,
          revision: 1,
          schedule: {
            days,
            exceptions: [{ date: "2027-01-02", dayOff: true, windows: [] }],
            breaks: [
              { weekday: 0, date: null, startsAt: "12:00", endsAt: "13:00" },
              { weekday: null, date: "2027-01-02", startsAt: "14:00", endsAt: "15:00" },
            ],
          },
        },
      ],
    }).getObjectValue(createWorkingScheduleOverviewResponseFromDiscriminatorValue);

    const result = readWorkingSchedulesOverview(parsed);

    expect(result.employees[0]?.schedule).toBeNull();
    expect(result.requests[0]?.decisionComment).toBeNull();
    expect(result.requests[0]?.schedule.breaks).toEqual([
      { weekday: 0, date: null, startsAt: "12:00", endsAt: "13:00" },
      { weekday: null, date: "2027-01-02", startsAt: "14:00", endsAt: "15:00" },
    ]);
  });

  it("does not interpret an empty schedule object as absent after a revision", () => {
    const invalid = {
      ...overview(),
      employees: [
        {
          staffId: "staff-1",
          name: "Сотрудник",
          revision: 1,
          needsInitialSetup: false,
          schedule: {},
        },
      ],
    };

    expect(() => readWorkingSchedulesOverview(invalid)).toThrow(
      "Не удалось прочитать ответ сервера.",
    );
  });
});
