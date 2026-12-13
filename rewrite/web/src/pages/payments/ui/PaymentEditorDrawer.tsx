import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import type {
  PaymentEditOptions,
  PaymentHistoryItem,
  PaymentUpdateCommand,
} from "@/entities/finance";
import { usePaymentOffline } from "@/features/payment-offline";
import { ApiError, isObject } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { DateTimeInput } from "@/shared/ui/date-time";
import {
  PaperButton,
  PaperCombobox,
  PaperDrawer,
  PaperInput,
  PaperNumberInput,
  PaperSelect,
} from "@/shared/ui/paper";
import styles from "./payments.module.css";

const moneyFormat = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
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

function localDateTime(instant: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function utcDateTime(local: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const desired = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
  );
  let candidate = desired;
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  // Iteratively map the wall clock back to an instant. This also handles historical Moscow offsets.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = formatter.formatToParts(new Date(candidate));
    const value = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
    const zonedAsUtc = Date.UTC(
      value("year"),
      value("month") - 1,
      value("day"),
      value("hour"),
      value("minute"),
      value("second"),
    );
    candidate += desired - zonedAsUtc;
  }
  const instant = new Date(candidate);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
}

export type PaymentEditorValues = {
  clientId: string;
  serviceId: string;
  quantity: number | null;
  paidAt: string;
  comment: string;
};

type Props = {
  payment: PaymentHistoryItem | null;
  options: PaymentEditOptions | null;
  loading: boolean;
  error: string | null;
  saving: boolean;
  adminTodayOnly: boolean;
  dateScope: string;
  onReload: () => void;
  onClose: () => void;
  onSearchClients: (query: string, values: PaymentEditorValues) => void;
  onQuoteRequest: (values: PaymentEditorValues) => void;
  onSave: (command: PaymentUpdateCommand) => Promise<void>;
};

export function PaymentEditorDrawer({
  payment,
  options,
  loading,
  error,
  saving,
  adminTodayOnly,
  dateScope,
  onReload,
  onClose,
  onSearchClients,
  onQuoteRequest,
  onSave,
}: Props) {
  const fieldId = useId();
  const { ready: offlineReady, get, put, remove } = usePaymentOffline();
  const [draftReady, setDraftReady] = useState(false);
  const [clearingDraft, setClearingDraft] = useState(false);
  const [draftCommandId, setDraftCommandId] = useState(uuidv7);
  const draftWrites = useRef<Promise<void>>(Promise.resolve());
  const [clientId, setClientId] = useState("");
  const [selectedClient, setSelectedClient] = useState<{ id: string; name: string } | null>(null);
  const [serviceId, setServiceId] = useState("");
  const [quantity, setQuantity] = useState<number | null>(null);
  const [paidAt, setPaidAt] = useState("");
  const [dateTouched, setDateTouched] = useState(false);
  const [comment, setComment] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [pendingSave, setPendingSave] = useState<PaymentUpdateCommand | null>(null);
  const [conflict, setConflict] = useState(false);
  const conflictOptionsRef = useRef<PaymentEditOptions | null>(null);
  const conflictReloadRequested = useRef(false);
  const paymentId = payment?.id;
  const originalClientId = options?.payment.clientId;
  const originalClientName = options?.payment.clientName;
  const originalServiceId = options?.payment.serviceId;
  const originalQuantity = options?.payment.quantity;
  const originalPaidAt = options?.payment.paidAt;
  const originalComment = options?.payment.comment;
  const originalVersion = options?.payment.version;

  useEffect(() => {
    if (
      !paymentId ||
      !originalClientId ||
      !originalClientName ||
      !originalServiceId ||
      !originalPaidAt ||
      originalVersion === undefined ||
      originalQuantity === undefined
    )
      return;
    let active = true;
    setDraftReady(false);
    setDraftCommandId(uuidv7());
    setClientId(originalClientId);
    setSelectedClient({ id: originalClientId, name: originalClientName });
    setServiceId(originalServiceId);
    setQuantity(originalQuantity);
    setPaidAt(localDateTime(originalPaidAt));
    setDateTouched(false);
    setComment(originalComment ?? "");
    setDraftError(null);
    setSubmitError(null);
    setConflict(false);
    conflictOptionsRef.current = null;
    conflictReloadRequested.current = false;
    setPendingSave(null);
    if (!offlineReady) {
      setDraftReady(true);
      return;
    }
    void get(`edit-draft:${paymentId}`)
      .then((saved) => {
        if (!active) return;
        if (
          isObject(saved) &&
          saved.schemaVersion === 1 &&
          saved.expectedVersion === originalVersion &&
          typeof saved.clientId === "string" &&
          typeof saved.clientName === "string" &&
          typeof saved.serviceId === "string" &&
          typeof saved.paidAt === "string" &&
          typeof saved.comment === "string" &&
          typeof saved.dateTouched === "boolean" &&
          typeof saved.commandId === "string" &&
          (saved.quantity === null ||
            (typeof saved.quantity === "number" &&
              Number.isSafeInteger(saved.quantity) &&
              saved.quantity > 0))
        ) {
          setClientId(saved.clientId);
          setSelectedClient({ id: saved.clientId, name: saved.clientName });
          setServiceId(saved.serviceId);
          setQuantity(saved.quantity as number | null);
          setPaidAt(saved.paidAt);
          setDateTouched(saved.dateTouched);
          setComment(saved.comment);
          setDraftCommandId(saved.commandId);
        }
        setDraftReady(true);
      })
      .catch(() => {
        if (active) {
          setDraftError("Не удалось восстановить черновик исправления.");
          setDraftReady(true);
        }
      });
    return () => {
      active = false;
    };
  }, [
    paymentId,
    originalClientId,
    originalClientName,
    originalServiceId,
    originalQuantity,
    originalPaidAt,
    originalComment,
    originalVersion,
    offlineReady,
    get,
  ]);

  const hasDraftChanges = Boolean(
    options &&
      (clientId !== originalClientId ||
        serviceId !== originalServiceId ||
        quantity !== originalQuantity ||
        dateTouched ||
        paidAt !== localDateTime(originalPaidAt ?? options.payment.paidAt) ||
        comment !== (originalComment ?? "")),
  );

  useEffect(() => {
    if (
      !paymentId ||
      originalVersion === undefined ||
      !offlineReady ||
      !draftReady ||
      saving ||
      clearingDraft ||
      !hasDraftChanges
    )
      return;
    const id = paymentId;
    const timer = window.setTimeout(() => {
      draftWrites.current = draftWrites.current
        .catch(() => undefined)
        .then(() =>
          put(
            `edit-draft:${id}`,
            {
              schemaVersion: 1,
              expectedVersion: originalVersion,
              commandId: draftCommandId,
              clientId,
              clientName: selectedClient?.name ?? "",
              serviceId,
              quantity,
              paidAt,
              dateTouched,
              comment,
            },
            "pending",
          ),
        );
      void draftWrites.current.then(
        () => setDraftError(null),
        () => setDraftError("Черновик исправления не сохранён на устройстве."),
      );
    }, 200);
    return () => window.clearTimeout(timer);
  }, [
    paymentId,
    originalVersion,
    offlineReady,
    draftReady,
    saving,
    clearingDraft,
    hasDraftChanges,
    put,
    draftCommandId,
    clientId,
    selectedClient?.name,
    serviceId,
    quantity,
    paidAt,
    dateTouched,
    comment,
  ]);

  const original = options?.payment;
  const nextInstant = dateTouched ? utcDateTime(paidAt) : (original?.paidAt ?? null);
  const allowedDate = (instant: string | null) => {
    if (!instant) return false;
    const date = moscowDate(instant);
    const today = moscowDate(new Date());
    if (adminTodayOnly || dateScope === "today") return date === today;
    if (dateScope === "currentMonth") return date.slice(0, 7) === today.slice(0, 7);
    return true;
  };
  const priceChanged = Boolean(
    original &&
      (serviceId !== original.serviceId ||
        quantity !== original.quantity ||
        nextInstant !== original.paidAt),
  );
  const quoteMatches = Boolean(
    priceChanged &&
      options?.quote &&
      options.quote.serviceId === serviceId &&
      options.quote.paidAt === nextInstant,
  );
  const unitPrice = quoteMatches ? (options?.quote?.unitPrice ?? null) : null;
  const recalculatedAmount = unitPrice !== null && quantity !== null ? unitPrice * quantity : null;
  const clientOptions = useMemo(() => {
    const choices = options?.clientOptions ?? [];
    const retained =
      selectedClient ?? (original ? { id: original.clientId, name: original.clientName } : null);
    return retained && !choices.some((choice) => choice.id === retained.id)
      ? [...choices, retained]
      : choices;
  }, [options?.clientOptions, original, selectedClient]);
  const serviceOptions = useMemo(() => {
    const choices = options?.services ?? [];
    return original && !choices.some((choice) => choice.id === original.serviceId)
      ? [...choices, { id: original.serviceId, name: original.serviceName }]
      : choices;
  }, [options?.services, original]);

  const values: PaymentEditorValues = {
    clientId,
    serviceId,
    quantity,
    paidAt: nextInstant ?? "",
    comment,
  };
  const canSubmit = Boolean(
    original &&
      !conflict &&
      !loading &&
      !saving &&
      !clearingDraft &&
      draftReady &&
      clientId &&
      serviceId &&
      nextInstant &&
      allowedDate(original.paidAt) &&
      allowedDate(nextInstant) &&
      (!adminTodayOnly || comment.trim().length > 0) &&
      (!priceChanged || (quoteMatches && unitPrice !== null && quantity !== null)) &&
      (quantity === null || (Number.isInteger(quantity) && quantity > 0)),
  );

  const requestQuote = useEffectEvent(
    (requestedService: string, requestedQuantity: number | null, instant: string) => {
      onQuoteRequest({
        ...values,
        serviceId: requestedService,
        quantity: requestedQuantity,
        paidAt: instant,
      });
    },
  );
  useEffect(() => {
    if (paymentId && originalVersion !== undefined && priceChanged && nextInstant)
      requestQuote(serviceId, quantity, nextInstant);
  }, [paymentId, originalVersion, serviceId, quantity, nextInstant, priceChanged]);
  useEffect(() => {
    if (
      conflict &&
      conflictReloadRequested.current &&
      options &&
      options !== conflictOptionsRef.current
    ) {
      conflictReloadRequested.current = false;
      conflictOptionsRef.current = null;
      setConflict(false);
      setSubmitError(null);
    }
  }, [options, conflict]);

  function reloadConflict() {
    conflictReloadRequested.current = true;
    onReload();
  }

  async function submit() {
    if (!original || !canSubmit || !nextInstant) return;
    const command = pendingSave ?? {
      commandId: draftCommandId,
      expectedVersion: original.version,
      clientId,
      serviceId,
      quantity,
      paidAt: nextInstant,
      comment: comment.trim() || "",
      expectedUnitPrice: priceChanged ? unitPrice : null,
    };
    setPendingSave(command);
    setSubmitError(null);
    try {
      if (offlineReady && payment) {
        await draftWrites.current.catch(() => undefined);
        await put(
          `edit-draft:${payment.id}`,
          {
            schemaVersion: 1,
            expectedVersion: original.version,
            commandId: command.commandId,
            clientId,
            clientName: selectedClient?.name ?? "",
            serviceId,
            quantity,
            paidAt,
            dateTouched,
            comment,
          },
          "pending",
        );
      }
      await onSave(command);
      if (offlineReady && payment) await remove(`edit-draft:${payment.id}`);
    } catch (failure) {
      setSubmitError(failure instanceof Error ? failure.message : "Не удалось сохранить платёж.");
      if (!(failure instanceof ApiError) || !failure.transient) setPendingSave(null);
      const isConflict = failure instanceof ApiError && failure.status === 409;
      if (isConflict) {
        conflictOptionsRef.current = options;
        conflictReloadRequested.current = false;
      }
      setConflict(isConflict);
    }
  }

  async function clearDraft() {
    if (!original || !payment || saving || clearingDraft || pendingSave || !draftReady) return;
    setClearingDraft(true);
    setSubmitError(null);
    try {
      await draftWrites.current.catch(() => undefined);
      if (offlineReady) await remove(`edit-draft:${payment.id}`);
      setClientId(original.clientId);
      setSelectedClient({ id: original.clientId, name: original.clientName });
      setServiceId(original.serviceId);
      setQuantity(original.quantity);
      setPaidAt(localDateTime(original.paidAt));
      setDateTouched(false);
      setComment(original.comment ?? "");
      setDraftCommandId(uuidv7());
      setConflict(false);
      conflictOptionsRef.current = null;
      conflictReloadRequested.current = false;
    } catch {
      setDraftError("Не удалось удалить черновик исправления.");
    } finally {
      setClearingDraft(false);
    }
  }

  return (
    <PaperDrawer
      open={payment !== null}
      onClose={() => {
        if (!saving && !clearingDraft) onClose();
      }}
      title="Редактирование платежа"
      width="560px"
      footer={
        <div className={styles.editorActions}>
          <PaperButton
            className={styles.clearDraft}
            variant="danger"
            onClick={() => void clearDraft()}
            disabled={saving || clearingDraft || loading || !draftReady || pendingSave !== null}
          >
            Удалить черновик
          </PaperButton>
          <PaperButton onClick={onClose} disabled={saving || clearingDraft}>
            Отмена
          </PaperButton>
          <PaperButton
            variant="primary"
            onClick={() => void submit()}
            loading={saving}
            disabled={!canSubmit}
          >
            Сохранить
          </PaperButton>
        </div>
      }
    >
      {loading ? <p role="status">Загружаем данные платежа…</p> : null}
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <PaperButton onClick={onReload} disabled={loading}>
            Повторить загрузку
          </PaperButton>
        </div>
      ) : null}
      {original ? (
        <fieldset className={styles.editorForm} disabled={clearingDraft}>
          {!allowedDate(original.paidAt) || (nextInstant && !allowedDate(nextInstant)) ? (
            <p role="alert">Платёж должен быть в разрешённом периоде исправления.</p>
          ) : null}
          <label htmlFor={`${fieldId}-client`}>
            Клиент
            <PaperCombobox
              id={`${fieldId}-client`}
              key={payment?.id}
              aria-label="Клиент платежа"
              placeholder="Найти клиента"
              value={clientId}
              options={clientOptions.map((entry) => ({ value: entry.id, label: entry.name }))}
              onSearchChange={(query) => onSearchClients(query, values)}
              onValueChange={(value) => {
                setClientId(value);
                setSelectedClient(clientOptions.find((entry) => entry.id === value) ?? null);
              }}
              disabled={saving || pendingSave !== null}
            />
          </label>
          <div className={styles.serviceRow}>
            <label htmlFor={`${fieldId}-quantity`}>
              Кол-во
              <PaperNumberInput
                id={`${fieldId}-quantity`}
                aria-label="Количество занятий"
                value={quantity}
                onValueChange={(value) => setQuantity(value)}
                min={1}
                step={1}
                disabled={saving || pendingSave !== null}
              />
            </label>
            <span className={styles.multiply} aria-hidden="true">
              ×
            </span>
            <label htmlFor={`${fieldId}-service`}>
              Услуга
              <PaperSelect
                id={`${fieldId}-service`}
                aria-label="Услуга платежа"
                value={serviceId}
                options={serviceOptions.map((entry) => ({ value: entry.id, label: entry.name }))}
                onValueChange={setServiceId}
                disabled={saving || pendingSave !== null || serviceOptions.length === 0}
              />
            </label>
          </div>
          <label htmlFor={`${fieldId}-amount`}>
            Итого
            <PaperInput
              id={`${fieldId}-amount`}
              aria-label="Сумма платежа"
              value={
                priceChanged
                  ? recalculatedAmount === null
                    ? "—"
                    : moneyFormat.format(recalculatedAmount)
                  : moneyFormat.format(original.amount)
              }
              disabled
            />
          </label>
          {priceChanged && !quoteMatches ? <p role="status">Рассчитываем тариф…</p> : null}
          {priceChanged && quoteMatches && unitPrice === null ? (
            <p role="status">Тариф на эту дату не найден.</p>
          ) : null}
          {quantity === null ? (
            <p role="status">
              Количество и тариф неизвестны. Заполните количество, чтобы пересчитать сумму.
            </p>
          ) : null}
          <label htmlFor={`${fieldId}-date`}>
            Дата и время
            <DateTimeInput
              id={`${fieldId}-date`}
              aria-label="Дата платежа"
              value={paidAt || null}
              onChange={(value) => {
                setPaidAt(value ?? "");
                setDateTouched(true);
              }}
              disabled={saving || pendingSave !== null}
            />
          </label>
          <label htmlFor={`${fieldId}-comment`}>
            Описание
            <PaperInput
              id={`${fieldId}-comment`}
              aria-label="Описание платежа"
              value={comment}
              onChange={(event) => setComment(event.currentTarget.value)}
              maxLength={1000}
              disabled={saving || pendingSave !== null}
              aria-required={adminTodayOnly || undefined}
            />
          </label>
          {draftError || submitError ? (
            <div role="alert">
              {draftError && <p>{draftError}</p>}
              {submitError && submitError !== draftError && <p>{submitError}</p>}
            </div>
          ) : null}
          {conflict ? (
            <PaperButton onClick={reloadConflict}>Загрузить актуальные данные</PaperButton>
          ) : null}
        </fieldset>
      ) : null}
    </PaperDrawer>
  );
}
