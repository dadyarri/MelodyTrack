import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DateRangeInput } from "./DateRangeInput";

describe("date range selection", () => {
  afterEach(cleanup);

  it("highlights saved interior dates and previews backwards without committing", async () => {
    const onChange = vi.fn();
    render(<DateRangeInput value={{ from: "2026-11-10", to: "2026-11-20" }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Период: 10.11.2026 — 20.11.2026" }));
    const calendar = within(await screen.findByRole("dialog", { name: "Календарь" }));
    const day = (number: number) =>
      calendar.getByRole("button", {
        name: new RegExp(`, ${number} ноября 2026`),
      });

    expect(day(15).getAttribute("aria-pressed")).toBe("true");
    expect(day(15).parentElement?.getAttribute("data-range")).toBe("middle");
    expect(day(9).getAttribute("aria-pressed")).toBe("false");

    fireEvent.focus(day(18));
    fireEvent.click(day(18));
    fireEvent.mouseEnter(day(12));

    expect(day(12).parentElement?.getAttribute("data-range")).toBe("start");
    expect(day(15).parentElement?.getAttribute("data-range")).toBe("middle");
    expect(day(18).parentElement?.getAttribute("data-range")).toBe("end");
    expect(day(19).getAttribute("aria-pressed")).toBe("false");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(day(12));

    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-11-12", to: "2026-11-18" });
  });

  it("previews interior dates while choosing the second boundary with the keyboard", async () => {
    const onChange = vi.fn();
    render(<DateRangeInput value={{ from: "2026-11-10", to: "2026-11-20" }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Период: 10.11.2026 — 20.11.2026" }));
    const calendar = within(await screen.findByRole("dialog", { name: "Календарь" }));
    const start = calendar.getByRole("button", { name: /, 10 ноября 2026/ });
    fireEvent.focus(start);
    fireEvent.click(start);

    fireEvent.keyDown(start, { key: "ArrowDown" });

    expect(
      calendar.getByRole("button", { name: /, 14 ноября 2026/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      calendar.getByRole("button", { name: /, 18 ноября 2026/ }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("commits both boundaries together and orders dates selected backwards across months", async () => {
    const onChange = vi.fn();
    render(<DateRangeInput value={{ from: "2026-11-01", to: "2026-11-30" }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Период: 01.11.2026 — 30.11.2026" }));
    const calendar = within(await screen.findByRole("dialog", { name: "Календарь" }));

    fireEvent.click(calendar.getByRole("button", { name: /20 ноября 2026/ }));

    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(calendar.getByRole("button", { name: "Предыдущий месяц" }));
    fireEvent.click(calendar.getByRole("button", { name: /10 октября 2026/ }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-10-10", to: "2026-11-20" });
  });

  it("discards an unfinished selection on Escape and clears both saved boundaries", async () => {
    const onChange = vi.fn();
    const parentKeyDown = vi.fn();
    render(
      <dialog open aria-label="Форма" onKeyDown={parentKeyDown}>
        <DateRangeInput value={{ from: "2026-11-01", to: "2026-11-30" }} onChange={onChange} />
      </dialog>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Период: 01.11.2026 — 30.11.2026" }));
    const calendar = within(await screen.findByRole("dialog", { name: "Календарь" }));
    const day = calendar.getByRole("button", { name: /12 ноября 2026/ });

    fireEvent.click(day);
    fireEvent.keyDown(day, { key: "Escape" });

    expect(onChange).not.toHaveBeenCalled();
    expect(parentKeyDown).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Период: очистить" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: null, to: null });
  });

  it("supports a one-day range and excludes dates outside the allowed bounds", async () => {
    const onChange = vi.fn();
    render(
      <DateRangeInput
        value={{ from: "2026-11-10", to: "2026-11-20" }}
        min="2026-11-10"
        max="2026-11-20"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Период: 10.11.2026 — 20.11.2026" }));
    const calendar = within(await screen.findByRole("dialog", { name: "Календарь" }));
    const day = calendar.getByRole("button", { name: /15 ноября 2026/ });

    expect(
      (calendar.getByRole("button", { name: /, 9 ноября 2026/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (calendar.getByRole("button", { name: /21 ноября 2026/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(day);
    fireEvent.click(day);

    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "2026-11-15", to: "2026-11-15" });
  });
});
