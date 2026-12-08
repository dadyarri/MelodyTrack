import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkingSchedule } from "../model/workingSchedule";
import { emptySchedule } from "../model/workingSchedule";
import { WorkingScheduleEditor } from "./WorkingScheduleEditor";

function Editor({
  initial,
  onChange,
}: {
  initial: WorkingSchedule;
  onChange: (schedule: WorkingSchedule) => void;
}) {
  const [schedule, setSchedule] = useState(initial);
  return (
    <WorkingScheduleEditor
      schedule={schedule}
      comment=""
      onCommentChange={() => undefined}
      onScheduleChange={(next) => {
        setSchedule(next);
        onChange(next);
      }}
    />
  );
}

describe("schedule day rows", () => {
  afterEach(cleanup);

  it("adds a break to its weekday and preserves the other days and dated breaks", () => {
    const initial = emptySchedule();
    initial.breaks = [{ weekday: null, date: "2026-12-08", startsAt: "14:00", endsAt: "15:00" }];
    const changed = vi.fn();
    render(<Editor initial={initial} onChange={changed} />);

    const monday = within(screen.getByRole("group", { name: "Понедельник" }));
    fireEvent.click(monday.getByRole("button", { name: "Добавить интервал" }));
    fireEvent.click(monday.getByRole("button", { name: "Добавить перерыв" }));

    const result = changed.mock.lastCall?.[0] as WorkingSchedule;
    expect(result.days[0]?.windows).toEqual([{ startsAt: "09:00", endsAt: "18:00" }]);
    expect(result.days.slice(1)).toEqual(initial.days.slice(1));
    expect(result.breaks).toEqual([
      ...initial.breaks,
      { weekday: 0, date: null, startsAt: "12:00", endsAt: "13:00" },
    ]);
    expect(monday.getByRole("group", { name: "Часы" })).toBeTruthy();
    expect(monday.getByRole("group", { name: "Перерывы" })).toBeTruthy();
  });

  it("edits a dated break without creating an exception or changing weekly breaks", () => {
    const initial = emptySchedule();
    const weekly = { weekday: 1, date: null, startsAt: "12:00", endsAt: "13:00" };
    initial.breaks = [
      weekly,
      { weekday: null, date: "2026-12-08", startsAt: "14:00", endsAt: "15:00" },
    ];
    const changed = vi.fn();
    render(<Editor initial={initial} onChange={changed} />);

    const date = within(screen.getByRole("group", { name: "2026-12-08" }));
    expect(date.getByText("Часы по недельному графику")).toBeTruthy();
    fireEvent.click(date.getByRole("button", { name: "Добавить перерыв" }));

    const result = changed.mock.lastCall?.[0] as WorkingSchedule;
    expect(result.exceptions).toEqual([]);
    expect(result.days).toEqual(initial.days);
    expect(result.breaks).toEqual([
      ...initial.breaks,
      { weekday: null, date: "2026-12-08", startsAt: "12:00", endsAt: "13:00" },
    ]);
  });

  it("removes a dated change with its breaks while keeping the weekly schedule", () => {
    const initial = emptySchedule();
    initial.exceptions = [{ date: "2026-12-08", dayOff: true, windows: [] }];
    const weekly = { weekday: 1, date: null, startsAt: "12:00", endsAt: "13:00" };
    initial.breaks = [
      weekly,
      { weekday: null, date: "2026-12-08", startsAt: "14:00", endsAt: "15:00" },
    ];
    const changed = vi.fn();
    render(<Editor initial={initial} onChange={changed} />);

    fireEvent.click(screen.getByRole("button", { name: "Удалить разовое изменение 2026-12-08" }));

    const result = changed.mock.lastCall?.[0] as WorkingSchedule;
    expect(result.exceptions).toEqual([]);
    expect(result.breaks).toEqual([weekly]);
    expect(result.days).toEqual(initial.days);
    expect(screen.queryByRole("group", { name: "2026-12-08" })).toBeNull();
  });
});
