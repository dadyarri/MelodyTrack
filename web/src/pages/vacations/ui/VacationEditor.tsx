import { useEffect, useId, useRef, useState } from "react";
import { useStaffSession } from "@/entities/session";
import {
  approveVacationDeletionRequest,
  changeVacation,
  createVacation,
  deleteVacation,
  editVacationRequest,
  getVacations,
  rejectVacationRequest,
  submitVacationRequest,
  type Vacation,
  type VacationRequest,
  withdrawVacationRequest,
} from "@/entities/vacations";
import { type applicationApi, isAbortError, toApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { type DateRange, DateRangeInput, TimeInput } from "@/shared/ui/date-time";
import { PaperButton, PaperDrawer } from "@/shared/ui/paper";
import {
  overlappingVacations,
  vacationInstant,
  vacationPeriod,
  vacationWallTime,
} from "../model/vacationPreview";
import { type VacationSubjectOption, VacationSubjectPicker } from "./VacationSubjectPicker";
import styles from "./vacations.module.css";

export type VacationEditorState = {
  kind:
    | "submit"
    | "edit-request"
    | "approve"
    | "reject"
    | "withdraw"
    | "create-client"
    | "create-staff"
    | "change-vacation"
    | "delete-vacation"
    | "request-change"
    | "request-delete";
  vacation?: Vacation;
  request?: VacationRequest;
};
const titles: Record<VacationEditorState["kind"], string> = {
  submit: "Заявка на отпуск",
  "edit-request": "Изменить заявку",
  approve: "Одобрить заявку",
  reject: "Отклонить заявку",
  withdraw: "Отозвать заявку",
  "create-client": "Отпуск клиента",
  "create-staff": "Отпуск сотрудника",
  "change-vacation": "Изменить отпуск",
  "delete-vacation": "Удалить отпуск",
  "request-change": "Заявка на изменение отпуска",
  "request-delete": "Заявка на удаление отпуска",
};
export function VacationEditor({
  editor,
  onClose,
  onSaved,
}: {
  editor: VacationEditorState;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { staff, status, request: read, mutate } = useStaffSession();
  const formId = useId();
  const { kind, vacation, request: entry } = editor;
  const initial = entry ?? vacation;
  const [dates, setDates] = useState<DateRange>(() => ({
    from: initial ? vacationWallTime(initial.startsAt).slice(0, 10) : null,
    to: initial ? vacationWallTime(initial.endsAt).slice(0, 10) : null,
  }));
  const [startTime, setStartTime] = useState<string | null>(
    initial ? vacationWallTime(initial.startsAt).slice(11) : null,
  );
  const [endTime, setEndTime] = useState<string | null>(
    initial ? vacationWallTime(initial.endsAt).slice(11) : null,
  );
  const starts = dates.from && startTime ? `${dates.from}T${startTime}` : null;
  const ends = dates.to && endTime ? `${dates.to}T${endTime}` : null;
  const [comment, setComment] = useState(kind === "edit-request" ? (entry?.comment ?? "") : "");
  const [subject, setSubject] = useState<VacationSubjectOption | null>(null);
  const [preview, setPreview] = useState<Vacation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [stale, setStale] = useState(false);
  const inFlight = useRef(false);
  const controller = useRef(new AbortController());
  const pending = useRef<
    ((api: ReturnType<typeof applicationApi>, signal: AbortSignal) => Promise<void>) | null
  >(null);
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);
  const deletion =
    kind === "delete-vacation" || kind === "request-delete" || Boolean(entry?.isDeletion);
  const changesPeriod = !deletion && kind !== "withdraw" && kind !== "reject";
  const requiresComment = [
    "submit",
    "edit-request",
    "request-change",
    "request-delete",
    "create-client",
    "create-staff",
  ].includes(kind);
  const createsDirectly = kind === "create-client" || kind === "create-staff";
  const subjectId = vacation?.subjectId ?? entry?.authorId ?? subject?.id ?? staff?.staffId ?? "";
  const subjectType = vacation?.subjectType ?? (kind === "create-client" ? "client" : "staff");
  const startsAt =
    initial && starts === vacationWallTime(initial.startsAt)
      ? initial.startsAt
      : vacationInstant(starts);
  const endsAt =
    initial && ends === vacationWallTime(initial.endsAt) ? initial.endsAt : vacationInstant(ends);
  const overlaps =
    preview && startsAt && endsAt
      ? overlappingVacations(
          preview,
          startsAt,
          endsAt,
          subjectId,
          vacation?.id ?? entry?.targetVacationId ?? undefined,
        )
      : [];
  const needsScheduleCheck =
    changesPeriod && (createsDirectly || kind === "change-vacation" || kind === "approve");
  const disabled = busy || uncertain || stale || status !== "authenticated";
  const previewAction = uncertain
    ? "Повторить"
    : kind === "approve"
      ? "Одобрить"
      : kind === "reject"
        ? "Отклонить"
        : kind === "withdraw"
          ? "Отозвать"
          : kind === "delete-vacation"
            ? "Удалить"
            : kind === "edit-request"
              ? "Сохранить заявку"
              : createsDirectly || kind === "change-vacation"
                ? "Сохранить отпуск"
                : "Отправить заявку";
  const canSavePreview =
    !busy &&
    !stale &&
    status === "authenticated" &&
    overlaps.length === 0 &&
    !needsScheduleCheck &&
    !(kind === "approve" && entry?.targetVacationId && !vacation);
  const invalidate = () => {
    setPreview(null);
    setError(null);
  };

  async function showPreview() {
    if (inFlight.current) return;
    if (createsDirectly && !subject) {
      setError("Выберите человека, для которого оформляется отпуск.");
      return;
    }
    if (requiresComment && !comment.trim()) {
      setError("Добавьте обязательный комментарий.");
      return;
    }
    if (changesPeriod && (!startsAt || !endsAt || startsAt >= endsAt)) {
      setError("Укажите точные начало и окончание. Окончание должно быть позже начала.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const vacations = changesPeriod
        ? await read(
            (api, signal) =>
              getVacations(api, signal, subjectType === "client" ? subjectId : undefined),
            controller.current.signal,
          )
        : [];
      if (!controller.current.signal.aborted) setPreview(vacations);
    } catch (failure) {
      if (!isAbortError(failure) && !controller.current.signal.aborted)
        setError(toApiError(failure).message);
    } finally {
      inFlight.current = false;
      if (!controller.current.signal.aborted) setBusy(false);
    }
  }

  async function save() {
    if (
      inFlight.current ||
      status !== "authenticated" ||
      stale ||
      preview === null ||
      overlaps.length ||
      needsScheduleCheck
    )
      return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    if (!pending.current) {
      const commandId = uuidv7();
      const dates = { startsAt, endsAt };
      const revision = { commandId, expectedRevision: entry?.revision ?? vacation?.revision ?? 0 };
      const text = comment.trim();
      if (kind === "submit" || kind === "request-change" || kind === "request-delete") {
        const command = {
          commandId,
          id: uuidv7(),
          targetVacationId: vacation?.id ?? null,
          isDeletion: kind === "request-delete",
          ...dates,
          comment: text,
        };
        pending.current = (api, signal) => submitVacationRequest(api, signal, command);
      } else if (kind === "edit-request" && entry) {
        pending.current = (api, signal) =>
          editVacationRequest(api, signal, entry.id, { ...revision, ...dates, comment: text });
      } else if (kind === "withdraw" && entry) {
        pending.current = (api, signal) => withdrawVacationRequest(api, signal, entry.id, revision);
      } else if (kind === "reject" && entry) {
        pending.current = (api, signal) =>
          rejectVacationRequest(api, signal, entry.id, { ...revision, comment: text });
      } else if (kind === "approve" && entry?.isDeletion) {
        pending.current = (api, signal) =>
          approveVacationDeletionRequest(api, signal, entry.id, { ...revision, comment: text });
      } else if (kind === "delete-vacation" && vacation) {
        pending.current = (api, signal) => deleteVacation(api, signal, vacation.id, revision);
      } else if (createsDirectly && subject && startsAt && endsAt) {
        const selectedSubject =
          subjectType === "client"
            ? { type: "client" as const, id: subject.id }
            : { type: "staff" as const, id: subject.id };
        const command = {
          commandId,
          id: uuidv7(),
          subject: selectedSubject,
          startsAt,
          endsAt,
          comment: text,
        };
        pending.current = (api, signal) => createVacation(api, signal, command);
      } else if (kind === "change-vacation" && vacation && startsAt && endsAt) {
        pending.current = (api, signal) =>
          changeVacation(api, signal, vacation.id, { ...revision, startsAt, endsAt });
      }
    }
    try {
      if (!pending.current) throw new Error("Действие недоступно. Обновите список.");
      await mutate(pending.current, controller.current.signal);
      if (!controller.current.signal.aborted) onSaved();
    } catch (failure) {
      if (controller.current.signal.aborted || isAbortError(failure)) return;
      const apiError = toApiError(failure);
      setError(
        apiError.status === 409
          ? "Данные изменились или период пересекается с другим отпуском. Закройте форму и обновите список."
          : apiError.message,
      );
      setStale(apiError.status === 409 || apiError.status === 403 || apiError.status === 404);
      setUncertain(apiError.transient);
      if (!apiError.transient) pending.current = null;
    } finally {
      inFlight.current = false;
      if (!controller.current.signal.aborted) setBusy(false);
    }
  }

  return (
    <PaperDrawer
      open
      title={titles[kind]}
      footer={
        <div className={styles.footer}>
          {preview !== null ? (
            <>
              <PaperButton
                onClick={() => {
                  if (!busy && !uncertain) setPreview(null);
                }}
                disabled={busy || uncertain}
              >
                К форме
              </PaperButton>
              <PaperButton
                variant={deletion || kind === "reject" ? "danger" : "primary"}
                onClick={() => void save()}
                disabled={!canSavePreview}
                loading={busy}
              >
                {previewAction}
              </PaperButton>
            </>
          ) : (
            <>
              <PaperButton onClick={onClose} disabled={busy || uncertain}>
                Отмена
              </PaperButton>
              <PaperButton
                form={formId}
                type="submit"
                variant="primary"
                loading={busy}
                disabled={disabled}
              >
                Предпросмотр
              </PaperButton>
            </>
          )}
        </div>
      }
      onClose={() => {
        if (!busy && !uncertain) onClose();
      }}
    >
      <form
        id={formId}
        noValidate
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          const invalidTime = Array.from(event.currentTarget.querySelectorAll("input")).find(
            (input) => input.validity.customError,
          );
          if (invalidTime) {
            invalidTime.reportValidity();
            return;
          }
          void showPreview();
        }}
      >
        {vacation ? (
          <div className={styles.target}>
            <strong>Исходный отпуск</strong>
            <p>{vacationPeriod(vacation)}</p>
            <p className={styles.muted}>Изменение сохранит этот отпуск и его историю.</p>
          </div>
        ) : null}
        {entry ? (
          <div className={styles.target}>
            <strong>{entry.isDeletion ? "Запрошено удаление" : "Запрошенный период"}</strong>
            <p>{vacationPeriod(entry)}</p>
            <p>{entry.comment}</p>
            {entry.targetVacationId && !vacation ? (
              <p className={styles.muted}>
                Целевой отпуск недоступен. Обновите список перед решением.
              </p>
            ) : null}
          </div>
        ) : null}
        <fieldset className={styles.fields} disabled={disabled}>
          {createsDirectly ? (
            <VacationSubjectPicker
              kind={kind === "create-client" ? "client" : "staff"}
              value={subject}
              onChange={(next) => {
                setSubject(next);
                invalidate();
              }}
              disabled={disabled}
            />
          ) : null}
          {changesPeriod ? (
            <>
              <div className={styles.field}>
                <span>Период отпуска</span>
                <DateRangeInput
                  aria-label="Период отпуска"
                  value={dates}
                  onChange={(next) => {
                    setDates(next);
                    invalidate();
                  }}
                  disabled={disabled}
                />
              </div>
              <div className={styles.dates}>
                <div className={styles.field}>
                  <span>Начало отпуска</span>
                  <TimeInput
                    aria-label="Начало отпуска"
                    value={startTime}
                    onChange={(next) => {
                      setStartTime(next);
                      invalidate();
                    }}
                    disabled={disabled}
                  />
                </div>
                <div className={styles.field}>
                  <span>Окончание отпуска</span>
                  <TimeInput
                    aria-label="Окончание отпуска"
                    value={endTime}
                    onChange={(next) => {
                      setEndTime(next);
                      invalidate();
                    }}
                    disabled={disabled}
                  />
                </div>
              </div>
            </>
          ) : null}
          {kind !== "withdraw" && kind !== "delete-vacation" && kind !== "change-vacation" ? (
            <label className={styles.field}>
              <span>
                {requiresComment
                  ? "Комментарий (обязательно)"
                  : "Комментарий к решению (необязательно)"}
              </span>
              <textarea
                className={styles.comment}
                value={comment}
                required={requiresComment}
                onChange={(event) => {
                  setComment(event.target.value);
                  invalidate();
                }}
              />
            </label>
          ) : null}
        </fieldset>
        {status !== "authenticated" ? (
          <p role="status" className={styles.notice}>
            Для отправки требуется подключение к серверу. Введённые данные остаются в этой форме.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        {preview !== null ? (
          <section className={styles.preview} aria-label="Предпросмотр отпуска">
            <h3>Предпросмотр</h3>
            {changesPeriod && startsAt && endsAt ? (
              <p>{vacationPeriod({ startsAt, endsAt })}</p>
            ) : (
              <p>{titles[kind]}</p>
            )}
            {overlaps.length ? (
              <>
                <p className={styles.error}>
                  Период пересекается с отпуском. Оформите изменение существующего отпуска.
                </p>
                <ul>
                  {overlaps.map((item) => (
                    <li key={item.id}>{vacationPeriod(item)}</li>
                  ))}
                </ul>
              </>
            ) : changesPeriod ? (
              <p>Пересечений с доступными отпусками не найдено.</p>
            ) : null}
            {needsScheduleCheck ? (
              <p className={styles.notice}>
                Нельзя сохранить: проверка пересечений с занятиями ещё не подключена.
              </p>
            ) : null}
            {deletion || kind === "change-vacation" || kind === "request-change" ? (
              <p className={styles.muted}>
                Занятия не восстанавливаются и не продлеваются автоматически.
              </p>
            ) : null}
            {uncertain ? (
              <p role="status">
                Ответ сервера не получен. Повторите исходную команду; поля сохранены и заблокированы
                до получения результата.
              </p>
            ) : null}
          </section>
        ) : null}
      </form>
    </PaperDrawer>
  );
}
