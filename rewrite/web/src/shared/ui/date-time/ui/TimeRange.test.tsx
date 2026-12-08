import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimeRange } from "./TimeRange";

describe("time range selection", () => {
  afterEach(cleanup);

  it("commits both boundaries together", async () => {
    const onChange = vi.fn();
    render(<TimeRange value={{ from: "09:00", to: "18:00" }} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Интервал времени: 09:00 — 18:00" }));
    const hours = await screen.findByRole("slider", { name: "Начало: часы" });
    fireEvent.keyDown(hours, { key: "Enter" });
    const minutes = screen.getByRole("slider", { name: "Начало: минуты" });
    fireEvent.keyDown(minutes, { key: "ArrowUp" });
    fireEvent.keyDown(minutes, { key: "Enter" });

    expect(screen.getByRole("slider", { name: "Окончание: часы" })).toBeDefined();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Готово" }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "09:01", to: "18:00" });
  });

  it("blocks a reversed range until the end is corrected", async () => {
    const onChange = vi.fn();
    render(<TimeRange value={{ from: "22:00", to: "02:00" }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Интервал времени: 22:00 — 02:00" }));
    await screen.findByRole("slider", { name: "Начало: часы" });
    expect(screen.getByRole("alert").textContent).toBe(
      "Начало интервала не может быть позже окончания.",
    );
    const done = screen.getByRole("button", { name: "Готово" }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    fireEvent.click(done);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "До 02:00" }));
    const hours = screen.getByRole("slider", { name: "Окончание: часы" });
    fireEvent.keyDown(hours, { key: "End" });
    expect(done.disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(done);
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: "22:00", to: "23:00" });
  });

  it("discards draft changes on Escape without closing the containing editor", async () => {
    const onChange = vi.fn();
    const parentKeyDown = vi.fn();
    render(
      <dialog open aria-label="Редактор" onKeyDown={parentKeyDown}>
        <TimeRange value={{ from: "09:00", to: "18:00" }} onChange={onChange} />
      </dialog>,
    );
    const trigger = screen.getByRole("button", { name: "Интервал времени: 09:00 — 18:00" });
    fireEvent.click(trigger);
    const hours = await screen.findByRole("slider", { name: "Начало: часы" });
    fireEvent.keyDown(hours, { key: "ArrowUp" });
    parentKeyDown.mockClear();

    fireEvent.keyDown(hours, { key: "Escape" });

    expect(onChange).not.toHaveBeenCalled();
    expect(parentKeyDown).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    expect(
      (await screen.findByRole("slider", { name: "Начало: часы" })).getAttribute("aria-valuenow"),
    ).toBe("9");
  });

  it("clears both boundaries with one action", () => {
    const onChange = vi.fn();
    render(<TimeRange value={{ from: "09:00", to: "18:00" }} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Интервал времени: очистить" }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith({ from: null, to: null });
  });

  it("requires both boundaries before committing an empty range", async () => {
    const onChange = vi.fn();
    render(<TimeRange value={{ from: null, to: null }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Интервал времени: Выберите время" }));
    const hours = await screen.findByRole("slider", { name: "Начало: часы" });
    fireEvent.keyDown(hours, { key: "Enter" });

    expect((screen.getByRole("button", { name: "Готово" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(onChange).not.toHaveBeenCalled();
  });
});
