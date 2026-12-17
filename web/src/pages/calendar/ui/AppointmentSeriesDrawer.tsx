import { useEffect, useEffectEvent, useId, useState } from "react";
import type { CalendarAppointment, CalendarOptions } from "@/entities/calendar";
import { changeCalendarSeries, type SeriesChangeCommand } from "@/entities/calendar";
import { useStaffSession } from "@/entities/session";
import { ApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { DateInput, TimeInput } from "@/shared/ui/date-time";
import { PaperBadge, PaperButton, PaperDrawer, PaperSelect } from "@/shared/ui/paper";
import layout from "@/shared/ui/record-layout/record-layout.module.css";
import styles from "./calendar.module.css";

const day = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Moscow",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const time = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dateTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "medium",
  timeStyle: "short",
});
const effects: Readonly<Record<string, string>> = {
  create: "Будет добавлено",
  cancel: "Будет отменено",
  edit: "Будет изменено",
  keep: "Останется без изменений",
  skipped: "Явный пропуск сохраняется",
  skip: "Будет пропущено",
  merge: "Совпавший перенос будет заменён встречей по плану",
  delete: "Будет удалено из расписания",
};
const reasons: Readonly<Record<string, string>> = {
  staff: "Преподаватель занят",
  room: "Помещение занято",
  client: "У участника уже есть занятие",
  scheduleUnavailable: "Рабочий график преподавателя недоступен",
  staffUnavailable: "Преподаватель недоступен",
  seriesOverlap: "Пересечение с другим занятием серии",
  staffVacation: "Преподаватель в отпуске",
  clientVacation: "Участник в отпуске",
  outsideWorkingHours: "Вне рабочих часов преподавателя",
  break: "Перерыв по рабочему графику",
  clearResultFirst: "Для удаления сначала снимите результат с действующим списанием.",
  pastDate: "Дата находится в прошлом.",
};

type Preview = Awaited<ReturnType<typeof changeCalendarSeries>>;
export type SeriesEdit = Pick<SeriesChangeCommand, "startHour" | "staffId" | "targetDate">;
type Resolution = NonNullable<SeriesChangeCommand["resolutions"]>[number];
type Slot = { action: string | null; date: string | null; time: string | null; staffId: string };

export function AppointmentSeriesDrawer({
  appointment,
  mode,
  edit,
  options,
  online,
  onClose,
  onApplied,
}: {
  appointment: CalendarAppointment;
  mode: "edit" | "end" | "delete" | "extend";
  edit?: SeriesEdit;
  options: CalendarOptions | null;
  online: boolean;
  onClose: () => void;
  onApplied: () => void;
}) {
  const { mutate } = useStaffSession();
  const id = useId();
  const [commandId] = useState(uuidv7);
  const [endFrom, setEndFrom] = useState<string | null>(() =>
    day.format(new Date(appointment.startsAt)),
  );
  const [command, setCommand] = useState<SeriesChangeCommand | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  const [pending, setPending] = useState<SeriesChangeCommand | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(mode === "edit" || mode === "delete");
  const [extendThrough, setExtendThrough] = useState<string | null>(null);
  const conflicts = preview?.meetings.filter((row) => row.conflict) ?? [];
  const changes =
    preview?.meetings.filter(
      (row) => !row.conflict && row.effect !== "keep" && row.effect !== "skipped",
    ) ?? [];
  const unchanged =
    preview?.meetings.filter(
      (row) => !row.conflict && (row.effect === "keep" || row.effect === "skipped"),
    ) ?? [];
  const previewGroups = [
    { title: "Конфликты", rows: conflicts },
    { title: "Изменения", rows: changes },
    { title: "Без изменений", rows: unchanged, collapsible: true },
  ];
  const staffOptions = (options?.staff ?? []).map(({ id: value, name: label }) => ({
    value,
    label,
  }));
  if (!staffOptions.some((option) => option.value === appointment.staffId))
    staffOptions.push({ value: appointment.staffId, label: appointment.staffName });
  const resolutions = conflicts.map((row): Resolution | null => {
    const slot = slots[row.meetingId];
    const proposed = row.newStartsAt ?? row.startsAt;
    if (slot?.action === "skip" && row.canSkip) return { meetingId: row.meetingId, skip: true };
    if (
      row.canReplaceStaff &&
      slot?.action === "staff" &&
      slot.staffId &&
      slot.staffId !== row.staffId
    )
      return { meetingId: row.meetingId, startsAt: proposed, staffId: slot.staffId };
    if (
      !row.canMove ||
      slot?.action !== "move" ||
      !slot.date ||
      !slot.time ||
      !/^\d{2}:00$/.test(slot.time)
    )
      return null;
    const startsAt = new Date(`${slot.date}T${slot.time}:00+03:00`);
    if (!Number.isFinite(startsAt.getTime()) || startsAt.getTime() === proposed.getTime())
      return null;
    return { meetingId: row.meetingId, startsAt, staffId: row.staffId };
  });
  const deleting = mode === "delete";
  const extending = mode === "extend";
  const automaticPreview = mode === "edit" || deleting;
  const canPreview =
    automaticPreview ||
    (extending
      ? Boolean(
          extendThrough && appointment.seriesEndsOn && extendThrough > appointment.seriesEndsOn,
        )
      : Boolean(endFrom));
  const previewCommand = {
    commandId,
    ...(deleting ? { deleteFollowing: true } : edit),
    ...(mode === "end" && endFrom ? { endFrom } : {}),
    ...(extending && extendThrough ? { extendThrough } : {}),
  };

  async function send(next: SeriesChangeCommand, signal = new AbortController().signal) {
    setBusy(true);
    setError(null);
    try {
      const result = await mutate(
        (api, signal) => changeCalendarSeries(api, signal, appointment.id, next),
        signal,
      );
      if (signal.aborted) return;
      setPending(null);
      if (result.applied) {
        onApplied();
        return;
      }
      const { previewToken, ...parameters } = next;
      if (previewToken) setError("Расписание изменилось. Проверьте обновлённый предпросмотр.");
      setCommand(parameters);
      setPreview(result);
      setSlots(
        Object.fromEntries(
          result.meetings
            .filter((row) => row.conflict)
            .map((row) => {
              const proposed = row.newStartsAt ?? row.startsAt;
              return [
                row.meetingId,
                {
                  action: null,
                  date: day.format(proposed),
                  time: time.format(proposed),
                  staffId: "",
                },
              ];
            }),
        ),
      );
    } catch (cause) {
      if (signal.aborted) return;
      const known =
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 429;
      setPending(next.previewToken && !known ? next : null);
      setError(
        known
          ? cause.message
          : next.previewToken
            ? "Сохранение не подтверждено. Повторите отправку."
            : "Не удалось получить предпросмотр.",
      );
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const loadPreview = useEffectEvent((signal: AbortSignal) => {
    void send(previewCommand, signal);
  });

  useEffect(() => {
    if (!automaticPreview) return;
    const controller = new AbortController();
    loadPreview(controller.signal);
    return () => controller.abort();
  }, [automaticPreview]);

  function submit() {
    if (pending) {
      void send(pending);
    } else if (!command || !preview) {
      void send(previewCommand);
    } else if (conflicts.length) {
      const changed = resolutions.filter((item): item is Resolution => item !== null);
      void send({
        ...command,
        resolutions: [
          ...(command.resolutions ?? []).filter(
            (item) => !changed.some((slot) => slot.meetingId === item.meetingId),
          ),
          ...changed,
        ],
      });
    } else {
      void send({ ...command, previewToken: preview.token });
    }
  }

  function updateSlot(meetingId: string, slot: Slot) {
    setSlots((current) => ({ ...current, [meetingId]: slot }));
  }

  return (
    <PaperDrawer
      open
      title={
        extending
          ? "Продлить серию"
          : deleting
            ? "Удалить это и последующие"
            : mode === "end"
              ? "Завершить серию"
              : "Это и последующие"
      }
      onClose={() => {
        if (!busy && !pending) onClose();
      }}
      footer={
        <div className={styles.seriesActions}>
          {preview && !pending && !deleting ? (
            <PaperButton
              disabled={busy}
              onClick={() => {
                if (mode === "edit") onClose();
                else {
                  setPreview(null);
                  setCommand(null);
                  setError(null);
                }
              }}
            >
              Изменить параметры
            </PaperButton>
          ) : null}
          <PaperButton
            variant={deleting && preview ? "danger" : "primary"}
            loading={busy}
            disabled={
              !online ||
              busy ||
              (!pending &&
                (!preview ? !canPreview : conflicts.length > 0 && !resolutions.some(Boolean)))
            }
            onClick={submit}
          >
            {pending
              ? "Повторить сохранение"
              : !preview
                ? automaticPreview && !busy
                  ? "Повторить загрузку"
                  : "Предпросмотр"
                : conflicts.length
                  ? "Проверить конфликты"
                  : extending
                    ? "Подтвердить продление"
                    : deleting
                      ? "Удалить занятия"
                      : mode === "end"
                        ? "Подтвердить завершение"
                        : "Сохранить серию"}
          </PaperButton>
        </div>
      }
    >
      {error ? <p role="alert">{error}</p> : null}
      {automaticPreview && !preview && busy ? (
        <p role="status">Загружаем предпросмотр…</p>
      ) : !preview ? (
        <fieldset className={layout.formFields} disabled={busy}>
          {extending ? (
            <label className={layout.field} htmlFor={`${id}-extend`}>
              Новая дата окончания включительно
              <DateInput id={`${id}-extend`} value={extendThrough} onChange={setExtendThrough} />
              {appointment.seriesEndsOn ? (
                <span>
                  Текущая дата окончания: {appointment.seriesEndsOn.split("-").reverse().join(".")}
                </span>
              ) : null}
              {extendThrough && !canPreview ? <span>Выберите более позднюю дату.</span> : null}
            </label>
          ) : deleting ? (
            <p>
              Предпросмотр покажет выбранное занятие и следующие за ним в серии. После удаления
              повторение прекратится, история сохранится.
            </p>
          ) : mode === "end" ? (
            <label className={layout.field} htmlFor={`${id}-end`}>
              Отменить запланированные занятия начиная с
              <DateInput id={`${id}-end`} value={endFrom} onChange={setEndFrom} />
            </label>
          ) : null}
        </fieldset>
      ) : (
        <div className={styles.seriesPreview}>
          {conflicts.length ? (
            <p className={styles.seriesPreviewNotice} role="status">
              {deleting
                ? "Удаление заблокировано, пока в списке есть занятия с действующим списанием."
                : "Разрешите все конфликты, чтобы сохранить серию."}
            </p>
          ) : null}
          {!preview.meetings.length ? (
            <p>
              {extending
                ? "Дата окончания изменится. Новых занятий в этом периоде нет."
                : "Занятий в этом периоде нет."}
            </p>
          ) : null}
          {previewGroups.map(({ title, rows, collapsible }) => {
            if (!rows.length) return null;
            const Group = collapsible ? "details" : "section";
            return (
              <Group key={title}>
                {collapsible ? (
                  <summary className={styles.seriesPreviewHeading}>
                    {title} · {rows.length}
                  </summary>
                ) : (
                  <h3 className={styles.seriesPreviewHeading}>
                    {title} · {rows.length}
                  </h3>
                )}
                <div className={styles.seriesPreviewRows}>
                  {rows.map((row, index) => {
                    const slot = slots[row.meetingId];
                    const rowId = `${id}-${row.meetingId}-${index}`;
                    const replacementStaff = staffOptions.filter(
                      ({ value }) => value !== row.staffId,
                    );
                    const actions = [
                      ...(row.canReplaceStaff && replacementStaff.length
                        ? [{ value: "staff", label: "Сменить преподавателя" }]
                        : []),
                      ...(row.canMove
                        ? [{ value: "move", label: "Перенести на другой слот" }]
                        : []),
                      ...(row.canSkip
                        ? [{ value: "skip", label: "Пропустить дату по новому плану" }]
                        : []),
                    ];
                    return (
                      <fieldset
                        className={styles.seriesPreviewRow}
                        key={rowId}
                        disabled={busy || !!pending}
                      >
                        <legend>
                          <time dateTime={row.startsAt.toISOString()}>
                            {dateTime.format(row.startsAt)}
                          </time>
                        </legend>
                        <div className={styles.seriesPreviewBadges}>
                          <PaperBadge
                            icon={
                              row.effect === "delete" || row.effect === "cancel"
                                ? "close"
                                : "calendar"
                            }
                            tone={
                              row.conflict
                                ? "error"
                                : row.effect === "keep" || row.effect === "skipped"
                                  ? "muted"
                                  : "neutral"
                            }
                          >
                            {effects[row.effect] ?? row.effect}
                          </PaperBadge>
                          {row.individualMove ? <span>Индивидуальный перенос</span> : null}
                        </div>
                        {row.newStartsAt && (row.effect === "edit" || row.effect === "create") ? (
                          <dl className={styles.seriesPreviewPlacement}>
                            {row.newStartsAt.getTime() !== row.startsAt.getTime() ? (
                              <div>
                                <dt>Новое время</dt>
                                <dd>
                                  <time dateTime={row.newStartsAt.toISOString()}>
                                    {dateTime.format(row.newStartsAt)}
                                  </time>
                                </dd>
                              </div>
                            ) : null}
                            <div>
                              <dt>Преподаватель</dt>
                              <dd>
                                {staffOptions.find(({ value }) => value === row.staffId)?.label ??
                                  "Преподаватель вне списка"}
                              </dd>
                            </div>
                          </dl>
                        ) : null}
                        {row.conflict && slot ? (
                          <>
                            <p className={styles.seriesPreviewConflict}>
                              {row.conflictMessage ??
                                reasons[row.conflict] ??
                                "Это время недоступно"}
                            </p>
                            {deleting ? null : actions.length > 0 ? (
                              <label className={layout.field} htmlFor={`${rowId}-action`}>
                                Как разрешить конфликт
                                <PaperSelect
                                  id={`${rowId}-action`}
                                  value={slot.action}
                                  placeholder="Выберите действие"
                                  options={actions}
                                  onValueChange={(action) =>
                                    updateSlot(row.meetingId, { ...slot, action })
                                  }
                                />
                              </label>
                            ) : (
                              <p>
                                Вернитесь к параметрам серии и измените преподавателя или время.
                              </p>
                            )}
                            {slot.action === "staff" ? (
                              <label className={layout.field} htmlFor={`${rowId}-staff`}>
                                Новый преподаватель
                                <PaperSelect
                                  id={`${rowId}-staff`}
                                  value={slot.staffId || null}
                                  placeholder="Выберите преподавателя"
                                  options={replacementStaff}
                                  onValueChange={(staffId) =>
                                    updateSlot(row.meetingId, { ...slot, staffId })
                                  }
                                />
                              </label>
                            ) : null}
                            {slot.action === "move" ? (
                              <>
                                <label className={layout.field} htmlFor={`${rowId}-date`}>
                                  Новая дата
                                  <DateInput
                                    id={`${rowId}-date`}
                                    value={slot.date}
                                    onChange={(date) =>
                                      updateSlot(row.meetingId, { ...slot, date })
                                    }
                                  />
                                </label>
                                <label className={layout.field} htmlFor={`${rowId}-time`}>
                                  Новое время
                                  <TimeInput
                                    id={`${rowId}-time`}
                                    value={slot.time}
                                    onChange={(time) =>
                                      updateSlot(row.meetingId, { ...slot, time })
                                    }
                                  />
                                </label>
                                {slot.time && !/^\d{2}:00$/.test(slot.time) ? (
                                  <p>Выберите начало на целый час.</p>
                                ) : null}
                              </>
                            ) : null}
                          </>
                        ) : null}
                      </fieldset>
                    );
                  })}
                </div>
              </Group>
            );
          })}
        </div>
      )}
    </PaperDrawer>
  );
}
