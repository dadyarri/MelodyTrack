import { Popover } from "@base-ui/react/popover";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../../Icon";
import { PaperButton } from "../../paper/PaperButton";
import { PaperTooltip } from "../../paper/PaperTooltip";
import { parseTime } from "../model/calendar";
import { ClockFace } from "./ClockFace";
import styles from "./date-time.module.css";

export type TimeInputProps = {
  value: string | null;
  onChange: (value: string | null) => void;
  id?: string;
  "aria-label"?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
};

const pad = (value: number) => String(value).padStart(2, "0");
const minutes = Array.from({ length: 60 }, (_, index) => pad(index));

function withinRange(time: string, min?: string, max?: string) {
  return (
    Boolean(parseTime(time)) &&
    (!parseTime(min) || time >= (min ?? "")) &&
    (!parseTime(max) || time <= (max ?? ""))
  );
}
const errorText = "Введите допустимое время в формате ЧЧ:ММ.";
function timeError(text: string, min?: string, max?: string) {
  return text.trim() && !withinRange(text, min, max) ? errorText : "";
}

export function TimeInput({
  value,
  onChange,
  id,
  "aria-label": label = "Время",
  min,
  max,
  disabled = false,
}: TimeInputProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const [draft, setDraft] = useState(value ?? "");
  const [invalid, setInvalid] = useState(false);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"hour" | "minute">("hour");
  const [selection, setSelection] = useState(value ?? "12:00");
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const selected = parseTime(selection) ?? { hour: "12", minute: "00" };
  const allowed = (time: string) => withinRange(time, min, max);

  useEffect(() => {
    setDraft(value ?? "");
    setInvalid(false);
  }, [value]);
  useEffect(() => {
    input.current?.setCustomValidity(timeError(draft, min, max));
  }, [draft, min, max]);

  function commit() {
    if (timeError(draft, min, max)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    const next = draft.trim() ? draft : null;
    if (next !== value) onChange(next);
  }
  function begin() {
    const candidate = parseTime(draft) ? draft : (value ?? "12:00");
    const lower = parseTime(min) ? min : undefined;
    const upper = parseTime(max) ? max : undefined;
    setSelection(allowed(candidate) ? candidate : (lower ?? upper ?? "12:00"));
    setMode("hour");
    setOpen(true);
  }
  function finish(next = selection) {
    if (!allowed(next)) return;
    setDraft(next);
    setInvalid(false);
    input.current?.setCustomValidity("");
    onChange(next);
    setOpen(false);
  }

  return (
    <div className={styles.dateTimeField}>
      <Popover.Root
        open={open && !disabled}
        onOpenChange={(next) => (next ? begin() : setOpen(false))}
      >
        <div
          ref={anchor}
          className={`${styles.dateTimeInput} ${styles.timeInput}${invalid ? ` ${styles.dateTimeInputInvalid}` : ""}${disabled ? ` ${styles.dateTimeInputDisabled}` : ""}`}
        >
          <input
            ref={input}
            id={inputId}
            type="text"
            autoComplete="off"
            placeholder="ЧЧ:ММ"
            value={draft}
            disabled={disabled}
            aria-label={label}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? `${inputId}-error` : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
              event.target.setCustomValidity(timeError(event.target.value, min, max));
            }}
            onInvalid={() => setInvalid(true)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              }
              if (event.key === "ArrowDown" && event.altKey) {
                event.preventDefault();
                begin();
              }
              if (event.key === "Escape" && open) {
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
              }
            }}
          />
          <PaperTooltip title={`${label}: очистить`}>
            <button
              data-paper-icon-button=""
              type="button"
              className={draft || value ? undefined : styles.timeClearEmpty}
              aria-label={`${label}: очистить`}
              aria-hidden={!draft && !value}
              tabIndex={draft || value ? undefined : -1}
              disabled={disabled || (!draft && !value)}
              onClick={() => {
                setDraft("");
                setInvalid(false);
                input.current?.setCustomValidity("");
                setOpen(false);
                onChange(null);
                input.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          </PaperTooltip>
          <PaperTooltip title={`${label}: открыть часы`}>
            <Popover.Trigger
              data-paper-icon-button=""
              type="button"
              aria-label={`${label}: открыть часы`}
              disabled={disabled}
            >
              <Icon name="clock" />
            </Popover.Trigger>
          </PaperTooltip>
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
              finalFocus={input}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                }
              }}
            >
              <Popover.Title className={styles.clockTitle}>Выберите время</Popover.Title>
              <div className={styles.clockHeading}>
                <button
                  type="button"
                  aria-label="Выбрать часы"
                  aria-pressed={mode === "hour"}
                  onClick={() => setMode("hour")}
                >
                  {selected.hour}
                </button>
                <span aria-hidden="true">:</span>
                <button
                  type="button"
                  aria-label="Выбрать минуты"
                  aria-pressed={mode === "minute"}
                  onClick={() => setMode("minute")}
                >
                  {selected.minute}
                </button>
              </div>
              <ClockFace
                mode={mode}
                label={`${label}: ${mode === "hour" ? "часы" : "минуты"}`}
                value={Number(mode === "hour" ? selected.hour : selected.minute)}
                allowed={(part) =>
                  mode === "hour"
                    ? minutes.some((minute) => allowed(`${pad(part)}:${minute}`))
                    : allowed(`${selected.hour}:${pad(part)}`)
                }
                onChange={(part) => {
                  if (mode === "minute") setSelection(`${selected.hour}:${pad(part)}`);
                  else {
                    const hour = pad(part);
                    const minute = allowed(`${hour}:${selected.minute}`)
                      ? selected.minute
                      : minutes.find((entry) => allowed(`${hour}:${entry}`));
                    if (minute !== undefined) setSelection(`${hour}:${minute}`);
                  }
                }}
                onComplete={() => {
                  if (mode === "hour") setMode("minute");
                }}
              />
              <div className={styles.clockActions}>
                <PaperButton onClick={() => setOpen(false)}>Отмена</PaperButton>
                <PaperButton
                  variant="primary"
                  disabled={!allowed(selection)}
                  onClick={() => finish()}
                >
                  Готово
                </PaperButton>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {invalid ? (
        <span id={`${inputId}-error`} className={styles.dateTimeError} role="alert">
          {errorText}
        </span>
      ) : null}
    </div>
  );
}
