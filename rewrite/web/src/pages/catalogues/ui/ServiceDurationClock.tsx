import { type PointerEvent, useEffect, useId, useRef } from "react";
import styles from "./service-duration-clock.module.css";

const minuteMarks = Array.from({ length: 12 }, (_, index) => index * 5);
const maxStoredDuration = 12 * 60 + 55;

function clampDuration(value: number) {
  return Math.max(5, Math.min(maxStoredDuration, value));
}

function handEnd(degrees: number, radius: number) {
  const radians = (degrees / 180) * Math.PI;
  return { x: 120 + Math.sin(radians) * radius, y: 120 - Math.cos(radians) * radius };
}

function handOutline(degrees: number, length: number, width: number) {
  const radians = (degrees / 180) * Math.PI;
  const end = handEnd(degrees, length);
  const dx = (Math.cos(radians) * width) / 2;
  const dy = (Math.sin(radians) * width) / 2;
  return `${120 - dx},${120 - dy} ${end.x - dx},${end.y - dy} ${end.x + dx},${end.y + dy} ${120 + dx},${120 + dy}`;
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
  const durationArcId = useId();
  const surface = useRef<HTMLFieldSetElement>(null);
  const gesture = useRef<{ pointerId: number; y: number; remainder: number; value: number } | null>(
    null,
  );
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  const formattedValue = `${hours}:${String(minutes).padStart(2, "0")}`;

  useEffect(() => {
    const element = surface.current;
    if (!element || disabled) return;
    let current = value;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      const next = clampDuration(current - Math.sign(event.deltaY) * 5);
      if (next !== current) {
        current = next;
        onChange(next);
      }
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [disabled, value, onChange]);

  function swipe(event: PointerEvent<HTMLFieldSetElement>) {
    const current = gesture.current;
    if (disabled || !current || current.pointerId !== event.pointerId) return;
    const delta = current.y - event.clientY;
    current.y = event.clientY;
    if (!delta) return;
    if (Math.sign(delta) !== Math.sign(current.remainder)) current.remainder = 0;
    current.remainder += delta;
    const steps = Math.trunc(current.remainder / 8);
    current.remainder -= steps * 8;
    const next = clampDuration(current.value + steps * 5);
    if (steps && next !== current.value) {
      current.value = next;
      onChange(next);
    }
  }

  function endSwipe(event: PointerEvent<HTMLFieldSetElement>) {
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <fieldset
      className={styles.widget}
      disabled={disabled}
      ref={surface}
      aria-label="Длительность занятия"
      aria-disabled={disabled}
      onPointerDown={(event) => {
        if (disabled || event.pointerType !== "touch" || gesture.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        gesture.current = { pointerId: event.pointerId, y: event.clientY, remainder: 0, value };
      }}
      onPointerMove={swipe}
      onPointerUp={endSwipe}
      onPointerCancel={endSwipe}
      onLostPointerCapture={endSwipe}
    >
      <legend>Длительность</legend>
      <div className={styles.surface}>
        <svg className={styles.clock} viewBox="0 0 240 240" aria-hidden="true">
          <defs>
            <path id={durationArcId} d="M 55 120 A 65 65 0 0 0 185 120" />
          </defs>
          <circle className={styles.face} cx="120" cy="120" r="118" />
          <polygon className={styles.hand} points={handOutline(minutes * 6, 82, 2)} />
          <polygon className={styles.hand} points={handOutline(value / 2, 60, 4)} />
          {minuteMarks.map((minute) => {
            const position = handEnd(minute * 6, 94);
            return (
              <text key={minute} className={styles.minute} x={position.x} y={position.y}>
                {minute === 0 ? 12 : minute / 5}
              </text>
            );
          })}
          <circle className={styles.center} cx="120" cy="120" r="4" />
          <text className={styles.value}>
            <textPath href={`#${durationArcId}`} startOffset="50%" textAnchor="middle">
              {formattedValue}
            </textPath>
          </text>
        </svg>
        <output
          className={styles.accessibleValue}
          aria-label="Выбранная длительность"
          aria-live="polite"
        >
          {formattedValue}
        </output>
      </div>
    </fieldset>
  );
}
