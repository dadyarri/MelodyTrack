import { useEffect, useRef, useState } from "react";
import { useStaffSession } from "@/entities/session";
import {
  approveWorkingScheduleRequest,
  createWorkingScheduleRequest,
  editWorkingScheduleRequest,
  getWorkingSchedulesOverview,
  rejectWorkingScheduleRequest,
  setWorkingScheduleDirectly,
  type WorkingSchedule,
  type WorkingScheduleEmployee,
  type WorkingScheduleRequest,
  type WorkingSchedulesOverview,
  withdrawWorkingScheduleRequest,
} from "@/entities/working-schedules";
import { useEmployeeTraining } from "@/features/employee-training";
import { isAbortError, subscribeDataChanges, toApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { Icon } from "@/shared/ui/Icon";
import { LoadingState } from "@/shared/ui/loading";
import { useErrorNotification } from "@/shared/ui/notifications";
import { PaperButton, PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import {
  emptySchedule,
  type TimeWindow,
  validateSchedule,
  weekdayNames,
  workingIntervals,
} from "../model/workingSchedule";
import { WorkingScheduleEditor } from "./WorkingScheduleEditor";
import styles from "./workingSchedules.module.css";

type EditorState =
  | { kind: "request"; schedule: WorkingSchedule; request?: WorkingScheduleRequest }
  | { kind: "direct"; employee: WorkingScheduleEmployee; schedule: WorkingSchedule }
  | { kind: "reject"; request: WorkingScheduleRequest };

const initialSetupPromptedFor = new Set<string>();

const requestState: Record<WorkingScheduleRequest["state"], string> = {
  pending: "Ожидает решения",
  approved: "Одобрена",
  rejected: "Отклонена",
  withdrawn: "Отозвана",
};

export function WorkingSchedulePanel({ staffId }: { staffId?: string }) {
  const { staff } = useStaffSession();
  return (
    <WorkingSchedulesWorkspace
      key={`${staff?.staffId}:${staff?.role}:${staffId ?? "own"}`}
      {...(staffId ? { staffId } : {})}
    />
  );
}

function WorkingSchedulesWorkspace({ staffId }: { staffId?: string }) {
  const { staff, status, request, mutate } = useStaffSession();
  const training = useEmployeeTraining();
  const [reloadKey, setReloadKey] = useState(0);
  const [overview, setOverview] = useState<WorkingSchedulesOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [firstSetupPrompted, setFirstSetupPrompted] = useState(false);
  const inFlight = useRef(false);
  const online = status === "authenticated";
  const refresh = () => setReloadKey((value) => value + 1);
  useErrorNotification(overview ? error : null, {
    title: "Не удалось обновить графики",
    retry: refresh,
  });

  useEffect(() => subscribeDataChanges(() => setReloadKey((value) => value + 1)), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: data-change events invalidate the overview through reloadKey.
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    request((api, signal) => getWorkingSchedulesOverview(api, signal), controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setOverview(result);
      })
      .catch((failure) => {
        if (!controller.signal.aborted && !isAbortError(failure))
          setError(toApiError(failure).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [request, reloadKey]);

  useEffect(() => {
    if (
      overview?.ownNeedsInitialSetup &&
      !staffId &&
      (overview.canPrepare || overview.canManage) &&
      !firstSetupPrompted &&
      !initialSetupPromptedFor.has(overview.ownStaffId) &&
      !editor
    ) {
      initialSetupPromptedFor.add(overview.ownStaffId);
      const own = overview.employees.find((employee) => employee.staffId === overview.ownStaffId);
      setEditor(
        overview.canManage && own
          ? { kind: "direct", employee: own, schedule: own.schedule ?? emptySchedule() }
          : { kind: "request", schedule: emptySchedule() },
      );
      setFirstSetupPrompted(true);
    }
  }, [overview, firstSetupPrompted, editor, staffId]);

  const ownSchedule = overview?.employees.find(
    (employee) => employee.staffId === overview.ownStaffId,
  );
  const ownPending = overview?.requests.find(
    (item) => item.authorId === overview.ownStaffId && item.state === "pending",
  );
  const openRequest = (item?: WorkingScheduleRequest) => {
    if (!overview?.canPrepare) return;
    setActionError(null);
    setComment(item?.comment ?? "");
    setEditor({
      kind: "request",
      schedule: item?.schedule ?? ownSchedule?.schedule ?? emptySchedule(),
      ...(item ? { request: item } : {}),
    });
  };

  async function saveSchedule(schedule: WorkingSchedule, text: string) {
    if (!overview || !staff || !editor || inFlight.current || !online || busy) return;
    const validation = validateSchedule(schedule);
    if (validation) {
      setActionError(validation);
      return;
    }
    if (editor.kind === "request" && !text.trim()) {
      setActionError("Добавьте обязательный комментарий.");
      return;
    }
    if (editor.kind === "direct" && !overview.availabilityCheckAvailable) {
      setActionError("Прямое применение графика недоступно, пока не подключена проверка занятий.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    setActionError(null);
    const controller = new AbortController();
    try {
      const command = {
        commandId: uuidv7(),
        schedule,
      };
      if (editor.kind === "request") {
        if (editor.request) {
          const pendingRequest = editor.request;
          await mutate(
            (api, signal) =>
              editWorkingScheduleRequest(api, signal, pendingRequest.id, {
                ...command,
                expectedRevision: pendingRequest.revision,
                comment: text.trim(),
              }),
            controller.signal,
          );
        } else {
          await mutate(
            (api, signal) =>
              createWorkingScheduleRequest(api, signal, {
                ...command,
                id: uuidv7(),
                comment: text.trim(),
              }),
            controller.signal,
          );
        }
        setNotice(editor.request ? "Заявка обновлена." : "Заявка на график отправлена.");
      } else if (editor.kind === "direct") {
        await mutate(
          (api, signal) =>
            setWorkingScheduleDirectly(api, signal, editor.employee.staffId, {
              ...command,
              expectedRevision: editor.employee.revision,
            }),
          controller.signal,
        );
        setNotice("График сотрудника изменён.");
      }
      setEditor(null);
      setComment("");
      refresh();
    } catch (failure) {
      if (!isAbortError(failure)) setActionError(toApiError(failure).message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function withdraw(item: WorkingScheduleRequest) {
    if (inFlight.current || !online) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    setActionError(null);
    const controller = new AbortController();
    try {
      await mutate(
        (api, signal) =>
          withdrawWorkingScheduleRequest(api, signal, item.id, {
            commandId: uuidv7(),
            expectedRevision: item.revision,
          }),
        controller.signal,
      );
      setNotice("Заявка отозвана.");
      refresh();
    } catch (failure) {
      if (!isAbortError(failure)) setActionError(toApiError(failure).message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function approve(item: WorkingScheduleRequest) {
    if (!overview?.availabilityCheckAvailable || !online || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    setActionError(null);
    const controller = new AbortController();
    try {
      await mutate(
        (api, signal) =>
          approveWorkingScheduleRequest(api, signal, item.id, {
            commandId: uuidv7(),
            expectedRevision: item.revision,
          }),
        controller.signal,
      );
      setNotice("Заявка одобрена.");
      refresh();
    } catch (failure) {
      if (!isAbortError(failure)) setActionError(toApiError(failure).message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function reject(item: WorkingScheduleRequest, reason: string) {
    if (!reason.trim() || !online || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    setActionError(null);
    const controller = new AbortController();
    try {
      await mutate(
        (api, signal) =>
          rejectWorkingScheduleRequest(api, signal, item.id, {
            commandId: uuidv7(),
            expectedRevision: item.revision,
            decisionComment: reason.trim(),
          }),
        controller.signal,
      );
      setEditor(null);
      setNotice("Заявка отклонена.");
      refresh();
    } catch (failure) {
      if (!isAbortError(failure)) setActionError(toApiError(failure).message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (loading && !overview) return <LoadingState />;
  if (error && !overview)
    return (
      <div>
        <p className={styles.error} role="alert">
          {error}
        </p>
        <PaperButton onClick={refresh} disabled={!online}>
          Повторить
        </PaperButton>
      </div>
    );
  if (!overview) return null;
  const ownEmployee = overview.employees.find(
    (employee) => employee.staffId === (staffId ?? overview.ownStaffId),
  );
  const isOwn = !staffId || staffId === overview.ownStaffId;
  const scheduleRequests = overview.requests.filter(
    (item) => item.authorId === (staffId ?? overview.ownStaffId),
  );

  return (
    <section className={styles.page} aria-label="Рабочий график">
      <header className={recordStyles.heading}>
        <h2>{isOwn ? "Мой график" : "Рабочий график"}</h2>
        <div className={styles.headerActions}>
          <PaperTooltip title="Помощь">
            <PaperButton
              iconOnly
              aria-label="Помощь"
              icon={<Icon name="help" />}
              data-guide-target="working-schedules-help"
              onClick={training.openWorkingScheduleGuide}
            />
          </PaperTooltip>
          <PaperTooltip title="Обновить">
            <PaperButton
              iconOnly
              aria-label="Обновить"
              icon={<Icon name="refresh" />}
              disabled={!online || busy}
              onClick={refresh}
            />
          </PaperTooltip>
        </div>
      </header>

      {!online && (
        <p className={styles.notice} role="status">
          Графики доступны только при подключении к серверу.
        </p>
      )}
      {!overview.availabilityCheckAvailable && (
        <p className={styles.notice} role="status">
          Проверка конфликтов занятий пока недоступна. Заявки можно подать, но одобрение и прямое
          применение графика выключены.
        </p>
      )}
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {!editor && actionError && (
        <p className={styles.error} role="alert">
          {actionError}
        </p>
      )}

      <section
        className={`${styles.section} ${styles.workingHours}`}
        data-guide-target="working-schedules-own"
      >
        <div className={styles.sectionHeading}>
          <h3>Рабочие часы</h3>
          {isOwn && overview.canPrepare && !ownPending && !overview.canManage && (
            <PaperButton variant="primary" onClick={() => openRequest()} disabled={!online || busy}>
              {ownEmployee?.needsInitialSetup ? "Настроить график" : "Предложить изменение"}
            </PaperButton>
          )}
          {overview.canManage && ownEmployee && (
            <PaperButton
              variant="primary"
              disabled={!online || busy}
              onClick={() => {
                setActionError(null);
                setEditor({
                  kind: "direct",
                  employee: ownEmployee,
                  schedule: ownEmployee.schedule ?? emptySchedule(),
                });
              }}
            >
              {ownEmployee.needsInitialSetup ? "Настроить график" : "Изменить график"}
            </PaperButton>
          )}
        </div>
        {ownEmployee?.schedule ? (
          <ScheduleSummary schedule={ownEmployee.schedule} />
        ) : (
          <p className={styles.empty}>График ещё не задан.</p>
        )}
        {isOwn && ownPending && (
          <p className={styles.notice}>
            Ваша заявка ожидает решения. Её можно изменить или отозвать ниже.
          </p>
        )}
      </section>

      <section className={styles.section} data-guide-target="working-schedules-requests">
        <h3>{isOwn ? "Мои заявки" : "Заявки сотрудника"}</h3>
        {scheduleRequests.length === 0 ? (
          <p className={styles.empty}>Заявок пока нет.</p>
        ) : (
          <ul className={styles.list}>
            {scheduleRequests.map((item) => (
              <li className={styles.card} key={item.id}>
                <div className={styles.cardHeading}>
                  <h3>{overview.canManage ? item.authorName : "Моя заявка"}</h3>
                  <span>{requestState[item.state]}</span>
                </div>
                <p>{item.comment}</p>
                <ScheduleSummary schedule={item.schedule} />
                {item.decisionComment && <p>Причина решения: {item.decisionComment}</p>}
                <div className={styles.actions}>
                  {item.state === "pending" && item.authorId === overview.ownStaffId && (
                    <>
                      <PaperButton disabled={!online || busy} onClick={() => openRequest(item)}>
                        Изменить заявку
                      </PaperButton>
                      <PaperButton
                        variant="danger"
                        disabled={!online || busy}
                        onClick={() => void withdraw(item)}
                      >
                        Отозвать
                      </PaperButton>
                    </>
                  )}
                  {item.state === "pending" && overview.canManage && (
                    <>
                      <PaperButton
                        variant="primary"
                        disabled={!online || busy || !overview.availabilityCheckAvailable}
                        onClick={() => void approve(item)}
                      >
                        Одобрить
                      </PaperButton>
                      <PaperButton
                        disabled={!online || busy}
                        onClick={() => {
                          setActionError(null);
                          setEditor({ kind: "reject", request: item });
                        }}
                      >
                        Отклонить
                      </PaperButton>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <WorkingScheduleDrawer
        editor={editor}
        comment={comment}
        busy={busy}
        error={actionError}
        availabilityCheckAvailable={overview.availabilityCheckAvailable}
        onClose={() => {
          setActionError(null);
          setEditor(null);
        }}
        onCommentChange={setComment}
        onSave={(schedule, text) => void saveSchedule(schedule, text)}
        onReject={(requestItem, reason) => void reject(requestItem, reason)}
      />
    </section>
  );
}

function ScheduleSummary({ schedule }: { schedule: WorkingSchedule }) {
  const datedSchedules = new Map(
    schedule.exceptions.map((exception) => [exception.date, exception]),
  );
  for (const { date } of schedule.breaks) {
    if (!date || datedSchedules.has(date)) continue;
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    const day = schedule.days.find((item) => item.weekday === weekday);
    if (day) datedSchedules.set(date, { date, dayOff: day.dayOff, windows: day.windows });
  }
  return (
    <dl className={styles.scheduleSummary}>
      {schedule.days
        .slice()
        .sort((first, second) => first.weekday - second.weekday)
        .map((day) => (
          <div
            className={styles.summaryDay}
            data-day-off={day.dayOff || undefined}
            key={day.weekday}
          >
            <dt>{weekdayNames[day.weekday]}</dt>
            <dd>
              <ScheduleIntervals
                {...day}
                breaks={schedule.breaks.filter((pause) => pause.weekday === day.weekday)}
              />
            </dd>
          </div>
        ))}
      {Array.from(datedSchedules.values())
        .sort((first, second) => first.date.localeCompare(second.date))
        .map((day) => {
          const weekday = (new Date(`${day.date}T00:00:00Z`).getUTCDay() + 6) % 7;
          return (
            <div className={styles.summaryExtras} key={day.date}>
              <dt>{day.date}</dt>
              <dd>
                <ScheduleIntervals
                  {...day}
                  breaks={schedule.breaks.filter(
                    (pause) => pause.weekday === weekday || pause.date === day.date,
                  )}
                />
              </dd>
            </div>
          );
        })}
    </dl>
  );
}

function ScheduleIntervals({
  dayOff,
  windows,
  breaks,
}: {
  dayOff: boolean;
  windows: readonly TimeWindow[];
  breaks: readonly TimeWindow[];
}) {
  if (dayOff) return "Выходной";
  if (windows.length === 0) return "Время не задано";
  const intervals = workingIntervals(windows, breaks);
  if (intervals.length === 0) return "Нет рабочих интервалов";

  return intervals.map(({ startsAt, endsAt }) => (
    <span className={styles.summaryInterval} key={`${startsAt}-${endsAt}`}>
      {startsAt} – {endsAt}
    </span>
  ));
}

function WorkingScheduleDrawer({
  editor,
  comment,
  busy,
  error,
  availabilityCheckAvailable,
  onClose,
  onCommentChange,
  onSave,
  onReject,
}: {
  editor: EditorState | null;
  comment: string;
  busy: boolean;
  error: string | null;
  availabilityCheckAvailable: boolean;
  onClose: () => void;
  onCommentChange: (comment: string) => void;
  onSave: (schedule: WorkingSchedule, comment: string) => void;
  onReject: (request: WorkingScheduleRequest, reason: string) => void;
}) {
  const [schedule, setSchedule] = useState<WorkingSchedule>(emptySchedule);
  const [reason, setReason] = useState("");
  const [validation, setValidation] = useState<string | null>(null);
  useEffect(() => {
    if (editor && (editor.kind === "request" || editor.kind === "direct"))
      setSchedule(editor.schedule);
    if (editor?.kind === "reject") setReason("");
    setValidation(null);
  }, [editor]);
  const title = !editor
    ? "График"
    : editor.kind === "reject"
      ? "Отклонить заявку"
      : editor.kind === "direct"
        ? `График: ${editor.employee.name}`
        : editor.request
          ? "Изменить заявку на график"
          : "Настроить график";
  return (
    <PaperDrawer
      open={editor !== null}
      onClose={onClose}
      title={title}
      footer={
        editor?.kind === "reject" ? (
          <div className={recordStyles.footer}>
            <PaperButton onClick={onClose}>Отмена</PaperButton>
            <PaperButton
              variant="danger"
              disabled={!reason.trim() || busy}
              loading={busy}
              onClick={() => editor.request && onReject(editor.request, reason)}
            >
              Отклонить заявку
            </PaperButton>
          </div>
        ) : editor ? (
          <div className={recordStyles.footer}>
            <PaperButton onClick={onClose} disabled={busy}>
              Отмена
            </PaperButton>
            <PaperButton
              variant="primary"
              disabled={busy || (editor.kind === "direct" && !availabilityCheckAvailable)}
              loading={busy}
              onClick={() => {
                const issue = validateSchedule(schedule);
                if (issue) {
                  setValidation(issue);
                  return;
                }
                onSave(schedule, comment);
              }}
            >
              {editor.kind === "direct"
                ? "Сохранить график"
                : editor.request
                  ? "Сохранить заявку"
                  : "Отправить заявку"}
            </PaperButton>
          </div>
        ) : undefined
      }
    >
      {editor && error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {editor?.kind === "reject" ? (
        <label className={styles.field}>
          <span>Причина отказа *</span>
          <textarea
            className={styles.comment}
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
            maxLength={2000}
          />
          {validation && <span className={styles.error}>{validation}</span>}
        </label>
      ) : editor ? (
        <>
          {editor.kind === "direct" && !availabilityCheckAvailable && (
            <p className={styles.notice}>
              Прямое применение пока недоступно: проверка конфликтов занятий ещё не подключена.
            </p>
          )}
          {validation && (
            <p className={styles.error} role="alert">
              {validation}
            </p>
          )}
          <WorkingScheduleEditor
            schedule={schedule}
            comment={comment}
            onScheduleChange={setSchedule}
            onCommentChange={onCommentChange}
            commentRequired={editor.kind === "request"}
          />
        </>
      ) : null}
    </PaperDrawer>
  );
}
