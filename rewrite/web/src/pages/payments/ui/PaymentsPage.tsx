import { useCallback, useEffect, useState } from "react";
import {
  getPaymentHistory,
  getPaymentHistoryOptions,
  type PaymentHistoryPage as HistoryPage,
  type PaymentHistoryItem,
  type PaymentHistoryOptions,
} from "@/entities/finance";
import { useStaffSession } from "@/entities/session";
import { useEmployeeTraining } from "@/features/employee-training";
import { isAbortError, subscribeDataChanges, toApiError } from "@/shared/api";
import {
  DataView as CollectionDataView,
  type DataViewColumn,
  type DataViewSort,
} from "@/shared/ui/data-view";
import { Icon } from "@/shared/ui/Icon";
import { useErrorNotification, useOfflineNotifications } from "@/shared/ui/notifications";
import { PaperButton, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import styles from "./payments.module.css";

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "medium",
  timeStyle: "short",
});
const moneyFormat = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const allowed = (staff: ReturnType<typeof useStaffSession>["staff"]) => {
  const grant = staff?.permissions.find((entry) => entry.permission === "financeRead");
  return grant?.allowed === true && grant.dataScope === "available" && grant.timeScope === "any";
};
const sortValue = (sort: DataViewSort[]) =>
  sort.map(({ key, direction }) => `${key}:${direction}`).join(",");

export function PaymentsPage() {
  const { staff, status, request } = useStaffSession();
  const training = useEmployeeTraining();
  const canRead = allowed(staff);
  const [search, setSearch] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [sort, setSort] = useState<DataViewSort[]>([{ key: "paidAt", direction: "desc" }]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<HistoryPage | null>(null);
  const [options, setOptions] = useState<PaymentHistoryOptions | null>(null);
  const [dataOwner, setDataOwner] = useState<string | null>(null);
  const [optionsOwner, setOptionsOwner] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [optionsError, setOptionsError] = useState(false);
  const [reloadSignal, setReloadSignal] = useState(() => new AbortController());
  const [online, setOnline] = useState(navigator.onLine);
  const reload = useCallback(() => {
    setReloadSignal((current) => {
      current.abort();
      return new AbortController();
    });
  }, []);
  useEffect(() => {
    const on = () => setOnline(true),
      off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  useEffect(() => {
    if (!canRead || status !== "authenticated" || !online) {
      setData(null);
      setOptions(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reloadSignal.signal]);
    setLoading(true);
    setError(null);
    setData(null);
    setDataOwner(null);
    void request(
      (api, signal) =>
        getPaymentHistory(api, signal, {
          q: search,
          serviceId,
          from,
          to,
          sort: sortValue(sort),
          page,
          pageSize,
        }),
      signal,
    )
      .then((result) => {
        if (!signal.aborted) {
          setData(result);
          setDataOwner(staff?.staffId ?? null);
        }
      })
      .catch((failure) => {
        if (!signal.aborted && !isAbortError(failure)) {
          setData(null);
          setDataOwner(null);
          setError(toApiError(failure).message);
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    canRead,
    status,
    online,
    staff?.staffId,
    request,
    search,
    serviceId,
    from,
    to,
    sort,
    page,
    pageSize,
    reloadSignal,
  ]);
  useEffect(() => {
    if (!canRead || status !== "authenticated" || !online) {
      setOptions(null);
      setOptionsOwner(null);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reloadSignal.signal]);
    setOptions(null);
    setOptionsOwner(null);
    void request((api, requestSignal) => getPaymentHistoryOptions(api, requestSignal), signal)
      .then((result) => {
        if (!signal.aborted) {
          setOptions(result);
          setOptionsOwner(staff?.staffId ?? null);
          setOptionsError(false);
        }
      })
      .catch((failure) => {
        if (!signal.aborted && !isAbortError(failure)) {
          setOptions(null);
          setOptionsOwner(null);
          setOptionsError(true);
        }
      });
    return () => controller.abort();
  }, [canRead, status, online, staff?.staffId, request, reloadSignal]);
  useEffect(() => subscribeDataChanges(reload), [reload]);
  useErrorNotification(error, { title: "Не удалось загрузить платежи", retry: reload });
  useErrorNotification(optionsError ? "Не удалось загрузить фильтры платежей." : null, {
    title: "Не удалось загрузить услуги",
    retry: reload,
  });
  useOfflineNotifications({ offline: status === "offline" || !online });
  const columns: DataViewColumn<PaymentHistoryItem>[] = [
    {
      key: "paidAt",
      title: "Дата",
      sortable: true,
      render: (item) => dateFormat.format(new Date(item.paidAt)),
    },
    { key: "clientName", title: "Клиент", sortable: true, render: (item) => item.clientName },
    { key: "serviceName", title: "Услуга", sortable: true, render: (item) => item.serviceName },
    {
      key: "quantity",
      title: "Занятия",
      render: (item) => item.quantity ?? <span className={styles.muted}>—</span>,
    },
    {
      key: "unitPrice",
      title: "Цена",
      render: (item) =>
        item.unitPrice == null ? (
          <span className={styles.muted}>—</span>
        ) : (
          moneyFormat.format(item.unitPrice)
        ),
    },
    {
      key: "amount",
      title: "Сумма",
      sortable: true,
      render: (item) => <span className={styles.amount}>{moneyFormat.format(item.amount)}</span>,
    },
    {
      key: "comment",
      title: "Комментарий",
      render: (item) => item.comment || <span className={styles.muted}>—</span>,
    },
  ];
  const filterCount = Number(Boolean(serviceId)) + Number(Boolean(from)) + Number(Boolean(to));
  if (!canRead)
    return (
      <div className={recordStyles.page}>
        <h1>Нет доступа к платежам</h1>
        <p>Нужен доступ к финансовым данным.</p>
      </div>
    );
  return (
    <div className={recordStyles.page} data-guide-target="payments-page">
      <header className={recordStyles.heading}>
        <h1>Платежи</h1>
        <PaperTooltip title="Инструкция">
          <PaperButton
            aria-label="Помощь"
            icon={<Icon name="help" />}
            onClick={() => training.openPaymentGuide()}
          />
        </PaperTooltip>
      </header>
      {status === "offline" || !online ? (
        <p role="status">
          Нет подключения к серверу. Платежи показываются только после успешной загрузки; обновите
          страницу после восстановления связи.
        </p>
      ) : null}
      <div data-guide-target="payments-list">
        <CollectionDataView
          ariaLabel="История платежей"
          columns={columns}
          items={dataOwner === staff?.staffId ? (data?.items ?? []) : []}
          rowKey={(item) => item.id}
          total={dataOwner === staff?.staffId ? (data?.totalCount ?? 0) : 0}
          page={dataOwner === staff?.staffId ? (data?.page ?? page) : page}
          pageSize={dataOwner === staff?.staffId ? (data?.pageSize ?? pageSize) : pageSize}
          onPageChange={(next, size) => {
            setPage(size === pageSize ? next : 1);
            setPageSize(size);
          }}
          search={search}
          searchPlaceholder="Поиск по ФИО клиента"
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          sort={sort}
          onSortChange={(value) => {
            setSort(value);
            setPage(1);
          }}
          filters={
            <div className={styles.filters} data-guide-target="payments-filters">
              <label>
                Услуга
                <select
                  aria-label="Фильтр по услуге"
                  value={serviceId}
                  onChange={(event) => {
                    setServiceId(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Все услуги</option>
                  {(optionsOwner === staff?.staffId ? options?.services : [])?.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                С даты
                <input
                  aria-label="С даты"
                  type="date"
                  value={from}
                  onChange={(event) => {
                    setFrom(event.target.value);
                    setPage(1);
                  }}
                />
              </label>
              <label>
                По дату
                <input
                  aria-label="По дату"
                  type="date"
                  value={to}
                  onChange={(event) => {
                    setTo(event.target.value);
                    setPage(1);
                  }}
                />
              </label>
            </div>
          }
          activeFilterCount={filterCount}
          onResetFilters={() => {
            setServiceId("");
            setFrom("");
            setTo("");
            setPage(1);
          }}
          actions={
            <PaperTooltip title="Обновить">
              <PaperButton aria-label="Обновить" icon={<Icon name="refresh" />} onClick={reload} />
            </PaperTooltip>
          }
          loading={loading}
          error={error}
          emptyDescription={search || filterCount ? "Ничего не найдено" : "Платежей пока нет"}
        />
      </div>
    </div>
  );
}
