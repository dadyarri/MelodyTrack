import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Calendar } from "./Calendar";
import { DateInput } from "./DateInput";
import { DateTimeInput } from "./DateTimeInput";
import { TimeInput } from "./TimeInput";

function DateTimeForm({
  onChange,
  initialValue = null,
}: {
  onChange: (value: string | null) => void;
  initialValue?: string | null;
}) {
  const [value, setValue] = useState<string | null>(initialValue);
  return (
    <DateTimeInput
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      aria-label="Встреча"
    />
  );
}

describe("date and time inputs", () => {
  it("closes the calendar from manual input without dismissing the containing form", async () => {
    const parentKeyDown = vi.fn();
    render(
      <dialog open onKeyDown={parentKeyDown} aria-label="Форма клиента">
        <DateInput value="2026-11-12" onChange={vi.fn()} aria-label="Дата" />
      </dialog>,
    );
    const input = screen.getByRole("textbox", { name: "Дата" });
    input.focus();
    fireEvent.click(input);
    await screen.findByRole("dialog", { name: "Календарь" });

    fireEvent.keyDown(input, { key: "Escape" });

    expect(parentKeyDown).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("opens the calendar on an ordinary click of the calendar button", async () => {
    render(<DateInput value="2026-11-12" onChange={vi.fn()} aria-label="Дата" />);
    expect(screen.queryByRole("dialog", { name: "Календарь" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Дата: открыть календарь" }));

    const calendar = await screen.findByRole("dialog", { name: "Календарь" });
    expect(within(calendar).getByRole("button", { name: /12 ноября 2026/ })).toBeTruthy();
  });

  it("opens from the date field while keeping manual input focus and typing available", async () => {
    const onChange = vi.fn();
    render(<DateInput value="2026-11-12" onChange={onChange} aria-label="Дата" />);
    const input = screen.getByRole("textbox", { name: "Дата" });
    input.focus();

    fireEvent.click(input);

    await screen.findByRole("dialog", { name: "Календарь" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "13.11.2026" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("2026-11-13");
  });

  it("rejects an invalid or out-of-range typed date without changing the controlled value", () => {
    const onChange = vi.fn();
    render(
      <DateInput
        value={null}
        onChange={onChange}
        min="2026-11-01"
        max="2026-11-30"
        aria-label="Дата рождения"
      />,
    );
    const input = screen.getByRole("textbox", { name: "Дата рождения" });

    fireEvent.change(input, { target: { value: "31.11.2026" } });
    fireEvent.blur(input);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "01.12.2026" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "12.11.2026" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("2026-11-12");
  });

  it("navigates the calendar by keyboard and never selects a disabled date", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <Calendar
        value="2026-11-12"
        min="2026-11-12"
        max="2026-12-31"
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    const selected = screen.getByRole("button", { name: /12 ноября 2026/ });
    fireEvent.keyDown(selected, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(selected);
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    const next = screen.getByRole("button", { name: /13 ноября 2026/ });
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    expect(onSelect).toHaveBeenCalledWith("2026-11-13");
    fireEvent.keyDown(next, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(
      (screen.getByRole("button", { name: "Предыдущий месяц" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("supports week and year keyboard jumps while clamping to inclusive range edges", () => {
    const onSelect = vi.fn();
    render(
      <Calendar
        value="2026-11-12"
        min="2026-11-10"
        max="2027-12-31"
        onSelect={onSelect}
        onClose={vi.fn()}
      />,
    );
    const selected = screen.getByRole("button", { name: /12 ноября 2026/ });

    fireEvent.keyDown(selected, { key: "Home" });
    const lowerEdge = screen.getByRole("button", { name: /10 ноября 2026/ });
    expect(document.activeElement).toBe(lowerEdge);
    expect((lowerEdge as HTMLButtonElement).disabled).toBe(false);
    expect(
      (screen.getByRole("button", { name: /\D9 ноября 2026/ }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.keyDown(lowerEdge, { key: "End" });
    const sunday = screen.getByRole("button", { name: /15 ноября 2026/ });
    expect(document.activeElement).toBe(sunday);

    fireEvent.keyDown(sunday, { key: "PageDown" });
    const nextMonth = screen.getByRole("button", { name: /15 декабря 2026/ });
    expect(document.activeElement).toBe(nextMonth);
    fireEvent.keyDown(nextMonth, { key: "PageUp", shiftKey: true });
    const yearEdge = screen.getByRole("button", { name: /10 ноября 2026/ });
    expect(document.activeElement).toBe(yearEdge);
    fireEvent.keyDown(yearEdge, { key: "PageDown", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /10 ноября 2027/ }));

    fireEvent.click(screen.getByRole("button", { name: "Следующий месяц" }));
    expect(screen.getByText("декабрь 2027 г.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /31 декабря 2027/ }));
    expect(onSelect).toHaveBeenCalledWith("2027-12-31");
  });

  it("opens from Alt+ArrowDown and keeps composed date-time limits and clearing", async () => {
    const onChange = vi.fn();
    render(
      <DateTimeInput
        value="2026-11-12T10:00"
        min="2026-11-12T09:00"
        max="2026-11-12T11:00"
        onChange={onChange}
        aria-label="Встреча"
      />,
    );
    const date = screen.getByRole("textbox", { name: "Встреча: дата" });
    fireEvent.keyDown(date, { key: "ArrowDown", altKey: true });
    const calendar = await screen.findByRole("dialog", { name: "Календарь" });
    expect(
      (within(calendar).getByRole("button", { name: /11 ноября 2026/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (within(calendar).getByRole("button", { name: /12 ноября 2026/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (within(calendar).getByRole("button", { name: /13 ноября 2026/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    const time = screen.getByRole("textbox", { name: "Встреча: время" });
    fireEvent.change(time, {
      target: { value: "08:00" },
    });
    fireEvent.blur(time);
    expect(onChange).not.toHaveBeenCalledWith("2026-11-12T08:00");
    fireEvent.change(time, {
      target: { value: "11:00" },
    });
    fireEvent.blur(time);
    expect(onChange).toHaveBeenLastCalledWith("2026-11-12T11:00");

    fireEvent.click(screen.getByRole("button", { name: "Встреча: дата: очистить" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("selects a 24-hour time on the clock and clears it without native time inputs", async () => {
    const onChange = vi.fn();
    const view = render(<TimeInput value={null} onChange={onChange} aria-label="Начало" />);
    fireEvent.click(screen.getByRole("button", { name: "Начало: открыть часы" }));
    const hours = await screen.findByRole("slider", { name: "Начало: часы" });
    fireEvent.keyDown(hours, { key: "End" });
    fireEvent.keyDown(hours, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    const minutes = screen.getByRole("slider", { name: "Начало: минуты" });
    fireEvent.keyDown(minutes, { key: "End" });
    fireEvent.keyDown(minutes, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Выберите время" })).toBeTruthy();
    fireEvent.keyDown(minutes, { key: "ArrowLeft" });
    fireEvent.keyDown(minutes, { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    expect(onChange).toHaveBeenCalledWith("23:59");

    view.rerender(<TimeInput value="23:59" onChange={onChange} aria-label="Начало" />);
    fireEvent.click(screen.getByRole("button", { name: "Начало: очистить" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(
      view.container.querySelector(
        'input[type="time"], input[type="date"], input[type="datetime-local"]',
      ),
    ).toBeNull();
  });

  it("keeps clock selection inside the permitted range with minute precision", async () => {
    const onChange = vi.fn();
    render(
      <TimeInput value="10:30" min="10:17" max="11:08" onChange={onChange} aria-label="Начало" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Начало: открыть часы" }));
    const hours = await screen.findByRole("slider", { name: "Начало: часы" });
    fireEvent.keyDown(hours, { key: "Home" });
    expect(hours.getAttribute("aria-valuenow")).toBe("10");
    fireEvent.keyDown(hours, { key: "End" });
    expect(hours.getAttribute("aria-valuenow")).toBe("11");
    fireEvent.keyDown(hours, { key: "Enter" });
    const minutes = screen.getByRole("slider", { name: "Начало: минуты" });
    fireEvent.keyDown(minutes, { key: "End" });
    expect(minutes.getAttribute("aria-valuenow")).toBe("8");
    fireEvent.keyDown(minutes, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("11:08");
  });

  it("discards a clock preview on Escape without dismissing its containing form", async () => {
    const onChange = vi.fn();
    const parentKeyDown = vi.fn();
    render(
      <dialog open onKeyDown={parentKeyDown} aria-label="Форма">
        <TimeInput value="10:30" onChange={onChange} aria-label="Начало" />
      </dialog>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Начало: открыть часы" }));
    const hours = await screen.findByRole("slider", { name: "Начало: часы" });
    fireEvent.keyDown(hours, { key: "End" });
    parentKeyDown.mockClear();
    fireEvent.keyDown(hours, { key: "Escape" });
    expect(parentKeyDown).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Начало" }) as HTMLInputElement).value).toBe(
      "10:30",
    );
  });

  it("rejects malformed and out-of-range manual time with native form validity", () => {
    const onChange = vi.fn();
    render(
      <TimeInput value={null} min="09:15" max="18:00" onChange={onChange} aria-label="Начало" />,
    );
    const input = screen.getByRole("textbox", { name: "Начало" }) as HTMLInputElement;
    for (const value of ["25:00", "09:14", "18:01"]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
      expect(input.validity.customError).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
    }
    fireEvent.change(input, { target: { value: "09:15" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.validity.customError).toBe(false);
    expect(onChange).toHaveBeenCalledWith("09:15");
  });

  it.each([
    {
      cleared: "дата",
      preserved: "время",
      remaining: "10:30",
      replacement: "13.11.2026",
      result: "2026-11-13T10:30",
    },
    {
      cleared: "время",
      preserved: "дата",
      remaining: "12.11.2026",
      replacement: "11:45",
      result: "2026-11-12T11:45",
    },
  ])(
    "preserves $preserved when clearing and refilling $cleared with a controlled parent",
    ({ cleared, preserved, remaining, replacement, result }) => {
      const onChange = vi.fn();
      render(<DateTimeForm initialValue="2026-11-12T10:30" onChange={onChange} />);
      fireEvent.click(screen.getByRole("button", { name: `Встреча: ${cleared}: очистить` }));
      expect(onChange).toHaveBeenLastCalledWith(null);
      expect(
        (screen.getByRole("textbox", { name: `Встреча: ${preserved}` }) as HTMLInputElement).value,
      ).toBe(remaining);
      const input = screen.getByRole("textbox", { name: `Встреча: ${cleared}` });
      expect((input as HTMLInputElement).value).toBe("");
      fireEvent.change(input, { target: { value: replacement } });
      fireEvent.blur(input);
      expect(onChange).toHaveBeenLastCalledWith(result);
    },
  );

  it("still replaces both parts when the owner changes or resets the value externally", () => {
    const onChange = vi.fn();
    const view = render(
      <DateTimeInput value="2026-11-12T10:30" onChange={onChange} aria-label="Встреча" />,
    );
    view.rerender(
      <DateTimeInput value="2026-11-13T11:45" onChange={onChange} aria-label="Встреча" />,
    );
    expect((screen.getByRole("textbox", { name: "Встреча: дата" }) as HTMLInputElement).value).toBe(
      "13.11.2026",
    );
    expect(
      (screen.getByRole("textbox", { name: "Встреча: время" }) as HTMLInputElement).value,
    ).toBe("11:45");
    view.rerender(<DateTimeInput value={null} onChange={onChange} aria-label="Встреча" />);
    expect((screen.getByRole("textbox", { name: "Встреча: дата" }) as HTMLInputElement).value).toBe(
      "",
    );
    expect(
      (screen.getByRole("textbox", { name: "Встреча: время" }) as HTMLInputElement).value,
    ).toBe("");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("combines a date and time as a local value without introducing a timezone", () => {
    const onChange = vi.fn();
    render(<DateTimeForm onChange={onChange} />);
    const group = screen.getByRole("group", { name: "Встреча" });
    const date = within(group).getByRole("textbox", { name: "Встреча: дата" });
    fireEvent.change(date, { target: { value: "12.11.2026" } });
    fireEvent.blur(date);
    const time = screen.getByRole("textbox", { name: "Встреча: время" });
    fireEvent.change(time, {
      target: { value: "09:30" },
    });
    fireEvent.blur(time);

    expect(onChange).toHaveBeenLastCalledWith("2026-11-12T09:30");
  });
});
