import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Icon } from "../../Icon";
import { PaperTooltip } from "../../paper/PaperTooltip";
import {
  addDays,
  addMonths,
  type CalendarDate,
  clampDate,
  dateAsUtc,
  dateValue,
  daysInMonth,
  parseDate,
  todayDate,
  withinDateRange,
} from "../model/calendar";
import styles from "./date-time.module.css";

const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const monthFormat = new Intl.DateTimeFormat("ru-RU", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dayFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "full", timeZone: "UTC" });

export function Calendar({
  value,
  min,
  max,
  onSelect,
  onClose,
  autoFocus = true,
  selectedRange,
  previewRange = false,
}: {
  value: string | null;
  min: string | undefined;
  max: string | undefined;
  onSelect: (value: string) => void;
  onClose: () => void;
  autoFocus?: boolean;
  selectedRange?: { from: string | null; to: string | null };
  previewRange?: boolean;
}) {
  const [focused, setFocused] = useState(() =>
    clampDate(parseDate(value) ?? todayDate(), min, max),
  );
  const [month, setMonth] = useState(() => ({ ...focused, day: 1 }));
  const [hovered, setHovered] = useState<string | null>(null);
  const previewEnd = hovered ?? dateValue(focused);
  const previewForward = selectedRange?.from != null && selectedRange.from < previewEnd;
  const range =
    previewRange && selectedRange?.from
      ? {
          from: previewForward ? selectedRange.from : previewEnd,
          to: previewForward ? previewEnd : selectedRange.from,
        }
      : selectedRange;
  const cells = useRef(new Map<string, HTMLButtonElement>());
  const shouldFocus = useRef(autoFocus);
  const today = dateValue(todayDate());
  const offset = (dateAsUtc(month).getUTCDay() + 6) % 7;
  const dates = Array.from({ length: 42 }, (_, index) => {
    const date = addDays(month, index - offset);
    return { date, key: date ? dateValue(date) : `boundary-${index}` };
  });

  useEffect(() => {
    shouldFocus.current = autoFocus;
    if (autoFocus) [...cells.current.values()].find((cell) => cell.tabIndex === 0)?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (shouldFocus.current) cells.current.get(dateValue(focused))?.focus();
  }, [focused]);

  function focusDate(target: CalendarDate | null) {
    if (!target) return;
    const next = clampDate(target, min, max);
    shouldFocus.current = true;
    setHovered(null);
    setMonth({ ...next, day: 1 });
    setFocused(next);
  }

  function keyboard(event: KeyboardEvent<HTMLButtonElement>, date: CalendarDate) {
    const weekday = (dateAsUtc(date).getUTCDay() + 6) % 7;
    const shifts: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -weekday,
      End: 6 - weekday,
    };
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      focusDate(addMonths(date, (event.key === "PageUp" ? -1 : 1) * (event.shiftKey ? 12 : 1)));
    } else if (event.key in shifts) {
      event.preventDefault();
      focusDate(addDays(date, shifts[event.key] ?? 0));
    }
  }

  function canNavigate(count: number) {
    const target = addMonths(month, count);
    return (
      target !== null &&
      (!parseDate(max) || dateValue(target) <= (max ?? "")) &&
      (!parseDate(min) ||
        dateValue({ ...target, day: daysInMonth(target.year, target.month) }) >= (min ?? ""))
    );
  }

  function navigate(count: number) {
    const target = addMonths(month, count);
    if (!target || !canNavigate(count)) return;
    shouldFocus.current = false;
    setMonth(target);
    setFocused(
      clampDate(
        { ...target, day: Math.min(focused.day, daysInMonth(target.year, target.month)) },
        min,
        max,
      ),
    );
  }

  function closeOnEscape(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }

  return (
    <dialog open className={styles.dateTimeCalendar} aria-label="Календарь">
      <div className={styles.dateTimeCalendarHeading}>
        <PaperTooltip title="Предыдущий год">
          <button
            data-paper-icon-button=""
            type="button"
            aria-label="Предыдущий год"
            disabled={!canNavigate(-12)}
            onKeyDown={closeOnEscape}
            onClick={() => navigate(-12)}
          >
            <Icon name="previousYear" />
          </button>
        </PaperTooltip>
        <PaperTooltip title="Предыдущий месяц">
          <button
            data-paper-icon-button=""
            type="button"
            aria-label="Предыдущий месяц"
            disabled={!canNavigate(-1)}
            onKeyDown={closeOnEscape}
            onClick={() => navigate(-1)}
          >
            <Icon name="previous" />
          </button>
        </PaperTooltip>
        <span className={styles.dateTimeCalendarMonth} aria-live="polite">
          {monthFormat.format(dateAsUtc(month))}
        </span>
        <PaperTooltip title="Следующий месяц">
          <button
            data-paper-icon-button=""
            type="button"
            aria-label="Следующий месяц"
            disabled={!canNavigate(1)}
            onKeyDown={closeOnEscape}
            onClick={() => navigate(1)}
          >
            <Icon name="next" />
          </button>
        </PaperTooltip>
        <PaperTooltip title="Следующий год">
          <button
            data-paper-icon-button=""
            type="button"
            aria-label="Следующий год"
            disabled={!canNavigate(12)}
            onKeyDown={closeOnEscape}
            onClick={() => navigate(12)}
          >
            <Icon name="nextYear" />
          </button>
        </PaperTooltip>
      </div>
      <table
        className={styles.dateTimeCalendarGrid}
        aria-label="Выбор даты"
        onMouseLeave={() => setHovered(null)}
      >
        <thead>
          <tr>
            {weekdays.map((day) => (
              <th scope="col" key={day}>
                {day}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[0, 1, 2, 3, 4, 5].map((week) => (
            <tr key={week}>
              {dates.slice(week * 7, week * 7 + 7).map(({ date, key }) => {
                if (!date) return <td key={key} />;
                const iso = dateValue(date);
                const disabled = !withinDateRange(iso, min, max);
                const selected = range ? iso === range.from || iso === range.to : iso === value;
                const inRange = Boolean(
                  range?.from && range.to && iso > range.from && iso < range.to,
                );
                const rangePart =
                  range?.from && range.to && range.from !== range.to
                    ? iso === range.from
                      ? "start"
                      : iso === range.to
                        ? "end"
                        : inRange
                          ? "middle"
                          : undefined
                    : undefined;
                return (
                  <td key={iso} data-range={rangePart}>
                    <button
                      ref={(node) => {
                        if (node) cells.current.set(iso, node);
                        else cells.current.delete(iso);
                      }}
                      type="button"
                      className={`${styles.dateTimeCalendarDay}${date.month !== month.month ? ` ${styles.dateTimeCalendarOutside}` : ""}${inRange ? ` ${styles.dateTimeCalendarInRange}` : ""}${selected ? ` ${styles.dateTimeCalendarSelected}` : ""}`}
                      aria-label={dayFormat.format(dateAsUtc(date))}
                      aria-current={iso === today ? "date" : undefined}
                      aria-pressed={Boolean(selected || inRange)}
                      tabIndex={iso === dateValue(focused) ? 0 : -1}
                      disabled={disabled}
                      onFocus={() => {
                        shouldFocus.current = false;
                        setHovered(null);
                        setFocused(date);
                      }}
                      onMouseEnter={() => {
                        if (!disabled) setHovered(iso);
                      }}
                      onKeyDown={(event) => keyboard(event, date)}
                      onClick={() => onSelect(iso)}
                    >
                      {date.day}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <button
        className={styles.dateTimeToday}
        type="button"
        disabled={!withinDateRange(today, min, max)}
        onKeyDown={closeOnEscape}
        onClick={() => onSelect(today)}
      >
        Сегодня
      </button>
    </dialog>
  );
}
