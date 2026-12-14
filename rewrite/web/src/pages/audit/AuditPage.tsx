import { useEffect, useId, useState } from "react";
import { Navigate } from "react-router";
import { useStaffSession } from "@/entities/session";
import { apiOptions, invalidResponse } from "@/shared/api";
import type { AuditEntryResponse, AuditPageResponse } from "@/shared/api/generated/models";
import { DataView as CollectionDataView, type DataViewColumn } from "@/shared/ui/data-view";
import { DateRangeInput } from "@/shared/ui/date-time";
import { Icon, type IconName } from "@/shared/ui/Icon";
import { PaperButton, PaperDrawer, PaperSelect, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import styles from "./AuditPage.module.css";

type AuditRow = AuditEntryResponse & { id: string };
type AuditPageData = AuditPageResponse & { items: AuditRow[]; total: number };

const emptyFilters = { from: "", to: "", module: "", action: "" };
const all = "all";
const detailIcons: Partial<Record<string, IconName>> = {
  "Название помещения": "rooms",
  "Статус помещения": "archive",
  "Начало занятия": "calendar",
  "Время удаления": "clock",
  Длительность: "clock",
  Преподаватель: "profile",
  Помещение: "rooms",
  Услуга: "services",
  Участник: "profile",
  "Количество участников": "users",
  "Статус участника": "checks",
  "Запись в расписании": "calendar",
  "Сумма списания": "payments",
  "Сумма долга": "payments",
  Комментарий: "message",
};
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "short",
  timeStyle: "medium",
});

function formatTime(value: Date | null | undefined) {
  return value && Number.isFinite(value.getTime()) ? dateFormat.format(value) : "—";
}

export function AuditPage() {
  const { staff, status } = useStaffSession();
  if (staff?.role !== "superuser") return <Navigate to="/workspace" replace />;
  return (
    <section
      className={`${recordStyles.page} ${styles.page}`}
      aria-labelledby="audit-title"
      data-fit-workspace="all"
    >
      <header className={recordStyles.heading}>
        <h1 id="audit-title">Аудит</h1>
      </header>
      {status === "authenticated" ? (
        <AuditJournal key={staff.staffId} />
      ) : (
        <p role="status">Для просмотра журнала требуется подключение к серверу.</p>
      )}
    </section>
  );
}

function AuditJournal() {
  const { request } = useStaffSession();
  const filterId = useId();
  const [query, setQuery] = useState({ ...emptyFilters, page: 1, pageSize: 20 });
  const [result, setResult] = useState<AuditPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<AuditRow | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void request(async (api, signal): Promise<AuditPageData> => {
      const response = await api.audit.get({
        ...apiOptions(signal),
        queryParameters: {
          from: query.from || undefined,
          to: query.to || undefined,
          module: query.module || undefined,
          action: query.action || undefined,
          page: query.page,
          pageSize: query.pageSize,
        },
      });
      if (
        !response?.items ||
        !response.modules ||
        !response.actions ||
        typeof response.total !== "number"
      )
        throw invalidResponse();
      const items = response.items.map((entry) => {
        if (!entry.id) throw invalidResponse();
        return { ...entry, id: entry.id };
      });
      return { ...response, items, total: response.total };
    }, controller.signal).then(
      (response) => {
        if (controller.signal.aborted) return;
        setResult(response);
        setLoading(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setFailed(true);
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [query, request]);

  function load(next: typeof query) {
    setLoading(true);
    setFailed(false);
    setQuery(next);
  }

  const moduleOptions = [{ value: all, label: "Все модули" }];
  for (const option of result?.modules ?? []) {
    if (option.code && option.label)
      moduleOptions.push({ value: option.code, label: option.label });
  }
  const actionOptions = [{ value: all, label: "Все действия" }];
  for (const option of result?.actions ?? []) {
    if (option.code && option.label && (!query.module || option.module === query.module))
      actionOptions.push({ value: option.code, label: option.label });
  }

  const activeFilterCount =
    Number(Boolean(query.from || query.to)) +
    Number(Boolean(query.module)) +
    Number(Boolean(query.action));
  const columns: DataViewColumn<AuditRow>[] = [
    { key: "recordedAt", title: "Время, МСК", render: (entry) => formatTime(entry.recordedAt) },
    { key: "module", title: "Модуль", render: (entry) => entry.module },
    { key: "action", title: "Действие", render: (entry) => entry.action },
    { key: "author", title: "Автор", render: (entry) => entry.author },
    {
      key: "details",
      title: "Действия",
      render: (entry) => (
        <div className={recordStyles.rowActions}>
          <PaperTooltip title="Подробности">
            <PaperButton
              iconOnly
              icon={<Icon name="eye" />}
              aria-label={`Подробности: ${entry.action}`}
              onClick={() => setSelected(entry)}
            />
          </PaperTooltip>
        </div>
      ),
    },
  ];

  return (
    <>
      <CollectionDataView
        fitHeight
        ariaLabel="Записи журнала аудита"
        columns={columns}
        items={loading || failed ? [] : (result?.items ?? [])}
        rowKey={(entry) => entry.id}
        onRowClick={setSelected}
        total={loading || failed ? 0 : (result?.total ?? 0)}
        page={query.page}
        pageSize={query.pageSize}
        onPageChange={(page, pageSize) =>
          load({ ...query, page: query.pageSize === pageSize ? page : 1, pageSize })
        }
        filters={
          <>
            <label
              className={`${recordStyles.field} ${styles.periodFilter}`}
              htmlFor={`${filterId}-period`}
            >
              Период, МСК
              <DateRangeInput
                id={`${filterId}-period`}
                aria-label="Период аудита по московскому времени"
                value={{ from: query.from || null, to: query.to || null }}
                onChange={({ from, to }) =>
                  load({ ...query, from: from ?? "", to: to ?? "", page: 1 })
                }
              />
            </label>
            <label className={recordStyles.field} htmlFor={`${filterId}-module`}>
              Модуль
              <PaperSelect
                id={`${filterId}-module`}
                value={query.module || all}
                options={moduleOptions}
                onValueChange={(module) =>
                  load({ ...query, module: module === all ? "" : module, action: "", page: 1 })
                }
              />
            </label>
            <label className={recordStyles.field} htmlFor={`${filterId}-action`}>
              Действие
              <PaperSelect
                id={`${filterId}-action`}
                value={query.action || all}
                options={actionOptions}
                onValueChange={(action) =>
                  load({ ...query, action: action === all ? "" : action, page: 1 })
                }
              />
            </label>
          </>
        }
        activeFilterCount={activeFilterCount}
        onResetFilters={() => load({ ...query, ...emptyFilters, page: 1 })}
        actions={
          <PaperTooltip title="Обновить">
            <PaperButton
              iconOnly
              icon={<Icon name="refresh" />}
              aria-label="Обновить"
              disabled={loading}
              onClick={() => load({ ...query })}
            />
          </PaperTooltip>
        }
        loading={loading}
        error={failed ? "Не удалось загрузить журнал аудита." : null}
        onRetry={() => load({ ...query })}
        emptyDescription={activeFilterCount ? "Ничего не найдено" : "В журнале пока нет записей"}
      />

      <PaperDrawer
        open={selected !== null}
        autoFocus={false}
        onClose={() => setSelected(null)}
        title={selected?.action ?? "Подробности записи"}
      >
        {selected && (
          <>
            <dl className={styles.metadata}>
              <div>
                <dt>
                  <Icon name="audit" /> Модуль
                </dt>
                <dd>{selected.module}</dd>
              </div>
              <div>
                <dt>
                  <Icon name="clock" /> Время события
                </dt>
                <dd>{formatTime(selected.recordedAt)} МСК</dd>
              </div>
              <div>
                <dt>
                  <Icon name="profile" /> Кто
                </dt>
                <dd>{selected.author}</dd>
              </div>
            </dl>
            <h3 className={styles.sectionTitle}>Детали события</h3>
            {selected.details?.length ? (
              <dl className={styles.details}>
                {selected.details.map((detail) => (
                  <div key={detail.label}>
                    <dt>
                      <Icon name={detailIcons[detail.label ?? ""] ?? "audit"} />
                      {detail.label}
                    </dt>
                    {detail.value != null ? (
                      <dd>{detail.value}</dd>
                    ) : (
                      <dd className={styles.transition}>
                        {detail.before != null && (
                          <div>
                            <span>До</span>
                            <strong>{detail.before}</strong>
                          </div>
                        )}
                        {detail.after != null && (
                          <div>
                            <span>После</span>
                            <strong>{detail.after}</strong>
                          </div>
                        )}
                      </dd>
                    )}
                  </div>
                ))}
              </dl>
            ) : (
              <p>Для этого события подробности не сохранены.</p>
            )}
          </>
        )}
      </PaperDrawer>
    </>
  );
}
