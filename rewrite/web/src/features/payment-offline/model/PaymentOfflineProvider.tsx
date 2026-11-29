import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ClientPaymentPage,
  createClientPayment,
  deletePayment,
  getClientFinancialHistory,
  getPaymentCreationOptions,
  type NewPaymentCommand,
  type PaymentHistoryItem,
  type PaymentUpdateCommand,
  readClientPaymentOptions,
  readClientPaymentPage,
  updatePayment,
} from "@/entities/finance";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { ApiError, isAbortError, isObject, toApiError } from "@/shared/api";
import { emitDataChange } from "@/shared/api/live-data";
import { type CacheRead, readWithServerCache } from "@/shared/offline/serverCache";

export type PaymentDeleteCommand = {
  paymentId: string;
  commandId: string;
  expectedVersion: number;
};
export type PaymentOfflineCommand = {
  schemaVersion: 1;
  ownerStaffId: string;
  commandId: string;
  operation: "create" | "update" | "delete";
  paymentId: string;
  payload: NewPaymentCommand | PaymentUpdateCommand | PaymentDeleteCommand;
  base: PaymentHistoryItem | null;
  projection: PaymentHistoryItem | null;
  createdAt: number;
  status: "pending" | "conflict" | "rejected";
  error?: string;
};
export type ConfirmedPaymentCommand = Omit<PaymentOfflineCommand, "status" | "error"> & {
  status: "confirmed";
  confirmedAt: number;
};
type Queue = {
  schemaVersion: 1;
  ownerStaffId: string;
  commands: PaymentOfflineCommand[];
  confirmedCommands: ConfirmedPaymentCommand[];
  acceptedCommandIds: string[];
  balancePendingClientIds: string[];
  balanceGeneration: number;
};
type OfflineValue = {
  ready: boolean;
  syncing: boolean;
  error: string | null;
  commands: PaymentOfflineCommand[];
  confirmedCommands: ConfirmedPaymentCommand[];
  acceptedCommandIds: string[];
  revision: number;
  enqueueCreate(command: NewPaymentCommand, projection: PaymentHistoryItem): Promise<void>;
  enqueueUpdate(
    command: PaymentUpdateCommand,
    base: PaymentHistoryItem,
    projection: PaymentHistoryItem,
  ): Promise<void>;
  enqueueDelete(command: PaymentDeleteCommand, base: PaymentHistoryItem): Promise<void>;
  retry(commandId: string): Promise<void>;
  discard(commandId: string): Promise<void>;
  readCache<T>(
    key: string,
    load: () => Promise<T>,
    read: (value: unknown) => T,
    signal: AbortSignal,
  ): Promise<CacheRead<T>>;
  get(key: string): Promise<unknown | undefined>;
  put(
    key: string,
    value: unknown,
    kind?: "cache" | "pending" | "applied" | "conflict",
  ): Promise<void>;
  remove(key: string): Promise<void>;
  readClientHistory(
    clientId: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<ClientPaymentPage>;
  readCreateOptions(
    paidAt: string | null,
    signal: AbortSignal,
    legacyClientId?: string,
  ): Promise<ReturnType<typeof readClientPaymentOptions>>;
  projectClientHistory(page: ClientPaymentPage | null, clientId: string): ClientPaymentPage | null;
  hasPendingClientCommands(clientId: string): boolean;
  getBalanceGeneration(): number;
  confirmClientBalanceRefresh(clientIds: string[], observedGeneration: number): Promise<void>;
};

const Context = createContext<OfflineValue | null>(null);
const localError = "Не удалось сохранить очередь платежей на этом устройстве.";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const scoped = (owner: string, key: string) => `payment-offline:${owner}:${key}`;
const unavailableGet = async (_id: string): Promise<unknown | undefined> => undefined;
const unavailablePut = async (
  _id: string,
  _value: unknown,
  _kind: "pending" | "cache" | "applied" | "conflict",
  _options?: { pinned?: boolean },
): Promise<void> => {
  throw new Error(localError);
};
const unavailableRemove = async (_id: string): Promise<void> => {
  throw new Error(localError);
};
const safeFailure = (status: number) =>
  status === 409
    ? "Платёж изменился на сервере. Проверьте актуальные данные перед повтором."
    : "Сервер отклонил платёж. Проверьте права и данные перед повтором.";

function emptyQueue(ownerStaffId: string): Queue {
  return {
    schemaVersion: 1,
    ownerStaffId,
    commands: [],
    confirmedCommands: [],
    acceptedCommandIds: [],
    balancePendingClientIds: [],
    balanceGeneration: 0,
  };
}

function validHistoryItem(value: unknown): value is PaymentHistoryItem {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    uuid.test(value.id) &&
    typeof value.clientId === "string" &&
    uuid.test(value.clientId) &&
    typeof value.clientName === "string" &&
    typeof value.serviceId === "string" &&
    uuid.test(value.serviceId) &&
    typeof value.serviceName === "string" &&
    typeof value.version === "number" &&
    Number.isSafeInteger(value.version) &&
    value.version > 0 &&
    (value.quantity === null ||
      (typeof value.quantity === "number" &&
        Number.isSafeInteger(value.quantity) &&
        value.quantity > 0)) &&
    (value.unitPrice === null ||
      (typeof value.unitPrice === "number" &&
        Number.isFinite(value.unitPrice) &&
        value.unitPrice > 0)) &&
    (value.quantity === null) === (value.unitPrice === null) &&
    typeof value.amount === "number" &&
    Number.isFinite(value.amount) &&
    value.amount > 0 &&
    typeof value.paidAt === "string" &&
    Number.isFinite(Date.parse(value.paidAt)) &&
    (value.comment === null || typeof value.comment === "string")
  );
}

function validCommandPayload(
  value: unknown,
  operation: PaymentOfflineCommand["operation"],
): value is Record<string, unknown> {
  if (!isObject(value) || typeof value.commandId !== "string" || !uuid.test(value.commandId))
    return false;
  if (operation === "create")
    return (
      typeof value.clientId === "string" &&
      uuid.test(value.clientId) &&
      typeof value.serviceId === "string" &&
      uuid.test(value.serviceId) &&
      typeof value.quantity === "number" &&
      Number.isSafeInteger(value.quantity) &&
      value.quantity > 0 &&
      typeof value.expectedUnitPrice === "number" &&
      Number.isFinite(value.expectedUnitPrice) &&
      value.expectedUnitPrice > 0 &&
      typeof value.paidAt === "string" &&
      Number.isFinite(Date.parse(value.paidAt)) &&
      (value.comment === null || typeof value.comment === "string")
    );
  if (
    typeof value.expectedVersion !== "number" ||
    !Number.isSafeInteger(value.expectedVersion) ||
    value.expectedVersion < 1
  )
    return false;
  if (operation === "delete") return true;
  return (
    typeof value.clientId === "string" &&
    uuid.test(value.clientId) &&
    typeof value.serviceId === "string" &&
    uuid.test(value.serviceId) &&
    (value.quantity === null ||
      (typeof value.quantity === "number" &&
        Number.isSafeInteger(value.quantity) &&
        value.quantity > 0)) &&
    typeof value.paidAt === "string" &&
    Number.isFinite(Date.parse(value.paidAt)) &&
    typeof value.comment === "string" &&
    (value.expectedUnitPrice === null ||
      (typeof value.expectedUnitPrice === "number" &&
        Number.isFinite(value.expectedUnitPrice) &&
        value.expectedUnitPrice > 0))
  );
}

function isQueue(value: unknown, owner: string): value is Queue {
  return (
    isObject(value) &&
    value.schemaVersion === 1 &&
    value.ownerStaffId === owner &&
    Array.isArray(value.commands) &&
    (value.confirmedCommands === undefined || Array.isArray(value.confirmedCommands)) &&
    Array.isArray(value.acceptedCommandIds) &&
    Array.isArray(value.balancePendingClientIds) &&
    (value.balanceGeneration === undefined ||
      (typeof value.balanceGeneration === "number" &&
        Number.isSafeInteger(value.balanceGeneration) &&
        value.balanceGeneration >= 0)) &&
    value.acceptedCommandIds.every((id) => typeof id === "string" && uuid.test(id)) &&
    value.balancePendingClientIds.every((id) => typeof id === "string" && uuid.test(id)) &&
    value.commands.every(
      (item) =>
        isObject(item) &&
        item.schemaVersion === 1 &&
        item.ownerStaffId === owner &&
        typeof item.commandId === "string" &&
        typeof item.paymentId === "string" &&
        uuid.test(item.paymentId) &&
        (item.operation === "create" ||
          item.operation === "update" ||
          item.operation === "delete") &&
        validCommandPayload(item.payload, item.operation) &&
        item.commandId === item.payload.commandId &&
        (item.base === null || validHistoryItem(item.base)) &&
        (item.projection === null || validHistoryItem(item.projection)) &&
        typeof item.createdAt === "number" &&
        Number.isFinite(item.createdAt) &&
        item.createdAt > 0 &&
        (item.status === "pending" || item.status === "conflict" || item.status === "rejected") &&
        (item.error === undefined || typeof item.error === "string") &&
        (item.operation !== "create" ||
          (item.paymentId === item.commandId &&
            item.projection?.id === item.commandId &&
            item.projection.version === 1)) &&
        (item.operation !== "update" ||
          (item.base !== null &&
            item.projection?.id === item.paymentId &&
            item.projection.version === item.base.version + 1 &&
            item.payload.expectedVersion === item.base.version)) &&
        (item.operation !== "delete" ||
          (item.base?.id === item.paymentId &&
            item.projection === null &&
            item.payload.expectedVersion === item.base.version)),
    ) &&
    (value.confirmedCommands ?? []).every(
      (item) =>
        isObject(item) &&
        item.schemaVersion === 1 &&
        item.ownerStaffId === owner &&
        typeof item.commandId === "string" &&
        uuid.test(item.commandId) &&
        typeof item.paymentId === "string" &&
        uuid.test(item.paymentId) &&
        (item.operation === "create" ||
          item.operation === "update" ||
          item.operation === "delete") &&
        validCommandPayload(item.payload, item.operation) &&
        item.commandId === item.payload.commandId &&
        (item.base === null || validHistoryItem(item.base)) &&
        (item.projection === null || validHistoryItem(item.projection)) &&
        typeof item.createdAt === "number" &&
        Number.isFinite(item.createdAt) &&
        item.createdAt > 0 &&
        item.status === "confirmed" &&
        typeof item.confirmedAt === "number" &&
        Number.isFinite(item.confirmedAt) &&
        item.confirmedAt > 0 &&
        (item.operation !== "create" ||
          (item.paymentId === item.commandId &&
            item.projection?.id === item.commandId &&
            item.projection.version === 1)) &&
        (item.operation !== "update" ||
          (item.base !== null &&
            item.base.id === item.paymentId &&
            item.projection?.id === item.paymentId &&
            item.projection.version === item.base.version + 1 &&
            item.payload.expectedVersion === item.base.version)) &&
        (item.operation !== "delete" ||
          (item.base?.id === item.paymentId &&
            item.projection === null &&
            item.payload.expectedVersion === item.base.version)),
    )
  );
}

function apiFailureMessage(cause: unknown): string | null {
  const error = toApiError(cause);
  if (error.status === 409 || (error.status >= 400 && error.status < 500 && error.status !== 429))
    return safeFailure(error.status);
  return null;
}

function payloadMatches(
  existing: Pick<PaymentOfflineCommand, "operation" | "payload">,
  operation: PaymentOfflineCommand["operation"],
  payload: PaymentOfflineCommand["payload"],
): boolean {
  return (
    existing.operation === operation && JSON.stringify(existing.payload) === JSON.stringify(payload)
  );
}

export function PaymentOfflineProvider({ children }: { children: ReactNode }) {
  const { staff, request, status } = useStaffSession();
  const storage = useOfflineStorage();
  const owner = staff?.staffId ?? null;
  const vaultReady = storage?.status === "unlocked" && storage.staffId === owner;
  const [ready, setReady] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commands, setCommands] = useState<PaymentOfflineCommand[]>([]);
  const [confirmedCommands, setConfirmedCommands] = useState<ConfirmedPaymentCommand[]>([]);
  const [acceptedCommandIds, setAcceptedCommandIds] = useState<string[]>([]);
  const [balancePendingClientIds, setBalancePendingClientIds] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const ownerRef = useRef(owner);
  const generation = useRef(0);
  const balanceGeneration = useRef(0);
  const confirmedCommandsRef = useRef(confirmedCommands);
  confirmedCommandsRef.current = confirmedCommands;
  const pumping = useRef(false);
  const pumpRef = useRef<() => Promise<void>>(async () => undefined);

  const rawGet = storage?.get ?? unavailableGet;
  const rawPut = storage?.put ?? unavailablePut;
  const rawRemove = storage?.remove ?? unavailableRemove;
  const readQueue = useCallback(
    async (staffId: string): Promise<Queue> => {
      const stored = await rawGet(scoped(staffId, "queue"));
      if (stored === undefined) return emptyQueue(staffId);
      if (!isQueue(stored, staffId)) throw new Error(localError);
      return {
        ...stored,
        confirmedCommands: stored.confirmedCommands ?? [],
        balanceGeneration: stored.balanceGeneration ?? 0,
      };
    },
    [rawGet],
  );
  const saveQueue = useCallback(
    async (queue: Queue): Promise<void> => {
      await rawPut(scoped(queue.ownerStaffId, "queue"), queue, "pending", { pinned: true });
    },
    [rawPut],
  );
  const publish = useCallback((queue: Queue) => {
    if (ownerRef.current !== queue.ownerStaffId) return;
    confirmedCommandsRef.current = queue.confirmedCommands;
    setCommands(queue.commands);
    setConfirmedCommands(queue.confirmedCommands);
    setAcceptedCommandIds(queue.acceptedCommandIds);
    setBalancePendingClientIds(queue.balancePendingClientIds);
    balanceGeneration.current = queue.balanceGeneration;
  }, []);
  const withLock = useCallback(
    async <T,>(staffId: string, action: () => Promise<T>): Promise<T> => {
      if (!navigator.locks) throw new Error("Очередь платежей требует браузерную блокировку.");
      return navigator.locks.request(
        `melodytrack.payment-work:${staffId}`,
        { mode: "exclusive" },
        action,
      );
    },
    [],
  );
  const get = useCallback(
    async (key: string) => (owner ? rawGet(scoped(owner, key)) : undefined),
    [owner, rawGet],
  );
  const put = useCallback(
    async (
      key: string,
      value: unknown,
      kind: "cache" | "pending" | "applied" | "conflict" = "cache",
    ) => {
      if (!owner || !vaultReady) throw new Error(localError);
      await rawPut(scoped(owner, key), value, kind);
    },
    [owner, vaultReady, rawPut],
  );
  const remove = useCallback(
    async (key: string) => {
      if (!owner || !vaultReady) throw new Error(localError);
      await rawRemove(scoped(owner, key));
    },
    [owner, vaultReady, rawRemove],
  );
  const readCache = useCallback(
    async <T,>(
      key: string,
      load: () => Promise<T>,
      read: (value: unknown) => T,
      signal: AbortSignal,
    ) => {
      const requestStartedAt = Date.now();
      const cacheStorage =
        owner && vaultReady
          ? {
              get: (name: string) => rawGet(scoped(owner, name)),
              put: (name: string, value: unknown, kind: "cache") =>
                rawPut(scoped(owner, name), value, kind),
            }
          : null;
      const result = await readWithServerCache(cacheStorage, key, load, read, signal);
      const latestAck = confirmedCommandsRef.current.reduce(
        (latest, item) => Math.max(latest, item.confirmedAt),
        0,
      );
      if (result.source === "server" && latestAck > requestStartedAt) {
        const receivedAt = requestStartedAt;
        if (cacheStorage) {
          try {
            await cacheStorage.put(
              key,
              { schemaVersion: 1, receivedAt, value: result.value },
              "cache",
            );
          } catch {
            /* The request result remains usable in this tab. */
          }
        }
        return { ...result, receivedAt };
      }
      return result;
    },
    [owner, vaultReady, rawGet, rawPut],
  );
  const readClientHistory = useCallback(
    async (clientId: string, limit: number, signal: AbortSignal) => {
      if (
        !staff?.permissions.some(
          (grant) =>
            grant.permission === "financeRead" &&
            grant.allowed &&
            grant.dataScope === "available" &&
            grant.timeScope === "any",
        )
      )
        throw new ApiError("Нет доступа к истории платежей.", 403);
      const key = `server-cache:payments:client-history:${clientId}:${limit}`;
      const result = await readCache(
        key,
        () =>
          request((api, token) => getClientFinancialHistory(api, token, clientId, limit), signal),
        readClientPaymentPage,
        signal,
      );
      return { ...result.value, offlineSnapshotAt: result.receivedAt };
    },
    [readCache, request, staff],
  );
  const readCreateOptions = useCallback(
    async (paidAt: string | null, signal: AbortSignal, legacyClientId?: string) => {
      if (
        !staff?.permissions.some((grant) => grant.permission === "paymentRecord" && grant.allowed)
      )
        throw new ApiError("Нет доступа к внесению платежей.", 403);
      const key = `server-cache:payments:create-options:${paidAt ?? "current"}`;
      const fromCachedTimeline = async (target: string, fallbackHistory?: unknown) => {
        const effectiveAt = Date.parse(target);
        if (!Number.isFinite(effectiveAt) || effectiveAt > Date.now()) return null;
        const cachedHistory = fallbackHistory ?? (await get("creation-price-history"));
        if (!Array.isArray(cachedHistory)) return null;
        const history =
          readClientPaymentOptions({ paidAt: target, services: [], priceHistory: cachedHistory })
            .priceHistory ?? [];
        const latestByService = new Map<string, (typeof history)[number]>();
        for (const price of history) {
          if (Date.parse(price.effectiveFrom) > effectiveAt) continue;
          const previous = latestByService.get(price.serviceId);
          if (!previous || Date.parse(previous.effectiveFrom) < Date.parse(price.effectiveFrom))
            latestByService.set(price.serviceId, price);
        }
        const services = [...latestByService.values()]
          .filter((price) => price.amount > 0)
          .map((price) => ({
            id: price.serviceId,
            name: price.serviceName,
            unitPrice: price.amount,
          }));
        return readClientPaymentOptions({ paidAt: target, services, priceHistory: history });
      };
      let result: CacheRead<ReturnType<typeof readClientPaymentOptions>>;
      try {
        result = await readCache(
          key,
          () => request((api, token) => getPaymentCreationOptions(api, token, paidAt), signal),
          readClientPaymentOptions,
          signal,
        );
      } catch (cause) {
        const failure = toApiError(cause);
        if (isAbortError(cause) || !failure.transient) throw cause;
        const fallback = await fromCachedTimeline(paidAt ?? new Date().toISOString());
        if (fallback) return fallback;
        if (legacyClientId) {
          const legacy = await readCache(
            `server-cache:payments:create-options:${legacyClientId}:${paidAt ?? "current"}`,
            () => Promise.reject(cause),
            readClientPaymentOptions,
            signal,
          );
          return paidAt === null
            ? ((await fromCachedTimeline(new Date().toISOString(), legacy.value.priceHistory)) ??
                legacy.value)
            : legacy.value;
        }
        throw cause;
      }
      if (result.value.priceHistory?.length && result.source === "server")
        void put("creation-price-history", result.value.priceHistory).catch(() => undefined);
      if (result.source === "server" || paidAt !== null) return result.value;
      const current = new Date().toISOString();
      const currentOptions = await fromCachedTimeline(current, result.value.priceHistory);
      return (
        currentOptions ??
        readClientPaymentOptions({ paidAt: current, services: [], priceHistory: [] })
      );
    },
    [readCache, request, staff, put, get],
  );
  const projectClientHistory = useCallback(
    (page: ClientPaymentPage | null, clientId: string) => {
      const snapshotAt = page?.offlineSnapshotAt ?? 0;
      const activeConfirmed = confirmedCommands.filter((item) => item.confirmedAt > snapshotAt);
      const relevant = [...commands, ...activeConfirmed]
        .filter(
          (item) => item.base?.clientId === clientId || item.projection?.clientId === clientId,
        )
        .sort((left, right) => left.createdAt - right.createdAt);
      if (!page && relevant.length === 0) return null;
      const items = [...(page?.items ?? [])];
      for (const command of relevant) {
        const oldIndex = items.findIndex((item) => item.id === command.paymentId);
        if (oldIndex >= 0) items.splice(oldIndex, 1);
        if (command.operation !== "delete" && command.projection?.clientId === clientId) {
          const item = command.projection;
          items.push({
            id: item.id,
            clientId: item.clientId,
            serviceId: item.serviceId,
            serviceName: item.serviceName,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            amount: item.amount,
            paidAt: item.paidAt,
            comment: item.comment,
          });
        }
      }
      items.sort((left, right) => right.paidAt.localeCompare(left.paidAt));
      const pageSize = page?.pageSize ?? Math.max(3, items.length);
      return {
        items: items.slice(0, pageSize),
        page: page?.page ?? 1,
        pageSize,
        totalCount: Math.max(
          0,
          (page?.totalCount ?? 0) +
            relevant.filter((item) => item.operation === "create").length -
            relevant.filter((item) => item.operation === "delete").length,
        ),
        totalPages: page?.totalPages ?? 1,
        historyIsComplete: page?.historyIsComplete ?? false,
        ...(page?.offlineSnapshotAt === undefined
          ? {}
          : { offlineSnapshotAt: page.offlineSnapshotAt }),
      };
    },
    [commands, confirmedCommands],
  );
  const hasPendingClientCommands = useCallback(
    (clientId: string) =>
      balancePendingClientIds.includes(clientId) ||
      commands.some(
        (item) => item.base?.clientId === clientId || item.projection?.clientId === clientId,
      ),
    [balancePendingClientIds, commands],
  );
  const getBalanceGeneration = useCallback(() => balanceGeneration.current, []);
  const confirmClientBalanceRefresh = useCallback(
    async (clientIds: string[], observedGeneration: number) => {
      if (!owner || !ready || !vaultReady) return;
      if (observedGeneration !== balanceGeneration.current) return;
      const ids = new Set(clientIds);
      await withLock(owner, async () => {
        if (observedGeneration !== balanceGeneration.current) return;
        const queue = await readQueue(owner);
        if (observedGeneration !== queue.balanceGeneration) {
          balanceGeneration.current = queue.balanceGeneration;
          publish(queue);
          return;
        }
        const next = {
          ...queue,
          balancePendingClientIds: queue.balancePendingClientIds.filter((id) => !ids.has(id)),
        };
        if (next.balancePendingClientIds.length === queue.balancePendingClientIds.length) return;
        await saveQueue(next);
        publish(next);
      });
    },
    [owner, ready, vaultReady, withLock, readQueue, saveQueue, publish],
  );

  const send = useCallback(
    async (item: PaymentOfflineCommand, signal: AbortSignal) => {
      await request(async (api, requestSignal) => {
        const combined = AbortSignal.any([signal, requestSignal]);
        if (item.operation === "create")
          return createClientPayment(api, combined, item.payload as NewPaymentCommand);
        if (item.operation === "update")
          return updatePayment(api, combined, item.paymentId, item.payload as PaymentUpdateCommand);
        const payload = item.payload as PaymentDeleteCommand;
        return deletePayment(api, combined, item.paymentId, {
          commandId: payload.commandId,
          expectedVersion: payload.expectedVersion,
        });
      }, signal);
    },
    [request],
  );

  const loadQueue = useCallback(
    async (staffId: string) => {
      try {
        const queue = await readQueue(staffId);
        publish(queue);
        setReady(true);
        setError(null);
      } catch {
        setReady(false);
        setError(localError);
      }
    },
    [readQueue, publish],
  );

  useEffect(() => {
    const epoch = ++generation.current;
    ownerRef.current = owner;
    confirmedCommandsRef.current = [];
    balanceGeneration.current = 0;
    setReady(false);
    setCommands([]);
    setConfirmedCommands([]);
    setAcceptedCommandIds([]);
    setBalancePendingClientIds([]);
    setError(null);
    if (!owner || !vaultReady) return;
    let cancelled = false;
    void readQueue(owner)
      .then((queue) => {
        if (cancelled || generation.current !== epoch || ownerRef.current !== owner) return;
        publish(queue);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled && generation.current === epoch) setError(localError);
      });
    return () => {
      cancelled = true;
    };
  }, [owner, vaultReady, readQueue, publish]);

  const pump = useCallback(async () => {
    if (!owner || !ready || !vaultReady || status !== "authenticated" || pumping.current) return;
    pumping.current = true;
    const staffId = owner;
    const epoch = generation.current;
    const abort = new AbortController();
    try {
      await withLock(staffId, async () => {
        const queue = await readQueue(staffId);
        const blocked = new Set<string>();
        for (const item of [...queue.commands]) {
          if (abort.signal.aborted || ownerRef.current !== staffId || generation.current !== epoch)
            return;
          if (blocked.has(item.paymentId)) continue;
          if (item.status !== "pending") {
            blocked.add(item.paymentId);
            continue;
          }
          try {
            setSyncing(true);
            await send(item, AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]));
            if (ownerRef.current !== staffId || generation.current !== epoch) return;
            const nextBalanceGeneration =
              Math.max(balanceGeneration.current, queue.balanceGeneration) + 1;
            const confirmedAt = Date.now();
            const acknowledged: ConfirmedPaymentCommand = {
              ...item,
              status: "confirmed",
              confirmedAt,
            };
            const next: Queue = {
              ...queue,
              commands: queue.commands.filter(
                (candidate) => candidate.commandId !== item.commandId,
              ),
              confirmedCommands: [
                ...queue.confirmedCommands.filter(
                  (candidate) => candidate.paymentId !== item.paymentId,
                ),
                acknowledged,
              ],
              acceptedCommandIds: [...new Set([...queue.acceptedCommandIds, item.commandId])].slice(
                -500,
              ),
              balanceGeneration: nextBalanceGeneration,
            };
            await saveQueue(next);
            balanceGeneration.current = nextBalanceGeneration;
            Object.assign(queue, next);
            publish(next);
            setRevision((value) => value + 1);
            emitDataChange();
          } catch (cause) {
            if (isAbortError(cause) || abort.signal.aborted) return;
            const message = apiFailureMessage(cause);
            if (message) {
              const isConflict = toApiError(cause).status === 409;
              const next: Queue = {
                ...queue,
                commands: queue.commands.map((candidate) =>
                  candidate.commandId === item.commandId
                    ? { ...candidate, status: isConflict ? "conflict" : "rejected", error: message }
                    : candidate,
                ),
              };
              await saveQueue(next);
              Object.assign(queue, next);
              publish(next);
              blocked.add(item.paymentId);
              continue;
            }
            blocked.add(item.paymentId);
            if (!toApiError(cause).transient) throw cause;
          }
        }
      });
    } catch {
      if (ownerRef.current === staffId) setError(localError);
    } finally {
      setSyncing(false);
      pumping.current = false;
    }
  }, [owner, ready, vaultReady, status, withLock, readQueue, send, saveQueue, publish]);
  useEffect(() => {
    pumpRef.current = pump;
  }, [pump]);
  useEffect(() => {
    const sync = () => {
      void pumpRef.current();
    };
    const refresh = () => {
      if (ownerRef.current) void loadQueue(ownerRef.current);
      sync();
    };
    window.addEventListener("online", sync);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(sync, 30_000);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [loadQueue]);
  useEffect(() => {
    if (ready && commands.some((item) => item.status === "pending")) void pumpRef.current();
  }, [ready, commands]);

  const enqueue = useCallback(
    async (
      operation: PaymentOfflineCommand["operation"],
      payload: PaymentOfflineCommand["payload"],
      paymentId: string,
      base: PaymentHistoryItem | null,
      projection: PaymentHistoryItem | null,
    ) => {
      if (!owner || !ready || !vaultReady) throw new Error(localError);
      const commandId = payload.commandId;
      if (!uuid.test(commandId)) throw new Error("Некорректный идентификатор команды платежа.");
      if (
        (operation === "create" && (paymentId !== commandId || projection?.id !== commandId)) ||
        (operation !== "create" && (!paymentId || base?.id !== paymentId)) ||
        (operation === "update" &&
          (!projection ||
            projection.id !== paymentId ||
            !base ||
            projection.version !== base.version + 1)) ||
        (operation === "delete" &&
          (projection !== null ||
            !base ||
            (payload as PaymentDeleteCommand).expectedVersion !== base.version))
      )
        throw new Error("Команда платежа не совпадает с локальной записью.");
      await withLock(owner, async () => {
        const queue = await readQueue(owner);
        const duplicate = queue.commands.find((item) => item.commandId === commandId);
        if (duplicate) {
          if (!payloadMatches(duplicate, operation, payload))
            throw new Error("Идентификатор команды уже использован.");
          return;
        }
        const alreadyConfirmed = queue.confirmedCommands.find(
          (item) => item.commandId === commandId,
        );
        if (alreadyConfirmed) {
          if (payloadMatches(alreadyConfirmed, operation, payload)) return;
          throw new Error("Идентификатор команды уже использован.");
        }
        if (queue.acceptedCommandIds.includes(commandId)) {
          throw new Error("Идентификатор команды уже использован.");
        }
        const item: PaymentOfflineCommand = {
          schemaVersion: 1,
          ownerStaffId: owner,
          commandId,
          operation,
          paymentId,
          payload,
          base,
          projection,
          createdAt: Date.now(),
          status: "pending",
        };
        const affectedClientIds = [base?.clientId, projection?.clientId].filter(
          (id): id is string => Boolean(id),
        );
        const next = {
          ...queue,
          commands: [...queue.commands, item],
          balancePendingClientIds: [
            ...new Set([...queue.balancePendingClientIds, ...affectedClientIds]),
          ],
          balanceGeneration: Math.max(balanceGeneration.current, queue.balanceGeneration) + 1,
        };
        await saveQueue(next);
        balanceGeneration.current = next.balanceGeneration;
        publish(next);
        setReady(true);
        setRevision((value) => value + 1);
      });
      void pumpRef.current();
    },
    [owner, ready, vaultReady, withLock, readQueue, saveQueue, publish],
  );
  const enqueueCreate = useCallback(
    (command: NewPaymentCommand, projection: PaymentHistoryItem) =>
      enqueue("create", command, command.commandId, null, projection),
    [enqueue],
  );
  const enqueueUpdate = useCallback(
    (command: PaymentUpdateCommand, base: PaymentHistoryItem, projection: PaymentHistoryItem) =>
      enqueue("update", command, projection.id, base, projection),
    [enqueue],
  );
  const enqueueDelete = useCallback(
    (command: PaymentDeleteCommand, base: PaymentHistoryItem) =>
      enqueue("delete", command, command.paymentId, base, null),
    [enqueue],
  );
  const retry = useCallback(
    async (commandId: string) => {
      if (!owner || !ready || !vaultReady) throw new Error(localError);
      await withLock(owner, async () => {
        const queue = await readQueue(owner);
        const target = queue.commands.find((item) => item.commandId === commandId);
        if (!target || target.status === "pending") throw new Error("Команда не ожидает решения.");
        const next = {
          ...queue,
          commands: queue.commands.map((item) => {
            if (item.commandId !== commandId) return item;
            const pending: PaymentOfflineCommand = { ...item, status: "pending" };
            delete pending.error;
            return pending;
          }),
        };
        await saveQueue(next);
        publish(next);
      });
      void pumpRef.current();
    },
    [owner, ready, vaultReady, withLock, readQueue, saveQueue, publish],
  );
  const discard = useCallback(
    async (commandId: string) => {
      if (!owner || !ready || !vaultReady) throw new Error(localError);
      await withLock(owner, async () => {
        const queue = await readQueue(owner);
        const index = queue.commands.findIndex((item) => item.commandId === commandId);
        const target = queue.commands[index];
        if (!target || target.status === "pending")
          throw new Error("Можно удалить только отклонённую команду.");
        const dependent = new Set(
          queue.commands
            .slice(index)
            .filter((item) => item.paymentId === target.paymentId)
            .map((item) => item.commandId),
        );
        const next = {
          ...queue,
          commands: queue.commands.filter((item) => !dependent.has(item.commandId)),
        };
        await saveQueue(next);
        publish(next);
        setRevision((value) => value + 1);
        emitDataChange();
      });
    },
    [owner, ready, vaultReady, withLock, readQueue, saveQueue, publish],
  );

  const value = useMemo<OfflineValue>(
    () => ({
      ready,
      syncing: status === "authenticated" && syncing,
      error,
      commands,
      confirmedCommands,
      acceptedCommandIds,
      revision,
      enqueueCreate,
      enqueueUpdate,
      enqueueDelete,
      retry,
      discard,
      readCache,
      get,
      put,
      remove,
      readClientHistory,
      readCreateOptions,
      projectClientHistory,
      hasPendingClientCommands,
      getBalanceGeneration,
      confirmClientBalanceRefresh,
    }),
    [
      ready,
      status,
      syncing,
      error,
      commands,
      confirmedCommands,
      acceptedCommandIds,
      revision,
      enqueueCreate,
      enqueueUpdate,
      enqueueDelete,
      retry,
      discard,
      readCache,
      get,
      put,
      remove,
      readClientHistory,
      readCreateOptions,
      projectClientHistory,
      hasPendingClientCommands,
      getBalanceGeneration,
      confirmClientBalanceRefresh,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function usePaymentOffline(): OfflineValue {
  const value = useContext(Context);
  if (!value) throw new Error("PaymentOfflineProvider is required.");
  return value;
}
