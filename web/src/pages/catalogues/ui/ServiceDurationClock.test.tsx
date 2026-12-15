import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceDurationClock } from "./ServiceDurationClock";

const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

function Picker({ initial = 60, disabled = false }) {
  const [value, setValue] = useState(initial);
  return <ServiceDurationClock value={value} onChange={setValue} disabled={disabled} />;
}

function wheel(label: string) {
  const element = screen.getByText(label).nextElementSibling;
  if (!(element instanceof HTMLDivElement)) throw new Error("Expected duration wheel");
  return element;
}

function duration() {
  return screen.getByRole("status", { name: "Выбранная длительность" }).textContent;
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollTo", scrollDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

describe("ServiceDurationClock", () => {
  it("selects hours and minutes independently by clicking wheel rows", () => {
    render(<Picker />);
    fireEvent.click(screen.getByRole("button", { name: "Часы: 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Минуты: 35" }));
    expect(duration()).toBe("2:35");
    expect(screen.getByRole("button", { name: "Минуты: 35" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it.each([0, 1, 2])(
    "moves one row per wheel event regardless of delta size in mode %i",
    (deltaMode) => {
      render(<Picker />);
      for (const deltaY of [1, 20, 120]) fireEvent.wheel(wheel("Минуты"), { deltaY, deltaMode });
      expect(duration()).toBe("1:15");
      fireEvent.wheel(wheel("Часы"), { deltaY: 120 });
      expect(duration()).toBe("2:15");
      fireEvent.wheel(wheel("Минуты"), { deltaY: -1 });
      expect(duration()).toBe("2:10");
    },
  );

  it("settles a native touch scroll on the nearest row before changing the draft", () => {
    render(<Picker />);
    const surface = wheel("Минуты");
    fireEvent.pointerDown(surface);
    surface.scrollTop = 3 * 44 + 5;
    fireEvent.scroll(surface);
    expect(duration()).toBe("1:00");
    act(() => vi.advanceTimersByTime(140));
    expect(duration()).toBe("1:15");
  });

  it("ignores delayed scroll events from its own smooth animation", () => {
    render(<Picker />);
    const surface = wheel("Минуты");
    fireEvent.wheel(surface, { deltaY: 120 });
    surface.scrollTop = 0;
    fireEvent.scroll(surface);
    act(() => vi.advanceTimersByTime(200));
    expect(duration()).toBe("1:05");
  });

  it("keeps a minimum of five minutes when the hour wheel reaches zero", () => {
    render(<Picker />);
    fireEvent.click(screen.getByRole("button", { name: "Часы: 0" }));
    expect(duration()).toBe("0:05");
    expect(screen.queryByRole("button", { name: "Минуты: 0" })).toBeNull();
    fireEvent.wheel(wheel("Минуты"), { deltaY: -120 });
    expect(duration()).toBe("0:05");
  });

  it("keeps the upper boundary and leaves pinch zoom available", () => {
    render(<Picker initial={775} />);
    fireEvent.wheel(wheel("Часы"), { deltaY: 120 });
    fireEvent.wheel(wheel("Минуты"), { deltaY: 120 });
    fireEvent.wheel(wheel("Минуты"), { deltaY: -120, ctrlKey: true });
    expect(duration()).toBe("12:55");
  });

  it("keeps both wheels disabled while saving", () => {
    render(<Picker disabled />);
    fireEvent.wheel(wheel("Минуты"), { deltaY: 120 });
    expect(screen.getByRole("button", { name: "Часы: 2" })).toHaveProperty("disabled", true);
    expect(duration()).toBe("1:00");
  });
});
