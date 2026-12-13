import { Tabs } from "@base-ui/react/tabs";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useStaffSession } from "@/entities/session";
import {
  getVacationHistory,
  getVacationRequestHistory,
  getVacations,
  type VacationHistory,
  type VacationRequest,
} from "@/entities/vacations";
import { useEmployeeTraining } from "@/features/employee-training";
import { isAbortError, subscribeDataChanges, toApiError } from "@/shared/api";
import { Icon } from "@/shared/ui/Icon";
import { PaperButton, PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { vacationDateFormat, vacationPeriod } from "../model/vacationPreview";
import {
  type HistoryTarget,
  VacationCollection,
  VacationRequestCollection,
} from "./VacationCollections";
import { VacationEditor, type VacationEditorState } from "./VacationEditor";
import styles from "./vacations.module.css";

const actions: Record<string, string> = {
  "staff-vacation-created": "Отпуск сотрудника создан",
  "client-vacation-created": "Отпуск клиента создан",
  "vacation-changed": "Отпуск изменён",
  "vacation-deleted": "Отпуск удалён",
  "request-created": "Заявка подана",
  "change-request-created": "Запрошено изменение отпуска",
  "deletion-request-created": "Запрошено удаление отпуска",
  "request-edited": "Заявка изменена",
  "request-withdrawn": "Заявка отозвана",
  "request-rejected": "Заявка отклонена",
  "request-approved-new-vacation": "Новый отпуск одобрен",
  "request-approved-vacation-deletion": "Удаление отпуска одобрено",
  "request-approved-vacation-change": "Изменение отпуска одобрено",
};
export function VacationsPage() {
  const { staff } = useStaffSession();
  return (
    <VacationsWorkspace
      key={`${staff?.staffId}:${staff?.role}:${staff?.permissions
        .filter((grant) => grant.allowed)
        .map((grant) => grant.permission)
        .sort()
        .join(",")}`}
    />
  );
}

function VacationsWorkspace() {
  const { staff, status, request } = useStaffSession();
  const { openVacationGuide } = useEmployeeTraining();
  const [search, setSearch] = useSearchParams();
  const superuser = staff?.role === "superuser";
  const canClient =
    superuser ||
    staff?.permissions.some((grant) => grant.permission === "clientAbsences" && grant.allowed) ===
      true;
  const canOwn =
    superuser ||
    staff?.permissions.some(
      (grant) => grant.permission === "ownAbsenceRequests" && grant.allowed,
    ) === true;
  const online = status === "authenticated";
  const [tab, setTab] = useState<"staff" | "requests" | "clients">(
    canOwn ? "requests" : canClient ? "clients" : "staff",
  );
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<VacationEditorState | null>(null);
  const [history, setHistory] = useState<HistoryTarget | null>(null);
  const reload = () => setRevision((previous) => previous + 1);
  useEffect(() => subscribeDataChanges(() => setRevision((previous) => previous + 1)), []);

  const linkedRequest = search.get("request");
  const linkedVacation = search.get("vacation");
  const historyView = search.get("view") === "history";
  const [historyReturnSearch, setHistoryReturnSearch] = useState<URLSearchParams | null>(null);
  useEffect(() => {
    setHistory(
      linkedRequest && historyView
        ? { kind: "request", id: linkedRequest }
        : linkedVacation
          ? { kind: "vacation", id: linkedVacation }
          : null,
    );
    if (linkedRequest && !historyView && canOwn) setTab("requests");
  }, [linkedRequest, linkedVacation, historyView, canOwn]);
  const openHistory = (target: HistoryTarget) => {
    setHistoryReturnSearch(new URLSearchParams(search));
    setSearch({ [target.kind]: target.id, view: "history" });
  };
  const closeHistory = () => {
    setHistory(null);
    setSearch(historyReturnSearch ?? {});
    setHistoryReturnSearch(null);
  };
  const review = async (kind: VacationEditorState["kind"], entry: VacationRequest) => {
    if (kind !== "approve" || !entry.targetVacationId || !online) {
      setEditor({ kind, request: entry });
      return;
    }
    const controller = new AbortController();
    try {
      const vacations = await request(
        (api, signal) => getVacations(api, signal),
        controller.signal,
      );
      const vacation = vacations.find(
        (item) => item.id === entry.targetVacationId && !item.isDeleted,
      );
      setEditor({ kind, request: entry, ...(vacation ? { vacation } : {}) });
    } catch {
      if (!controller.signal.aborted) setEditor({ kind, request: entry });
    }
  };
  const listActions = (
    <>
      <PaperTooltip title="Помощь">
        <PaperButton
          iconOnly
          aria-label="Помощь"
          icon={<Icon name="help" />}
          data-guide-target="vacations-help"
          onClick={openVacationGuide}
        />
      </PaperTooltip>
      <PaperTooltip title="Обновить">
        <PaperButton
          iconOnly
          aria-label="Обновить"
          icon={<Icon name="refresh" />}
          disabled={!online}
          onClick={reload}
        />
      </PaperTooltip>
    </>
  );
  useEffect(() => {
    if (tab === "staff" && !canOwn) setTab(canClient ? "clients" : "requests");
    if (tab === "requests" && !canOwn) setTab(canClient ? "clients" : "staff");
    if (tab === "clients" && !canClient)
      setTab(canOwn ? (superuser ? "staff" : "requests") : "staff");
  }, [tab, canClient, canOwn, superuser]);
  const createAction =
    tab === "clients" && canClient
      ? { label: "Отпуск клиента", kind: "create-client" as const }
      : tab === "staff" && superuser
        ? { label: "Отпуск сотрудника", kind: "create-staff" as const }
        : tab === "requests" && canOwn && !superuser
          ? { label: "Подать заявку", kind: "submit" as const }
          : null;
  if (!canOwn && !canClient) return <p role="alert">Доступ к отпускам не предоставлен.</p>;
  return (
    <main className={styles.page}>
      <header className={recordStyles.heading}>
        <h1>Отпуска</h1>
        <div className={styles.headerActionSlot}>
          {createAction ? (
            <div data-guide-target="vacations-create">
              <PaperButton
                variant="primary"
                icon={<Icon name="plus" />}
                disabled={!online}
                onClick={() => setEditor({ kind: createAction.kind })}
              >
                {createAction.label}
              </PaperButton>
            </div>
          ) : null}
        </div>
      </header>
      {!online ? (
        <p role="status" className={styles.notice}>
          Нет подключения к серверу. Отпуска и заявки доступны после восстановления связи.
        </p>
      ) : null}
      <Tabs.Root
        value={tab}
        onValueChange={(value) => setTab(value as typeof tab)}
        className={styles.tabs}
      >
        <Tabs.List className={styles.tabList} aria-label="Разделы отпусков">
          {canOwn ? (
            <Tabs.Tab value="requests" className={styles.tab} data-guide-target="vacation-requests">
              {superuser ? "Заявки сотрудников" : "Мои заявки"}
            </Tabs.Tab>
          ) : null}
          {canOwn ? (
            <Tabs.Tab value="staff" className={styles.tab} data-guide-target="vacations-list">
              {superuser ? "Отпуска сотрудников" : "Мои отпуска"}
            </Tabs.Tab>
          ) : null}
          {canClient ? (
            <Tabs.Tab value="clients" className={styles.tab}>
              Отпуска клиентов
            </Tabs.Tab>
          ) : null}
        </Tabs.List>
        {canOwn ? (
          <Tabs.Panel value="requests" className={styles.tabPanel} keepMounted>
            <VacationRequestCollection
              key="vacation-requests"
              revision={revision}
              staffId={staff?.staffId}
              linkedRequestId={
                historyView ? (historyReturnSearch?.get("request") ?? null) : linkedRequest
              }
              onCloseLinked={() => setSearch({})}
              review={review}
              active={online && tab === "requests"}
              online={online}
              superuser={superuser}
              openHistory={openHistory}
              actions={tab === "requests" ? listActions : null}
            />
          </Tabs.Panel>
        ) : null}
        {canOwn ? (
          <Tabs.Panel value="staff" className={styles.tabPanel} keepMounted>
            <VacationCollection
              key="staff-vacations"
              revision={revision}
              audience="staff"
              active={online && tab === "staff"}
              canClient={false}
              canOwn={canOwn}
              onEdit={setEditor}
              online={online}
              superuser={superuser}
              openHistory={openHistory}
              actions={tab === "staff" ? listActions : null}
            />
          </Tabs.Panel>
        ) : null}
        {canClient ? (
          <Tabs.Panel value="clients" className={styles.tabPanel} keepMounted>
            <VacationCollection
              key="client-vacations"
              revision={revision}
              audience="client"
              active={online && tab === "clients"}
              canClient={canClient}
              canOwn={false}
              onEdit={setEditor}
              online={online}
              superuser={superuser}
              openHistory={openHistory}
              actions={tab === "clients" ? listActions : null}
            />
          </Tabs.Panel>
        ) : null}
      </Tabs.Root>
      {editor ? (
        <VacationEditor
          editor={editor}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            reload();
          }}
        />
      ) : null}
      {history ? (
        <VacationHistoryPanel
          key={`${history.kind}:${history.id}`}
          target={history}
          onClose={closeHistory}
        />
      ) : null}
    </main>
  );
}

function VacationHistoryPanel({ target, onClose }: { target: HistoryTarget; onClose: () => void }) {
  const { request, status, staff } = useStaffSession();
  const [items, setItems] = useState<VacationHistory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    void revision;
    const controller = new AbortController();
    setItems(null);
    setError(null);
    if (status !== "authenticated") return () => controller.abort();
    request(
      (api, signal) =>
        target.kind === "vacation"
          ? getVacationHistory(api, signal, target.id)
          : getVacationRequestHistory(api, signal, target.id),
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setItems(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted && !isAbortError(failure))
          setError(toApiError(failure).message);
      });
    return () => controller.abort();
  }, [request, status, target.id, target.kind, revision]);
  return (
    <PaperDrawer
      open
      onClose={onClose}
      title={target.kind === "vacation" ? "История отпуска" : "История заявки"}
    >
      {status !== "authenticated" ? (
        <p>Для чтения истории требуется подключение к серверу.</p>
      ) : error ? (
        <>
          <p role="alert">{error}</p>
          <PaperButton onClick={() => setRevision((previous) => previous + 1)}>
            Повторить
          </PaperButton>
        </>
      ) : items === null ? (
        <p role="status">Загрузка истории…</p>
      ) : !items.length ? (
        <p>История недоступна или пуста.</p>
      ) : (
        <ol className={styles.history}>
          {items.map((item) => (
            <li key={item.sequence}>
              <strong>{actions[item.action] ?? "Изменение"}</strong>
              <p className={styles.muted}>{vacationDateFormat.format(new Date(item.at))}</p>
              <p className={styles.muted}>
                Автор:{" "}
                {item.actorId === staff?.staffId ? "Вы" : item.actorName?.trim() || "Сотрудник"}
              </p>
              {item.beforePeriod ? <p>До: {vacationPeriod(item.beforePeriod)}</p> : null}
              {item.afterPeriod ? <p>После: {vacationPeriod(item.afterPeriod)}</p> : null}
              {item.comment ? <p>{item.comment}</p> : null}
              {item.decisionComment ? <p>Комментарий к решению: {item.decisionComment}</p> : null}
            </li>
          ))}
        </ol>
      )}
    </PaperDrawer>
  );
}
