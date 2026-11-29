import { useCallback, useEffect, useId, useRef, useState } from "react";
import { clientName, type DirectoryQuery, getClientDirectory } from "@/entities/client-directory";
import {
  createClientPayment,
  deletePayment,
  getClientPaymentOptions,
  getPaymentEditOptions,
  getPaymentHistory,
  getPaymentHistoryOptions,
  type PaymentHistoryPage as HistoryPage,
  type NewPaymentCommand,
  type PaymentEditOptions,
  type PaymentHistoryItem,
  type PaymentHistoryOptions,
  type PaymentOptions,
  type PaymentPrice,
  readClientPaymentOptions,
  updatePayment,
} from "@/entities/finance";
import { readPaymentEditOptions, readPaymentHistoryPage } from "@/entities/finance/api/financeApi";
import { useStaffSession } from "@/entities/session";
import { useEmployeeTraining } from "@/features/employee-training";
import { usePaymentOffline } from "@/features/payment-offline/model/PaymentOfflineProvider";
import { isAbortError, isObject, subscribeDataChanges, toApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import {
  DataView as CollectionDataView,
  type DataViewColumn,
  type DataViewSort,
} from "@/shared/ui/data-view";
import { DateRangeInput, dateValue, daysInMonth, todayDate } from "@/shared/ui/date-time";
import { Icon } from "@/shared/ui/Icon";
import { useErrorNotification, useOfflineNotifications } from "@/shared/ui/notifications";
import { PaperButton, PaperConfirm, PaperSelect, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { type PaymentCreateDraft, PaymentCreateDrawer } from "./PaymentCreateDrawer";
import { PaymentEditorDrawer, type PaymentEditorValues } from "./PaymentEditorDrawer";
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
const historyCacheKey = (query: {
  q: string;
  serviceId: string;
  from: string;
  to: string;
  sort: string;
  page: number;
  pageSize: number;
}) =>
  `history:${JSON.stringify([query.q, query.serviceId, query.from, query.to, query.sort, query.page, query.pageSize])}`;
const historyOptionsCacheKey = "history:options";
const paymentOptionsCacheKey = (clientId: string, paidAt: string) =>
  `create-options:${clientId}:${paidAt}`;
const editOptionsCacheKey = (
  paymentId: string,
  query: { q: string; serviceId: string; paidAt: string },
) => `edit-options:${paymentId}:${JSON.stringify([query.q, query.serviceId, query.paidAt])}`;
const clientOptionsCacheKey = (query: DirectoryQuery) =>
  `client-options:${JSON.stringify([query.q.trim(), query.page, query.pageSize])}`;
type ClientOptionsPage = { items: { id: string; name: string }[]; hasMore: boolean };
type PaymentCreateHistoryPage = HistoryPage & { offlineSnapshotAt?: number };
function readPaymentHistoryOptions(value: unknown): PaymentHistoryOptions {
  if (!isObject(value) || !Array.isArray(value.services))
    throw new Error("Invalid payment options");
  return {
    services: value.services.map((entry: unknown) => {
      if (!isObject(entry) || typeof entry.id !== "string" || typeof entry.name !== "string")
        throw new Error("Invalid payment service");
      return { id: entry.id, name: entry.name };
    }),
  };
}
function readClientOptions(value: unknown): ClientOptionsPage {
  if (!isObject(value) || !Array.isArray(value.items) || typeof value.hasMore !== "boolean")
    throw new Error("Invalid client options");
  return {
    items: value.items.map((entry: unknown) => {
      if (!isObject(entry) || typeof entry.id !== "string" || typeof entry.name !== "string")
        throw new Error("Invalid client option");
      return { id: entry.id, name: entry.name };
    }),
    hasMore: value.hasMore,
  };
}
function readPaymentCreateDraft(value: unknown): PaymentCreateDraft {
  if (
    !isObject(value) ||
    (value.schemaVersion !== undefined && value.schemaVersion !== 1) ||
    (value.commandId !== null &&
      value.commandId !== undefined &&
      typeof value.commandId !== "string") ||
    typeof value.clientId !== "string" ||
    typeof value.clientName !== "string" ||
    typeof value.serviceId !== "string" ||
    (value.quantity !== null && typeof value.quantity !== "number") ||
    typeof value.paidAt !== "string" ||
    typeof value.comment !== "string"
  )
    throw new Error("Invalid payment draft");
  return {
    commandId: typeof value.commandId === "string" ? value.commandId : null,
    clientId: value.clientId,
    clientName: value.clientName,
    serviceId: value.serviceId,
    quantity: value.quantity as number | null,
    paidAt: value.paidAt,
    comment: value.comment,
  };
}
function priceHistoryAt(history: PaymentPrice[], paidAt: string): PaymentOptions["services"] {
  const at = new Date(paidAt).getTime();
  const latest = new Map<string, PaymentPrice>();
  for (const item of history) {
    const effective = new Date(item.effectiveFrom).getTime();
    if (!Number.isFinite(effective) || effective > at) continue;
    const current = latest.get(item.serviceId);
    if (!current || new Date(current.effectiveFrom).getTime() < effective)
      latest.set(item.serviceId, item);
  }
  return [...latest.values()]
    .filter((item) => item.amount > 0)
    .map((item) => ({ id: item.serviceId, name: item.serviceName, unitPrice: item.amount }));
}
function readPaymentPriceHistory(value: unknown): PaymentPrice[] {
  return (
    readClientPaymentOptions({ paidAt: new Date(), services: [], priceHistory: value })
      .priceHistory ?? []
  );
}
const moscowDate = (value: string | Date) => {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};

export function PaymentsPage() {
  const { staff, status, request } = useStaffSession();
  const offline = usePaymentOffline();
  const training = useEmployeeTraining();
  const filterId = useId();
  const canRead = allowed(staff);
  const correctGrant = staff?.permissions.find((entry) => entry.permission === "paymentCorrect");
  const supportedGrant = (permission: string) =>
    staff?.permissions.some(
      (entry) =>
        entry.permission === permission &&
        entry.allowed &&
        entry.dataScope === "available" &&
        (entry.timeScope === "any" ||
          entry.timeScope === "today" ||
          entry.timeScope === "currentMonth"),
    ) === true;
  const canCorrect = staff?.role === "superuser" || supportedGrant("paymentCorrect");
  const canDelete = staff?.role === "superuser" || supportedGrant("paymentDelete");
  const canRecord = staff?.role === "superuser" || supportedGrant("paymentRecord");
  const canSearchClients =
    staff?.permissions.some((entry) => entry.permission === "clientsRead" && entry.allowed) ===
    true;
  const [search, setSearch] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [initialPeriod] = useState(() => {
    const { year, month } = todayDate();
    return {
      from: dateValue({ year, month, day: 1 }),
      to: dateValue({ year, month, day: daysInMonth(year, month) }),
    };
  });
  const [from, setFrom] = useState(initialPeriod.from);
  const [to, setTo] = useState(initialPeriod.to);
  const [sort, setSort] = useState<DataViewSort[]>([{ key: "paidAt", direction: "desc" }]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<PaymentCreateHistoryPage | null>(null);
  const [options, setOptions] = useState<PaymentHistoryOptions | null>(null);
  const [dataOwner, setDataOwner] = useState<string | null>(null);
  const [optionsOwner, setOptionsOwner] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [optionsError, setOptionsError] = useState(false);
  const [reloadSignal, setReloadSignal] = useState(() => new AbortController());
  const [online, setOnline] = useState(navigator.onLine);
  const [editingPayment, setEditingPayment] = useState<PaymentHistoryItem | null>(null);
  const [editingOwner, setEditingOwner] = useState<string | null>(null);
  const [editOptions, setEditOptions] = useState<PaymentEditOptions | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editQuery, setEditQuery] = useState({ q: "", serviceId: "", paidAt: "" });
  const [editReload, setEditReload] = useState(() => new AbortController());
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingPaymentId, setDeletingPaymentId] = useState<string | null>(null);
  const deleteCommands = useRef(new Map<string, string>());
  const [createOpen, setCreateOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState<PaymentCreateDraft | null>(null);
  const [clientQuery, setClientQuery] = useState("");
  const [clientOptions, setClientOptions] = useState<{ id: string; name: string }[]>([]);
  const [clientOptionsHasMore, setClientOptionsHasMore] = useState(false);
  const [clientOptionsLoading, setClientOptionsLoading] = useState(false);
  const [clientOptionsError, setClientOptionsError] = useState<string | null>(null);
  const [createOptions, setCreateOptions] = useState<PaymentOptions | null>(null);
  const [createOptionsLoading, setCreateOptionsLoading] = useState(false);
  const [createOptionsError, setCreateOptionsError] = useState<string | null>(null);
  const [savingCreate, setSavingCreate] = useState(false);
  const createOptionsAbort = useRef<AbortController | null>(null);
  const createDraftWrites = useRef<Promise<void>>(Promise.resolve());
  const editingPaymentRef = useRef(editingPayment);
  const editingOwnerRef = useRef(editingOwner);
  editingPaymentRef.current = editingPayment;
  editingOwnerRef.current = editingOwner;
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
    if (!canRead || (status !== "authenticated" && status !== "offline")) {
      setData(null);
      setOptions(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reloadSignal.signal]);
    setLoading(true);
    setError(null);
    const query = {
      q: search,
      serviceId,
      from,
      to,
      sort: sortValue(sort),
      page,
      pageSize,
    };
    const load = () =>
      request((api, requestSignal) => getPaymentHistory(api, requestSignal, query), signal);
    const read = offline.readCache(historyCacheKey(query), load, readPaymentHistoryPage, signal);
    void read
      .then((cached) => {
        if (!signal.aborted) {
          setData({ ...cached.value, offlineSnapshotAt: cached.receivedAt });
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
    staff?.staffId,
    request,
    offline.readCache,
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
    if (!canRead || (status !== "authenticated" && status !== "offline")) {
      setOptions(null);
      setOptionsOwner(null);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reloadSignal.signal]);
    setOptions(null);
    setOptionsOwner(null);
    void offline
      .readCache(
        historyOptionsCacheKey,
        () => request((api, requestSignal) => getPaymentHistoryOptions(api, requestSignal), signal),
        readPaymentHistoryOptions,
        signal,
      )
      .then((cached) => cached.value)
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
  }, [canRead, status, staff?.staffId, request, offline.readCache, reloadSignal]);
  const loadClientPaymentOptions = useCallback(
    (clientId: string, paidAt: string) => {
      createOptionsAbort.current?.abort();
      const controller = new AbortController();
      createOptionsAbort.current = controller;
      setCreateOptionsLoading(true);
      setCreateOptions(null);
      setCreateOptionsError(null);
      void offline
        .readCache(
          paymentOptionsCacheKey(clientId, paidAt),
          () =>
            request(
              (api, signal) => getClientPaymentOptions(api, signal, clientId, paidAt),
              controller.signal,
            ),
          readClientPaymentOptions,
          controller.signal,
        )
        .then((result) => {
          if (!controller.signal.aborted) {
            setCreateOptions(result.value);
            if (result.value.priceHistory?.length)
              void offline
                .put(`price-history:${clientId}`, result.value.priceHistory)
                .catch(() => undefined);
          }
        })
        .catch(async (failure) => {
          if (!controller.signal.aborted && !isAbortError(failure)) {
            try {
              if (!toApiError(failure).transient) throw failure;
              const savedHistory = await offline.get(`price-history:${clientId}`);
              const history = readPaymentPriceHistory(savedHistory);
              const services = priceHistoryAt(history, paidAt);
              if (!controller.signal.aborted && services.length) {
                setCreateOptions({ paidAt, services, priceHistory: history });
                setCreateOptionsError(null);
                return;
              }
            } catch {
              // Keep the original request error when no cached tariff history is available.
            }
            if (!controller.signal.aborted) {
              setCreateOptions(null);
              setCreateOptionsError(toApiError(failure).message);
            }
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setCreateOptionsLoading(false);
        });
      return () => {
        controller.abort();
        if (createOptionsAbort.current === controller) createOptionsAbort.current = null;
      };
    },
    [offline.readCache, offline.get, offline.put, request],
  );
  useEffect(() => {
    if (!createOpen || !canSearchClients || (status !== "authenticated" && status !== "offline")) {
      setClientOptions([]);
      setClientOptionsHasMore(false);
      setClientOptionsLoading(false);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const query: DirectoryQuery = {
      q: clientQuery,
      archive: "active",
      sourceId: "",
      withoutSource: false,
      sort: "name:asc",
      page: 1,
      pageSize: 25,
    };
    setClientOptionsLoading(true);
    setClientOptionsError(null);
    void offline
      .readCache(
        clientOptionsCacheKey(query),
        () =>
          request(
            (api, requestSignal) => getClientDirectory(api, requestSignal, query),
            signal,
          ).then((page) => ({
            items: page.items.map((client) => ({ id: client.id, name: clientName(client) })),
            hasMore: page.totalCount > page.pageSize,
          })),
        readClientOptions,
        signal,
      )
      .then((result) => {
        if (!signal.aborted) {
          setClientOptions(result.value.items);
          setClientOptionsHasMore(result.value.hasMore);
          if (!clientQuery.trim())
            void offline.put("client-directory", result.value.items).catch(() => undefined);
        }
      })
      .catch(async (failure) => {
        if (!signal.aborted && !isAbortError(failure)) {
          try {
            if (!toApiError(failure).transient) throw failure;
            const saved = await offline.get("client-directory");
            const items = readClientOptions({ items: saved, hasMore: false }).items;
            const needle = clientQuery.trim().toLocaleLowerCase("ru");
            const matches = items.filter((client) =>
              client.name.toLocaleLowerCase("ru").includes(needle),
            );
            if (!signal.aborted && matches.length) {
              setClientOptions(matches);
              setClientOptionsHasMore(false);
              setClientOptionsError(null);
              return;
            }
          } catch {
            // No saved client directory is available.
          }
          if (!signal.aborted) {
            setClientOptions([]);
            setClientOptionsHasMore(false);
            setClientOptionsError(toApiError(failure).message);
          }
        }
      })
      .finally(() => {
        if (!signal.aborted) setClientOptionsLoading(false);
      });
    return () => controller.abort();
  }, [
    createOpen,
    canSearchClients,
    status,
    clientQuery,
    request,
    offline.readCache,
    offline.get,
    offline.put,
  ]);
  useEffect(() => subscribeDataChanges(reload), [reload]);
  const deleteCommandsOwner = useRef(staff?.staffId);
  useEffect(() => {
    if (deleteCommandsOwner.current === staff?.staffId) return;
    deleteCommandsOwner.current = staff?.staffId;
    deleteCommands.current.clear();
    setDeletingPaymentId(null);
    setMutationError(null);
  }, [staff?.staffId]);
  useEffect(() => {
    if (
      !staff?.staffId ||
      (status !== "authenticated" && status !== "offline") ||
      !canCorrect ||
      editingOwner !== staff.staffId ||
      !editingPayment
    ) {
      setEditingPayment(null);
      setEditingOwner(null);
      setEditOptions(null);
      setEditLoading(false);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reloadSignal.signal, editReload.signal]);
    const debounce = window.setTimeout(
      () => {
        setEditLoading(true);
        setEditError(null);
        const query = editQuery;
        const cacheKey = editOptionsCacheKey(editingPayment.id, query);
        void offline
          .readCache(
            cacheKey,
            () =>
              request(
                (api, requestSignal) =>
                  getPaymentEditOptions(api, requestSignal, editingPayment.id, query),
                signal,
              ),
            readPaymentEditOptions,
            signal,
          )
          .then((cached) => cached.value)
          .then((result) => {
            if (!signal.aborted && staff?.staffId) {
              setEditOptions(
                editingPayment.version > result.payment.version
                  ? { ...result, payment: editingPayment }
                  : result,
              );
              void offline.put("edit-client-options", result.clientOptions).catch(() => undefined);
              if (result.priceHistory?.length)
                void offline
                  .put(`price-history:${result.payment.clientId}`, result.priceHistory)
                  .catch(() => undefined);
            }
          })
          .catch((failure) => {
            if (!signal.aborted && !isAbortError(failure)) {
              if (!toApiError(failure).transient) {
                setEditOptions(null);
                setEditError(toApiError(failure).message);
                return;
              }
              void offline
                .get(`price-history:${editingPayment.clientId}`)
                .then(async (saved) => {
                  const history = readPaymentPriceHistory(saved);
                  const savedClients = await offline.get("edit-client-options");
                  const cachedClients =
                    savedClients === undefined
                      ? []
                      : readClientOptions({ items: savedClients, hasMore: false }).items;
                  const needle = editQuery.q.trim().toLocaleLowerCase("ru");
                  const matchingClients = cachedClients.filter((client) =>
                    client.name.toLocaleLowerCase("ru").includes(needle),
                  );
                  const prices =
                    editQuery.serviceId && editQuery.paidAt
                      ? priceHistoryAt(history, editQuery.paidAt).find(
                          (item) => item.id === editQuery.serviceId,
                        )
                      : null;
                  const base = editingPayment;
                  const payment = { ...base };
                  const fallback: PaymentEditOptions = {
                    payment,
                    clientOptions: matchingClients.some((client) => client.id === base.clientId)
                      ? matchingClients
                      : [...matchingClients, { id: base.clientId, name: base.clientName }],
                    clientOptionsHasMore: false,
                    services: [
                      { id: base.serviceId, name: base.serviceName },
                      ...priceHistoryAt(history, editQuery.paidAt || base.paidAt)
                        .filter((item) => item.id !== base.serviceId)
                        .map(({ id, name }) => ({ id, name })),
                    ],
                    quote:
                      editQuery.serviceId && editQuery.paidAt
                        ? {
                            serviceId: editQuery.serviceId,
                            paidAt: editQuery.paidAt,
                            unitPrice: prices?.unitPrice ?? null,
                          }
                        : null,
                    priceHistory: history,
                  };
                  if (!signal.aborted) {
                    setEditOptions(fallback);
                    setEditError(
                      !history.length && editQuery.serviceId
                        ? "Нет сохранённой истории тарифов для этой даты."
                        : null,
                    );
                  }
                })
                .catch(() => {
                  if (!signal.aborted) {
                    setEditOptions({
                      payment: editingPayment,
                      clientOptions: [
                        { id: editingPayment.clientId, name: editingPayment.clientName },
                      ],
                      clientOptionsHasMore: false,
                      services: [
                        { id: editingPayment.serviceId, name: editingPayment.serviceName },
                      ],
                      quote:
                        editQuery.serviceId && editQuery.paidAt
                          ? {
                              serviceId: editQuery.serviceId,
                              paidAt: editQuery.paidAt,
                              unitPrice: null,
                            }
                          : null,
                      priceHistory: [],
                    });
                    setEditError("Нет сохранённой истории тарифов для этой даты.");
                  }
                });
            }
          })
          .finally(() => {
            if (!signal.aborted) setEditLoading(false);
          });
      },
      editQuery.q ? 250 : 0,
    );
    return () => {
      window.clearTimeout(debounce);
      controller.abort();
    };
  }, [
    editingPayment,
    editingOwner,
    editQuery,
    editReload,
    staff?.staffId,
    request,
    status,
    canCorrect,
    reloadSignal,
    offline.readCache,
    offline.get,
    offline.put,
  ]);
  useErrorNotification(error, { title: "Не удалось загрузить платежи", retry: reload });
  useErrorNotification(mutationError, { title: "Не удалось удалить платёж" });
  useErrorNotification(optionsError ? "Не удалось загрузить фильтры платежей." : null, {
    title: "Не удалось загрузить услуги",
    retry: reload,
  });
  useOfflineNotifications({ offline: status === "offline" || !online });
  const openCreate = async () => {
    setClientQuery("");
    setCreateOptions(null);
    setCreateOptionsError(null);
    await createDraftWrites.current.catch(() => undefined);
    if (offline.ready && staff?.staffId) {
      try {
        const saved = await offline.get("create-draft");
        setCreateDraft(saved === undefined ? null : readPaymentCreateDraft(saved));
      } catch {
        setCreateDraft(null);
      }
    } else {
      setCreateDraft(null);
    }
    setCreateOpen(true);
  };
  const changeCreateDraft = useCallback(
    (draft: PaymentCreateDraft): Promise<void> => {
      setCreateDraft(draft);
      createDraftWrites.current = createDraftWrites.current
        .catch(() => undefined)
        .then(async () => {
          if (offline.ready)
            await offline.put("create-draft", { ...draft, schemaVersion: 1 }, "pending");
        });
      return createDraftWrites.current;
    },
    [offline.ready, offline.put],
  );
  const clearCreateDraft = async () => {
    await createDraftWrites.current.catch(() => undefined);
    setCreateDraft(null);
    if (offline.ready) await offline.remove("create-draft");
  };
  const saveCreatePayment = async (command: NewPaymentCommand) => {
    setSavingCreate(true);
    try {
      if (offline.ready) {
        await changeCreateDraft({
          commandId: command.commandId,
          clientId: createDraft?.clientId ?? command.clientId,
          clientName:
            createDraft?.clientName ??
            clientOptions.find((entry) => entry.id === command.clientId)?.name ??
            "",
          serviceId: command.serviceId,
          quantity: command.quantity,
          paidAt: command.paidAt,
          comment: command.comment ?? "",
        });
        const client =
          clientOptions.find((entry) => entry.id === command.clientId) ??
          (createDraft?.clientId === command.clientId
            ? { id: createDraft.clientId, name: createDraft.clientName }
            : null);
        const service = createOptions?.services.find((entry) => entry.id === command.serviceId);
        if (!client || !service)
          throw new Error("Обновите данные клиента и услуги перед сохранением.");
        const projection: PaymentHistoryItem = {
          id: command.commandId,
          version: 1,
          clientId: command.clientId,
          clientName: client.name,
          serviceId: command.serviceId,
          serviceName: service.name,
          quantity: command.quantity,
          unitPrice: command.expectedUnitPrice,
          amount: (Math.round(command.expectedUnitPrice * 100) * command.quantity) / 100,
          paidAt: command.paidAt,
          comment: command.comment,
        };
        await offline.enqueueCreate(command, projection);
      } else if (status === "authenticated" && online) {
        await request(
          (api, signal) => createClientPayment(api, signal, command),
          new AbortController().signal,
        );
        reload();
      } else {
        throw new Error("Офлайн-очередь платежей недоступна на этом устройстве.");
      }
      await clearCreateDraft();
    } finally {
      setSavingCreate(false);
    }
  };
  const projectedPage = (() => {
    if (!data || dataOwner !== staff?.staffId) return data;
    let items = [...data.items];
    const confirmed = offline.confirmedCommands.filter(
      (command) => command.confirmedAt > (data.offlineSnapshotAt ?? 0),
    );
    const matches = (projection: PaymentHistoryItem) =>
      (!from || moscowDate(projection.paidAt) >= from) &&
      (!to || moscowDate(projection.paidAt) <= to) &&
      (!serviceId || projection.serviceId === serviceId) &&
      (!search.trim() ||
        projection.clientName
          .toLocaleLowerCase("ru")
          .includes(search.trim().toLocaleLowerCase("ru")));
    for (const command of [...confirmed, ...offline.commands]) {
      if (command.operation === "create" && command.projection) {
        const projection = command.projection;
        if (matches(projection) && page === 1 && !items.some((item) => item.id === projection.id))
          items.push(projection);
      } else if (command.operation === "update") {
        if (!command.projection) continue;
        const existing = items.find((item) => item.id === command.paymentId);
        if (
          existing &&
          command.status === "confirmed" &&
          existing.version >= command.projection.version
        )
          continue;
        if (
          existing &&
          command.status !== "confirmed" &&
          command.base &&
          existing.version > command.base.version
        )
          continue;
        items = items.filter((item) => item.id !== command.paymentId);
        if (matches(command.projection) && page === 1) items.push(command.projection);
      } else if (command.operation === "delete") {
        items = items.filter((item) => item.id !== command.paymentId);
      }
    }
    const ordering = sort.length ? sort : [{ key: "paidAt", direction: "desc" as const }];
    items.sort((left, right) => {
      for (const descriptor of ordering) {
        const a = left[descriptor.key as keyof PaymentHistoryItem];
        const b = right[descriptor.key as keyof PaymentHistoryItem];
        const compared =
          typeof a === "number" && typeof b === "number"
            ? a - b
            : String(a ?? "").localeCompare(String(b ?? ""), "ru");
        if (compared) return descriptor.direction === "asc" ? compared : -compared;
      }
      return 0;
    });
    return {
      ...data,
      items: items.slice(0, data.pageSize),
      totalCount: Math.max(0, data.totalCount + items.length - data.items.length),
    };
  })();
  const canEditRow = (payment: PaymentHistoryItem) => {
    if (!canCorrect || staff?.role === "superuser") return canCorrect;
    const paidDate = moscowDate(payment.paidAt);
    const today = moscowDate(new Date());
    if (staff?.role === "administrator" && paidDate !== today) return false;
    if (correctGrant?.timeScope === "today") return paidDate === today;
    if (correctGrant?.timeScope === "currentMonth")
      return paidDate.slice(0, 7) === today.slice(0, 7);
    return true;
  };
  const canDeleteRow = (payment: PaymentHistoryItem) => {
    if (!canDelete || staff?.role === "superuser") return canDelete;
    const scope = staff?.permissions.find(
      (entry) => entry.permission === "paymentDelete",
    )?.timeScope;
    const paidDate = moscowDate(payment.paidAt);
    const today = moscowDate(new Date());
    if (scope === "today") return paidDate === today;
    if (scope === "currentMonth") return paidDate.slice(0, 7) === today.slice(0, 7);
    return true;
  };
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
    ...(canCorrect || canDelete
      ? ([
          {
            key: "actions",
            title: "Действия",
            render: (item: PaymentHistoryItem) => (
              <div className={recordStyles.rowActions}>
                {canEditRow(item) ? (
                  <button
                    type="button"
                    title="Редактировать платёж"
                    aria-label={`Редактировать платёж от ${dateFormat.format(new Date(item.paidAt))}`}
                    data-guide-target="payment-edit"
                    onClick={() => {
                      setEditOptions(null);
                      setEditError(null);
                      setEditingOwner(staff?.staffId ?? null);
                      setEditQuery({ q: "", serviceId: "", paidAt: "" });
                      setEditingPayment(item);
                    }}
                  >
                    <Icon name="edit" size={18} />
                  </button>
                ) : null}
                {canDeleteRow(item) ? (
                  <PaperConfirm
                    trigger={
                      <button
                        type="button"
                        title="Удалить платёж"
                        className={recordStyles.danger}
                        aria-label={`Удалить платёж от ${dateFormat.format(new Date(item.paidAt))}`}
                        data-guide-target="payment-delete"
                      >
                        <Icon name="trash" size={18} />
                      </button>
                    }
                    title="Удалить платёж?"
                    confirmLabel="Удалить"
                    loading={deletingPaymentId === item.id}
                    onConfirm={(close) => {
                      const commandId = deleteCommands.current.get(item.id) ?? uuidv7();
                      deleteCommands.current.set(item.id, commandId);
                      setMutationError(null);
                      setDeletingPaymentId(item.id);
                      const command = {
                        paymentId: item.id,
                        commandId,
                        expectedVersion: item.version,
                      };
                      const deletion = offline.ready
                        ? offline.enqueueDelete(command, item)
                        : status === "authenticated" && online
                          ? request(
                              (api, signal) => deletePayment(api, signal, item.id, command),
                              new AbortController().signal,
                            )
                          : Promise.reject(
                              new Error("Офлайн-очередь платежей недоступна на этом устройстве."),
                            );
                      void deletion
                        .then(() => {
                          deleteCommands.current.delete(item.id);
                          close();
                          reload();
                        })
                        .catch((failure) => {
                          if (isAbortError(failure)) return;
                          const apiError = toApiError(failure);
                          if (!apiError.transient) deleteCommands.current.delete(item.id);
                          setMutationError(apiError.message);
                        })
                        .finally(() => setDeletingPaymentId(null));
                    }}
                  >
                    Платёж будет удалён из истории, действие попадёт в аудит.
                  </PaperConfirm>
                ) : null}
              </div>
            ),
          },
        ] as DataViewColumn<PaymentHistoryItem>[])
      : []),
  ];
  const filterCount = Number(Boolean(serviceId)) + Number(Boolean(from || to));
  const showEditor =
    editingOwner === staff?.staffId &&
    canRead &&
    canCorrect &&
    (status === "authenticated" || status === "offline") &&
    editingPayment !== null;
  if (!canRead && !canRecord)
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
        {canRecord ? (
          <PaperButton
            variant="primary"
            icon={<Icon name="plus" />}
            data-guide-target="payment-create"
            onClick={() => void openCreate()}
          >
            Создать платёж
          </PaperButton>
        ) : null}
      </header>
      {status === "offline" || !online ? (
        <p role="status">
          Нет подключения к серверу. История может содержать только сохранённые страницы, а
          локальные изменения показываются поверх них.
        </p>
      ) : null}
      {!canRead ? (
        <p role="status">
          История платежей доступна только при наличии доступа к финансовым данным.
        </p>
      ) : null}
      {canRead ? (
        <div data-guide-target="payments-list">
          <CollectionDataView
            ariaLabel="История платежей"
            columns={columns}
            items={dataOwner === staff?.staffId ? (projectedPage?.items ?? []) : []}
            rowKey={(item) => item.id}
            total={dataOwner === staff?.staffId ? (projectedPage?.totalCount ?? 0) : 0}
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
                <label htmlFor={`${filterId}-service`}>
                  Услуга
                  <PaperSelect
                    id={`${filterId}-service`}
                    aria-label="Фильтр по услуге"
                    value={serviceId || "all"}
                    onValueChange={(value) => {
                      setServiceId(value === "all" ? "" : value);
                      setPage(1);
                    }}
                    options={[
                      { value: "all", label: "Все услуги" },
                      ...((optionsOwner === staff?.staffId ? options?.services : [])?.map(
                        (service) => ({ value: service.id, label: service.name }),
                      ) ?? []),
                    ]}
                  />
                </label>
                <label className={styles.periodFilter} htmlFor={`${filterId}-period`}>
                  Период
                  <DateRangeInput
                    id={`${filterId}-period`}
                    aria-label="Период платежей"
                    value={{ from: from || null, to: to || null }}
                    onChange={(value) => {
                      setFrom(value.from ?? "");
                      setTo(value.to ?? "");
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
              <>
                <PaperTooltip title="Помощь">
                  <PaperButton
                    aria-label="Помощь"
                    icon={<Icon name="help" />}
                    onClick={() => training.openPaymentGuide()}
                  />
                </PaperTooltip>
                <PaperTooltip title="Обновить">
                  <PaperButton
                    aria-label="Обновить"
                    icon={<Icon name="refresh" />}
                    onClick={reload}
                    disabled={loading}
                  />
                </PaperTooltip>
              </>
            }
            loading={loading}
            error={error}
            emptyDescription={search || filterCount ? "Ничего не найдено" : "Платежей пока нет"}
          />
        </div>
      ) : null}
      {offline.commands.length ? (
        <section className={styles.queue} aria-label="Очередь платежей">
          <h2>Изменения на устройстве</h2>
          {offline.commands.map((command) => (
            <div key={command.commandId} className={styles.queueItem}>
              <p>
                {command.operation === "create"
                  ? "Создание платежа"
                  : command.operation === "update"
                    ? "Изменение платежа"
                    : "Удаление платежа"}
                .{" "}
                {command.error ??
                  (command.status === "pending" ? "Ожидает отправки." : "Проверьте изменение.")}
              </p>
              {command.status !== "pending" ? (
                <div className={recordStyles.footer}>
                  <PaperButton
                    disabled={status !== "authenticated"}
                    onClick={() => void offline.retry(command.commandId)}
                  >
                    Повторить
                  </PaperButton>
                  <PaperConfirm
                    title="Отказаться от изменения платежа?"
                    confirmLabel="Отказаться"
                    trigger={<PaperButton variant="danger">Отказаться</PaperButton>}
                    onConfirm={(close) => void offline.discard(command.commandId).then(close)}
                  />
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      <PaymentCreateDrawer
        open={createOpen}
        clientSearchAvailable={canSearchClients}
        clientOptions={clientOptions}
        clientOptionsHasMore={clientOptionsHasMore}
        clientOptionsLoading={clientOptionsLoading}
        clientOptionsError={clientOptionsError}
        paymentOptions={createOptions}
        paymentOptionsLoading={createOptionsLoading}
        paymentOptionsError={createOptionsError}
        canSave={canRecord && canSearchClients}
        saving={savingCreate}
        initialDraft={createDraft}
        onSearchClients={setClientQuery}
        onLoadPaymentOptions={loadClientPaymentOptions}
        onDraftChange={changeCreateDraft}
        onDraftClear={clearCreateDraft}
        onSave={saveCreatePayment}
        onClose={() => setCreateOpen(false)}
      />
      {showEditor ? (
        <PaymentEditorDrawer
          payment={editingPayment}
          options={editOptions}
          loading={editLoading}
          error={editError}
          saving={savingEdit}
          adminTodayOnly={staff?.role === "administrator"}
          dateScope={staff?.role === "superuser" ? "any" : (correctGrant?.timeScope ?? "any")}
          onReload={() => {
            setEditLoading(true);
            editReload.abort();
            setEditReload(new AbortController());
          }}
          onClose={() => {
            if (savingEdit) return;
            setEditingPayment(null);
            setEditingOwner(null);
            setEditOptions(null);
            setEditLoading(false);
            setEditQuery({ q: "", serviceId: "", paidAt: "" });
          }}
          onSearchClients={(q, values) =>
            setEditQuery({ q, serviceId: values.serviceId, paidAt: values.paidAt })
          }
          onQuoteRequest={(values: PaymentEditorValues) =>
            setEditQuery((current) => ({
              ...current,
              serviceId: values.serviceId,
              paidAt: values.paidAt,
            }))
          }
          onSave={async (command) => {
            if (!editingPayment) return;
            const paymentId = editingPayment.id;
            const ownerId = editingOwner;
            const controller = new AbortController();
            setSavingEdit(true);
            try {
              const base = editingPayment;
              const client = editOptions?.clientOptions.find(
                (entry) => entry.id === command.clientId,
              );
              const service = editOptions?.services.find((entry) => entry.id === command.serviceId);
              const unitPrice = command.expectedUnitPrice ?? base.unitPrice;
              const projection: PaymentHistoryItem = {
                ...base,
                version: base.version + 1,
                clientId: command.clientId,
                clientName: client?.name ?? base.clientName,
                serviceId: command.serviceId,
                serviceName: service?.name ?? base.serviceName,
                quantity: command.quantity,
                unitPrice,
                amount:
                  command.expectedUnitPrice !== null && command.quantity !== null
                    ? (Math.round(command.expectedUnitPrice * 100) * command.quantity) / 100
                    : base.amount,
                paidAt: command.paidAt,
                comment: command.comment || null,
              };
              if (offline.ready) await offline.enqueueUpdate(command, base, projection);
              else
                await request(
                  (api, signal) => updatePayment(api, signal, paymentId, command),
                  controller.signal,
                );
              if (
                editingPaymentRef.current?.id === paymentId &&
                editingOwnerRef.current === ownerId
              ) {
                setEditingPayment(null);
                setEditingOwner(null);
                setEditOptions(null);
              }
              reload();
            } finally {
              setSavingEdit(false);
            }
          }}
        />
      ) : null}
    </div>
  );
}
