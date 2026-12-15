import { useEffect, useId, useRef, useState } from "react";
import type { ClientPaymentPage, NewPaymentCommand, PaymentOptions } from "@/entities/finance";
import { useOfflineStorage } from "@/entities/offline-storage";
import { ApiError, toApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { DateTimeInput } from "@/shared/ui/date-time";
import { Icon } from "@/shared/ui/Icon";
import { LoadingState } from "@/shared/ui/loading";
import { PaperButton, PaperDrawer, PaperInput, PaperSelect, PaperTooltip } from "@/shared/ui/paper";
import styles from "./client-payments.module.css";

export type {
  ClientPayment,
  ClientPaymentPage,
  NewPaymentCommand,
  PaymentOptions,
  PaymentServiceOption,
} from "@/entities/finance";

type Props = {
  clientId: string;
  clientArchived: boolean;
  canRead: boolean;
  canRecord: boolean;
  adminTodayOnly: boolean;
  options: PaymentOptions | null;
  optionsLoading: boolean;
  page: ClientPaymentPage | null;
  loading: boolean;
  error: string | null;
  syncPending?: boolean;
  onLoadOptions: (paidAt: string | null) => void;
  onReload: () => void;
  onCreate: (command: NewPaymentCommand) => Promise<void>;
  onPendingChange: (pending: boolean) => void;
};

const currency = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "medium",
  timeStyle: "short",
});
const dateParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Moscow",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function moscowInput(value: string): string {
  const parts = Object.fromEntries(
    dateParts.formatToParts(new Date(value)).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function utcFromMoscow(value: string): string {
  return new Date(`${value}:00+03:00`).toISOString();
}

function moscowToday(): string {
  return moscowInput(new Date().toISOString()).slice(0, 10);
}

function paymentError(error: unknown): string {
  const apiError = toApiError(error);
  if (apiError.transient)
    return error instanceof Error
      ? error.message
      : "Не удалось сохранить платёж на устройстве. Повторите попытку.";
  if (apiError.status === 403) return "Нет доступа к внесению платежей.";
  if (apiError.status === 404) return "Карточка клиента недоступна.";
  if (apiError.status === 409)
    return "Данные клиента, история или цена изменились. Обновите цену и проверьте платёж.";
  if (apiError.status === 400) return "Проверьте услугу, количество занятий и дату платежа.";
  return "Не удалось сохранить платёж. Повторите позже.";
}

export function ClientPaymentsPanel({
  clientId,
  clientArchived,
  canRead,
  canRecord,
  adminTodayOnly,
  options,
  optionsLoading,
  page,
  loading,
  error,
  syncPending = false,
  onLoadOptions,
  onReload,
  onCreate,
  onPendingChange,
}: Props) {
  const storage = useOfflineStorage();
  const draftKey = `payment-work:draft:client:${clientId}`;
  const [draftReady, setDraftReady] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const draftWrite = useRef<Promise<unknown>>(Promise.resolve());
  const restoreOptions = useRef(onLoadOptions);
  restoreOptions.current = onLoadOptions;
  const inputPrefix = useId();
  const [formOpen, setFormOpen] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [comment, setComment] = useState("");
  const [paidAtOverride, setPaidAtOverride] = useState<string | null>(null);
  const [dateIncomplete, setDateIncomplete] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [command, setCommand] = useState<NewPaymentCommand | null>(null);
  const [formCommandId, setFormCommandId] = useState(uuidv7);
  const getDraft = storage?.get;
  const putDraft = storage?.put;
  const removeDraft = storage?.remove;
  const draftAvailable = storage?.status === "unlocked";
  useEffect(() => {
    let active = true;
    setDraftReady(false);
    if (!draftAvailable || !getDraft) return;
    void getDraft(draftKey)
      .then((saved) => {
        if (!active) return;
        if (
          saved &&
          typeof saved === "object" &&
          "schemaVersion" in saved &&
          saved.schemaVersion === 1 &&
          "serviceId" in saved &&
          typeof saved.serviceId === "string" &&
          "quantity" in saved &&
          typeof saved.quantity === "string" &&
          "comment" in saved &&
          typeof saved.comment === "string" &&
          "paidAt" in saved &&
          (saved.paidAt === null ||
            (typeof saved.paidAt === "string" && Number.isFinite(Date.parse(saved.paidAt))))
        ) {
          setServiceId(saved.serviceId);
          setQuantity(saved.quantity);
          setComment(saved.comment);
          setPaidAtOverride(saved.paidAt);
          if (
            "commandId" in saved &&
            typeof saved.commandId === "string" &&
            /^[0-9a-f-]{36}$/i.test(saved.commandId)
          )
            setFormCommandId(saved.commandId);
          setFormOpen(true);
          restoreOptions.current(saved.paidAt);
        }
        setDraftReady(true);
      })
      .catch(() => {
        if (active) {
          setDraftError("Не удалось восстановить черновик платежа.");
          setDraftReady(true);
        }
      });
    return () => {
      active = false;
    };
  }, [draftAvailable, getDraft, draftKey]);
  useEffect(() => {
    if (!draftReady || !formOpen || submitting || !putDraft) return;
    let active = true;
    const timer = window.setTimeout(() => {
      draftWrite.current = draftWrite.current
        .catch(() => undefined)
        .then(() =>
          putDraft(
            draftKey,
            {
              schemaVersion: 1,
              commandId: formCommandId,
              serviceId,
              quantity,
              comment,
              paidAt: paidAtOverride,
            },
            "pending",
            { pinned: true },
          ),
        );
      void draftWrite.current
        .then(() => {
          if (active) setDraftError(null);
        })
        .catch(() => {
          if (active) setDraftError("Черновик платежа не сохранён на устройстве.");
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    draftReady,
    formOpen,
    submitting,
    putDraft,
    draftKey,
    formCommandId,
    serviceId,
    quantity,
    comment,
    paidAtOverride,
  ]);
  const services = options?.services ?? [];
  const selectedService = services.find((service) => service.id === serviceId) ?? services[0];
  const parsedQuantity = /^\d+$/.test(quantity) ? Number(quantity) : 0;
  const totalCents = selectedService
    ? Math.round(selectedService.unitPrice * 100) * parsedQuantity
    : 0;
  const total = totalCents / 100;
  const inputPaidAt = paidAtOverride
    ? moscowInput(paidAtOverride)
    : options
      ? moscowInput(options.paidAt)
      : "";
  const today = moscowToday();
  const canOpenForm = canRecord && !clientArchived;

  function changePaidAt(value: string | null) {
    if (!value) {
      setDateIncomplete(true);
      setCommand(null);
      setSubmitError(null);
      return;
    }
    setDateIncomplete(false);
    const nextUtc = utcFromMoscow(value);
    setPaidAtOverride(nextUtc);
    setServiceId("");
    setSubmitError(null);
    setCommand(null);
    onLoadOptions(nextUtc);
  }

  function openForm() {
    setFormCommandId(uuidv7());
    setFormOpen(true);
    setSubmitError(null);
    setDateIncomplete(false);
    setServiceId("");
    setQuantity("1");
    setComment("");
    setPaidAtOverride(null);
    onLoadOptions(null);
  }

  function closeForm() {
    if (submitting) return;
    setFormOpen(false);
    setSubmitError(null);
    setCommand(null);
    void draftWrite.current
      .catch(() => undefined)
      .then(() => removeDraft?.(draftKey))
      .catch(() => setDraftError("Не удалось удалить черновик платежа."));
  }

  async function submitPayment() {
    if (submitting) return;
    let nextCommand: NewPaymentCommand;
    {
      if (
        optionsLoading ||
        clientArchived ||
        !canOpenForm ||
        dateIncomplete ||
        !selectedService ||
        !Number.isSafeInteger(parsedQuantity) ||
        parsedQuantity < 1 ||
        !options?.paidAt
      )
        return;
      const payload = {
        clientId,
        serviceId: selectedService.id,
        quantity: parsedQuantity,
        expectedUnitPrice: selectedService.unitPrice,
        paidAt: paidAtOverride ?? options.paidAt,
        comment: comment.trim() || null,
      };
      nextCommand =
        command &&
        command.clientId === payload.clientId &&
        command.serviceId === payload.serviceId &&
        command.quantity === payload.quantity &&
        command.expectedUnitPrice === payload.expectedUnitPrice &&
        command.paidAt === payload.paidAt &&
        command.comment === payload.comment
          ? command
          : { commandId: formCommandId, ...payload };
    }
    setCommand(nextCommand);
    setSubmitting(true);
    onPendingChange(true);
    setSubmitError(null);
    try {
      await onCreate(nextCommand);
      await draftWrite.current.catch(() => undefined);
      await removeDraft?.(draftKey).catch(() =>
        setDraftError("Платёж сохранён, но черновик не удалён."),
      );
      onPendingChange(false);
      setFormOpen(false);
      setCommand(null);
      setComment("");
      setQuantity("1");
      setPaidAtOverride(null);
      setServiceId("");
    } catch (failure) {
      setSubmitError(paymentError(failure));
      onPendingChange(false);
      if (failure instanceof ApiError && failure.status === 409) {
        onLoadOptions(paidAtOverride);
        onReload();
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className={styles.panel}
      aria-label="Финансовая история"
      data-guide-target="client-payments"
    >
      <div className={styles.heading}>
        <h3>Финансовая история</h3>
        <div className={styles.actions}>
          {canOpenForm ? (
            <PaperButton
              variant="primary"
              size="small"
              icon={<Icon name="plus" size={16} />}
              data-guide-target="payment-create"
              onClick={openForm}
              disabled={optionsLoading || (draftAvailable && !draftReady)}
            >
              Внести платёж
            </PaperButton>
          ) : null}
          {canRead ? (
            <PaperTooltip title="Обновить платежи">
              <PaperButton
                iconOnly
                aria-label="Обновить платежи"
                icon={<Icon name="refresh" />}
                onClick={() => onReload()}
                disabled={loading}
              />
            </PaperTooltip>
          ) : null}
        </div>
      </div>

      {clientArchived && canRecord ? (
        <p className={styles.notice} role="status">
          Клиента нужно восстановить, прежде чем вносить платёж.
        </p>
      ) : null}
      {draftError && !(formOpen && canOpenForm) ? (
        <p className={styles.error} role="alert">
          {draftError}
        </p>
      ) : null}
      {syncPending ? (
        <p className={styles.notice} role="status">
          Изменения платежей ожидают синхронизации.
        </p>
      ) : null}

      <PaperDrawer open={formOpen && canOpenForm} title="Внести платёж" onClose={closeForm}>
        <form
          className={styles.form}
          data-guide-target="payment-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPayment();
          }}
        >
          {draftError ? (
            <p className={styles.error} role="alert">
              {draftError}
            </p>
          ) : null}
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <label htmlFor={`${inputPrefix}-paid-at`}>
            Дата и время
            <DateTimeInput
              id={`${inputPrefix}-paid-at`}
              aria-label="Дата и время платежа"
              value={inputPaidAt || null}
              onChange={changePaidAt}
              {...(adminTodayOnly ? { min: `${today}T00:00`, max: `${today}T23:59` } : {})}
              disabled={submitting || optionsLoading}
            />
          </label>
          <label htmlFor={`${inputPrefix}-service`}>
            Услуга
            <PaperSelect
              id={`${inputPrefix}-service`}
              aria-label="Услуга платежа"
              value={selectedService?.id ?? ""}
              onValueChange={(value) => {
                setServiceId(value);
                setCommand(null);
                setSubmitError(null);
              }}
              options={services.map((service) => ({ value: service.id, label: service.name }))}
              placeholder={optionsLoading ? "Загружаем…" : "Выберите услугу"}
              disabled={submitting || optionsLoading || services.length === 0}
            />
          </label>
          <label htmlFor={`${inputPrefix}-quantity`}>
            Количество занятий
            <PaperInput
              id={`${inputPrefix}-quantity`}
              aria-label="Количество занятий"
              inputMode="numeric"
              type="number"
              min={1}
              step={1}
              value={quantity}
              onChange={(event) => {
                setQuantity(event.currentTarget.value);
                setCommand(null);
                setSubmitError(null);
              }}
              disabled={submitting}
            />
          </label>
          <label htmlFor={`${inputPrefix}-comment`}>
            Комментарий
            <PaperInput
              id={`${inputPrefix}-comment`}
              aria-label="Комментарий к платежу"
              value={comment}
              onChange={(event) => {
                setComment(event.currentTarget.value);
                setCommand(null);
                setSubmitError(null);
              }}
              disabled={submitting}
            />
          </label>
          <p className={styles.total} aria-live="polite">
            {selectedService
              ? `${currency.format(selectedService.unitPrice)} × ${parsedQuantity || 0} = ${currency.format(total)}`
              : "Выберите услугу с действующей ценой."}
          </p>
          {optionsLoading ? <LoadingState label="Проверяем цену…" inline /> : null}
          {services.length === 0 && !optionsLoading ? (
            <p className={styles.notice}>Нет услуг, для которых можно внести платёж на эту дату.</p>
          ) : null}
          {submitError ? (
            <div className={styles.error} role="alert">
              <p>{submitError}</p>
            </div>
          ) : null}
          <div className={styles.formActions}>
            <PaperButton onClick={closeForm} disabled={submitting}>
              Отмена
            </PaperButton>
            <PaperButton
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={
                dateIncomplete ||
                !selectedService ||
                !Number.isSafeInteger(parsedQuantity) ||
                parsedQuantity < 1 ||
                optionsLoading
              }
            >
              Сохранить
            </PaperButton>
          </div>
        </form>
      </PaperDrawer>

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {!canRead ? (
        <p className={styles.muted}>Нет доступа к истории платежей.</p>
      ) : loading ? (
        <LoadingState label="Загружаем платежи…" />
      ) : page ? (
        page.items.length ? (
          <ol className={styles.list}>
            {page.items.map((payment) => (
              <li key={payment.id}>
                <div className={styles.paymentHeading}>
                  <strong>{currency.format(payment.amount)}</strong>
                  <time dateTime={payment.paidAt}>
                    {dateFormat.format(new Date(payment.paidAt))}
                  </time>
                </div>
                <p>
                  {payment.serviceName}
                  {payment.quantity !== null && payment.unitPrice !== null ? (
                    <>
                      {" "}
                      · {payment.quantity} × {currency.format(payment.unitPrice)}
                    </>
                  ) : null}
                </p>
                {payment.comment ? <p>{payment.comment}</p> : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className={styles.muted}>Платежей пока нет.</p>
        )
      ) : canRead ? (
        <p className={styles.muted}>История платежей пока не загружена.</p>
      ) : null}
    </section>
  );
}
