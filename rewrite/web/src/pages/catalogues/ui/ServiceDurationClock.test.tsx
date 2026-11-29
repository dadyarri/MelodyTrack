import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceDurationClock } from "./ServiceDurationClock";

function Clock({ initial = 60, disabled = false }) {
  const [value, setValue] = useState(initial);
  return <ServiceDurationClock value={value} onChange={setValue} disabled={disabled} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function pointer(surface: HTMLElement, type: string, y: number, pointerType = "touch") {
  const event = new MouseEvent(type, { bubbles: true, clientY: y });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: pointerType },
  });
  fireEvent(surface, event);
}

function duration() {
  return screen.getByRole("status", { name: "Выбранная длительность" }).textContent;
}

describe("ServiceDurationClock", () => {
  it("carries hours in both directions with one five minute step per wheel event", () => {
    render(<Clock initial={115} />);
    const surface = screen.getByRole("group", { name: "Длительность занятия" });
    fireEvent.wheel(surface, { deltaY: -20 });
    expect(duration()).toBe("2:00");
    fireEvent.wheel(surface, { deltaY: -20 });
    expect(duration()).toBe("2:05");
    fireEvent.wheel(surface, { deltaY: 40 });
    expect(duration()).toBe("2:00");
  });

  it.each([0, 1, 2])("keeps wheel steps independent of delta size in mode %i", (deltaMode) => {
    render(<Clock />);
    const surface = screen.getByRole("group");
    for (const deltaY of [-1, -20, -40, -100, -120]) {
      fireEvent.wheel(surface, { deltaY, deltaMode });
    }
    expect(duration()).toBe("1:25");
    fireEvent.wheel(surface, { deltaY: 120, deltaMode });
    expect(duration()).toBe("1:20");
  });

  it("changes duration with vertical touch swipes and stops after cancellation", () => {
    render(<Clock initial={55} />);
    const surface = screen.getByRole("group");
    Object.assign(surface, {
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => true,
      releasePointerCapture: vi.fn(),
    });
    pointer(surface, "pointerdown", 100);
    pointer(surface, "pointermove", 92);
    expect(duration()).toBe("1:00");
    pointer(surface, "pointermove", 100);
    expect(duration()).toBe("0:55");
    pointer(surface, "pointercancel", 100);
    pointer(surface, "pointermove", 84);
    expect(duration()).toBe("0:55");
  });

  it.each([30, 720, 725])(
    "positions both straight hands from the same centre, including at %i minutes",
    (initial) => {
      render(<Clock initial={initial} />);
      const hands = screen.getByRole("group").querySelectorAll("polygon");
      expect(hands).toHaveLength(2);
      const points = hands[1]?.getAttribute("points");
      if (!points) throw new Error("Expected hour hand geometry");
      const vertices = points.split(" ").map((point) => {
        const [x, y] = point.split(",").map(Number);
        if (x === undefined || y === undefined) throw new Error("Expected a coordinate pair");
        return { x, y };
      });
      const [baseLeft, tipLeft, tipRight, baseRight] = vertices;
      if (!baseLeft || !tipLeft || !tipRight || !baseRight || vertices.length !== 4)
        throw new Error("Expected four hand vertices");
      expect((baseLeft.x + baseRight.x) / 2).toBeCloseTo(120);
      expect((baseLeft.y + baseRight.y) / 2).toBeCloseTo(120);
      const angle = (initial / 360) * Math.PI;
      expect((tipLeft.x + tipRight.x) / 2).toBeCloseTo(120 + Math.sin(angle) * 60);
      expect((tipLeft.y + tipRight.y) / 2).toBeCloseTo(120 - Math.cos(angle) * 60);
      expect(Math.hypot(tipRight.x - tipLeft.x, tipRight.y - tipLeft.y)).toBeCloseTo(4);
    },
  );

  it("ignores keyboard, mouse dragging and zoom gestures", () => {
    render(<Clock />);
    const surface = screen.getByRole("group");
    pointer(surface, "pointerdown", 100, "mouse");
    pointer(surface, "pointermove", 20, "mouse");
    for (const key of ["ArrowUp", "PageUp", "Home", "End"]) fireEvent.keyDown(surface, { key });
    fireEvent.wheel(surface, { deltaY: -120, ctrlKey: true });
    expect(duration()).toBe("1:00");
    expect(surface.hasAttribute("tabindex")).toBe(false);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    [5, 40, "0:05"],
    [775, -40, "12:55"],
  ])("keeps the duration within the limits at %i minutes", (initial, deltaY, expected) => {
    render(<Clock initial={initial} />);
    fireEvent.wheel(screen.getByRole("group"), { deltaY });
    expect(duration()).toBe(expected);
  });

  it("preserves the duration when disabled", () => {
    render(<Clock disabled />);
    const surface = screen.getByRole("group");
    fireEvent.wheel(surface, { deltaY: -120 });
    pointer(surface, "pointerdown", 100);
    pointer(surface, "pointermove", 20);
    expect(duration()).toBe("1:00");
  });
});
