import { useEffect, useId, useMemo, useState } from "react";
import {
  type ClientBalanceTransferOptions,
  getClientBalanceTransferOptions,
  type NewBalanceTransferCommand,
  readClientBalanceTransferOptions,
} from "@/entities/finance";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { subscribeDataChanges, toApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { Icon } from "@/shared/ui/Icon";
import { LoadingState } from "@/shared/ui/loading";
import { PaperButton, PaperInput, PaperSelect } from "@/shared/ui/paper";
import { calculateTransferAmount, canTransferBalance } from "../model/transferRules";
import type { useClientBalanceTransfers } from "../model/useClientBalanceTransfers";
import styles from "./client-balance-transfers.module.css";

const currency = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "medium",
  timeStyle: "short",
});
const cacheKey = (clientId: string) => `server-cache:clients:balance-transfers:${clientId}`;
const draftKey = (clientId: string) => `balance-transfer:draft:${clientId}`;

type Props = {
  clientId: string;
  canTransfer: boolean;
  administrator: boolean;
  queue: ReturnType<typeof useClientBalanceTransfers>;
};

function readCached(value: unknown): ClientBalanceTransferOptions | null {
  if (!value || typeof value !== "object" || !("value" in value)) return null;
  try {
    return readClientBalanceTransferOptions(value.value);
  } catch {
    return null;
  }
}

export function ClientBalanceTransfersPanel({
  clientId,
  canTransfer,
  administrator,
  queue,
}: Props) {
  const { request, staff } = useStaffSession();
  const storage = useOfflineStorage();
  const formId = useId();
  const [options, setOptions] = useState<ClientBalanceTransferOptions | null>(null);
  const [loading, setLoading] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [sourceServiceId, setSourceServiceId] = useState("");
  const [targetServiceId, setTargetServiceId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [commandId, setCommandId] = useState(uuidv7);
  const [draftReady, setDraftReady] = useState(false);
  const clientTransfers = options?.transfers ?? [];
  const clientQueue = queue.items.filter((item) => item.command.clientId === clientId);
  const sources = options?.sources ?? [];
  const targets = options?.targets ?? [];
  const source = sources.find((entry) => entry.serviceId === sourceServiceId) ?? sources[0];
  const availableTargets = targets.filter((entry) => entry.serviceId !== source?.serviceId);
  const target =
    availableTargets.find((entry) => entry.serviceId === targetServiceId) ?? availableTargets[0];
  const parsedQuantity = Number(quantity);
  const amount = calculateTransferAmount(parsedQuantity, target?.unitPrice ?? 0);
  const canSubmit = Boolean(
    canTransfer &&
      canTransferBalance({ source, target, quantity: parsedQuantity, comment, administrator }) &&
      !submitting &&
      queue.loaded &&
      !queue.error,
  );

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setDraftReady(false);
    if (storage?.status !== "unlocked" || storage.staffId !== staff?.staffId) return;
    void storage
      .get(draftKey(clientId))
      .then((value) => {
        if (!active || !value || typeof value !== "object") return;
        if ("sourceServiceId" in value && typeof value.sourceServiceId === "string")
          setSourceServiceId(value.sourceServiceId);
        if ("targetServiceId" in value && typeof value.targetServiceId === "string")
          setTargetServiceId(value.targetServiceId);
        if ("quantity" in value && typeof value.quantity === "string") setQuantity(value.quantity);
        if ("comment" in value && typeof value.comment === "string") setComment(value.comment);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setDraftReady(true);
      });
    return () => {
      active = false;
    };
  }, [clientId, staff?.staffId, storage]);

  useEffect(() => {
    if (!draftReady || storage?.status !== "unlocked") return;
    void storage
      .put(draftKey(clientId), { sourceServiceId, targetServiceId, quantity, comment }, "pending", {
        pinned: true,
      })
      .catch(() => undefined);
  }, [clientId, comment, draftReady, quantity, sourceServiceId, storage, targetServiceId]);

  useEffect(() => {
    if (!canTransfer) return;
    const load = () => {
      let active = true;
      const controller = new AbortController();
      setLoading(true);
      setError(null);
      void request(
        (api, signal) =>
          getClientBalanceTransferOptions(
            api,
            AbortSignal.any([controller.signal, signal]),
            clientId,
          ),
        controller.signal,
      )
        .then(async (result) => {
          if (!active) return;
          setOptions(result);
          if (storage?.status === "unlocked" && storage.staffId) {
            try {
              await storage.put(
                cacheKey(clientId),
                { schemaVersion: 1, receivedAt: Date.now(), value: result },
                "cache",
              );
            } catch {
              setError("Перенос загружен, но не сохранён для работы без сети.");
            }
          }
        })
        .catch(async (failure: unknown) => {
          if (!active || controller.signal.aborted) return;
          let cached: ClientBalanceTransferOptions | null = null;
          try {
            cached = readCached(await storage?.get(cacheKey(clientId)));
          } catch {
            cached = null;
          }
          if (cached) setOptions(cached);
          else
            setError(
              toApiError(failure).status === 403
                ? "Нет доступа к переносу баланса."
                : "Не удалось загрузить услуги и историю переносов.",
            );
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
        controller.abort();
      };
    };
    let cancel = load();
    const unsubscribe = subscribeDataChanges(() => {
      cancel();
      cancel = load();
    });
    return () => {
      unsubscribe();
      cancel();
    };
  }, [clientId, canTransfer, request, storage]);

  const formError = useMemo(() => {
    if (!source || !target || !Number.isSafeInteger(parsedQuantity) || parsedQuantity < 1)
      return null;
    if (source.serviceId === target.serviceId)
      return "Исходная и целевая услуги должны различаться.";
    if (amount > source.amount) return "На исходной услуге недостаточно положительного остатка.";
    return null;
  }, [source, target, parsedQuantity, amount]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    if (!source || !target || !canSubmit) return;
    const command: NewBalanceTransferCommand = {
      commandId,
      clientId,
      sourceServiceId: source.serviceId,
      targetServiceId: target.serviceId,
      quantity: parsedQuantity,
      expectedUnitPrice: target.unitPrice,
      comment: comment.trim() || null,
    };
    setSubmitting(true);
    try {
      await queue.enqueue(command);
      if (storage?.status === "unlocked")
        await storage.remove(draftKey(clientId)).catch(() => undefined);
      setOpen(false);
      setQuantity("1");
      setComment("");
      setCommandId(uuidv7());
      if (navigator.onLine) {
        setSubmitError("Перенос поставлен в очередь и будет подтверждён сервером.");
      }
    } catch (failure) {
      setSubmitError(
        failure instanceof Error ? failure.message : "Не удалось сохранить перенос на устройстве.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!canTransfer) return null;
  return (
    <section
      className={styles.panel}
      aria-label="Перенос баланса"
      data-guide-target="client-balance-transfers"
    >
      <div className={styles.heading}>
        <h3>История переносов</h3>
        <PaperButton onClick={() => setOpen((value) => !value)}>
          <Icon name="arrow" size={17} />
          Перенести баланс
        </PaperButton>
      </div>
      {loading ? <LoadingState label="Загружаем баланс и переносы…" inline /> : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {queue.error ? (
        <p className={styles.error} role="alert">
          {queue.error}
        </p>
      ) : null}
      {!online ? (
        <p className={styles.muted}>
          Показаны ранее загруженные данные. Перенос сохранится на устройстве и отправится после
          восстановления связи.
        </p>
      ) : null}
      {clientQueue.map((item) => (
        <div
          key={item.command.commandId}
          className={
            item.status === "pending" || item.status === "confirmed" ? styles.pending : styles.error
          }
          role={item.status === "pending" || item.status === "confirmed" ? "status" : "alert"}
        >
          <span>
            {item.status === "pending"
              ? "Перенос ожидает подтверждения сервера."
              : item.status === "confirmed"
                ? "Перенос сохранён. Обновляем баланс с сервера."
                : (item.error ?? "Перенос отклонён.")}
          </span>
          {item.status === "conflict" ? (
            <span>
              Чтобы изменить условия, создайте новый перенос по обновлённым данным. Повтор сохранит
              прежние условия.
            </span>
          ) : null}
          {item.status === "conflict" || item.status === "rejected" ? (
            <PaperButton onClick={() => void queue.retry(item.command.commandId)}>
              Повторить
            </PaperButton>
          ) : null}
        </div>
      ))}
      {open ? (
        <form className={styles.form} onSubmit={(event) => void submit(event)}>
          <label htmlFor={`${formId}-source`}>
            <span>Списать с услуги</span>
            <PaperSelect
              id={`${formId}-source`}
              value={source?.serviceId ?? ""}
              options={sources.map((entry) => ({
                value: entry.serviceId,
                label: `${entry.serviceName} · ${currency.format(entry.amount)}`,
              }))}
              onValueChange={setSourceServiceId}
            />
          </label>
          <label htmlFor={`${formId}-target`}>
            <span>Покрыть занятия услуги</span>
            <PaperSelect
              id={`${formId}-target`}
              value={target?.serviceId ?? ""}
              options={availableTargets.map((entry) => ({
                value: entry.serviceId,
                label: `${entry.serviceName} · ${currency.format(entry.unitPrice)} за занятие`,
              }))}
              onValueChange={setTargetServiceId}
            />
          </label>
          <label htmlFor={`${formId}-quantity`}>
            <span>Количество занятий</span>
            <PaperInput
              id={`${formId}-quantity`}
              type="number"
              min={1}
              step={1}
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </label>
          <p className={styles.total} aria-live="polite">
            {target
              ? `${parsedQuantity || 0} × ${currency.format(target.unitPrice)} = ${currency.format(amount)}`
              : "Выберите целевую услугу."}
            {source && target && amount > 0 && amount <= source.amount
              ? ` · остаток ${currency.format(source.amount - amount)}`
              : ""}
          </p>
          {administrator ? (
            <label htmlFor={`${formId}-comment`}>
              <span>Комментарий</span>
              <PaperInput
                id={`${formId}-comment`}
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                required
              />
            </label>
          ) : (
            <label htmlFor={`${formId}-comment`}>
              <span>Комментарий</span>
              <PaperInput
                id={`${formId}-comment`}
                value={comment}
                onChange={(event) => setComment(event.target.value)}
              />
            </label>
          )}
          {formError ? (
            <p className={styles.error} role="alert">
              {formError}
            </p>
          ) : null}
          {submitError ? (
            <p className={styles.pending} role="status">
              {submitError}
            </p>
          ) : null}
          {sources.length === 0 ? (
            <p className={styles.muted}>Нет услуг с положительным остатком для переноса.</p>
          ) : null}
          {availableTargets.length === 0 ? (
            <p className={styles.muted}>Нет доступных целевых услуг для переноса.</p>
          ) : null}
          <div className={styles.actions}>
            <PaperButton type="button" onClick={() => setOpen(false)} disabled={submitting}>
              Отмена
            </PaperButton>
            <PaperButton type="submit" variant="primary" loading={submitting} disabled={!canSubmit}>
              Сохранить
            </PaperButton>
          </div>
        </form>
      ) : null}
      {clientTransfers.length ? (
        <ol className={styles.history}>
          {clientTransfers.map((transfer) => (
            <li key={transfer.id}>
              <div>
                <strong>{currency.format(transfer.amount)}</strong>
                <time dateTime={transfer.transferredAt}>
                  {dateFormat.format(new Date(transfer.transferredAt))}
                </time>
              </div>
              <p>
                {transfer.quantity} занятий: {transfer.sourceServiceName} →{" "}
                {transfer.targetServiceName}
              </p>
              {transfer.comment ? <p>{transfer.comment}</p> : null}
            </li>
          ))}
        </ol>
      ) : !loading ? (
        <p className={styles.muted}>Переносов пока нет.</p>
      ) : null}
    </section>
  );
}
