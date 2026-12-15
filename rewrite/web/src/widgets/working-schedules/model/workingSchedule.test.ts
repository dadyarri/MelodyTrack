import { describe, expect, it } from "vitest";
import { emptySchedule, validateSchedule, workingIntervals } from "./workingSchedule";

describe("working schedule editing", () => {
  it("starts with all weekdays and no assumed work hours", () => {
    const schedule = emptySchedule();

    expect(schedule.days.map((day) => day.weekday)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(schedule.days.every((day) => !day.dayOff && day.windows.length === 0)).toBe(true);
  });

  it("accepts multiple intervals within the same day", () => {
    const schedule = emptySchedule();
    schedule.days.forEach((day) => {
      day.dayOff = true;
    });
    const monday = schedule.days[0];
    if (!monday) throw new Error("Missing Monday");
    monday.dayOff = false;
    monday.windows = [
      { startsAt: "20:00", endsAt: "23:00" },
      { startsAt: "08:00", endsAt: "12:00" },
    ];

    expect(validateSchedule(schedule)).toBeNull();
    expect(workingIntervals(monday.windows, [])).toEqual([monday.windows[1], monday.windows[0]]);
  });

  it("shows only working time around overlapping breaks and breaks crossing window edges", () => {
    expect(
      workingIntervals(
        [{ startsAt: "09:00", endsAt: "18:00" }],
        [
          { startsAt: "12:30", endsAt: "13:00" },
          { startsAt: "12:00", endsAt: "12:45" },
          { startsAt: "17:00", endsAt: "19:00" },
          { startsAt: "08:00", endsAt: "09:00" },
        ],
      ),
    ).toEqual([
      { startsAt: "09:00", endsAt: "12:00" },
      { startsAt: "13:00", endsAt: "17:00" },
    ]);
  });

  it("rejects reversed weekly hours, date-specific hours and breaks", () => {
    const schedule = emptySchedule();
    schedule.days.forEach((day) => {
      day.dayOff = true;
    });
    const monday = schedule.days[0];
    if (!monday) throw new Error("Missing Monday");
    const reversed = { startsAt: "22:00", endsAt: "02:00" };
    monday.dayOff = false;
    monday.windows = [reversed];
    expect(validateSchedule(schedule)).toBe("Начало интервала не может быть позже окончания.");

    monday.dayOff = true;
    monday.windows = [];
    schedule.exceptions = [{ date: "2026-12-07", dayOff: false, windows: [reversed] }];
    expect(validateSchedule(schedule)).toBe("Начало интервала не может быть позже окончания.");

    schedule.exceptions = [];
    schedule.breaks = [{ weekday: 0, date: null, ...reversed }];
    expect(validateSchedule(schedule)).toBe("Укажите корректный интервал перерыва.");
  });

  it("requires explicit valid day-off and break intervals", () => {
    const schedule = emptySchedule();
    schedule.days.forEach((day) => {
      day.dayOff = true;
    });
    schedule.breaks.push({ weekday: 0, date: null, startsAt: "12:00", endsAt: "12:00" });

    expect(validateSchedule(schedule)).toBe("Укажите корректный интервал перерыва.");
  });

  it("requires every day to have hours or an explicit day-off marker", () => {
    expect(validateSchedule(emptySchedule())).toBe(
      "Для каждого дня укажите рабочее время или отметьте «Выходной».",
    );
  });
});
