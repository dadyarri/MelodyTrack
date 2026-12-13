import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClientBalanceTransfer, type NewBalanceTransferCommand } from "@/entities/finance";
import { useOfflineStorage } from "@/entities/offline-storage";
import { type StaffIdentity, useStaffSession } from "@/entities/session";
import { isAbortError, toApiError } from "@/shared/api";
import { emitDataChange } from "@/shared/api/live-data";
import { isValidTransferAmount } from "./transferRules";

export type QueueItem = {
  command: NewBalanceTransferCommand;
  status: "pending" | "conflict" | "rejected" | "confirmed";
  error?: string;
  confirmedAt?: number;
};
export type Queue = { schemaVersion: 1; ownerStaffId: string; items: QueueItem[] };

export function canAccessBalanceTransfers(staff: StaffIdentity | null | undefined) {
  const finance = staff?.permissions.find((grant) => grant.permission === "financeRead");
  const transfer = staff?.permissions.find((grant) => grant.permission === "balanceTransfer");
  return Boolean(
    finance?.allowed &&
      finance.dataScope === "available" &&
      finance.timeScope === "any" &&
      transfer?.allowed &&
      transfer.dataScope === "available" &&
      ["any", "today", "currentMonth"].includes(transfer.timeScope ?? ""),
  );
}
const queueKey = (owner: string) => `balance-transfer:queue:${owner}`;
const queueError = "Локальная очередь переносов недоступна. Обратитесь к суперпользователю.";
const validId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function retryBalanceTransfer(items: QueueItem[], commandId: string): QueueItem[] {
  return items.map((item) =>
    item.command.commandId === commandId &&
    (item.status === "conflict" || item.status === "rejected")
      ? { command: item.command, status: "pending" }
      : item,
  );
}

export function readBalanceTransferQueue(value: unknown, ownerStaffId: string): Queue {
  if (value === undefined) return { schemaVersion: 1, ownerStaffId, items: [] };
  if (
    !value ||
    typeof value !== "object" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("ownerStaffId" in value) ||
    value.ownerStaffId !== ownerStaffId ||
    !("items" in value) ||
    !Array.isArray(value.items)
  )
    throw new Error(queueError);
  const items = value.items.map((raw): QueueItem | null => {
    if (!raw || typeof raw !== "object" || !("command" in raw) || !("status" in raw)) return null;
    const command = raw.command;
    if (
      !(
        (raw.status === "pending" ||
          raw.status === "conflict" ||
          raw.status === "rejected" ||
          raw.status === "confirmed") &&
        !!command &&
        typeof command === "object" &&
        "commandId" in command &&
        validId(command.commandId) &&
        "clientId" in command &&
        validId(command.clientId) &&
        "sourceServiceId" in command &&
        validId(command.sourceServiceId) &&
        "targetServiceId" in command &&
        validId(command.targetServiceId) &&
        (!("targetClientId" in command) ||
          command.targetClientId === null ||
          validId(command.targetClientId)) &&
        "quantity" in command &&
        (command.quantity === null ||
          (typeof command.quantity === "number" &&
            Number.isSafeInteger(command.quantity) &&
            command.quantity > 0)) &&
        "expectedUnitPrice" in command &&
        (command.expectedUnitPrice === null ||
          (typeof command.expectedUnitPrice === "number" &&
            Number.isFinite(command.expectedUnitPrice) &&
            command.expectedUnitPrice > 0)) &&
        (!("customAmount" in command) ||
          command.customAmount === null ||
          (typeof command.customAmount === "number" &&
            Number.isFinite(command.customAmount) &&
            command.customAmount > 0)) &&
        "comment" in command &&
        (command.comment === null || typeof command.comment === "string") &&
        (raw.status !== "confirmed" ||
          ("confirmedAt" in raw &&
            typeof raw.confirmedAt === "number" &&
            Number.isFinite(raw.confirmedAt)))
      )
    )
      return null;
    const quantityMode =
      command.quantity !== null &&
      command.expectedUnitPrice !== null &&
      (!("customAmount" in command) || command.customAmount === null);
    const amountMode =
      command.quantity === null &&
      command.expectedUnitPrice === null &&
      "customAmount" in command &&
      typeof command.customAmount === "number" &&
      isValidTransferAmount(command.customAmount);
    if (!quantityMode && !amountMode) return null;
    return {
      ...raw,
      command: {
        ...command,
        targetClientId: "targetClientId" in command ? command.targetClientId : null,
        customAmount: "customAmount" in command ? command.customAmount : null,
      },
    } as QueueItem;
  });
  if (items.some((item) => item === null)) throw new Error(queueError);
  return { schemaVersion: 1, ownerStaffId, items: items as QueueItem[] };
}

export function useClientBalanceTransfers() {
  const { request, staff, status } = useStaffSession();
  const storage = useOfflineStorage();
  const owner = canAccessBalanceTransfers(staff) ? (staff?.staffId ?? null) : null;
  const ready = storage?.status === "unlocked" && storage.staffId === owner;
  const [items, setItems] = useState<QueueItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pumping = useRef(false);
  const ownerRef = useRef(owner);
  ownerRef.current = owner;

  const refreshQueue = useCallback(async () => {
    if (!owner || !ready || !storage) return;
    const saved = await storage.get(queueKey(owner));
    if (ownerRef.current === owner) setItems(readBalanceTransferQueue(saved, owner).items);
  }, [owner, ready, storage]);

  const persist = useCallback(
    async (next: QueueItem[]) => {
      if (!owner || !ready || !storage) throw new Error("Локальное хранилище недоступно.");
      await storage.put(
        queueKey(owner),
        { schemaVersion: 1, ownerStaffId: owner, items: next },
        "pending",
        { pinned: true },
      );
      if (ownerRef.current !== owner) return;
      setItems(next);
      try {
        if (typeof BroadcastChannel !== "undefined") {
          const channel = new BroadcastChannel(`melodytrack.balance-transfer:${owner}`);
          channel.postMessage({ kind: "queue-updated", owner });
          channel.close();
        }
      } catch {
        /* The persisted queue remains available in this tab. */
      }
    },
    [owner, ready, storage],
  );

  const withLock = useCallback(async <T>(staffId: string, action: () => Promise<T>) => {
    if (!navigator.locks) throw new Error("Очередь переносов требует браузерную блокировку.");
    return navigator.locks.request(
      `melodytrack.balance-transfer:${staffId}`,
      { mode: "exclusive" },
      action,
    );
  }, []);

  useEffect(() => {
    let active = true;
    setLoaded(false);
    setItems([]);
    setError(null);
    if (!owner || !ready || !storage) return;
    void storage
      .get(queueKey(owner))
      .then((saved) => {
        if (!active || ownerRef.current !== owner) return;
        const queue = readBalanceTransferQueue(saved, owner);
        setItems(queue.items);
        setLoaded(true);
      })
      .catch(() => {
        if (active) {
          setError(queueError);
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [owner, ready, storage]);

  useEffect(() => {
    if (!owner || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(`melodytrack.balance-transfer:${owner}`);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (
        event.data &&
        typeof event.data === "object" &&
        "kind" in event.data &&
        event.data.kind === "queue-updated"
      )
        void refreshQueue().catch(() => {
          if (ownerRef.current === owner) setError(queueError);
        });
    };
    return () => channel.close();
  }, [owner, refreshQueue]);

  const send = useCallback(
    async (command: NewBalanceTransferCommand, signal: AbortSignal) => {
      await request(
        (api, requestSignal) =>
          createClientBalanceTransfer(api, AbortSignal.any([signal, requestSignal]), command),
        signal,
      );
    },
    [request],
  );

  const pump = useCallback(async () => {
    if (
      !owner ||
      !ready ||
      !loaded ||
      status !== "authenticated" ||
      !navigator.onLine ||
      pumping.current
    )
      return;
    pumping.current = true;
    const signal = AbortSignal.timeout(20_000);
    try {
      await withLock(owner, async () => {
        if (ownerRef.current !== owner) return;
        let current = readBalanceTransferQueue(await storage?.get(queueKey(owner)), owner).items;
        for (const item of current) {
          if (signal.aborted || ownerRef.current !== owner) break;
          if (item.status !== "pending") continue;
          try {
            await send(item.command, signal);
            if (signal.aborted || ownerRef.current !== owner) break;
            const confirmedAt = Date.now();
            current = current.map((candidate) =>
              candidate.command.commandId === item.command.commandId
                ? { command: candidate.command, status: "confirmed", confirmedAt }
                : candidate,
            );
            await persist(current);
            emitDataChange();
          } catch (error) {
            if (isAbortError(error) || signal.aborted || ownerRef.current !== owner) break;
            if (toApiError(error).transient) break;
            const message =
              toApiError(error).status === 409
                ? "Баланс или тариф изменился. Обновите данные и проверьте перенос."
                : "Сервер отклонил перенос. Проверьте права и данные.";
            current = current.map((candidate) =>
              candidate.command.commandId === item.command.commandId
                ? {
                    ...candidate,
                    status: toApiError(error).status === 409 ? "conflict" : "rejected",
                    error: message,
                  }
                : candidate,
            );
            await persist(current);
            emitDataChange();
          }
        }
      });
      setError(null);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Не удалось открыть очередь переносов.",
      );
    } finally {
      pumping.current = false;
    }
  }, [owner, ready, loaded, status, storage, send, persist, withLock]);

  useEffect(() => {
    const sync = () => void pump();
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    void pump();
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
    };
  }, [pump]);

  const enqueue = useCallback(
    async (command: NewBalanceTransferCommand) => {
      if (!validId(command.commandId) || !owner || !ready || !loaded || error)
        throw new Error(error ?? "Очередь переноса недоступна.");
      await withLock(owner, async () => {
        if (ownerRef.current !== owner) throw new Error("Сотрудник сменил сеанс.");
        const current = readBalanceTransferQueue(await storage?.get(queueKey(owner)), owner).items;
        if (ownerRef.current !== owner) throw new Error("Сотрудник сменил сеанс.");
        const existing = current.find((item) => item.command.commandId === command.commandId);
        if (existing) {
          if (JSON.stringify(existing.command) !== JSON.stringify(command))
            throw new Error("Идентификатор уже использован.");
        } else {
          await persist([...current, { command, status: "pending" }]);
        }
      });
      void pump();
    },
    [owner, ready, loaded, error, storage, persist, pump, withLock],
  );

  const retry = useCallback(
    async (commandId: string) => {
      if (!owner || !ready || !loaded) return;
      try {
        await withLock(owner, async () => {
          if (ownerRef.current !== owner) return;
          const current = readBalanceTransferQueue(
            await storage?.get(queueKey(owner)),
            owner,
          ).items;
          if (ownerRef.current !== owner) return;
          await persist(retryBalanceTransfer(current, commandId));
        });
        setError(null);
        void pump();
      } catch (failure) {
        setError(
          failure instanceof Error ? failure.message : "Не удалось открыть очередь переносов.",
        );
      }
    },
    [owner, ready, loaded, storage, persist, pump, withLock],
  );

  const acknowledgeFreshSnapshot = useCallback(
    async (clientId: string, receivedAt: number) => {
      if (!owner || !ready || !loaded) return;
      try {
        await withLock(owner, async () => {
          if (ownerRef.current !== owner) return;
          const current = readBalanceTransferQueue(
            await storage?.get(queueKey(owner)),
            owner,
          ).items;
          if (ownerRef.current !== owner) return;
          const next = current.filter(
            (item) =>
              !(
                (item.command.clientId === clientId ||
                  (item.command.targetClientId ?? item.command.clientId) === clientId) &&
                item.status === "confirmed" &&
                (item.confirmedAt ?? Number.MAX_SAFE_INTEGER) < receivedAt
              ),
          );
          if (next.length !== current.length) await persist(next);
        });
      } catch (failure) {
        setError(
          failure instanceof Error ? failure.message : "Не удалось обновить локальную очередь.",
        );
      }
    },
    [owner, ready, loaded, storage, persist, withLock],
  );

  const pendingClientIds = useMemo(
    () =>
      new Set(
        items
          .filter((item) => item.status === "pending" || item.status === "confirmed")
          .flatMap((item) => [
            item.command.clientId,
            item.command.targetClientId ?? item.command.clientId,
          ]),
      ),
    [items],
  );

  return {
    loaded: Boolean(owner) && loaded,
    error: owner ? error : null,
    items: owner ? items : [],
    pendingClientIds,
    enqueue,
    retry,
    acknowledgeFreshSnapshot,
  };
}
