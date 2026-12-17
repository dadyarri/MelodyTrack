import { Popover } from "@base-ui/react/popover";
import { useId, useState } from "react";
import type { CalendarAppointment, CalendarOptions, CalendarPlacement } from "@/entities/calendar";
import { ApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { DateInput, TimeInput } from "@/shared/ui/date-time";
import { PaperButton, PaperDrawer, PaperSelect } from "@/shared/ui/paper";
import layout from "@/shared/ui/record-layout/record-layout.module.css";
import { AppointmentSeriesDrawer, type SeriesEdit } from "./AppointmentSeriesDrawer";
import styles from "./calendar.module.css";

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Moscow",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function AppointmentPlacementDrawer({
  appointment,
  initialStartsAt,
  dropAnchor,
  options,
  online,
  singleEditable = true,
  onSeriesApplied,
  onClose,
  onSave,
}: {
  appointment: CalendarAppointment;
  initialStartsAt: string;
  dropAnchor?: { getBoundingClientRect: () => DOMRect };
  options: CalendarOptions | null;
  online: boolean;
  singleEditable?: boolean;
  onSeriesApplied?: (() => void) | undefined;
  onClose: () => void;
  onSave: (commandId: string, placement: CalendarPlacement) => Promise<void>;
}) {
  const id = useId();
  const [date, setDate] = useState<string | null>(() =>
    dayFormat.format(new Date(initialStartsAt)),
  );
  const [time, setTime] = useState<string | null>(() =>
    timeFormat.format(new Date(initialStartsAt)),
  );
  const [staffId, setStaffId] = useState(appointment.staffId);
  const [roomId, setRoomId] = useState(appointment.roomId ?? "");
  const [pending, setPending] = useState<{ id: string; placement: CalendarPlacement } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState(singleEditable ? "single" : "following");
  const [seriesEdit, setSeriesEdit] = useState<SeriesEdit | null>(null);
  const following = scope === "following";
  const originalStart = new Date(appointment.startsAt);
  const timeChanged = time !== timeFormat.format(originalStart);
  const seriesDateChanged = Boolean(dropAnchor && date !== dayFormat.format(originalStart));
  const timestamp =
    date && time && /^\d{2}:00$/.test(time) ? Date.parse(`${date}T${time}:00+03:00`) : NaN;
  const moved = timestamp !== Date.parse(appointment.startsAt);
  const dirty = moved || staffId !== appointment.staffId || roomId !== (appointment.roomId ?? "");
  const canMove = appointment.participants[0]?.status === "scheduled";
  const canSave =
    online &&
    !busy &&
    (following
      ? !!onSeriesApplied &&
        (!dropAnchor || Number.isFinite(timestamp)) &&
        !!staffId &&
        /^\d{2}:00$/.test(time ?? "") &&
        (seriesDateChanged || timeChanged || staffId !== appointment.staffId)
      : pending !== null ||
        (Number.isFinite(timestamp) && dirty && !!staffId && (!moved || canMove)));
  const staff = options?.staff ?? [];
  const rooms = options?.rooms ?? [];

  async function save() {
    if (!canSave) return;
    if (following) {
      setSeriesEdit({
        ...(timeChanged || seriesDateChanged ? { startHour: Number(time?.slice(0, 2)) } : {}),
        ...(seriesDateChanged && date ? { targetDate: date } : {}),
        ...(staffId !== appointment.staffId ? { staffId } : {}),
      });
      return;
    }
    const command = pending ?? {
      id: uuidv7(),
      placement: { startsAt: new Date(timestamp).toISOString(), staffId, roomId: roomId || null },
    };
    setBusy(true);
    setError(null);
    try {
      await onSave(command.id, command.placement);
      setPending(null);
      onClose();
    } catch (cause) {
      const known =
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 429;
      setPending(known ? null : command);
      setError(
        known ? cause.message : "Сохранение не подтверждено. Повторите отправку этой команды.",
      );
    } finally {
      setBusy(false);
    }
  }

  function close() {
    if (!busy && !pending) onClose();
  }

  const saveButton = (
    <PaperButton variant="primary" loading={busy} disabled={!canSave} onClick={() => void save()}>
      {pending
        ? "Повторить сохранение"
        : following
          ? "Предпросмотр изменений"
          : dropAnchor
            ? "Перенести"
            : "Сохранить"}
    </PaperButton>
  );
  const fields = (
    <>
      <fieldset className={layout.formFields} disabled={busy || pending !== null}>
        {onSeriesApplied && singleEditable ? (
          <label className={layout.field} htmlFor={`${id}-scope`}>
            Сохранить для
            <PaperSelect
              id={`${id}-scope`}
              value={scope}
              onValueChange={setScope}
              options={[
                { value: "single", label: "Только это занятие" },
                { value: "following", label: "Это и последующие" },
              ]}
            />
          </label>
        ) : null}
        {!following || dropAnchor ? (
          <label className={layout.field} htmlFor={`${id}-date`}>
            Дата
            <DateInput id={`${id}-date`} value={date} onChange={setDate} disabled={!canMove} />
          </label>
        ) : null}
        <label className={layout.field} htmlFor={`${id}-time`}>
          {following ? "Начало для этого дня недели" : "Начало · МСК"}
          <TimeInput id={`${id}-time`} value={time} onChange={setTime} disabled={!canMove} />
        </label>
        {!canMove ? <p>Для переноса верните результат в «Запланировано».</p> : null}
        {time && !/^\d{2}:00$/.test(time) ? <p>Выберите начало на целый час.</p> : null}
        <label className={layout.field} htmlFor={`${id}-staff`}>
          Преподаватель
          <PaperSelect
            id={`${id}-staff`}
            value={staffId}
            onValueChange={setStaffId}
            disabled={busy || pending !== null}
            options={[
              ...staff.map(({ id, name }) => ({ value: id, label: name })),
              ...(!staff.some((item) => item.id === appointment.staffId)
                ? [{ value: appointment.staffId, label: appointment.staffName }]
                : []),
            ]}
          />
        </label>
        {!following ? (
          <label className={layout.field} htmlFor={`${id}-room`}>
            Помещение
            <PaperSelect
              id={`${id}-room`}
              value={roomId}
              onValueChange={setRoomId}
              disabled={busy || pending !== null}
              options={[
                { value: "", label: "Без помещения" },
                ...rooms.map(({ id, name }) => ({ value: id, label: name })),
                ...(appointment.roomId && !rooms.some((item) => item.id === appointment.roomId)
                  ? [{ value: appointment.roomId, label: appointment.roomName ?? "Помещение" }]
                  : []),
              ]}
            />
          </label>
        ) : null}
      </fieldset>
      {!online ? <p role="status">Подключитесь к сети для сохранения.</p> : null}
      {error ? (
        <p className={layout.inlineError} role="alert">
          {error}
        </p>
      ) : null}
    </>
  );

  const seriesPreview =
    seriesEdit && onSeriesApplied ? (
      <AppointmentSeriesDrawer
        appointment={appointment}
        mode="edit"
        edit={seriesEdit}
        options={options}
        online={online}
        onClose={() => setSeriesEdit(null)}
        onApplied={onSeriesApplied}
      />
    ) : null;

  if (dropAnchor) {
    if (seriesPreview) return seriesPreview;
    return (
      <Popover.Root
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={dropAnchor}
            side="bottom"
            align="start"
            sideOffset={8}
            collisionPadding={8}
            collisionAvoidance={{ side: "flip", align: "shift" }}
            positionMethod="fixed"
            className={styles.resultPositioner}
          >
            <Popover.Popup className={styles.resultPopup} data-popup-scroll-boundary="">
              <div className={styles.placementForm}>
                <Popover.Title className={styles.resultTitle}>Перенос занятия</Popover.Title>
                {fields}
                <div className={styles.placementActions}>
                  <Popover.Close
                    disabled={busy || pending !== null}
                    render={<PaperButton>Отмена</PaperButton>}
                  />
                  {saveButton}
                </div>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    );
  }

  return (
    <PaperDrawer
      open
      title={singleEditable ? "Редактирование занятия" : "Это и последующие"}
      onClose={close}
      footer={saveButton}
    >
      {fields}
      {seriesPreview}
    </PaperDrawer>
  );
}
