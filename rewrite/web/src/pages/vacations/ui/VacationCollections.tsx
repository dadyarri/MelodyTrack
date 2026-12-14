import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { useStaffSession } from "@/entities/session";
import {
  getVacationPage,
  getVacationRequestPage,
  getVacationRequests,
  type Vacation,
  type VacationPage,
  type VacationPageQuery,
  type VacationRequest,
  type VacationRequestPageQuery,
} from "@/entities/vacations";
import { isAbortError, toApiError } from "@/shared/api";
import {
  DataView as CollectionView,
  type DataViewColumn,
  type DataViewSort,
} from "@/shared/ui/data-view";
import { Icon, type IconName } from "@/shared/ui/Icon";
import { useErrorNotification } from "@/shared/ui/notifications";
import { PaperBadge, PaperButton, PaperDrawer, PaperSelect, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { vacationDateFormat } from "../model/vacationPreview";
import type { VacationEditorState } from "./VacationEditor";
import styles from "./vacations.module.css";

export type HistoryTarget = { kind: "vacation" | "request"; id: string };

const requestStates: Record<VacationRequest["state"], { label: string; icon: IconName }> = {
  pending: { label: "Ожидает", icon: "clock" },
  approved: { label: "Одобрена", icon: "check" },
  rejected: { label: "Отклонена", icon: "close" },
  withdrawn: { label: "Отозвана", icon: "previous" },
};
const vacationStates: Record<VacationPageQuery["state"], { label: string; icon: IconName }> = {
  all: { label: "Все статусы", icon: "calendar" },
  completed: { label: "Завершен", icon: "check" },
  ongoing: { label: "Идет", icon: "clock" },
  upcoming: { label: "Предстоит", icon: "calendar" },
};

function vacationStatus(item: Vacation, now = Date.now()) {
  if (Date.parse(item.endsAt) <= now) return vacationStates.completed;
  if (Date.parse(item.startsAt) <= now) return vacationStates.ongoing;
  return vacationStates.upcoming;
}

function DetailField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.detailField}>
      <span>{label}</span>
      <div>{children}</div>
    </div>
  );
}

function requestKind(item: VacationRequest) {
  return item.isDeletion
    ? "Удаление отпуска"
    : item.targetVacationId
      ? "Изменение отпуска"
      : "Новый отпуск";
}

function RowAction({
  label,
  icon,
  danger,
  onClick,
}: {
  label: string;
  icon: IconName;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <PaperTooltip title={label}>
      <button
        data-paper-icon-button={danger ? "danger" : ""}
        type="button"
        aria-label={label}
        onClick={onClick}
      >
        <Icon name={icon} />
      </button>
    </PaperTooltip>
  );
}

type VacationListQuery = Omit<VacationPageQuery, "subjectType" | "state">;

function useServerCollection<T, Q extends VacationPageQuery | VacationRequestPageQuery>(
  load: (
    api: Parameters<typeof getVacationPage>[0],
    signal: AbortSignal,
    query: Q,
  ) => Promise<VacationPage<T>>,
  revision: number,
  buildQuery: (query: VacationListQuery) => Q,
  enabled: boolean,
) {
  const { request } = useStaffSession();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<DataViewSort[]>([{ key: "startsAt", direction: "desc" }]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const retry = () => setRetryKey((key) => key + 1);
  useErrorNotification(loaded ? error : null, {
    title: "Не удалось обновить список отпусков",
    retry,
  });
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    // Commands and live updates invalidate this server snapshot.
    void revision;
    void retryKey;
    const controller = new AbortController();
    if (!enabled) {
      setLoaded(false);
      setItems([]);
      setTotal(0);
      setLoading(false);
      setError(null);
      return () => controller.abort();
    }
    setLoading(true);
    setError(null);
    void request(
      (api, signal) =>
        load(
          api,
          signal,
          buildQuery({
            q: debouncedSearch,
            sort,
            page,
            pageSize,
          }),
        ),
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setLoaded(true);
        setItems(result.items);
        setTotal(result.totalCount);
        if (result.page !== page) setPage(result.page);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted && !isAbortError(reason))
          setError(toApiError(reason).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    request,
    load,
    revision,
    retryKey,
    debouncedSearch,
    sort,
    page,
    pageSize,
    buildQuery,
    enabled,
  ]);
  return {
    items,
    total,
    page,
    pageSize,
    loading,
    error: loaded ? null : error,
    onRetry: retry,
    search,
    sort,
    onSearchChange: (value: string) => {
      setSearch(value);
      setPage(1);
    },
    onSortChange: (value: DataViewSort[]) => {
      setSort(value);
      setPage(1);
    },
    onPageChange: (next: number, size: number) => {
      setPage(size === pageSize ? next : 1);
      setPageSize(size);
    },
    reset: () => {
      setSearch("");
      setPage(1);
    },
    firstPage: () => setPage(1),
  };
}

type SharedProps = {
  revision: number;
  online: boolean;
  superuser: boolean;
  openHistory: (target: HistoryTarget) => void;
  actions: ReactNode;
};

export function VacationCollection({
  canClient,
  canOwn,
  audience,
  active = true,
  onEdit,
  ...props
}: SharedProps & {
  canClient: boolean;
  canOwn: boolean;
  audience: "staff" | "client";
  active?: boolean;
  onEdit: (editor: VacationEditorState) => void;
}) {
  const [selected, setSelected] = useState<Vacation | null>(null);
  const statusId = useId();
  const clientView = audience === "client";
  const [state, setState] = useState<VacationPageQuery["state"]>("all");
  const buildQuery = useCallback(
    (query: VacationListQuery): VacationPageQuery => ({ ...query, subjectType: audience, state }),
    [audience, state],
  );
  const collection = useServerCollection<Vacation, VacationPageQuery>(
    getVacationPage,
    props.revision,
    buildQuery,
    active && props.online && (clientView ? canClient : canOwn),
  );
  useEffect(() => {
    setSelected((previous) =>
      previous ? (collection.items.find((item) => item.id === previous.id) ?? previous) : null,
    );
  }, [collection.items]);
  const name = (item: Vacation) => item.name ?? (item.subjectType === "client" ? "Клиент" : "—");
  const detailAction = (item: Vacation) => (
    <RowAction label="Подробнее об отпуске" icon="eye" onClick={() => setSelected(item)} />
  );
  const columns: DataViewColumn<Vacation>[] = [
    { key: "name", title: clientView ? "Клиент" : "Сотрудник", sortable: true, render: name },
    {
      key: "state",
      title: "Статус",
      sortable: true,
      render: (item) => (
        <div className={styles.badges}>
          <PaperBadge icon={vacationStatus(item).icon}>{vacationStatus(item).label}</PaperBadge>
          {item.isDeleted ? (
            <PaperBadge icon="trash" tone="muted">
              Удалён
            </PaperBadge>
          ) : null}
        </div>
      ),
    },
    {
      key: "startsAt",
      title: "Период",
      sortable: true,
      render: (item) => (
        <span>
          {vacationDateFormat.format(new Date(item.startsAt))} —{" "}
          {vacationDateFormat.format(new Date(item.endsAt))}
        </span>
      ),
    },
    { key: "actions", title: "Действия", render: detailAction },
  ];
  const editSelected = (kind: VacationEditorState["kind"]) => {
    if (!selected) return;
    const vacation = selected;
    onEdit({ kind, vacation });
  };
  return (
    <>
      <CollectionView
        {...collection}
        ariaLabel="Отпуска"
        columns={columns}
        rowKey={(item) => item.id}
        onRowClick={setSelected}
        searchPlaceholder="Поиск по ФИО"
        loading={collection.loading}
        error={collection.error}
        emptyDescription={!props.online ? "Нет подключения к серверу." : "Отпусков не найдено."}
        actions={props.actions}
        filters={
          <label className={recordStyles.field} htmlFor={statusId}>
            <span>Статус</span>
            <PaperSelect
              id={statusId}
              aria-label="Статус отпусков"
              value={state}
              options={Object.entries(vacationStates).map(([value, item]) => ({
                value,
                label: item.label,
              }))}
              onValueChange={(value) => {
                setState(value as VacationPageQuery["state"]);
                collection.firstPage();
              }}
            />
          </label>
        }
        activeFilterCount={Number(state !== "all") + Number(Boolean(collection.search.trim()))}
        onResetFilters={() => {
          setState("all");
          collection.reset();
        }}
      />
      {selected ? (
        <PaperDrawer
          open
          onClose={() => setSelected(null)}
          title={clientView ? "Отпуск клиента" : "Отпуск сотрудника"}
          footer={
            <div className={styles.footer}>
              <PaperButton
                icon={<Icon name="history" />}
                onClick={() => {
                  const id = selected.id;
                  props.openHistory({ kind: "vacation", id });
                }}
              >
                История
              </PaperButton>
              {!selected.isDeleted ? (
                <>
                  <PaperButton
                    icon={<Icon name="edit" />}
                    onClick={() =>
                      editSelected(
                        props.superuser || selected.subjectType === "client"
                          ? "change-vacation"
                          : "request-change",
                      )
                    }
                  >
                    {props.superuser || selected.subjectType === "client"
                      ? "Изменить"
                      : "Запросить изменение"}
                  </PaperButton>
                  <PaperButton
                    variant="danger"
                    icon={<Icon name="trash" />}
                    onClick={() =>
                      editSelected(
                        props.superuser || selected.subjectType === "client"
                          ? "delete-vacation"
                          : "request-delete",
                      )
                    }
                  >
                    {props.superuser || selected.subjectType === "client"
                      ? "Удалить"
                      : "Запросить удаление"}
                  </PaperButton>
                </>
              ) : null}
            </div>
          }
        >
          <div className={styles.details}>
            <DetailField label="Статус">
              <div className={styles.badges}>
                <PaperBadge icon={vacationStatus(selected).icon}>
                  {vacationStatus(selected).label}
                </PaperBadge>
                {selected.isDeleted ? (
                  <PaperBadge icon="trash" tone="muted">
                    Удалён
                  </PaperBadge>
                ) : null}
              </div>
            </DetailField>
            <DetailField label={clientView ? "Клиент" : "Сотрудник"}>
              <strong>{name(selected)}</strong>
            </DetailField>
            <DetailField label="Начало">
              {vacationDateFormat.format(new Date(selected.startsAt))}
            </DetailField>
            <DetailField label="Окончание">
              {vacationDateFormat.format(new Date(selected.endsAt))}
            </DetailField>
            <DetailField label="Комментарий">
              <p>{selected.comment?.trim() || "Комментарий отсутствует."}</p>
            </DetailField>
          </div>
        </PaperDrawer>
      ) : null}
    </>
  );
}

export function VacationRequestCollection({
  staffId,
  review,
  linkedRequestId,
  onCloseLinked,
  ...props
}: SharedProps & {
  staffId: string | undefined;
  linkedRequestId?: string | null;
  onCloseLinked?: () => void;
  active?: boolean;
  review: (kind: VacationEditorState["kind"], item: VacationRequest) => void;
}) {
  const [selected, setSelected] = useState<VacationRequest | null>(null);
  const statusId = useId();
  const [linkedError, setLinkedError] = useState<string | null>(null);
  const [linkedRevision, setLinkedRevision] = useState(0);
  const previousLinkedId = useRef<string | null | undefined>(null);
  const { request } = useStaffSession();
  useEffect(() => {
    // A command, live update, or explicit retry reloads the linked request.
    void props.revision;
    void linkedRevision;
    const controller = new AbortController();
    if (!linkedRequestId) {
      if (previousLinkedId.current) setSelected(null);
      previousLinkedId.current = null;
      return () => controller.abort();
    }
    previousLinkedId.current = linkedRequestId;
    setSelected(null);
    setLinkedError(null);
    if (!props.online) return () => controller.abort();
    void request((api, signal) => getVacationRequests(api, signal), controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        const item = items.find((entry) => entry.id === linkedRequestId);
        if (item) setSelected(item);
        else setLinkedError("Заявка недоступна или удалена.");
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted && !isAbortError(failure))
          setLinkedError(toApiError(failure).message);
      });
    return () => controller.abort();
  }, [linkedRequestId, props.online, props.revision, linkedRevision, request]);
  const closeSelected = () => {
    setSelected(null);
    if (linkedRequestId) onCloseLinked?.();
  };
  const [state, setState] = useState<VacationRequestPageQuery["state"]>("pending");
  const buildQuery = useCallback(
    (query: VacationListQuery): VacationRequestPageQuery => ({ ...query, state }),
    [state],
  );
  const collection = useServerCollection<VacationRequest, VacationRequestPageQuery>(
    getVacationRequestPage,
    props.revision,
    buildQuery,
    props.active !== false && props.online,
  );
  useEffect(() => {
    setSelected((previous) =>
      previous ? (collection.items.find((item) => item.id === previous.id) ?? previous) : null,
    );
  }, [collection.items]);
  const name = (item: VacationRequest) => item.name ?? "—";
  const columns: DataViewColumn<VacationRequest>[] = [
    { key: "name", title: "Сотрудник", sortable: true, render: name },
    { key: "kind", title: "Заявка", sortable: true, render: requestKind },
    {
      key: "state",
      title: "Состояние",
      sortable: true,
      render: (item) => (
        <PaperBadge
          icon={requestStates[item.state].icon}
          tone={item.state === "approved" ? "neutral" : "muted"}
        >
          {requestStates[item.state].label}
        </PaperBadge>
      ),
    },
    {
      key: "startsAt",
      title: "Период",
      sortable: true,
      render: (item) => (
        <span>
          {vacationDateFormat.format(new Date(item.startsAt))} —{" "}
          {vacationDateFormat.format(new Date(item.endsAt))}
        </span>
      ),
    },
    {
      key: "actions",
      title: "Действия",
      render: (item) => (
        <RowAction label="Подробнее о заявке" icon="eye" onClick={() => setSelected(item)} />
      ),
    },
  ];
  return (
    <>
      <CollectionView
        {...collection}
        ariaLabel="Заявки на отпуск"
        columns={columns}
        rowKey={(item) => item.id}
        onRowClick={setSelected}
        searchPlaceholder="Поиск по ФИО"
        loading={collection.loading}
        error={collection.error}
        emptyDescription={props.online ? "Заявок не найдено." : "Нет подключения к серверу."}
        actions={props.actions}
        filters={
          <label className={recordStyles.field} htmlFor={statusId}>
            <span>Статус</span>
            <PaperSelect
              id={statusId}
              aria-label="Статус заявок"
              value={state}
              options={[
                { value: "all", label: "Все статусы" },
                ...Object.entries(requestStates).map(([value, item]) => ({
                  value,
                  label: item.label,
                })),
              ]}
              onValueChange={(value) => {
                setState(value as VacationRequestPageQuery["state"]);
                collection.firstPage();
              }}
            />
          </label>
        }
        activeFilterCount={Number(state !== "pending") + Number(Boolean(collection.search.trim()))}
        onResetFilters={() => {
          setState("pending");
          collection.reset();
        }}
      />
      {linkedRequestId && !selected ? (
        <PaperDrawer open title="Заявка на отпуск" onClose={closeSelected}>
          {!props.online ? (
            <p role="status">Для чтения заявки требуется подключение к серверу.</p>
          ) : linkedError ? (
            <>
              <p role="alert">{linkedError}</p>
              <PaperButton onClick={() => setLinkedRevision((previous) => previous + 1)}>
                Повторить
              </PaperButton>
            </>
          ) : (
            <p role="status">Загрузка заявки…</p>
          )}
        </PaperDrawer>
      ) : null}
      {selected ? (
        <PaperDrawer
          open
          onClose={closeSelected}
          title="Заявка на отпуск"
          footer={
            <div className={styles.footer}>
              {selected.resultVacationId ? (
                <PaperButton
                  icon={<Icon name="calendar" />}
                  onClick={() => {
                    const id = selected.resultVacationId as string;
                    props.openHistory({ kind: "vacation", id });
                  }}
                >
                  Открыть отпуск
                </PaperButton>
              ) : null}
              <PaperButton
                icon={<Icon name="history" />}
                onClick={() => {
                  const id = selected.id;
                  props.openHistory({ kind: "request", id });
                }}
              >
                История
              </PaperButton>
              {selected.targetVacationId ? (
                <PaperButton
                  icon={<Icon name="link" />}
                  onClick={() => {
                    const id = selected.targetVacationId as string;
                    props.openHistory({ kind: "vacation", id });
                  }}
                >
                  Исходный отпуск
                </PaperButton>
              ) : null}
              {selected.state === "pending" && selected.authorId === staffId ? (
                <>
                  <PaperButton
                    icon={<Icon name="edit" />}
                    onClick={() => {
                      review("edit-request", selected);
                    }}
                  >
                    Изменить
                  </PaperButton>
                  <PaperButton
                    variant="danger"
                    icon={<Icon name="close" />}
                    onClick={() => {
                      review("withdraw", selected);
                    }}
                  >
                    Отозвать
                  </PaperButton>
                </>
              ) : null}
              {selected.state === "pending" && props.superuser && selected.authorId !== staffId ? (
                <>
                  <PaperButton
                    variant="primary"
                    icon={<Icon name="check" />}
                    onClick={() => {
                      review("approve", selected);
                    }}
                  >
                    Одобрить
                  </PaperButton>
                  <PaperButton
                    variant="danger"
                    icon={<Icon name="close" />}
                    onClick={() => {
                      review("reject", selected);
                    }}
                  >
                    Отклонить
                  </PaperButton>
                </>
              ) : null}
            </div>
          }
        >
          <div className={styles.details}>
            <DetailField label="Статус">
              <PaperBadge
                icon={requestStates[selected.state].icon}
                tone={selected.state === "approved" ? "neutral" : "muted"}
              >
                {requestStates[selected.state].label}
              </PaperBadge>
            </DetailField>
            <DetailField label="Сотрудник">
              <strong>{name(selected)}</strong>
            </DetailField>
            <DetailField label="Заявка">{requestKind(selected)}</DetailField>
            <DetailField label="Начало">
              {vacationDateFormat.format(new Date(selected.startsAt))}
            </DetailField>
            <DetailField label="Окончание">
              {vacationDateFormat.format(new Date(selected.endsAt))}
            </DetailField>
            <DetailField label="Комментарий">
              <p>{selected.comment || "Комментарий отсутствует."}</p>
            </DetailField>
            {selected.decisionComment ? (
              <DetailField label="Решение">
                <p>{selected.decisionComment}</p>
              </DetailField>
            ) : null}
          </div>
        </PaperDrawer>
      ) : null}
    </>
  );
}
