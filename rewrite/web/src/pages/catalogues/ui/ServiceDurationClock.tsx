import { useEffect, useLayoutEffect, useRef } from "react";
import styles from "./service-duration-clock.module.css";

const rowHeight = 44;
const hours = Array.from({ length: 13 }, (_, index) => index);
const minutes = Array.from({ length: 12 }, (_, index) => index * 5);
const nonzeroMinutes = minutes.slice(1);

function curveWheel(element: HTMLDivElement | null) {
  if (!element) return;
  const position = element.scrollTop / rowHeight;
  const radius = rowHeight / (Math.PI / 7.5);
  element.querySelectorAll<HTMLElement>("[data-wheel-value]").forEach((item, index) => {
    const distance = index - position;
    const angle = Math.max(-78, Math.min(78, distance * 24));
    const radians = (angle * Math.PI) / 180;
    const y = Math.sin(radians) * radius - distance * rowHeight;
    const z = (Math.cos(radians) - 1) * radius;
    const scale = Math.max(0.65, 1 - Math.abs(distance) * 0.1);
    item.style.transform = `perspective(400px) translate3d(0, ${y}px, ${z}px) rotateX(${-angle}deg) scale(${scale})`;
    item.style.visibility = Math.abs(distance) > 3 ? "hidden" : "visible";
  });
}

function move(element: HTMLDivElement | null, index: number, smooth: boolean) {
  if (!element) return;
  element.scrollTo({
    top: index * rowHeight,
    behavior:
      smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "smooth"
        : "instant",
  });
}

function DurationWheel({
  label,
  values,
  value,
  disabled,
  onChange,
}: {
  label: string;
  values: number[];
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const current = useRef(-1);
  const previousValues = useRef(values);
  const automatic = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const change = useRef(onChange);
  change.current = onChange;

  useLayoutEffect(() => {
    const index = values.indexOf(value);
    if (current.current !== index || previousValues.current !== values) {
      current.current = index;
      previousValues.current = values;
      automatic.current = true;
      move(surface.current, index, false);
    }
    curveWheel(surface.current);
  }, [value, values]);

  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    let frame: number | undefined;
    function scroll() {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        curveWheel(element);
      });
    }
    element.addEventListener("scroll", scroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", scroll);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    const element = surface.current;
    if (!element || disabled) return;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      const index = Math.max(
        0,
        Math.min(values.length - 1, current.current + Math.sign(event.deltaY)),
      );
      const next = values[index];
      if (next === undefined) return;
      current.current = index;
      change.current(next);
      automatic.current = true;
      move(element, index, true);
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [disabled, values]);

  useEffect(() => () => clearTimeout(timer.current), []);

  function select(index: number) {
    const next = values[index];
    if (disabled || next === undefined) return;
    current.current = index;
    change.current(next);
    automatic.current = true;
    move(surface.current, index, true);
  }

  return (
    <div className={styles.column}>
      <span className={styles.label}>{label}</span>
      <div
        ref={surface}
        className={styles.wheel}
        onPointerDown={() => {
          clearTimeout(timer.current);
          automatic.current = false;
        }}
        onScroll={() => {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            if (disabled || automatic.current) return;
            const index = Math.max(
              0,
              Math.min(
                values.length - 1,
                Math.round((surface.current?.scrollTop ?? 0) / rowHeight),
              ),
            );
            select(index);
          }, 140);
        }}
      >
        {values.map((item, index) => (
          <button
            key={item}
            type="button"
            className={styles.item}
            aria-label={`${label}: ${item}`}
            aria-pressed={item === value}
            disabled={disabled}
            onClick={() => select(index)}
          >
            <span className={styles.number} data-wheel-value>
              {String(item).padStart(2, "0")}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function ServiceDurationClock({
  value,
  onChange,
  disabled = false,
}: {
  value: number;
  onChange: (minutes: number) => void;
  disabled?: boolean;
}) {
  const latest = useRef(value);
  latest.current = value;
  function update(next: number) {
    const duration = Math.max(5, Math.min(775, next));
    if (duration === latest.current) return;
    latest.current = duration;
    onChange(duration);
  }

  return (
    <fieldset className={styles.widget} disabled={disabled} aria-label="Длительность занятия">
      <legend>Длительность</legend>
      <div className={styles.picker}>
        <DurationWheel
          label="Часы"
          values={hours}
          value={Math.floor(value / 60)}
          disabled={disabled}
          onChange={(hour) => update(hour * 60 + (latest.current % 60))}
        />
        <span className={styles.separator} aria-hidden="true">
          :
        </span>
        <DurationWheel
          label="Минуты"
          values={value < 60 ? nonzeroMinutes : minutes}
          value={value % 60}
          disabled={disabled}
          onChange={(minute) => update(Math.floor(latest.current / 60) * 60 + minute)}
        />
      </div>
      <output
        className={styles.accessibleValue}
        aria-label="Выбранная длительность"
        aria-live="polite"
      >
        {Math.floor(value / 60)}:{String(value % 60).padStart(2, "0")}
      </output>
    </fieldset>
  );
}
