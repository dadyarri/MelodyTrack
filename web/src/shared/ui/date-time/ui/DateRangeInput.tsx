import { Popover } from "@base-ui/react/popover";
import { useRef, useState } from "react";
import { Icon } from "../../Icon";
import { PaperTooltip } from "../../paper/PaperTooltip";
import { displayDate } from "../model/calendar";
import { Calendar } from "./Calendar";
import styles from "./date-time.module.css";

export type DateRange = { from: string | null; to: string | null };

export type DateRangeInputProps = {
  value: DateRange;
  onChange: (value: DateRange) => void;
  id?: string;
  "aria-label"?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
};

export function DateRangeInput({
  value,
  onChange,
  id,
  "aria-label": label = "Период",
  min,
  max,
  disabled = false,
}: DateRangeInputProps) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<string | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const text =
    value.from && value.to
      ? `${displayDate(value.from)} — ${displayDate(value.to)}`
      : value.from
        ? `С ${displayDate(value.from)}`
        : value.to
          ? `По ${displayDate(value.to)}`
          : "Все даты";

  return (
    <div className={styles.dateTimeField}>
      <Popover.Root
        open={open && !disabled}
        onOpenChange={(next) => {
          setStart(null);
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
            <span>{text}</span>
            <Icon name="calendar" size={18} />
          </Popover.Trigger>
          {(value.from || value.to) && (
            <PaperTooltip title={`${label}: очистить`}>
              <button
                data-paper-icon-button=""
                type="button"
                aria-label={`${label}: очистить`}
                disabled={disabled}
                onClick={() => {
                  setStart(null);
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
              className={styles.dateTimePopover}
              role="presentation"
              data-popup-scroll-boundary=""
              initialFocus={() =>
                popup.current?.querySelector<HTMLButtonElement>(
                  `.${styles.dateTimeCalendarDay}[tabindex='0']`,
                ) ?? false
              }
              finalFocus
            >
              <Calendar
                value={start ?? value.from ?? value.to}
                selectedRange={start ? { from: start, to: null } : value}
                previewRange={start !== null}
                min={min}
                max={max}
                onSelect={(selected) => {
                  if (!start) {
                    setStart(selected);
                    return;
                  }
                  onChange(
                    selected < start
                      ? { from: selected, to: start }
                      : { from: start, to: selected },
                  );
                  setStart(null);
                  setOpen(false);
                }}
                onClose={() => {
                  setStart(null);
                  setOpen(false);
                }}
              />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
