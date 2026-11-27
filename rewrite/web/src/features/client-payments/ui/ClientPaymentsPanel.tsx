import { useId, useState } from "react";
import { ApiError, toApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { DateTimeInput } from "@/shared/ui/date-time";
import { Icon } from "@/shared/ui/Icon";
import { LoadingState } from "@/shared/ui/loading";
import { PaperButton, PaperInput, PaperSelect } from "@/shared/ui/paper";
import styles from "./client-payments.module.css";

export type PaymentServiceOption = { id: string; name: string; unitPrice: number };
export type ClientPayment = {
  id: string;
  clientId: string;
  serviceId: string;
  serviceName: string;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  paidAt: string;
  comment: string | null;
};
export type ClientPaymentPage = {
  items: ClientPayment[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  historyIsComplete: boolean;
};
export type PaymentOptions = { paidAt: string; services: PaymentServiceOption[] };
export type NewPaymentCommand = {
  commandId: string;
  clientId: string;
  serviceId: string;
  quantity: number;
  expectedUnitPrice: number;
  paidAt: string;
  comment: string | null;
};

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

function lessonLabel(quantity: number): string {
  const mod100 = quantity % 100;
  if (mod100 >= 11 && mod100 <= 14) return "занятий";
  switch (quantity % 10) {
    case 1:
      return "занятие";
    case 2:
    case 3:
    case 4:
      return "занятия";
    default:
      return "занятий";
  }
}

function paymentError(error: unknown): { message: string; ambiguous: boolean } {
  const apiError = toApiError(error);
  if (apiError.transient)
    return {
      message: "Ответ сервера не получен. Повторите отправку с теми же данными.",
      ambiguous: true,
    };
  if (apiError.status === 403)
    return { message: "Нет доступа к внесению платежей.", ambiguous: false };
  if (apiError.status === 404) return { message: "Карточка клиента недоступна.", ambiguous: false };
  if (apiError.status === 409)
    return {
      message: "Данные клиента, история или цена изменились. Обновите цену и проверьте платёж.",
      ambiguous: false,
    };
  if (apiError.status === 400)
    return { message: "Проверьте услугу, количество занятий и дату платежа.", ambiguous: false };
  return { message: "Не удалось сохранить платёж. Повторите позже.", ambiguous: false };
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
  onLoadOptions,
  onReload,
  onCreate,
  onPendingChange,
}: Props) {
  const inputPrefix = useId();
  const [formOpen, setFormOpen] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [comment, setComment] = useState("");
  const [paidAtOverride, setPaidAtOverride] = useState<string | null>(null);
  const [dateIncomplete, setDateIncomplete] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [ambiguous, setAmbiguous] = useState(false);
  const [command, setCommand] = useState<NewPaymentCommand | null>(null);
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
  const historyBlocksRecord = page?.historyIsComplete === false;
  const canOpenForm =
    canRecord && !clientArchived && !historyBlocksRecord && (!canRead || Boolean(page));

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
    setAmbiguous(false);
    setCommand(null);
    onLoadOptions(nextUtc);
  }

  function openForm() {
    setFormOpen(true);
    setSubmitError(null);
    setDateIncomplete(false);
    setServiceId("");
    setPaidAtOverride(null);
    onLoadOptions(null);
  }

  function closeForm() {
    if (submitting || ambiguous) return;
    setFormOpen(false);
    setSubmitError(null);
    setCommand(null);
  }

  async function submitPayment() {
    if (submitting) return;
    let nextCommand: NewPaymentCommand;
    if (ambiguous && command) {
      if (!canRecord || command.clientId !== clientId) return;
      nextCommand = command;
    } else {
      if (
        optionsLoading ||
        clientArchived ||
        historyBlocksRecord ||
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
          : { commandId: uuidv7(), ...payload };
    }
    setCommand(nextCommand);
    setSubmitting(true);
    onPendingChange(true);
    setSubmitError(null);
    try {
      await onCreate(nextCommand);
      onPendingChange(false);
      setFormOpen(false);
      setCommand(null);
      setComment("");
      setQuantity("1");
      setPaidAtOverride(null);
      setServiceId("");
      setAmbiguous(false);
    } catch (failure) {
      const result = paymentError(failure);
      setSubmitError(result.message);
      setAmbiguous(result.ambiguous);
      onPendingChange(result.ambiguous);
      if (!result.ambiguous) {
        setCommand(null);
        if (failure instanceof ApiError && failure.status === 409) {
          onLoadOptions(paidAtOverride);
          onReload();
        }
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
              disabled={optionsLoading}
            >
              Внести платёж
            </PaperButton>
          ) : null}
          {canRead ? (
            <PaperButton
              size="small"
              aria-label="Обновить платежи"
              icon={<Icon name="refresh" size={16} />}
              onClick={() => onReload()}
              disabled={loading}
            />
          ) : null}
        </div>
      </div>

      {clientArchived && canRecord ? (
        <p className={styles.notice} role="status">
          Клиента нужно восстановить, прежде чем вносить платёж.
        </p>
      ) : null}

      {formOpen && (canOpenForm || (ambiguous && command?.clientId === clientId && canRecord)) ? (
        <form
          className={styles.form}
          data-guide-target="payment-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPayment();
          }}
        >
          <label htmlFor={`${inputPrefix}-paid-at`}>
            Дата и время
            <DateTimeInput
              id={`${inputPrefix}-paid-at`}
              aria-label="Дата и время платежа"
              value={inputPaidAt || null}
              onChange={changePaidAt}
              {...(adminTodayOnly ? { min: `${today}T00:00`, max: `${today}T23:59` } : {})}
              disabled={submitting || ambiguous || optionsLoading}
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
              disabled={submitting || ambiguous || optionsLoading || services.length === 0}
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
              disabled={submitting || ambiguous}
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
              disabled={submitting || ambiguous}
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
              {ambiguous ? (
                <>
                  <p>Оставьте карточку открытой, пока результат не подтверждён.</p>
                  <PaperButton
                    variant="primary"
                    onClick={() => void submitPayment()}
                    loading={submitting}
                  >
                    Повторить отправку
                  </PaperButton>
                </>
              ) : null}
            </div>
          ) : null}
          <div className={styles.formActions}>
            <PaperButton onClick={closeForm} disabled={submitting || ambiguous}>
              Отмена
            </PaperButton>
            {!ambiguous ? (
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
            ) : null}
          </div>
        </form>
      ) : null}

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
        <>
          {!page.historyIsComplete ? (
            <p className={styles.notice} role="status">
              Финансовая история неполная. Показаны известные платежи; баланс не рассчитывается.
            </p>
          ) : null}
          {page.items.length ? (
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
                        · {payment.quantity} {lessonLabel(payment.quantity)} ·{" "}
                        {currency.format(payment.unitPrice)} за занятие
                      </>
                    ) : null}
                  </p>
                  {payment.comment ? <p>{payment.comment}</p> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className={styles.muted}>Платежей пока нет.</p>
          )}
        </>
      ) : canRead ? (
        <p className={styles.muted}>История платежей пока не загружена.</p>
      ) : null}
    </section>
  );
}
