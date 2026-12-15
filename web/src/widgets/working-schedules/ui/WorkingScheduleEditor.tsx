import { useId, useRef, useState } from "react";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { DateInput, TimeRange } from "@/shared/ui/date-time";
import { Icon } from "@/shared/ui/Icon";
import { PaperButton, PaperCheckbox, PaperTooltip } from "@/shared/ui/paper";
import type {
  ScheduleBreak,
  ScheduleException,
  TimeWindow,
  WorkingSchedule,
} from "../model/workingSchedule";
import { weekdayNames } from "../model/workingSchedule";
import styles from "./workingSchedules.module.css";

export function WorkingScheduleEditor({
  schedule,
  comment,
  onScheduleChange,
  onCommentChange,
  commentRequired = true,
}: {
  schedule: WorkingSchedule;
  comment: string;
  onScheduleChange: (schedule: WorkingSchedule) => void;
  onCommentChange: (comment: string) => void;
  commentRequired?: boolean;
}) {
  const id = useId();
  const [exceptionDate, setExceptionDate] = useState("");
  const [addedDates, setAddedDates] = useState<string[]>([]);
  const dates = [
    ...new Set([
      ...addedDates,
      ...schedule.exceptions.map((exception) => exception.date),
      ...schedule.breaks.flatMap((pause) => (pause.date === null ? [] : [pause.date])),
    ]),
  ].sort();
  const replaceBreaks = (matches: (pause: ScheduleBreak) => boolean, pauses: ScheduleBreak[]) =>
    onScheduleChange({
      ...schedule,
      breaks: [...schedule.breaks.filter((pause) => !matches(pause)), ...pauses],
    });
  const setException = (exception: ScheduleException) =>
    onScheduleChange({
      ...schedule,
      exceptions: [
        ...schedule.exceptions.filter((current) => current.date !== exception.date),
        exception,
      ].sort((first, second) => first.date.localeCompare(second.date)),
    });
  const addException = () => {
    if (!exceptionDate || dates.includes(exceptionDate)) return;
    setAddedDates((current) => [...current, exceptionDate]);
    setExceptionDate("");
  };

  return (
    <div className={styles.editor}>
      <section className={styles.editorSection}>
        <h3>По дням недели</h3>
        <div className={styles.dayList}>
          {schedule.days
            .slice()
            .sort((first, second) => first.weekday - second.weekday)
            .map((day) => {
              const matches = (pause: ScheduleBreak) =>
                pause.date === null && pause.weekday === day.weekday;
              return (
                <DayFields
                  key={day.weekday}
                  id={`${id}-day-${day.weekday}`}
                  name={weekdayNames[day.weekday] ?? "День недели"}
                  day={day}
                  onDayChange={(next) =>
                    onScheduleChange({
                      ...schedule,
                      days: schedule.days.map((current) =>
                        current.weekday === day.weekday ? { ...day, ...next } : current,
                      ),
                    })
                  }
                  pauses={schedule.breaks.filter(matches)}
                  onPausesChange={(pauses) => replaceBreaks(matches, pauses)}
                  newPause={{
                    weekday: day.weekday,
                    date: null,
                    startsAt: "12:00",
                    endsAt: "13:00",
                  }}
                />
              );
            })}
        </div>
      </section>

      <section className={styles.editorSection}>
        <h3>Разовые изменения</h3>
        <div className={styles.addException}>
          <label className={styles.field} htmlFor={`${id}-exception-date`}>
            <span>Дата</span>
            <DateInput
              id={`${id}-exception-date`}
              value={exceptionDate}
              onChange={(value) => setExceptionDate(value ?? "")}
            />
          </label>
          <EditorAction
            label="Добавить дату"
            onClick={addException}
            disabled={!exceptionDate || dates.includes(exceptionDate)}
          />
        </div>
        <div className={styles.dayList}>
          {dates.map((date) => {
            const exception = schedule.exceptions.find((current) => current.date === date);
            const matches = (pause: ScheduleBreak) => pause.date === date;
            return (
              <DayFields
                key={date}
                id={`${id}-date-${date}`}
                name={date}
                day={exception ?? null}
                onDayChange={(next) => setException({ date, ...next })}
                onCustomize={() => {
                  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
                  const weekly = schedule.days.find((day) => day.weekday === weekday);
                  setException({
                    date,
                    dayOff: weekly?.dayOff ?? false,
                    windows: weekly?.windows ?? [],
                  });
                }}
                onRemove={() => {
                  setAddedDates((current) => current.filter((value) => value !== date));
                  onScheduleChange({
                    ...schedule,
                    exceptions: schedule.exceptions.filter((current) => current.date !== date),
                    breaks: schedule.breaks.filter((pause) => pause.date !== date),
                  });
                }}
                pauses={schedule.breaks.filter(matches)}
                onPausesChange={(pauses) => replaceBreaks(matches, pauses)}
                newPause={{ date, weekday: null, startsAt: "12:00", endsAt: "13:00" }}
              />
            );
          })}
        </div>
      </section>

      <label className={styles.field} htmlFor={`${id}-comment`}>
        <span>Комментарий{commentRequired ? " *" : ""}</span>
        <textarea
          id={`${id}-comment`}
          className={styles.comment}
          value={comment}
          onChange={(event) => onCommentChange(event.currentTarget.value)}
          maxLength={2000}
        />
      </label>
    </div>
  );
}

type DayValue = { dayOff: boolean; windows: TimeWindow[] };

function DayFields({
  id,
  name,
  day,
  onDayChange,
  pauses,
  onPausesChange,
  newPause,
  onCustomize,
  onRemove,
}: {
  id: string;
  name: string;
  day: DayValue | null;
  onDayChange: (day: DayValue) => void;
  pauses: ScheduleBreak[];
  onPausesChange: (pauses: ScheduleBreak[]) => void;
  newPause: ScheduleBreak;
  onCustomize?: () => void;
  onRemove?: () => void;
}) {
  return (
    <fieldset aria-label={name} className={styles.day}>
      <div className={styles.dayHeading}>
        <strong>{name}</strong>
        {onRemove && (
          <EditorAction label={`Удалить разовое изменение ${name}`} onClick={onRemove} remove />
        )}
      </div>
      <div className={styles.dayContent}>
        {day ? (
          <>
            <PaperCheckbox
              checked={day.dayOff}
              onCheckedChange={(checked) =>
                onDayChange({
                  ...day,
                  dayOff: checked,
                  windows: checked ? [] : day.windows,
                })
              }
            >
              Выходной
            </PaperCheckbox>
            {!day.dayOff && (
              <IntervalFields
                id={`${id}-hours`}
                name="Часы"
                windows={day.windows}
                onChange={(windows) => onDayChange({ ...day, windows })}
              />
            )}
          </>
        ) : (
          <div className={styles.inheritedHours}>
            <span className={styles.muted}>Часы по недельному графику</span>
            {onCustomize && <EditorAction label="Изменить часы" onClick={onCustomize} edit />}
          </div>
        )}
        <IntervalFields
          id={`${id}-breaks`}
          name="Перерывы"
          windows={pauses}
          onChange={(windows) =>
            onPausesChange(windows.map((window) => ({ ...newPause, ...window })))
          }
          defaultWindow={newPause}
        />
      </div>
    </fieldset>
  );
}

function IntervalFields({
  id,
  name,
  windows,
  onChange,
  defaultWindow = { startsAt: "09:00", endsAt: "18:00" },
}: {
  id: string;
  name: "Часы" | "Перерывы";
  windows: TimeWindow[];
  onChange: (windows: TimeWindow[]) => void;
  defaultWindow?: TimeWindow;
}) {
  const pause = name === "Перерывы";
  const keys = useRef(new WeakMap<TimeWindow, string>());
  const windowKey = (window: TimeWindow) => {
    let key = keys.current.get(window);
    if (!key) {
      key = uuidv7();
      keys.current.set(window, key);
    }
    return key;
  };
  return (
    <fieldset aria-label={name} className={styles.intervalGroup}>
      <div className={styles.intervalHeading}>
        <span>{name}</span>
        <EditorAction
          label={pause ? "Добавить перерыв" : "Добавить интервал"}
          onClick={() => onChange([...windows, { ...defaultWindow }])}
        />
      </div>
      {windows.map((window, index) => (
        <div className={styles.windowRow} key={windowKey(window)}>
          <TimeRange
            id={`${id}-${index}`}
            aria-label={`${pause ? "Перерыв" : "Рабочий интервал"} ${index + 1}`}
            value={{ from: window.startsAt || null, to: window.endsAt || null }}
            onChange={({ from, to }) =>
              onChange(
                windows.map((current, position) => {
                  if (position !== index) return current;
                  const next = { ...current, startsAt: from ?? "", endsAt: to ?? "" };
                  keys.current.set(next, windowKey(current));
                  return next;
                }),
              )
            }
          />
          <EditorAction
            label={`Удалить ${pause ? "перерыв" : "рабочий интервал"} ${index + 1}`}
            onClick={() => onChange(windows.filter((_, position) => position !== index))}
            remove
          />
        </div>
      ))}
    </fieldset>
  );
}

function EditorAction({
  label,
  onClick,
  remove = false,
  edit = false,
  disabled = false,
}: {
  label: string;
  onClick: () => void;
  remove?: boolean;
  edit?: boolean;
  disabled?: boolean;
}) {
  return (
    <PaperTooltip title={label} disabled={disabled}>
      <PaperButton
        iconOnly
        className={styles.iconButton}
        aria-label={label}
        {...(remove ? { variant: "danger" as const } : {})}
        onClick={onClick}
        disabled={disabled}
      >
        <Icon name={remove ? "trash" : edit ? "edit" : "plus"} />
      </PaperButton>
    </PaperTooltip>
  );
}
