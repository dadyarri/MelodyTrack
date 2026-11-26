import { type PointerEvent, useLayoutEffect, useRef } from "react";
import styles from "./clock-face.module.css";

type ClockFaceProps = {
  mode: "hour" | "minute";
  value: number;
  label: string;
  allowed: (value: number) => boolean;
  onChange: (value: number) => void;
  onComplete: (value: number) => void;
};

const pad = (value: number) => String(value).padStart(2, "0");

export function ClockFace({ mode, value, label, allowed, onChange, onComplete }: ClockFaceProps) {
  const drag = useRef<number | null>(null);
  const count = mode === "hour" ? 24 : 60;
  const angle = (value % (mode === "hour" ? 12 : 60)) * (360 / (mode === "hour" ? 12 : 60));
  const radius = mode === "hour" && (value === 0 || value > 12) ? 72 : 108;
  const hand = useRef<SVGGElement>(null);
  const rotation = useRef(angle);

  useLayoutEffect(() => {
    // Keep the hand moving along the shorter arc, including across midnight.
    rotation.current += ((((angle - rotation.current) % 360) + 540) % 360) - 180;
    if (hand.current) hand.current.style.transform = `rotate(${rotation.current}deg)`;
  }, [angle]);

  function point(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const dx = ((event.clientX - rect.left) / rect.width) * 280 - 140;
    const dy = ((event.clientY - rect.top) / rect.height) * 280 - 140;
    const turn = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2);
    const position = Math.round((turn / (Math.PI * 2)) * (mode === "hour" ? 12 : 60));
    const next =
      mode === "minute"
        ? position % 60
        : Math.hypot(dx, dy) < 90
          ? position % 12 === 0
            ? 0
            : (position % 12) + 12
          : position % 12 || 12;
    if (!allowed(next)) return null;
    onChange(next);
    return next;
  }

  return (
    <div
      className={styles.face}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={count - 1}
      aria-valuenow={value}
      aria-valuetext={pad(value)}
      onKeyDown={(event) => {
        const delta =
          event.key === "ArrowUp" || event.key === "ArrowRight"
            ? 1
            : event.key === "ArrowDown" || event.key === "ArrowLeft"
              ? -1
              : event.key === "PageUp"
                ? 5
                : event.key === "PageDown"
                  ? -5
                  : 0;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (allowed(value)) onComplete(value);
        } else if (delta || event.key === "Home" || event.key === "End") {
          event.preventDefault();
          const start =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? count - 1
                : (value + delta + count) % count;
          const direction = event.key === "End" || delta < 0 ? -1 : 1;
          for (let step = 0; step < count; step++) {
            const next = (start + direction * step + count) % count;
            if (allowed(next)) {
              onChange(next);
              break;
            }
          }
        }
      }}
    >
      <svg
        viewBox="0 0 280 280"
        aria-hidden="true"
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current !== null) return;
          event.preventDefault();
          event.currentTarget.parentElement?.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = event.pointerId;
          point(event);
        }}
        onPointerMove={(event) => {
          if (drag.current === event.pointerId) point(event);
        }}
        onPointerUp={(event) => {
          if (drag.current !== event.pointerId) return;
          const next = point(event);
          drag.current = null;
          event.currentTarget.releasePointerCapture(event.pointerId);
          if (next !== null) onComplete(next);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <circle className={styles.surface} cx="140" cy="140" r="138" />
        {Array.from({ length: 60 }, (_, index) => index).map((minute) => {
          const turn = (minute * Math.PI) / 30;
          return (
            <circle
              key={minute}
              className={styles.tick}
              cx={140 + 130 * Math.sin(turn)}
              cy={140 - 130 * Math.cos(turn)}
              r={minute % 5 === 0 ? 1.5 : 0.7}
            />
          );
        })}
        <g ref={hand} className={styles.rotor}>
          <line
            className={styles.hand}
            x1="140"
            y1="140"
            x2="140"
            y2="32"
            style={{ transform: `scaleY(${radius / 108})` }}
          />
          <circle
            className={styles.selection}
            cx="140"
            cy="140"
            r="20"
            style={{ transform: `translateY(-${radius}px)` }}
          />
          <circle
            className={styles.finePoint}
            cx="140"
            cy="140"
            r="3"
            style={{
              transform: `translateY(-${radius}px)`,
              opacity: mode === "minute" && value % 5 !== 0 ? 1 : 0,
            }}
          />
        </g>
        <circle className={styles.pivot} cx="140" cy="140" r="3" />
        {(["hour", "minute"] as const).map((faceMode) => (
          <g
            key={faceMode}
            className={`${styles.labels}${mode === faceMode ? ` ${styles.labelsActive}` : ""}`}
          >
            {(faceMode === "hour"
              ? Array.from({ length: 24 }, (_, index) => index)
              : Array.from({ length: 12 }, (_, index) => index * 5)
            ).map((entry) => {
              const inner = faceMode === "hour" && (entry === 0 || entry > 12);
              const r = inner ? 72 : 108;
              const turn =
                ((entry % (faceMode === "hour" ? 12 : 60)) * Math.PI * 2) /
                (faceMode === "hour" ? 12 : 60);
              return (
                <text
                  key={entry}
                  x={140 + r * Math.sin(turn)}
                  y={140 - r * Math.cos(turn)}
                  className={`${styles.number}${inner ? ` ${styles.inner}` : ""}${mode === faceMode && entry === value ? ` ${styles.selected}` : ""}${mode === faceMode && !allowed(entry) ? ` ${styles.unavailable}` : ""}`}
                >
                  {faceMode === "minute" || inner ? pad(entry) : entry}
                </text>
              );
            })}
          </g>
        ))}
      </svg>
    </div>
  );
}
