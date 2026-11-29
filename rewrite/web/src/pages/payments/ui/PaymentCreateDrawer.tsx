import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { NewPaymentCommand, PaymentOptions } from "@/entities/finance";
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

export type PaymentCreateDraft = {
  commandId: string | null;
  clientId: string;
  clientName: string;
  serviceId: string;
  quantity: number | null;
  paidAt: string;
  comment: string;
};

type Props = {
  open: boolean;
  clientSearchAvailable: boolean;
  clientOptions: { id: string; name: string }[];
  clientOptionsHasMore: boolean;
  clientOptionsLoading: boolean;
  clientOptionsError: string | null;
  paymentOptions: PaymentOptions | null;
  paymentOptionsLoading: boolean;
  paymentOptionsError: string | null;
  canSave: boolean;
  saving: boolean;
  initialDraft: PaymentCreateDraft | null;
  onSearchClients(query: string): void;
  onLoadPaymentOptions(clientId: string, paidAt: string): undefined | (() => void);
  onDraftChange(draft: PaymentCreateDraft): Promise<void>;
  onDraftClear(): Promise<void>;
  onSave(command: NewPaymentCommand): Promise<void>;
  onClose(): void;
};

const moneyFormat = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });

function moscowInput(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function utcFromMoscow(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(`${value}:00+03:00`);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function PaymentCreateDrawer({
  open,
  clientSearchAvailable,
  clientOptions,
  clientOptionsHasMore,
  clientOptionsLoading,
  clientOptionsError,
  paymentOptions,
  paymentOptionsLoading,
  paymentOptionsError,
  canSave,
  saving,
  initialDraft,
  onSearchClients,
  onLoadPaymentOptions,
  onDraftChange,
  onDraftClear,
  onSave,
  onClose,
}: Props) {
  const fieldId = useId();
  const [selectedClient, setSelectedClient] = useState<{ id: string; name: string } | null>(null);
  const [serviceId, setServiceId] = useState("");
  const [quantity, setQuantity] = useState<number | null>(1);
  const [paidAt, setPaidAt] = useState(moscowInput);
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState<NewPaymentCommand | null>(null);
  const [draftCommandId, setDraftCommandId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const initialDraftRef = useRef(initialDraft);
  if (!open) initialDraftRef.current = initialDraft;

  useEffect(() => {
    if (!open) return;
    const draft = initialDraftRef.current;
    setSelectedClient(draft?.clientId ? { id: draft.clientId, name: draft.clientName } : null);
    setServiceId(draft?.serviceId ?? "");
    setQuantity(draft?.quantity ?? 1);
    setPaidAt(draft?.paidAt ? moscowInput(new Date(draft.paidAt)) : moscowInput());
    setComment(draft?.comment ?? "");
    setPending(null);
    setDraftCommandId(draft?.commandId ?? null);
    setSubmitError(null);
  }, [open]);

  const options = paymentOptions?.services ?? [];
  const selectedService = options.find((item) => item.id === serviceId) ?? null;
  const retainedClients = useMemo(() => {
    if (!selectedClient || clientOptions.some((item) => item.id === selectedClient.id))
      return clientOptions;
    return [...clientOptions, selectedClient];
  }, [clientOptions, selectedClient]);
  const instant = utcFromMoscow(paidAt);
  const amount = selectedService && quantity ? selectedService.unitPrice * quantity : null;
  const canSubmit = Boolean(
    open &&
      canSave &&
      !saving &&
      !clientOptionsLoading &&
      !paymentOptionsLoading &&
      selectedClient &&
      selectedService &&
      quantity !== null &&
      Number.isSafeInteger(quantity) &&
      quantity > 0 &&
      instant &&
      paymentOptions?.paidAt,
  );

  useEffect(() => {
    if (!open) return;
    void onDraftChange({
      clientId: selectedClient?.id ?? "",
      clientName: selectedClient?.name ?? "",
      serviceId,
      quantity,
      paidAt: instant ?? "",
      comment,
      commandId: pending?.commandId ?? draftCommandId,
    }).catch((failure) =>
      setSubmitError(
        failure instanceof Error
          ? failure.message
          : "Черновик платежа не удалось сохранить на устройстве.",
      ),
    );
  }, [
    open,
    selectedClient,
    serviceId,
    quantity,
    instant,
    comment,
    pending?.commandId,
    draftCommandId,
    onDraftChange,
  ]);

  useEffect(() => {
    if (open && selectedClient && instant) return onLoadPaymentOptions(selectedClient.id, instant);
    return;
  }, [open, selectedClient, instant, onLoadPaymentOptions]);

  async function submit() {
    if (saving || !canSave) return;
    const command =
      pending ??
      (canSubmit && selectedService && selectedClient && instant && paymentOptions
        ? {
            commandId: draftCommandId ?? uuidv7(),
            clientId: selectedClient.id,
            serviceId: selectedService.id,
            quantity: quantity as number,
            expectedUnitPrice: selectedService.unitPrice,
            paidAt: paymentOptions.paidAt,
            comment: comment.trim() || null,
          }
        : null);
    if (!command) return;
    setPending(command);
    setDraftCommandId(command.commandId);
    await onDraftChange({
      commandId: command.commandId,
      clientId: selectedClient?.id ?? "",
      clientName: selectedClient?.name ?? "",
      serviceId,
      quantity,
      paidAt: instant ?? "",
      comment,
    });
    setSubmitError(null);
    try {
      await onSave(command);
      await onDraftClear();
      setPending(null);
      setDraftCommandId(null);
      setSelectedClient(null);
      setServiceId("");
      setQuantity(1);
      setComment("");
      setPaidAt(moscowInput());
      onClose();
    } catch (failure) {
      setSubmitError(failure instanceof Error ? failure.message : "Не удалось сохранить платёж.");
    }
  }

  function close() {
    if (saving) return;
    onClose();
  }

  return (
    <PaperDrawer open={open} onClose={close} title="Новый платёж" className={styles.editorDrawer}>
      {!clientSearchAvailable ? (
        <p role="status">Нет доступа к поиску клиентов.</p>
      ) : (
        <div className={styles.editorForm}>
          <label htmlFor={`${fieldId}-client`}>
            Клиент
            <PaperCombobox
              id={`${fieldId}-client`}
              aria-label="Клиент платежа"
              placeholder="Найти клиента"
              value={selectedClient?.id ?? ""}
              options={retainedClients.map((item) => ({ value: item.id, label: item.name }))}
              onSearchChange={onSearchClients}
              onValueChange={(id) => {
                const selected = retainedClients.find((item) => item.id === id) ?? null;
                setSelectedClient(selected);
                setServiceId("");
                setPending(null);
                setDraftCommandId(null);
                setSubmitError(null);
              }}
              disabled={saving}
            />
          </label>
          {clientOptionsHasMore ? <p role="status">Уточните поиск, чтобы найти клиента.</p> : null}
          {clientOptionsError ? <p role="alert">{clientOptionsError}</p> : null}
          <label htmlFor={`${fieldId}-date`}>
            Дата и время
            <DateTimeInput
              id={`${fieldId}-date`}
              aria-label="Дата и время платежа"
              value={paidAt || null}
              onChange={(value) => {
                setPaidAt(value ?? "");
                setPending(null);
                setDraftCommandId(null);
                setSubmitError(null);
              }}
              disabled={saving}
            />
          </label>
          <label htmlFor={`${fieldId}-service`}>
            Услуга
            <PaperSelect
              id={`${fieldId}-service`}
              aria-label="Услуга платежа"
              value={selectedService?.id ?? ""}
              options={options.map((item) => ({ value: item.id, label: item.name }))}
              onValueChange={(value) => {
                setServiceId(value);
                setPending(null);
                setDraftCommandId(null);
                setSubmitError(null);
              }}
              disabled={saving || paymentOptionsLoading || options.length === 0}
            />
          </label>
          <label htmlFor={`${fieldId}-quantity`}>
            Количество занятий
            <PaperNumberInput
              id={`${fieldId}-quantity`}
              aria-label="Количество занятий"
              value={quantity}
              onValueChange={(value) => {
                setQuantity(value);
                setPending(null);
                setDraftCommandId(null);
                setSubmitError(null);
              }}
              min={1}
              step={1}
              disabled={saving}
            />
          </label>
          <label htmlFor={`${fieldId}-comment`}>
            Комментарий
            <PaperInput
              id={`${fieldId}-comment`}
              aria-label="Комментарий к платежу"
              value={comment}
              onChange={(event) => {
                setComment(event.currentTarget.value);
                setPending(null);
                setDraftCommandId(null);
                setSubmitError(null);
              }}
              disabled={saving}
            />
          </label>
          <p className={styles.editorAmount} aria-live="polite">
            {selectedService && quantity
              ? `${moneyFormat.format(selectedService.unitPrice)} × ${quantity} = ${moneyFormat.format(amount ?? 0)}`
              : "Выберите клиента и услугу с действующей ценой."}
          </p>
          {paymentOptionsLoading ? <p role="status">Проверяем цену…</p> : null}
          {paymentOptionsError ? (
            <div role="alert">
              <p>{paymentOptionsError}</p>
            </div>
          ) : null}
          {options.length === 0 && !paymentOptionsLoading && selectedClient ? (
            <p>Нет услуг с действующей ценой на эту дату.</p>
          ) : null}
          {submitError ? (
            <div role="alert">
              <p>{submitError}</p>
            </div>
          ) : null}
          <div className={styles.editorActions}>
            <PaperButton onClick={close} disabled={saving}>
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
        </div>
      )}
    </PaperDrawer>
  );
}
