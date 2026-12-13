import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useBlocker } from "react-router";
import {
  clientName,
  type DirectoryClient,
  type DirectoryContact,
  type DirectoryOptions,
  type DirectoryPage,
  type DirectoryQuery,
  initialDirectoryQuery,
} from "@/entities/client-directory";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import {
  canAccessBalanceTransfers,
  ClientBalanceTransfersPanel,
  useClientBalanceTransfers,
} from "@/features/client-balance-transfers";
import {
  type ClientPaymentPage,
  ClientPaymentsPanel,
  type NewPaymentCommand,
  type PaymentOptions,
} from "@/features/client-payments";
import {
  acknowledgeNewClientAttempt,
  type ClientCardDraft,
  ClientEditorDrawer,
  ClientNotesSection,
  createClientCard,
  getClientCard,
  getClientNotes,
  prepareNewClientAttempt,
  restoreClientCard,
  updateClientCard,
  updateClientNotes,
} from "@/features/edit-client";
import { useEmployeeTraining } from "@/features/employee-training";
import { usePaymentOffline } from "@/features/payment-offline";
import { ApiError, isAbortError, subscribeDataChanges, toApiError } from "@/shared/api";
import { readContactIcon } from "@/shared/lib/contact-icons";
import { contactHref } from "@/shared/lib/contact-links";
import { uuidv7 } from "@/shared/lib/uuidv7";
import {
  DataView as CollectionDataView,
  type DataViewColumn,
  type DataViewSort,
} from "@/shared/ui/data-view";
import { Icon } from "@/shared/ui/Icon";
import { LoadingState } from "@/shared/ui/loading";
import {
  SnapshotLabel,
  useErrorNotification,
  useOfflineNotifications,
} from "@/shared/ui/notifications";
import { PaperBadge, PaperButton, PaperDrawer, PaperSelect, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import {
  cardCacheKey,
  directoryCacheKey,
  optionsCacheKey,
  useClientServerCache,
} from "../model/useClientServerCache";
import styles from "./clients.module.css";

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "medium",
  timeStyle: "short",
});
const birthdayFormat = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", dateStyle: "medium" });
const balanceMoneyFormat = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const balanceDetailMoneyFormat = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function ClientNotice({
  title,
  description,
  id,
  tone = "info",
}: {
  title: ReactNode;
  description?: ReactNode;
  id?: string;
  tone?: "info" | "warning";
}) {
  return (
    <div id={id} className={styles.notice} role={tone === "warning" ? "alert" : "status"}>
      <p>{title}</p>
      {description ? <p>{description}</p> : null}
    </div>
  );
}

function Contact({ contact }: { contact: DirectoryContact }) {
  const href = contactHref(contact);
  return (
    <div className={styles["directory-contact"]}>
      <span className={styles["directory-contact-kind"]}>
        <Icon name={readContactIcon(contact.icon, contact.format)} size={18} />
        {contact.kindName}
        {contact.isPrimary ? " · основной" : ""}
      </span>
      {href ? (
        <a
          href={href}
          {...(/^https?:/.test(href) ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        >
          {contact.value}
        </a>
      ) : (
        <span>{contact.value}</span>
      )}
      {contact.comment && (
        <span className={styles["directory-contact-comment"]}>{contact.comment}</span>
      )}
    </div>
  );
}

function QuickActions({
  client,
  canWrite,
  canReadSchedule,
  onOpen,
  onEdit,
}: {
  client: DirectoryClient;
  canWrite: boolean;
  canReadSchedule: boolean;
  onOpen: () => void;
  onEdit: () => void;
}) {
  return (
    <div className={recordStyles.rowActions}>
      <PaperTooltip title="Открыть карточку">
        <button
          data-paper-icon-button=""
          type="button"
          aria-label={`Открыть карточку: ${clientName(client)}`}
          onClick={onOpen}
        >
          <Icon name="profile" />
        </button>
      </PaperTooltip>
      {canWrite ? (
        <PaperTooltip title="Изменить карточку">
          <button
            data-paper-icon-button=""
            type="button"
            aria-label={`Изменить карточку: ${clientName(client)}`}
            onClick={onEdit}
          >
            <Icon name="edit" />
          </button>
        </PaperTooltip>
      ) : null}
      {canReadSchedule ? (
        <PaperTooltip title="Расписание">
          <Link
            data-paper-icon-button=""
            to={`/calendar?client=${encodeURIComponent(client.id)}`}
            aria-label={`Расписание: ${clientName(client)}`}
          >
            <Icon name="calendar" />
          </Link>
        </PaperTooltip>
      ) : null}
    </div>
  );
}

function UnknownValue({ label }: { label: string }) {
  return (
    <PaperTooltip title={label}>
      <span className={styles["directory-unknown"]} role="img" aria-label={label}>
        —
      </span>
    </PaperTooltip>
  );
}

function directorySort(value: string): DataViewSort[] {
  return value.split(",").flatMap((part) => {
    const [key, direction] = part.split(":");
    return key !== undefined &&
      ["name", "status", "lastAttended", "nextAppointment"].includes(key) &&
      (direction === "asc" || direction === "desc")
      ? [{ key, direction }]
      : [];
  });
}

function sameCardState(left: DirectoryClient, right: DirectoryClient): boolean {
  return (
    JSON.stringify({
      firstName: left.firstName,
      lastName: left.lastName,
      middleName: left.middleName,
      birthdate: left.birthdate,
      sourceId: left.sourceId,
      contacts: left.contacts.map(({ id, kindId, value, comment, isPrimary }) => ({
        id,
        kindId,
        value,
        comment,
        isPrimary,
      })),
    }) ===
    JSON.stringify({
      firstName: right.firstName,
      lastName: right.lastName,
      middleName: right.middleName,
      birthdate: right.birthdate,
      sourceId: right.sourceId,
      contacts: right.contacts.map(({ id, kindId, value, comment, isPrimary }) => ({
        id,
        kindId,
        value,
        comment,
        isPrimary,
      })),
    })
  );
}

function permissionAllowed(
  staff: ReturnType<typeof useStaffSession>["staff"],
  name: string,
  dataScope?: "available" | "own",
  timeScopes?: readonly ("any" | "today" | "currentMonth")[],
): boolean {
  const grant = staff?.permissions.find((entry) => entry.permission === name);
  return Boolean(
    grant?.allowed === true &&
      (dataScope === undefined || grant.dataScope === dataScope) &&
      (timeScopes === undefined ||
        timeScopes.includes(grant.timeScope as "any" | "today" | "currentMonth")),
  );
}

type BalanceTransfers = ReturnType<typeof useClientBalanceTransfers>;

export function ClientsPage({ balanceTransfers }: { balanceTransfers?: BalanceTransfers } = {}) {
  const { staff } = useStaffSession();
  if (!staff) return null;
  return balanceTransfers ? (
    <ClientDirectory key={staff.staffId} balanceTransfers={balanceTransfers} />
  ) : (
    <StandaloneClientDirectory key={staff.staffId} />
  );
}

function StandaloneClientDirectory() {
  const balanceTransfers = useClientBalanceTransfers();
  return <ClientDirectory balanceTransfers={balanceTransfers} />;
}

function ClientDirectory({ balanceTransfers }: { balanceTransfers: BalanceTransfers }) {
  const { request, staff } = useStaffSession();
  const paymentsOffline = usePaymentOffline();
  const paymentRevisionRef = useRef(paymentsOffline.revision);
  paymentRevisionRef.current = paymentsOffline.revision;
  const {
    readClientHistory,
    readCreateOptions,
    projectClientHistory,
    enqueueCreate,
    hasPendingClientCommands,
  } = paymentsOffline;
  const offlineStorage = useOfflineStorage();
  const {
    directory: loadDirectory,
    options: loadOptions,
    card: loadCard,
    states: cacheStates,
    getReadState,
  } = useClientServerCache();
  const operationScope = useRef(new AbortController());
  const paymentOptionsRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const scope = new AbortController();
    operationScope.current = scope;
    return () => scope.abort();
  }, []);
  const { openClientGuide } = useEmployeeTraining();
  const [query, setQuery] = useState<DirectoryQuery>(initialDirectoryQuery);
  const [data, setData] = useState<DirectoryPage | null>(null);
  const [options, setOptions] = useState<DirectoryOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [reload, setReload] = useState(() => new AbortController());
  const [selected, setSelected] = useState<DirectoryClient | null>(null);
  const [clientCard, setClientCard] = useState<DirectoryClient | null>(null);
  const [clientCardLoading, setClientCardLoading] = useState(false);
  const [clientCardError, setClientCardError] = useState<string | null>(null);
  const [cardReloadKey, setCardReloadKey] = useState(0);
  const [paymentPage, setPaymentPage] = useState<ClientPaymentPage | null>(null);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentOptions, setPaymentOptions] = useState<PaymentOptions | null>(null);
  const [paymentOptionsLoading, setPaymentOptionsLoading] = useState(false);
  const [paymentReload, setPaymentReload] = useState(() => new AbortController());
  const [paymentPending, setPaymentPending] = useState(false);
  const paymentPendingRef = useRef(false);
  const navigationBlocker = useBlocker(paymentPending);
  const [editorMode, setEditorMode] = useState<"create" | "edit" | null>(null);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorStale, setEditorStale] = useState(false);
  const [editorResetKey, setEditorResetKey] = useState(0);
  const [newClientDraftSavedKey, setNewClientDraftSavedKey] = useState(0);
  const [unconfirmedCreate, setUnconfirmedCreate] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState(false);
  const [notes, setNotes] = useState<string | null>(null);
  const [noteHistory, setNoteHistory] = useState<
    Awaited<ReturnType<typeof getClientNotes>>["history"]
  >([]);
  const [notesForClient, setNotesForClient] = useState<string | null>(null);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [notesResetKey, setNotesResetKey] = useState(0);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const queryRef = useRef(query);
  const dataRef = useRef(data);
  const selectedIdRef = useRef(selected?.id ?? null);
  const cardReloadKeyRef = useRef(cardReloadKey);
  const notesSaveClientId = useRef<string | null>(null);
  const editorReloadClientId = useRef<string | null>(null);
  const restoreClientId = useRef<string | null>(null);
  const editorModeRef = useRef(editorMode);
  const latestDataRequest = useRef(0);
  const optionsRequestVersion = useRef(0);
  const backgroundRequest = useRef<AbortController | null>(null);
  const silentQueryRef = useRef<string | null>(null);
  const editorBase = useRef<DirectoryClient | null>(null);
  const editorRequest = useRef<AbortController | null>(null);
  const editorReloadRequest = useRef<AbortController | null>(null);
  const editorCommand = useRef<{ signature: string; commandId: string; clientId: string } | null>(
    null,
  );
  const notesCommand = useRef<{ signature: string; commandId: string } | null>(null);
  const restoreCommand = useRef<{ clientId: string; commandId: string } | null>(null);
  const notesSaveRequest = useRef<AbortController | null>(null);
  const notesSaveVersion = useRef(0);
  const canReadNotesRef = useRef(false);
  const restoreRequest = useRef<AbortController | null>(null);
  queryRef.current = query;
  dataRef.current = data;
  selectedIdRef.current = selected?.id ?? null;
  paymentPendingRef.current = paymentPending;
  cardReloadKeyRef.current = cardReloadKey;
  editorModeRef.current = editorMode;
  const filterId = useId();
  const retryDirectory = useCallback(() => {
    setReload((current) => {
      current.abort();
      return new AbortController();
    });
  }, []);
  const retryOptions = useCallback(() => {
    setOptionsError(null);
    retryDirectory();
  }, [retryDirectory]);
  const retryCard = useCallback(() => setCardReloadKey((key) => key + 1), []);
  useEffect(() => {
    window.addEventListener("online", retryDirectory);
    return () => window.removeEventListener("online", retryDirectory);
  }, [retryDirectory]);
  useErrorNotification(data ? error : null, {
    title: "Не удалось загрузить клиентов",
    retry: retryDirectory,
  });
  useErrorNotification(optionsError, {
    title: "Не удалось загрузить источники",
    retry: retryOptions,
  });
  useErrorNotification(clientCardError, {
    title: "Не удалось загрузить карточку клиента",
    retry: retryCard,
  });
  const permission = staff?.permissions.find((entry) => entry.permission === "clientsRead");
  const allowed = permission?.allowed === true;
  const supportedScope =
    (permission?.dataScope === "available" || permission?.dataScope === "own") &&
    permission.timeScope === "any";
  const canWrite =
    allowed &&
    supportedScope &&
    permissionAllowed(staff, "clientsWrite", "available", ["any", "today", "currentMonth"]);
  const canReadNotes =
    allowed && supportedScope && permissionAllowed(staff, "clientNotesRead", "available", ["any"]);
  const canWriteNotes =
    allowed &&
    supportedScope &&
    permissionAllowed(staff, "clientNotesWrite", "available", ["any", "today", "currentMonth"]);
  canReadNotesRef.current = canReadNotes;
  const canReadPayments = permissionAllowed(staff, "financeRead", "available", ["any"]);
  const canReadSchedule =
    staff?.permissions.some((grant) => grant.permission === "scheduleRead" && grant.allowed) ===
    true;
  const canTransferBalance = canAccessBalanceTransfers(staff);
  const paymentRecordGrant = staff?.permissions.find(
    (entry) => entry.permission === "paymentRecord",
  );
  const canRecordPayments =
    paymentRecordGrant?.allowed === true &&
    paymentRecordGrant.dataScope === "available" &&
    (paymentRecordGrant.timeScope === "any" ||
      paymentRecordGrant.timeScope === "today" ||
      paymentRecordGrant.timeScope === "currentMonth");
  const adminPaymentDateOnly = staff?.role === "administrator";

  function updatePaymentPending(pending: boolean) {
    paymentPendingRef.current = pending;
    setPaymentPending(pending);
  }

  useEffect(() => {
    if (!paymentPending) return;
    const preventClose = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventClose);
    return () => window.removeEventListener("beforeunload", preventClose);
  }, [paymentPending]);

  useEffect(() => {
    if (paymentPending && navigationBlocker.state === "blocked") {
      navigationBlocker.reset();
    }
  }, [paymentPending, navigationBlocker]);

  useEffect(() => {
    if (allowed && supportedScope && canWrite) return;
    editorRequest.current?.abort();
    editorRequest.current = null;
    editorReloadRequest.current?.abort();
    editorReloadRequest.current = null;
    setClientCardLoading(false);
    restoreRequest.current?.abort();
    restoreRequest.current = null;
    editorBase.current = null;
    editorCommand.current = null;
    setEditorMode(null);
    setEditorSaving(false);
    setRestoreBusy(false);
    setEditorError(null);
    setEditorStale(false);
  }, [allowed, supportedScope, canWrite]);

  useEffect(() => {
    if (canReadNotes) return;
    notesSaveRequest.current?.abort();
    notesSaveRequest.current = null;
    notesSaveVersion.current += 1;
    setNotesSaving(false);
  }, [canReadNotes]);

  useEffect(() => {
    if (!allowed || !supportedScope) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reload.signal]);
    const requestVersion = ++optionsRequestVersion.current;
    setOptionsError(null);
    void loadOptions(signal)
      .then((result) => {
        if (!signal.aborted && requestVersion === optionsRequestVersion.current) setOptions(result);
      })
      .catch((failure: unknown) => {
        if (
          !signal.aborted &&
          requestVersion === optionsRequestVersion.current &&
          !isAbortError(failure)
        ) {
          setOptions(null);
          setOptionsError(toApiError(failure).message);
        }
      });
    return () => controller.abort();
  }, [allowed, supportedScope, loadOptions, reload]);

  useEffect(() => {
    const clientId = selected?.id;
    const requestReloadKey = cardReloadKey;
    if (!clientId || !allowed || !supportedScope) {
      setClientCard(null);
      setClientCardError(null);
      setClientCardLoading(false);
      setNotes(null);
      setNoteHistory([]);
      setNotesForClient(null);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reload.signal]);
    setClientCardLoading(true);
    setClientCardError(null);
    void loadCard(clientId, signal)
      .then((result) => {
        if (!signal.aborted && requestReloadKey === cardReloadKeyRef.current) {
          setClientCard(result);
          if (editorMode === "edit" && editorBase.current?.id !== result.id) {
            editorBase.current = result;
            setEditorResetKey((key) => key + 1);
          }
        }
      })
      .catch((failure: unknown) => {
        if (
          signal.aborted ||
          requestReloadKey !== cardReloadKeyRef.current ||
          isAbortError(failure)
        )
          return;
        const apiError = toApiError(failure);
        if (apiError.status === 403) {
          setClientCard(null);
          setSelected(null);
          setNotes(null);
          setNoteHistory([]);
          setNotesForClient(null);
          editorRequest.current?.abort();
          editorReloadRequest.current?.abort();
          editorBase.current = null;
          editorCommand.current = null;
          setEditorMode(null);
          setEditorSaving(false);
        }
        setClientCardError(apiError.message);
      })
      .finally(() => {
        if (!signal.aborted && requestReloadKey === cardReloadKeyRef.current)
          setClientCardLoading(false);
      });
    return () => controller.abort();
  }, [selected?.id, allowed, supportedScope, loadCard, reload, cardReloadKey, editorMode]);

  useEffect(() => {
    const clientId = selected?.id;
    if (!clientId || !canReadPayments) {
      setPaymentPage(null);
      setPaymentError(null);
      setPaymentLoading(false);
      return;
    }
    const controller = new AbortController();
    const revision = paymentsOffline.revision;
    const signal = AbortSignal.any([controller.signal, reload.signal, paymentReload.signal]);
    setPaymentPage(null);
    setPaymentLoading(true);
    setPaymentError(null);
    void readClientHistory(clientId, 3, signal)
      .then((page) => {
        if (
          !signal.aborted &&
          selectedIdRef.current === clientId &&
          paymentRevisionRef.current === revision
        )
          setPaymentPage(page);
      })
      .catch((failure: unknown) => {
        if (signal.aborted || isAbortError(failure)) return;
        setPaymentPage(null);
        setPaymentError(toApiError(failure).message);
      })
      .finally(() => {
        if (!signal.aborted) setPaymentLoading(false);
      });
    return () => controller.abort();
  }, [
    selected?.id,
    canReadPayments,
    paymentReload,
    readClientHistory,
    reload,
    paymentsOffline.revision,
  ]);

  useEffect(() => () => paymentOptionsRequest.current?.abort(), []);

  useEffect(() => {
    const clientId = selected?.id;
    const requestReloadKey = cardReloadKey;
    if (!clientId || !canReadNotes) {
      setNotes(null);
      setNoteHistory([]);
      setNotesForClient(null);
      setNotesError(null);
      setNotesLoading(false);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reload.signal]);
    setNotesLoading(true);
    setNotesError(null);
    void request((api, requestSignal) => getClientNotes(api, requestSignal, clientId), signal)
      .then((result) => {
        if (signal.aborted || requestReloadKey !== cardReloadKeyRef.current) return;
        setNotes(result.notes);
        setNoteHistory(result.history);
        setNotesForClient(clientId);
      })
      .catch((failure: unknown) => {
        if (
          signal.aborted ||
          requestReloadKey !== cardReloadKeyRef.current ||
          isAbortError(failure)
        )
          return;
        const apiError = toApiError(failure);
        if (apiError.status === 403) {
          setNotes(null);
          setNoteHistory([]);
          setNotesForClient(null);
          notesSaveRequest.current?.abort();
          notesSaveRequest.current = null;
          notesSaveVersion.current += 1;
          setNotesSaving(false);
        }
        setNotesError(apiError.message);
      })
      .finally(() => {
        if (!signal.aborted && requestReloadKey === cardReloadKeyRef.current)
          setNotesLoading(false);
      });
    return () => controller.abort();
  }, [selected?.id, canReadNotes, request, reload, cardReloadKey]);

  useEffect(() => {
    const selectedClientId = selected?.id ?? null;
    if (notesSaveClientId.current !== selectedClientId) {
      notesSaveRequest.current?.abort();
      notesSaveRequest.current = null;
      notesSaveClientId.current = null;
      notesSaveVersion.current += 1;
      setNotesSaving(false);
    }
    return () => {
      notesSaveRequest.current?.abort();
      notesSaveVersion.current += 1;
    };
  }, [selected?.id]);

  useEffect(() => {
    const selectedClientId = selected?.id ?? null;
    if (editorReloadClientId.current !== selectedClientId) {
      editorReloadRequest.current?.abort();
      editorReloadRequest.current = null;
      editorReloadClientId.current = null;
      setClientCardLoading(false);
    }
    if (restoreClientId.current !== selectedClientId) {
      restoreRequest.current?.abort();
      restoreRequest.current = null;
      restoreClientId.current = null;
      setRestoreBusy(false);
    }
  }, [selected?.id]);

  useEffect(() => {
    if (canReadNotes) return;
    setNotes(null);
    setNoteHistory([]);
    setNotesForClient(null);
    setNotesError(null);
  }, [canReadNotes]);

  useEffect(() => {
    const background = silentQueryRef.current === JSON.stringify(query) && dataRef.current !== null;
    if (background) silentQueryRef.current = null;
    else setError(null);
    if (!allowed || !supportedScope) {
      setData(null);
      setOptions(null);
      setSelected(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, reload.signal]);
    backgroundRequest.current?.abort();
    if (!background) setLoading(true);
    const timer = window.setTimeout(
      () => {
        const requestVersion = ++latestDataRequest.current;
        void loadDirectory(query, signal)
          .then((result) => {
            if (signal.aborted || requestVersion !== latestDataRequest.current) return;
            if (
              (result.totalPages > 0 && query.page > result.totalPages) ||
              (result.totalPages === 0 && query.page !== 1)
            ) {
              const page = result.totalPages > 0 ? result.totalPages : 1;
              if (background) silentQueryRef.current = JSON.stringify({ ...query, page });
              setQuery((previous) => ({ ...previous, page }));
              return;
            }
            setData(result);
            setError(null);
            const snapshot = getReadState(result);
            if (snapshot?.source === "server") {
              for (const client of result.items) {
                if (balanceTransfers.pendingClientIds.has(client.id))
                  void balanceTransfers.acknowledgeFreshSnapshot(
                    client.id,
                    snapshot.requestStartedAt,
                  );
              }
            }
          })
          .catch((failure: unknown) => {
            if (
              !signal.aborted &&
              requestVersion === latestDataRequest.current &&
              !isAbortError(failure)
            ) {
              const apiError = toApiError(failure);
              if (apiError.status === 403) {
                setData(null);
                setOptions(null);
                setSelected(null);
                editorRequest.current?.abort();
                editorReloadRequest.current?.abort();
                editorBase.current = null;
                editorCommand.current = null;
                setEditorMode(null);
                setEditorSaving(false);
              }
              setError(apiError.message);
            }
          })
          .finally(() => {
            if (!signal.aborted && requestVersion === latestDataRequest.current) setLoading(false);
          });
      },
      background ? 0 : 250,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    allowed,
    supportedScope,
    query,
    reload,
    loadDirectory,
    getReadState,
    balanceTransfers.pendingClientIds,
    balanceTransfers.acknowledgeFreshSnapshot,
  ]);

  useEffect(() => {
    if (!allowed || !supportedScope) return;
    let active = true;
    let refreshPending = false;
    const refresh = () => {
      if (!active) return;
      if (backgroundRequest.current) {
        refreshPending = true;
        return;
      }
      const requestQuery = queryRef.current;
      const controller = new AbortController();
      backgroundRequest.current = controller;
      const requestVersion = ++latestDataRequest.current;
      const optionsVersion = ++optionsRequestVersion.current;
      void Promise.allSettled([
        loadDirectory(requestQuery, controller.signal),
        loadOptions(controller.signal),
      ])
        .then(([directory, sources]) => {
          if (controller.signal.aborted || requestVersion !== latestDataRequest.current) return;
          if (directory.status === "fulfilled") {
            const result = directory.value;
            if (
              (result.totalPages > 0 && requestQuery.page > result.totalPages) ||
              (result.totalPages === 0 && requestQuery.page !== 1)
            ) {
              const page = result.totalPages > 0 ? result.totalPages : 1;
              silentQueryRef.current = JSON.stringify({ ...requestQuery, page });
              setQuery((previous) => ({ ...previous, page }));
            } else {
              setData(result);
              setLoading(false);
              setError(null);
              if (selectedIdRef.current) setCardReloadKey((key) => key + 1);
              setSelected((previous) =>
                previous
                  ? (result.items.find((client) => client.id === previous.id) ??
                    (paymentPendingRef.current || editorModeRef.current === "edit"
                      ? previous
                      : null))
                  : null,
              );
              const snapshot = getReadState(result);
              if (snapshot?.source === "server") {
                for (const client of result.items) {
                  if (balanceTransfers.pendingClientIds.has(client.id))
                    void balanceTransfers.acknowledgeFreshSnapshot(
                      client.id,
                      snapshot.requestStartedAt,
                    );
                }
              }
            }
          } else {
            const apiError = toApiError(directory.reason);
            if (apiError.status === 403) {
              setData(null);
              setSelected(null);
            }
            setError(apiError.message);
            setLoading(false);
          }
          if (sources.status === "fulfilled" && optionsVersion === optionsRequestVersion.current) {
            setOptions(sources.value);
            setOptionsError(null);
          } else if (
            sources.status === "rejected" &&
            optionsVersion === optionsRequestVersion.current &&
            toApiError(sources.reason).status === 403
          ) {
            setOptions(null);
          }
          // Transient background failures keep the last successful list and sources visible.
        })
        .catch((failure: unknown) => {
          if (controller.signal.aborted || requestVersion !== latestDataRequest.current) return;
          const apiError = toApiError(failure);
          if (apiError.status === 403) {
            setData(null);
            setOptions(null);
            setSelected(null);
            editorRequest.current?.abort();
            editorReloadRequest.current?.abort();
            editorBase.current = null;
            editorCommand.current = null;
            setEditorMode(null);
            setEditorSaving(false);
          }
          setError(apiError.message);
          setLoading(false);
        })
        .finally(() => {
          if (backgroundRequest.current === controller) backgroundRequest.current = null;
          if (active && refreshPending) {
            refreshPending = false;
            refresh();
          }
        });
    };
    const unsubscribe = subscribeDataChanges(refresh);
    return () => {
      active = false;
      unsubscribe();
      backgroundRequest.current?.abort();
    };
  }, [
    allowed,
    supportedScope,
    loadDirectory,
    loadOptions,
    getReadState,
    balanceTransfers.pendingClientIds,
    balanceTransfers.acknowledgeFreshSnapshot,
  ]);

  const refresh = () => {
    retryDirectory();
  };
  function change(patch: Partial<DirectoryQuery>) {
    setQuery((current) => ({ ...current, ...patch, page: 1 }));
  }
  const filterCount =
    Number(Boolean(query.q)) +
    Number(query.archive !== "active") +
    Number(Boolean(query.sourceId) || query.withoutSource);

  function beginCreate() {
    editorCommand.current = null;
    editorReloadRequest.current?.abort();
    editorReloadRequest.current = null;
    setClientCardLoading(false);
    editorBase.current = null;
    setEditorError(null);
    setEditorStale(false);
    setDuplicateWarning(false);
    setEditorMode("create");
  }

  function beginEdit(client: DirectoryClient) {
    editorCommand.current = null;
    editorReloadRequest.current?.abort();
    editorReloadRequest.current = null;
    setClientCardLoading(false);
    editorBase.current = clientCard?.id === client.id ? clientCard : null;
    setSelected(client);
    setEditorError(null);
    setEditorStale(false);
    setDuplicateWarning(false);
    setEditorMode("edit");
  }

  function closeEditor() {
    if (editorSaving) return;
    editorRequest.current?.abort();
    editorReloadRequest.current?.abort();
    editorReloadRequest.current = null;
    setClientCardLoading(false);
    restoreRequest.current?.abort();
    restoreRequest.current = null;
    editorCommand.current = null;
    editorBase.current = null;
    setEditorMode(null);
    setEditorError(null);
    setEditorStale(false);
  }

  async function saveEditor(draft: ClientCardDraft, ownsCreationLock = false): Promise<void> {
    const scope = operationScope.current.signal;
    if (scope.aborted) return;
    const mode = editorMode;
    const original = editorBase.current;
    if (!mode || (mode === "edit" && !original)) return;
    if (mode === "create" && offlineStorage?.status === "unlocked" && !ownsCreationLock) {
      if (!navigator.locks?.request) {
        setEditorError(
          "Для безопасного сохранения локальных команд нужен браузер с поддержкой блокировок хранилища.",
        );
        return;
      }
      try {
        return await navigator.locks.request(
          `melodytrack.client-create:${staff?.staffId}`,
          { signal: scope },
          () => saveEditor(draft, true),
        );
      } catch (failure) {
        if (!isAbortError(failure))
          setEditorError("Не удалось начать безопасную отправку. Повторите попытку.");
        return;
      }
    }
    const controller = new AbortController();
    editorRequest.current?.abort();
    editorRequest.current = controller;
    const signature = JSON.stringify({ mode, clientId: original?.id ?? null, original, draft });
    if (editorCommand.current?.signature !== signature) {
      editorCommand.current = { signature, commandId: uuidv7(), clientId: uuidv7() };
    }
    let command = editorCommand.current;
    setEditorSaving(true);
    setEditorError(null);
    try {
      if (mode === "create" && offlineStorage) {
        if (offlineStorage.status !== "unlocked")
          throw new ApiError(
            "Локальное хранилище недоступно. Создание клиента временно недоступно.",
          );
        if (offlineStorage.status === "unlocked") {
          const attempt = await prepareNewClientAttempt(offlineStorage, draft);
          command = { ...command, commandId: attempt.commandId, clientId: attempt.clientId };
          editorCommand.current = command;
          setUnconfirmedCreate(true);
        }
      }
      scope.throwIfAborted();
      const result = await request(
        async (api, signal) => {
          if (mode === "create") return createClientCard(api, signal, draft, command);
          if (!original) throw new Error("Missing client snapshot for update.");
          const hasDuplicateContacts = await updateClientCard(
            api,
            signal,
            original,
            draft,
            command.commandId,
          );
          return { client: null, hasDuplicateContacts };
        },
        AbortSignal.any([controller.signal, scope]),
      );
      if (controller.signal.aborted) return;
      if (mode === "create" && offlineStorage?.status === "unlocked") {
        try {
          await acknowledgeNewClientAttempt(offlineStorage, {
            commandId: command.commandId,
            clientId: command.clientId,
            draft,
          });
        } catch {
          setEditorError(
            "Клиент сохранён на сервере, но локальное подтверждение не записано. Повторите отправку: тот же ключ не создаст второго клиента.",
          );
          return;
        }
      }
      if (mode === "create") {
        setUnconfirmedCreate(false);
        setNewClientDraftSavedKey((value) => value + 1);
      }
      setDuplicateWarning(result.hasDuplicateContacts);
      setEditorMode(null);
      editorBase.current = null;
      editorCommand.current = null;
      if (result.client) {
        setSelected(result.client);
        setClientCard(result.client);
      }
      refresh();
    } catch (failure) {
      if (controller.signal.aborted || isAbortError(failure)) return;
      const apiError = toApiError(failure);
      if (
        mode === "create" &&
        offlineStorage?.status === "unlocked" &&
        (apiError.status === 400 || apiError.status === 422)
      ) {
        try {
          await offlineStorage.put(
            `client-create-rejected:${command.commandId}`,
            { schemaVersion: 1, commandId: command.commandId, clientId: command.clientId, draft },
            "conflict",
          );
          await offlineStorage.remove("new-client-command");
          setUnconfirmedCreate(false);
          editorCommand.current = null;
        } catch {
          /* Keep the original command locked when durable cleanup fails. */
        }
      }
      setEditorStale(apiError.status === 409);
      setEditorError(
        apiError.status === 409
          ? "Карточка изменилась после открытия формы. Загрузите актуальные данные, затем повторите ввод."
          : apiError.message,
      );
    } finally {
      if (editorRequest.current === controller) editorRequest.current = null;
      setEditorSaving(false);
    }
  }

  async function reloadEditor() {
    const clientId = editorBase.current?.id ?? selected?.id;
    if (!clientId) return;
    const controller = new AbortController();
    editorReloadRequest.current?.abort();
    editorReloadRequest.current = controller;
    editorReloadClientId.current = clientId;
    setClientCardLoading(true);
    setEditorError(null);
    try {
      const current = await request(
        (api, signal) => getClientCard(api, signal, clientId),
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        editorModeRef.current !== "edit" ||
        selectedIdRef.current !== clientId
      )
        return;
      editorBase.current = current;
      setClientCard(current);
      setEditorStale(false);
      setEditorResetKey((key) => key + 1);
    } catch (failure) {
      if (
        !controller.signal.aborted &&
        !isAbortError(failure) &&
        selectedIdRef.current === clientId
      )
        setEditorError(toApiError(failure).message);
    } finally {
      if (editorReloadRequest.current === controller) {
        editorReloadRequest.current = null;
        editorReloadClientId.current = null;
        setClientCardLoading(false);
      }
    }
  }

  async function saveNotes(value: string | null, expected: string | null) {
    if (!selected || !canWriteNotes) return;
    const clientId = selected.id;
    const controller = new AbortController();
    notesSaveRequest.current?.abort();
    notesSaveRequest.current = controller;
    const saveVersion = ++notesSaveVersion.current;
    const signature = JSON.stringify({ clientId, value, expected });
    if (notesCommand.current?.signature !== signature) {
      notesCommand.current = { signature, commandId: uuidv7() };
    }
    const commandId = notesCommand.current.commandId;
    notesSaveClientId.current = clientId;
    setNotesSaving(true);
    setNotesError(null);
    try {
      await request(
        (api, signal) => updateClientNotes(api, signal, clientId, value, expected, commandId),
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        saveVersion !== notesSaveVersion.current ||
        selectedIdRef.current !== clientId ||
        !canReadNotesRef.current
      )
        return;
      notesCommand.current = null;
      setNotes(value);
      setNotesForClient(clientId);
      setNotesResetKey((key) => key + 1);
      setCardReloadKey((key) => key + 1);
    } catch (failure) {
      if (
        isAbortError(failure) ||
        saveVersion !== notesSaveVersion.current ||
        selectedIdRef.current !== clientId ||
        !canReadNotesRef.current
      )
        return;
      const apiError = toApiError(failure);
      setNotesError(
        apiError.status === 409
          ? "Заметки изменились на сервере. Загрузите актуальную версию и перенесите изменения вручную."
          : apiError.message,
      );
      if (apiError.status === 409) setCardReloadKey((key) => key + 1);
    } finally {
      if (saveVersion === notesSaveVersion.current) {
        if (notesSaveRequest.current === controller) {
          notesSaveRequest.current = null;
          notesSaveClientId.current = null;
        }
        setNotesSaving(false);
      }
    }
  }

  function reloadNotes() {
    setNotesResetKey((key) => key + 1);
    setCardReloadKey((key) => key + 1);
    setNotesError(null);
  }

  async function restoreSelected() {
    if (!selected?.isArchived || !canWrite) return;
    const clientId = selected.id;
    const controller = new AbortController();
    restoreRequest.current?.abort();
    restoreRequest.current = controller;
    restoreClientId.current = clientId;
    if (restoreCommand.current?.clientId !== clientId) {
      restoreCommand.current = { clientId, commandId: uuidv7() };
    }
    const commandId = restoreCommand.current.commandId;
    setRestoreBusy(true);
    setClientCardError(null);
    try {
      await request(
        (api, signal) => restoreClientCard(api, signal, clientId, commandId),
        controller.signal,
      );
      if (controller.signal.aborted || selectedIdRef.current !== clientId) return;
      restoreCommand.current = null;
      refresh();
      setCardReloadKey((key) => key + 1);
    } catch (failure) {
      if (
        !controller.signal.aborted &&
        !isAbortError(failure) &&
        selectedIdRef.current === clientId
      )
        setClientCardError(toApiError(failure).message);
    } finally {
      if (restoreRequest.current === controller) {
        restoreRequest.current = null;
        restoreClientId.current = null;
        setRestoreBusy(false);
      }
    }
  }

  const columns: DataViewColumn<DirectoryClient>[] = (
    [
      {
        key: "name",
        title: "ФИО",
        sortable: true,
        render: (client) => (
          <button
            type="button"
            className={styles["directory-name"]}
            data-guide-target="client-card"
            onClick={() => setSelected(client)}
          >
            {clientName(client)}
          </button>
        ),
      },
      {
        key: "status",
        title: "Статус",
        sortable: true,
        render: (client) =>
          client.isArchived ? (
            <PaperBadge icon="archive" tone="muted">
              Архив
            </PaperBadge>
          ) : null,
      },
      {
        key: "lastAttended",
        title: "Последняя запись",
        sortable: true,
        render: (client) =>
          canReadSchedule && client.lastAttendedAt && client.lastAttendedAppointmentId ? (
            <Link
              className={styles["directory-name"]}
              to={`/calendar?appointment=${encodeURIComponent(client.lastAttendedAppointmentId)}`}
              aria-label={`Последняя запись: ${clientName(client)}, ${dateFormat.format(new Date(client.lastAttendedAt))}`}
            >
              {dateFormat.format(new Date(client.lastAttendedAt))}
            </Link>
          ) : (
            <UnknownValue
              label={canReadSchedule ? "Нет последнего посещения" : "Нет доступа к расписанию"}
            />
          ),
      },
      {
        key: "nextAppointment",
        title: "Следующая запись",
        sortable: true,
        render: (client) =>
          canReadSchedule && client.nextAppointmentAt && client.nextAppointmentId ? (
            <Link
              className={styles["directory-name"]}
              to={`/calendar?appointment=${encodeURIComponent(client.nextAppointmentId)}`}
              aria-label={`Следующая запись: ${clientName(client)}, ${dateFormat.format(new Date(client.nextAppointmentAt))}`}
            >
              {dateFormat.format(new Date(client.nextAppointmentAt))}
            </Link>
          ) : (
            <UnknownValue
              label={canReadSchedule ? "Нет ближайшей записи" : "Нет доступа к расписанию"}
            />
          ),
      },
      {
        key: "balance",
        title: "Баланс",
        render: (client) => {
          if (!canReadPayments) return <UnknownValue label="Нет доступа к финансовым данным" />;
          if (
            hasPendingClientCommands(client.id) ||
            balanceTransfers.pendingClientIds.has(client.id)
          ) {
            return (
              <PaperTooltip title="Баланс ожидает подтверждения операции сервером.">
                <button
                  type="button"
                  className={styles.balanceBadge}
                  aria-label="Баланс ожидает синхронизации"
                  onClick={(event) => event.stopPropagation()}
                >
                  —
                </button>
              </PaperTooltip>
            );
          }
          const balance = client.balance;
          if (!balance) {
            return (
              <PaperTooltip title="Баланс недоступен">
                <button
                  type="button"
                  className={styles.balanceBadge}
                  aria-label="Баланс недоступен"
                  onClick={(event) => event.stopPropagation()}
                >
                  —
                </button>
              </PaperTooltip>
            );
          }
          const tone =
            balance.amount > 0
              ? styles.balancePositive
              : balance.amount < 0
                ? styles.balanceNegative
                : styles.balanceNeutral;
          const services = balance.services.filter((service) => service.amount !== 0);
          return (
            <PaperTooltip
              title={
                <div className={styles.balanceDetails}>
                  {services.length ? (
                    services.map((service) => (
                      <div key={service.serviceId}>
                        <span>{service.serviceName}</span>
                        <strong>
                          {balanceDetailMoneyFormat.format(service.amount)}
                          {service.coveredAppointments != null && service.topUpAmount != null
                            ? ` (${
                                service.usesPreviousPrice &&
                                service.previousPriceAppointments != null &&
                                service.currentPriceAppointments != null
                                  ? `${service.previousPriceAppointments}* + ${service.currentPriceAppointments}`
                                  : service.coveredAppointments
                              }${service.topUpAmount ? `, ${balanceDetailMoneyFormat.format(service.topUpAmount)}` : ""})`
                            : ""}
                        </strong>
                      </div>
                    ))
                  ) : (
                    <span>Нет остатка по услугам</span>
                  )}
                  {services.some(
                    (service) =>
                      service.usesPreviousPrice &&
                      service.previousPriceAppointments != null &&
                      service.currentPriceAppointments != null &&
                      service.coveredAppointments != null &&
                      service.topUpAmount != null,
                  ) && <small className={styles.balancePriceNote}>* По прежней цене</small>}
                </div>
              }
            >
              <button
                type="button"
                className={`${styles.balanceBadge} ${tone}`}
                aria-label={`Баланс ${balanceMoneyFormat.format(balance.amount)}; детализация по услугам`}
                onClick={(event) => event.stopPropagation()}
              >
                {balanceMoneyFormat.format(balance.amount)}
              </button>
            </PaperTooltip>
          );
        },
      },
      {
        key: "actions",
        title: "Действия",
        render: (client) => (
          <QuickActions
            client={client}
            canWrite={canWrite}
            canReadSchedule={canReadSchedule}
            onOpen={() => setSelected(client)}
            onEdit={() => beginEdit(client)}
          />
        ),
      },
    ] satisfies DataViewColumn<DirectoryClient>[]
  ).filter((column) => canReadPayments || column.key !== "balance");
  const selectedCard = selected ? (clientCard?.id === selected.id ? clientCard : selected) : null;
  const editorClient = editorMode === "edit" ? (selectedCard ?? editorBase.current) : null;
  const cardCacheState = selected ? cacheStates[cardCacheKey(selected.id)] : undefined;
  const directorySnapshot = cacheStates[directoryCacheKey(query)];
  const snapshotHint =
    "Доступны только ранее загруженные страницы. Поиск без сети может быть неполным.";
  useOfflineNotifications({
    snapshots:
      allowed &&
      supportedScope &&
      permission?.dataScope === "available" &&
      offlineStorage?.status !== "blocked"
        ? [
            {
              label: "Список",
              state: directorySnapshot,
              shownInline: true,
            },
            { label: "Справочники", state: cacheStates[optionsCacheKey] },
            {
              label: "Карточка",
              state: editorMode === null ? cardCacheState : undefined,
              shownInline: true,
            },
          ]
        : [],
  });
  if (offlineStorage?.status === "blocked" && permission?.dataScope === "available")
    return <ClientNotice title="Локальные данные закрыты. Войдите в аккаунт заново." />;
  const serverCardChanged = Boolean(
    editorMode === "edit" &&
      editorBase.current &&
      clientCard?.id === editorBase.current.id &&
      !sameCardState(editorBase.current, clientCard),
  );

  async function loadPaymentOptions(paidAt: string | null) {
    if (!selected || !canRecordPayments) return;
    paymentOptionsRequest.current?.abort();
    const controller = new AbortController();
    paymentOptionsRequest.current = controller;
    setPaymentOptionsLoading(true);
    setPaymentError(null);
    try {
      const result = await readCreateOptions(paidAt, controller.signal, selected.id);
      if (!controller.signal.aborted && selectedIdRef.current === selected.id)
        setPaymentOptions(result);
    } catch (failure) {
      if (!controller.signal.aborted && !isAbortError(failure)) {
        setPaymentOptions(null);
        setPaymentError(toApiError(failure).message);
      }
    } finally {
      if (paymentOptionsRequest.current === controller) {
        paymentOptionsRequest.current = null;
        setPaymentOptionsLoading(false);
      }
    }
  }

  async function saveClientPayment(command: NewPaymentCommand) {
    const service = paymentOptions?.services.find((entry) => entry.id === command.serviceId);
    if (!selected || !service) throw new Error("Обновите параметры платежа перед сохранением.");
    await enqueueCreate(command, {
      id: command.commandId,
      version: 1,
      clientId: command.clientId,
      clientName: clientName(selected),
      serviceId: service.id,
      serviceName: service.name,
      quantity: command.quantity,
      unitPrice: command.expectedUnitPrice,
      amount: (Math.round(command.expectedUnitPrice * 100) * command.quantity) / 100,
      paidAt: command.paidAt,
      comment: command.comment,
    });
    setPaymentReload((current) => {
      current.abort();
      return new AbortController();
    });
    retryDirectory();
  }

  function reloadPayments() {
    setPaymentReload((current) => {
      current.abort();
      return new AbortController();
    });
  }

  return (
    <div
      className={`${recordStyles.page} ${styles["directory-page"]}`}
      data-guide-target="client-directory"
    >
      <div className={recordStyles.heading}>
        <h1>Клиенты</h1>
        {canWrite ? (
          <PaperTooltip
            title={
              !options?.sources.length
                ? "Для создания сначала добавьте источник в справочник."
                : undefined
            }
          >
            <PaperButton
              variant="primary"
              icon={<Icon name="plus" />}
              data-guide-target="client-create"
              onClick={beginCreate}
              disabled={!options?.sources.length}
              aria-describedby={!options?.sources.length ? "client-source-required" : undefined}
            >
              Добавить клиента
            </PaperButton>
          </PaperTooltip>
        ) : null}
      </div>
      {canWrite && !options?.sources.length && (
        <p id="client-source-required" className={styles["directory-muted"]}>
          Для создания сначала добавьте источник в справочник.
        </p>
      )}
      {!allowed ? (
        <ClientNotice tone="warning" title="Нет доступа к списку клиентов" />
      ) : !supportedScope ? (
        <ClientNotice
          tone="info"
          title="Список недоступен с текущим ограничением доступа по времени"
        />
      ) : (
        <>
          <CollectionDataView
            ariaLabel="Клиенты"
            columns={columns}
            items={data?.items ?? []}
            rowKey={(client) => client.id}
            onRowClick={setSelected}
            total={data?.totalCount ?? 0}
            page={data?.page ?? query.page}
            pageSize={data?.pageSize ?? query.pageSize}
            onPageChange={(page, pageSize) =>
              setQuery((current) => ({
                ...current,
                page: pageSize === current.pageSize ? page : 1,
                pageSize,
              }))
            }
            search={query.q}
            searchPlaceholder="Поиск по ФИО"
            onSearchChange={(q) => change({ q })}
            sort={directorySort(query.sort)}
            onSortChange={(sort) =>
              change({ sort: sort.map((entry) => `${entry.key}:${entry.direction}`).join(",") })
            }
            loading={loading}
            error={data ? null : error}
            onRetry={retryDirectory}
            snapshotAt={directorySnapshot?.source === "cache" ? directorySnapshot.receivedAt : null}
            snapshotHint={snapshotHint}
            activeFilterCount={filterCount}
            onResetFilters={() =>
              setQuery({ ...initialDirectoryQuery, pageSize: query.pageSize, sort: query.sort })
            }
            actions={
              <>
                <PaperTooltip title="Помощь">
                  <PaperButton
                    iconOnly
                    aria-label="Помощь"
                    icon={<Icon name="help" />}
                    onClick={openClientGuide}
                  />
                </PaperTooltip>
                <PaperTooltip title="Обновить">
                  <PaperButton
                    iconOnly
                    aria-label="Обновить"
                    icon={<Icon name="refresh" />}
                    onClick={refresh}
                    disabled={loading}
                  />
                </PaperTooltip>
              </>
            }
            emptyDescription={filterCount ? "По этим условиям клиентов нет" : "Клиентов пока нет"}
            filters={
              <div className={styles["directory-filters"]} data-guide-target="client-filters">
                <label htmlFor={`${filterId}-archive`}>
                  Статус
                  <PaperSelect
                    id={`${filterId}-archive`}
                    aria-label="Статус"
                    value={query.archive}
                    onValueChange={(archive) =>
                      change({ archive: archive as DirectoryQuery["archive"] })
                    }
                    options={[
                      { value: "active", label: "В работе" },
                      { value: "archived", label: "Архив" },
                      { value: "all", label: "Все" },
                    ]}
                  />
                </label>
                <label htmlFor={`${filterId}-source`}>
                  Источник
                  <PaperSelect
                    id={`${filterId}-source`}
                    aria-label="Источник"
                    value={query.withoutSource ? "missing" : query.sourceId || "all"}
                    disabled={!options}
                    onValueChange={(source) =>
                      change({
                        sourceId: source === "all" || source === "missing" ? "" : source,
                        withoutSource: source === "missing",
                      })
                    }
                    options={[
                      { value: "all", label: "Все источники" },
                      { value: "missing", label: "Без источника" },
                      ...(options?.sources.map((source) => ({
                        value: source.id,
                        label: source.name,
                      })) ?? []),
                    ]}
                  />
                </label>
              </div>
            }
          />
          <PaperDrawer
            open={selected !== null}
            title={selectedCard ? clientName(selectedCard) : "Клиент"}
            onClose={() => {
              if (!paymentPending) setSelected(null);
            }}
            width="480px"
          >
            {selectedCard && (
              <div className={styles["directory-profile"]}>
                <SnapshotLabel
                  receivedAt={cardCacheState?.source === "cache" ? cardCacheState.receivedAt : null}
                />
                <div className={styles["client-profile-actions"]}>
                  {canWrite ? (
                    <PaperTooltip title="Изменить карточку">
                      <PaperButton
                        iconOnly
                        aria-label="Изменить карточку"
                        icon={<Icon name="edit" />}
                        disabled={paymentPending}
                        onClick={() => beginEdit(selectedCard)}
                      />
                    </PaperTooltip>
                  ) : null}
                  {selectedCard.isArchived && canWrite ? (
                    <PaperTooltip title="Вернуть в работу">
                      <PaperButton
                        iconOnly
                        variant="primary"
                        aria-label="Вернуть в работу"
                        icon={<Icon name="restore" />}
                        loading={restoreBusy}
                        disabled={paymentPending}
                        onClick={restoreSelected}
                      />
                    </PaperTooltip>
                  ) : null}
                  <PaperTooltip title="Проверка связанных записей ещё не подключена.">
                    <PaperButton
                      iconOnly
                      disabled
                      aria-label="В архив"
                      icon={<Icon name="archive" />}
                      aria-describedby="client-archive-reason"
                    />
                  </PaperTooltip>
                </div>
                {selectedCard.isArchived ? (
                  <PaperBadge icon="archive" tone="muted">
                    Архив
                  </PaperBadge>
                ) : null}
                {clientCardLoading ? (
                  <p>
                    <LoadingState label="Обновляем карточку…" inline />
                  </p>
                ) : null}
                {duplicateWarning ? (
                  <ClientNotice
                    tone="warning"
                    title="Есть контакт, совпадающий с контактом другого клиента. Сохранение разрешено."
                  />
                ) : null}
                <ClientNotice
                  id="client-archive-reason"
                  tone="info"
                  title="Архивирование пока недоступно"
                  description="Проверка связанных записей ещё не подключена."
                />
                <dl className={styles["directory-profile-fields"]}>
                  <div>
                    <dt>Статус</dt>
                    <dd>
                      {selectedCard.isArchived ? (
                        <PaperBadge icon="archive" tone="muted">
                          Архив
                        </PaperBadge>
                      ) : (
                        <PaperBadge icon="check">В работе</PaperBadge>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Источник</dt>
                    <dd>{selectedCard.sourceName ?? "Не указан"}</dd>
                  </div>
                  <div>
                    <dt>Дата рождения</dt>
                    <dd>
                      {selectedCard.birthdate
                        ? birthdayFormat.format(new Date(`${selectedCard.birthdate}T00:00:00Z`))
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>Добавлен</dt>
                    <dd>{dateFormat.format(new Date(selectedCard.createdAt))}</dd>
                  </div>
                </dl>
                <section aria-label="Контакты">
                  <h3>Контакты</h3>
                  {selectedCard.contacts.length ? (
                    selectedCard.contacts.map((contact) => (
                      <Contact key={contact.id} contact={contact} />
                    ))
                  ) : (
                    <p className={styles["directory-muted"]}>Нет контактов</p>
                  )}
                </section>
                {canReadPayments || canRecordPayments ? (
                  <ClientPaymentsPanel
                    key={selectedCard.id}
                    clientId={selectedCard.id}
                    clientArchived={selectedCard.isArchived}
                    canRead={canReadPayments}
                    canRecord={canRecordPayments}
                    adminTodayOnly={adminPaymentDateOnly}
                    options={paymentOptions}
                    optionsLoading={paymentOptionsLoading}
                    page={projectClientHistory(paymentPage, selectedCard.id)}
                    loading={canReadPayments && paymentLoading}
                    error={paymentError}
                    syncPending={hasPendingClientCommands(selectedCard.id)}
                    onLoadOptions={(paidAt) => void loadPaymentOptions(paidAt)}
                    onReload={reloadPayments}
                    onCreate={saveClientPayment}
                    onPendingChange={updatePaymentPending}
                  />
                ) : null}
                {canTransferBalance ? (
                  <ClientBalanceTransfersPanel
                    key={`balance-transfers:${selectedCard.id}`}
                    clientId={selectedCard.id}
                    clientName={clientName(selectedCard)}
                    canTransfer={canTransferBalance}
                    administrator={staff?.role === "administrator"}
                    queue={balanceTransfers}
                  />
                ) : null}
                {canReadNotes && notesForClient === selectedCard.id ? (
                  <ClientNotesSection
                    key={`${selectedCard.id}-${notesResetKey}`}
                    notes={notes}
                    history={noteHistory}
                    canEdit={canWriteNotes}
                    loading={notesLoading}
                    saving={notesSaving}
                    error={notesError}
                    resetKey={notesResetKey}
                    onSave={saveNotes}
                    onReload={reloadNotes}
                  />
                ) : canReadNotes ? (
                  <p>
                    <LoadingState label="Загружаем заметки…" inline />
                  </p>
                ) : null}
              </div>
            )}
          </PaperDrawer>
          <ClientEditorDrawer
            open={editorMode !== null}
            client={editorClient}
            sourceOptions={options?.sources ?? []}
            contactKinds={options?.contactKinds ?? []}
            loading={editorMode === "edit" && clientCardLoading}
            saving={editorSaving}
            error={editorError}
            stale={editorStale || serverCardChanged}
            hasDuplicateContacts={duplicateWarning}
            resetKey={editorResetKey}
            persistNewClientDraft
            draftSavedKey={newClientDraftSavedKey}
            unconfirmedCreate={editorMode === "create" && unconfirmedCreate}
            onClose={closeEditor}
            onSave={saveEditor}
            onReload={reloadEditor}
          />
        </>
      )}
    </div>
  );
}
