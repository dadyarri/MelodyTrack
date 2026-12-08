import { useEffect, useId, useMemo, useState } from "react";
import { clientName, getClientDirectory, initialDirectoryQuery } from "@/entities/client-directory";
import {
  type ClientBalanceTransferOptions,
  getClientBalanceTransferOptions,
  type NewBalanceTransferCommand,
  readCachedClientBalanceTransferOptions,
} from "@/entities/finance";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { subscribeDataChanges, toApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { Icon } from "@/shared/ui/Icon";
import { LoadingState } from "@/shared/ui/loading";
import {
  PaperButton,
  PaperCombobox,
  PaperDrawer,
  PaperInput,
  PaperSelect,
} from "@/shared/ui/paper";
import { readBalanceTransferDraft } from "../model/balanceTransferDraft";
import {
  calculateTransferAmount,
  canTransferBalance,
  isValidTransferAmount,
} from "../model/transferRules";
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
  clientName: string;
  canTransfer: boolean;
  administrator: boolean;
  queue: ReturnType<typeof useClientBalanceTransfers>;
};

function readCached(value: unknown, legacyClientName: string): ClientBalanceTransferOptions | null {
  if (!value || typeof value !== "object" || !("value" in value)) return null;
  try {
    return readCachedClientBalanceTransferOptions(value.value, legacyClientName);
  } catch {
    return null;
  }
}

export function ClientBalanceTransfersPanel({
  clientId,
  clientName: currentClientName,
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
  const [mode, setMode] = useState<"quantity" | "amount">("quantity");
  const [customAmount, setCustomAmount] = useState("");
  const [targetClientId, setTargetClientId] = useState(clientId);
  const [targetClientName, setTargetClientName] = useState(currentClientName);
  const [targetClientVerified, setTargetClientVerified] = useState(targetClientId === clientId);
  const [clientQuery, setClientQuery] = useState("");
  const [clientOptions, setClientOptions] = useState<{ id: string; name: string }[]>([]);
  const [clientSearchError, setClientSearchError] = useState<string | null>(null);
  const [clientSearchLoading, setClientSearchLoading] = useState(false);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [commandId, setCommandId] = useState(uuidv7);
  const [draftReady, setDraftReady] = useState(false);
  const clientTransfers = options?.transfers ?? [];
  const clientQueue = queue.items.filter(
    (item) =>
      item.command.clientId === clientId ||
      (item.command.targetClientId ?? item.command.clientId) === clientId,
  );
  const sources = options?.sources ?? [];
  const targets = options?.targets ?? [];
  const source = sources.find((entry) => entry.serviceId === sourceServiceId) ?? sources[0];
  const availableTargets = targets.filter(
    (entry) => targetClientId !== clientId || entry.serviceId !== source?.serviceId,
  );
  const target =
    availableTargets.find((entry) => entry.serviceId === targetServiceId) ?? availableTargets[0];
  const parsedQuantity = Number(quantity);
  const parsedCustomAmount = Number(customAmount.replace(",", "."));
  const amount =
    mode === "quantity"
      ? calculateTransferAmount(parsedQuantity, target?.unitPrice ?? 0)
      : parsedCustomAmount;
  const canSubmit = Boolean(
    canTransfer &&
      canTransferBalance({
        source,
        target,
        sourceClientId: clientId,
        targetClientId,
        mode,
        quantity: parsedQuantity,
        customAmount: parsedCustomAmount,
        comment,
        administrator,
      }) &&
      (targetClientId === clientId || targetClientVerified || !navigator.onLine) &&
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
        if (!active) return;
        const draft = readBalanceTransferDraft(value, clientId, currentClientName);
        if (!draft) return;
        setSourceServiceId(draft.sourceServiceId);
        setTargetServiceId(draft.targetServiceId);
        setQuantity(draft.quantity);
        setMode(draft.mode);
        setCustomAmount(draft.customAmount);
        setTargetClientId(draft.targetClientId);
        setTargetClientName(draft.targetClientName);
        setTargetClientVerified(draft.targetClientId === clientId);
        setClientQuery(draft.targetClientId === clientId ? "" : draft.targetClientName);
        setComment(draft.comment);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setDraftReady(true);
      });
    return () => {
      active = false;
    };
  }, [clientId, currentClientName, staff?.staffId, storage]);

  useEffect(() => {
    if (!draftReady || storage?.status !== "unlocked") return;
    void storage
      .put(
        draftKey(clientId),
        {
          sourceServiceId,
          targetServiceId,
          quantity,
          mode,
          customAmount,
          targetClientId,
          targetClientName,
          comment,
        },
        "pending",
        { pinned: true },
      )
      .catch(() => undefined);
  }, [
    clientId,
    comment,
    customAmount,
    draftReady,
    mode,
    quantity,
    sourceServiceId,
    storage,
    targetClientId,
    targetClientName,
    targetServiceId,
  ]);

  useEffect(() => {
    if (!canTransfer || !open || !online) {
      setClientSearchLoading(false);
      return;
    }
    let active = true;
    const controller = new AbortController();
    setClientSearchLoading(true);
    setClientSearchError(null);
    const timeout = window.setTimeout(() => {
      void request(
        (api, signal) =>
          getClientDirectory(api, AbortSignal.any([controller.signal, signal]), {
            ...initialDirectoryQuery,
            q: clientQuery,
            pageSize: 10,
          }),
        controller.signal,
      )
        .then((page) => {
          if (!active) return;
          const clients = page.items.map((client) => ({ id: client.id, name: clientName(client) }));
          setClientOptions(clients);
          const selected = clients.find((client) => client.id === targetClientId);
          if (selected) {
            setTargetClientName(selected.name);
            setTargetClientVerified(true);
          }
        })
        .catch((failure: unknown) => {
          if (active && !controller.signal.aborted)
            setClientSearchError(
              toApiError(failure).status === 403
                ? "Нет доступа к поиску клиентов."
                : "Не удалось найти клиента.",
            );
        })
        .finally(() => {
          if (active) setClientSearchLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [canTransfer, clientQuery, online, open, request, targetClientId]);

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
            cached = readCached(await storage?.get(cacheKey(clientId)), currentClientName);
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
  }, [clientId, canTransfer, currentClientName, request, storage]);

  const formError = useMemo(() => {
    if (
      !source ||
      !target ||
      (mode === "quantity" && (!Number.isSafeInteger(parsedQuantity) || parsedQuantity < 1))
    )
      return null;
    if (targetClientId === clientId && source.serviceId === target.serviceId)
      return "Исходная и целевая услуги должны различаться.";
    if (mode === "amount" && (!Number.isFinite(parsedCustomAmount) || parsedCustomAmount <= 0))
      return "Укажите сумму больше нуля.";
    if (mode === "quantity" && amount === 0) return "Сумма превышает допустимый предел.";
    if (amount > 999_999_999_999.99) return "Сумма превышает допустимый предел.";
    if (mode === "amount" && !isValidTransferAmount(parsedCustomAmount))
      return "Сумма должна быть указана с точностью до копеек.";
    if (amount > source.amount) return "На исходной услуге недостаточно положительного остатка.";
    return null;
  }, [source, target, parsedQuantity, amount, mode, targetClientId, clientId, parsedCustomAmount]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    if (!source || !target || !canSubmit) return;
    const command: NewBalanceTransferCommand = {
      commandId,
      clientId,
      targetClientId: targetClientId === clientId ? null : targetClientId,
      sourceServiceId: source.serviceId,
      targetServiceId: target.serviceId,
      quantity: mode === "quantity" ? parsedQuantity : null,
      expectedUnitPrice: mode === "quantity" ? target.unitPrice : null,
      customAmount: mode === "amount" ? amount : null,
      comment: comment.trim() || null,
    };
    setSubmitting(true);
    try {
      await queue.enqueue(command);
      if (storage?.status === "unlocked")
        await storage.remove(draftKey(clientId)).catch(() => undefined);
      setOpen(false);
      setQuantity("1");
      setCustomAmount("");
      setMode("quantity");
      setTargetClientId(clientId);
      setTargetClientName(currentClientName);
      setTargetClientVerified(true);
      setTargetServiceId("");
      setClientQuery("");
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
        <PaperButton onClick={() => setOpen(true)}>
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
      <PaperDrawer
        open={open && canTransfer}
        title="Перенести баланс"
        onClose={() => {
          if (!submitting) setOpen(false);
        }}
      >
        <form className={styles.form} onSubmit={(event) => void submit(event)}>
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
              Перенос сохранится на устройстве и отправится после восстановления связи.
            </p>
          ) : null}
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
          <label htmlFor={`${formId}-target-client`}>
            <span>Клиент-получатель</span>
            <PaperCombobox
              id={`${formId}-target-client`}
              aria-label="Клиент-получатель баланса"
              placeholder="Найти клиента"
              value={targetClientId}
              options={[
                { id: clientId, name: currentClientName },
                ...(targetClientId !== clientId
                  ? [{ id: targetClientId, name: targetClientName }]
                  : []),
                ...clientOptions,
              ]
                .filter(
                  (item, index, all) => all.findIndex((entry) => entry.id === item.id) === index,
                )
                .map((item) => ({ value: item.id, label: item.name }))}
              onSearchChange={setClientQuery}
              onValueChange={(id) => {
                const selected =
                  id === clientId
                    ? { id: clientId, name: currentClientName }
                    : clientOptions.find((entry) => entry.id === id);
                if (!selected) return;
                setTargetClientId(selected.id);
                setTargetClientName(selected.name);
                setTargetClientVerified(true);
                setTargetServiceId("");
              }}
            />
            {clientSearchLoading ? <span>Ищем клиентов…</span> : null}
            {clientSearchError ? (
              <span className={styles.error} role="alert">
                {clientSearchError}
              </span>
            ) : null}
          </label>
          <label htmlFor={`${formId}-target`}>
            <span>Целевая услуга</span>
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
          <label htmlFor={`${formId}-mode`}>
            <span>Способ расчёта</span>
            <PaperSelect
              id={`${formId}-mode`}
              value={mode}
              options={[
                { value: "quantity", label: "Количество занятий" },
                { value: "amount", label: "Сумма" },
              ]}
              onValueChange={(value) => setMode(value as "quantity" | "amount")}
            />
          </label>
          {mode === "quantity" ? (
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
          ) : (
            <label htmlFor={`${formId}-amount`}>
              <span>Сумма переноса</span>
              <PaperInput
                id={`${formId}-amount`}
                type="number"
                min={0.01}
                step={0.01}
                value={customAmount}
                onChange={(event) => setCustomAmount(event.target.value)}
              />
            </label>
          )}
          <p className={styles.total} aria-live="polite">
            {target
              ? mode === "quantity"
                ? `${parsedQuantity || 0} × ${currency.format(target.unitPrice)} = ${currency.format(amount)}`
                : amount > 0
                  ? `Сумма переноса: ${currency.format(amount)}`
                  : "Укажите сумму переноса."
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
      </PaperDrawer>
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
                {transfer.sourceClientName} · {transfer.sourceServiceName} →{" "}
                {transfer.targetClientName} · {transfer.targetServiceName}
              </p>
              <p>
                {transfer.quantity !== null
                  ? `${transfer.quantity} занятий по ${currency.format(transfer.unitPrice ?? 0)}`
                  : "Произвольная сумма"}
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
