import { Popover } from "@base-ui/react/popover";
import { useId, useRef, useState } from "react";
import { Icon } from "../../Icon";
import { PaperButton } from "../../paper/PaperButton";
import { PaperTooltip } from "../../paper/PaperTooltip";
import { parseTime } from "../model/calendar";
import { ClockFace } from "./ClockFace";
import styles from "./date-time.module.css";

export type TimeRangeValue = { from: string | null; to: string | null };

export type TimeRangeProps = {
  value: TimeRangeValue;
  onChange: (value: TimeRangeValue) => void;
  id?: string;
  "aria-label"?: string;
  disabled?: boolean;
};

const pad = (value: number) => String(value).padStart(2, "0");

export function TimeRange({
  value,
  onChange,
  id,
  "aria-label": label = "Интервал времени",
  disabled = false,
}: TimeRangeProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TimeRangeValue>(value);
  const [endpoint, setEndpoint] = useState<"from" | "to">("from");
  const [mode, setMode] = useState<"hour" | "minute">("hour");
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const reversed =
    draft.from !== null &&
    draft.to !== null &&
    Boolean(parseTime(draft.from) && parseTime(draft.to)) &&
    draft.from > draft.to;
  const valid = Boolean(parseTime(draft.from) && parseTime(draft.to) && !reversed);
  const selected = parseTime(draft[endpoint]) ?? { hour: "12", minute: "00" };
  const endpointLabel = endpoint === "from" ? "Начало" : "Окончание";
  const text =
    value.from || value.to ? `${value.from ?? "—:—"} — ${value.to ?? "—:—"}` : "Выберите время";

  function select(part: number) {
    const time =
      mode === "hour" ? `${pad(part)}:${selected.minute}` : `${selected.hour}:${pad(part)}`;
    setDraft((current) => ({ ...current, [endpoint]: time }));
  }

  return (
    <div className={styles.dateTimeField}>
      <Popover.Root
        open={open && !disabled}
        onOpenChange={(next) => {
          if (next) {
            setDraft(value);
            setEndpoint("from");
            setMode("hour");
          }
          setOpen(next);
        }}
      >
        <div
          ref={anchor}
          className={`${styles.dateTimeInput}${disabled ? ` ${styles.dateTimeInputDisabled}` : ""}`}
        >
          <Popover.Trigger
            ref={trigger}
            id={id}
            type="button"
            className={styles.dateRangeTrigger}
            aria-label={`${label}: ${text}`}
            aria-haspopup="dialog"
            disabled={disabled}
          >
            <span className={styles.timeRangeText}>{text}</span>
            <Icon name="clock" size={18} />
          </Popover.Trigger>
          {(value.from || value.to) && (
            <PaperTooltip title={`${label}: очистить`}>
              <button
                data-paper-icon-button=""
                type="button"
                aria-label={`${label}: очистить`}
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  onChange({ from: null, to: null });
                  trigger.current?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            </PaperTooltip>
          )}
        </div>
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchor}
            align="start"
            sideOffset={6}
            className={styles.dateTimePositioner}
          >
            <Popover.Popup
              ref={popup}
              className={`${styles.dateTimePopover} ${styles.clockPopover}`}
              data-popup-scroll-boundary=""
              initialFocus={() =>
                popup.current?.querySelector<HTMLElement>('[role="slider"]') ?? false
              }
              finalFocus={trigger}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                }
              }}
            >
              <Popover.Title className={styles.clockTitle}>{label}</Popover.Title>
              <div className={styles.timeRangeEndpoints}>
                {(["from", "to"] as const).map((bound) => (
                  <button
                    key={bound}
                    type="button"
                    aria-pressed={endpoint === bound}
                    aria-label={`${bound === "from" ? "С" : "До"} ${draft[bound] ?? "—:—"}`}
                    onClick={() => {
                      setEndpoint(bound);
                      setMode("hour");
                    }}
                  >
                    <span>{bound === "from" ? "С" : "До"}</span>
                    <span>{draft[bound] ?? "—:—"}</span>
                  </button>
                ))}
              </div>
              {reversed && (
                <p id={errorId} className={styles.dateTimeError} role="alert">
                  Начало интервала не может быть позже окончания.
                </p>
              )}
              <div className={styles.clockHeading}>
                <button
                  type="button"
                  aria-label={`${endpointLabel}: часы`}
                  aria-pressed={mode === "hour"}
                  onClick={() => setMode("hour")}
                >
                  {selected.hour}
                </button>
                <span aria-hidden="true">:</span>
                <button
                  type="button"
                  aria-label={`${endpointLabel}: минуты`}
                  aria-pressed={mode === "minute"}
                  onClick={() => setMode("minute")}
                >
                  {selected.minute}
                </button>
              </div>
              <ClockFace
                mode={mode}
                label={`${endpointLabel}: ${mode === "hour" ? "часы" : "минуты"}`}
                value={Number(mode === "hour" ? selected.hour : selected.minute)}
                allowed={() => true}
                onChange={select}
                onComplete={(part) => {
                  select(part);
                  if (mode === "hour") setMode("minute");
                  else if (endpoint === "from") {
                    setEndpoint("to");
                    setMode("hour");
                  }
                }}
              />
              <div className={styles.clockActions}>
                <PaperButton onClick={() => setOpen(false)}>Отмена</PaperButton>
                <PaperButton
                  variant="primary"
                  disabled={!valid}
                  aria-describedby={reversed ? errorId : undefined}
                  onClick={() => {
                    if (!valid) return;
                    onChange(draft);
                    setOpen(false);
                  }}
                >
                  Готово
                </PaperButton>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
