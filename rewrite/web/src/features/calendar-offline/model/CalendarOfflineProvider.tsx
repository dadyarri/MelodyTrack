import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type CalendarAppointment,
  type CalendarDraft,
  type CalendarFilter,
  type CalendarOptions,
  type CalendarStaffAvailability,
  type CalendarVacation,
  type CreateAppointmentCommand,
  createAppointment,
  getCalendar,
  getCalendarOptions,
  readCalendarOptions,
  readCalendarSnapshot,
  type SaveAppointmentResultsCommand,
  saveAppointmentResults,
} from "@/entities/calendar";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { ApiError, isAbortError, isObject, toApiError } from "@/shared/api";
import { emitDataChange, subscribeDataChanges } from "@/shared/api/live-data";
import {
  createOfflineVault,
  deleteOfflineVault,
  hasOfflineVault,
  type OfflineVault,
  OfflineVaultAlreadyExistsError,
  unlockOfflineVault,
} from "@/shared/offline";
import { readWithServerCache } from "@/shared/offline/serverCache";

export type CalendarPendingCommand = {
  command: CreateAppointmentCommand;
  state: "pending" | "conflict";
  error?: string;
  /** Once sent, this payload must be retried unchanged after an uncertain response. */
  attempted: boolean;
};
export class CalendarSubmissionUnknownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarSubmissionUnknownError";
  }
}
type AcceptedCommand = { command: CreateAppointmentCommand; acceptedAt: number };
type Queue = {
  schemaVersion: 1;
  owner: string;
  commands: CalendarPendingCommand[];
  accepted: AcceptedCommand[];
};
type Value = {
  ready: boolean;
  calendar: CalendarAppointment[] | null;
  options: CalendarOptions | null;
  calendarRange: { firstHour: number; lastHour: number };
  clientVacations: CalendarVacation[];
  clientVacationsFor: string | null;
  staffAvailability: CalendarStaffAvailability | null;
  unknownCommand: CreateAppointmentCommand | null;
  pendingResults: Readonly<Record<string, SaveAppointmentResultsCommand>>;
  loading: boolean;
  saving: boolean;
  offline: boolean;
  error: string | null;
  cacheWarning: string | null;
  pending: CalendarPendingCommand[];
  revision: number;
  refresh(query: CalendarFilter): Promise<void>;
  loadOptions(clientId?: string): Promise<void>;
  create(command: CreateAppointmentCommand): Promise<{ queued: boolean }>;
  saveResults(appointmentId: string, command: SaveAppointmentResultsCommand): Promise<void>;
  retry(commandId: string): Promise<void>;
  discard(commandId: string): Promise<void>;
  readDraft(): Promise<CalendarDraft | null>;
  saveDraft(draft: CalendarDraft): Promise<void>;
  removeDraft(): Promise<void>;
};
const Context = createContext<Value | null>(null);
const databaseName = "melodytrack-rewrite-calendar-v1";
const calendarCacheVersion = 3;
const localError = "Локальные данные календаря недоступны. Подключитесь к сети или повторите вход.";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
function isDraft(value: unknown): value is CalendarDraft {
  return (
    isObject(value) &&
    Array.isArray(value.clientIds) &&
    value.clientIds.length <= 2 &&
    (value.commandId === undefined || isId(value.commandId)) &&
    value.clientIds.every(isId) &&
    new Set(value.clientIds).size === value.clientIds.length &&
    typeof value.serviceId === "string" &&
    typeof value.staffId === "string" &&
    (value.roomId === null || typeof value.roomId === "string") &&
    typeof value.startsAt === "string"
  );
}
function isCommand(value: unknown): value is CreateAppointmentCommand {
  return (
    isObject(value) &&
    isDraft(value) &&
    isId(value.commandId) &&
    value.clientIds.length >= 1 &&
    isId(value.serviceId) &&
    isId(value.staffId) &&
    (value.roomId === null || isId(value.roomId)) &&
    Number.isFinite(Date.parse(value.startsAt))
  );
}
function isResultCommand(value: unknown): value is SaveAppointmentResultsCommand {
  const isStatus = (status: unknown) =>
    status === "scheduled" ||
    status === "completed" ||
    status === "burned" ||
    status === "cancelled";
  return (
    isObject(value) &&
    isId(value.commandId) &&
    Array.isArray(value.participants) &&
    (value.comment === undefined || typeof value.comment === "string") &&
    value.participants.length >= 1 &&
    value.participants.length <= 2 &&
    value.participants.every(
      (participant) =>
        isObject(participant) &&
        isId(participant.clientId) &&
        isStatus(participant.expectedStatus) &&
        isStatus(participant.status) &&
        participant.expectedStatus !== participant.status,
    ) &&
    new Set(
      value.participants.map((participant) => (isObject(participant) ? participant.clientId : "")),
    ).size === value.participants.length
  );
}
function readQueue(value: unknown, owner: string): Queue {
  if (value === undefined) return { schemaVersion: 1, owner, commands: [], accepted: [] };
  if (
    !isObject(value) ||
    value.schemaVersion !== 1 ||
    value.owner !== owner ||
    !Array.isArray(value.commands) ||
    !Array.isArray(value.accepted) ||
    !value.accepted.every(
      (item: unknown) =>
        isObject(item) &&
        isCommand(item.command) &&
        typeof item.acceptedAt === "number" &&
        Number.isFinite(item.acceptedAt) &&
        item.acceptedAt > 0,
    ) ||
    !value.commands.every(
      (item: unknown) =>
        isObject(item) &&
        isCommand(item.command) &&
        (item.state === "pending" || item.state === "conflict") &&
        typeof item.attempted === "boolean" &&
        (item.error === undefined || typeof item.error === "string"),
    )
  )
    throw new Error(localError);
  const commands = value.commands as CalendarPendingCommand[];
  const accepted = value.accepted as AcceptedCommand[];
  const ids = [
    ...commands.map((item) => item.command.commandId),
    ...accepted.map((item) => item.command.commandId),
  ];
  if (new Set(ids).size !== ids.length) throw new Error(localError);
  return {
    schemaVersion: 1,
    owner,
    commands,
    accepted: accepted.filter((item) => item.acceptedAt > Date.now() - 30 * 86_400_000),
  };
}
function payload(command: CreateAppointmentCommand) {
  return JSON.stringify({
    commandId: command.commandId,
    clientIds: [...command.clientIds].sort(),
    serviceId: command.serviceId,
    staffId: command.staffId,
    roomId: command.roomId,
    startsAt: new Date(command.startsAt).toISOString(),
  });
}
function resultPayload(command: SaveAppointmentResultsCommand) {
  return JSON.stringify({
    commandId: command.commandId,
    comment: command.comment,
    participants: [...command.participants].sort((left, right) =>
      left.clientId.localeCompare(right.clientId),
    ),
  });
}
async function locked<T>(owner: string, work: () => Promise<T>): Promise<T> {
  if (!navigator.locks)
    throw new Error("Для безопасной очереди календаря нужны блокировки браузера.");
  return navigator.locks.request(`melodytrack-calendar:${owner}`, work);
}
function cachePeriod(scope: string | undefined) {
  const date = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return scope === "today" ? date : scope === "currentMonth" ? date.slice(0, 7) : "any";
}
function reducesAccess(previous: unknown, next: string) {
  if (typeof previous !== "string") return true;
  try {
    const before = JSON.parse(previous) as {
      grants: { permission: string; allowed: boolean; dataScope?: string; timeScope?: string }[];
    };
    const after = JSON.parse(next) as typeof before;
    const rank = (scope?: string) =>
      scope === "any" ? 3 : scope === "currentMonth" ? 2 : scope === "today" ? 1 : 0;
    return before.grants.some(
      (grant) =>
        grant.allowed &&
        (() => {
          const currentGrant = after.grants.find((item) => item.permission === grant.permission);
          return (
            !currentGrant?.allowed ||
            (grant.dataScope === "available" && currentGrant.dataScope !== "available") ||
            rank(currentGrant.timeScope) < rank(grant.timeScope)
          );
        })(),
    );
  } catch {
    return true;
  }
}

export function CalendarOfflineProvider({ children }: { children: ReactNode }) {
  const { staff, status, request, mutate } = useStaffSession();
  const owner = staff?.staffId ?? null;
  const accountStorage = useOfflineStorage();
  const accountAccessChecking =
    accountStorage?.staffId === owner && accountStorage?.status === "checking";
  const grants =
    staff?.permissions.filter(
      (item) => item.permission === "scheduleRead" || item.permission === "schedulePlan",
    ) ?? [];
  const resultGrant = staff?.permissions.find(
    (item) => item.permission === "appointmentResults" && item.allowed,
  );
  const canSaveResults = Boolean(resultGrant);
  const readScope = grants.find((item) => item.permission === "scheduleRead")?.timeScope;
  const canRead = grants.some((item) => item.permission === "scheduleRead" && item.allowed);
  const canPlan = grants.some((item) => item.permission === "schedulePlan" && item.allowed);
  const policy = JSON.stringify({ role: staff?.role, grants, resultGrant });
  const [period, setPeriod] = useState(() => cachePeriod(readScope));
  useEffect(() => {
    const update = () => setPeriod(cachePeriod(readScope));
    update();
    const interval = window.setInterval(update, 60_000);
    const midnight = window.setTimeout(
      update,
      86_400_000 - ((Date.now() + 10_800_000) % 86_400_000),
    );
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(midnight);
      window.removeEventListener("focus", update);
    };
  }, [readScope]);
  const identity = `${owner ?? ""}:${policy}:${period}`;
  const current = useRef({
    identity,
    owner,
    canRead,
    canPlan,
    canSaveResults: Boolean(resultGrant),
    status,
    readScope,
    period,
  });
  current.current = {
    identity,
    owner,
    canRead,
    canPlan,
    canSaveResults: Boolean(resultGrant),
    status,
    readScope,
    period,
  };
  const vault = useRef<{ identity: string; store: OfflineVault } | null>(null);
  const [ready, setReady] = useState(false);
  const [stateIdentity, setStateIdentity] = useState(identity);
  const [calendar, setCalendar] = useState<CalendarAppointment[] | null>(null);
  const [calendarRange, setCalendarRange] = useState({ firstHour: 10, lastHour: 21 });
  const [clientVacations, setClientVacations] = useState<CalendarVacation[]>([]);
  const [clientVacationsFor, setClientVacationsFor] = useState<string | null>(null);
  const [staffAvailability, setStaffAvailability] = useState<CalendarStaffAvailability | null>(
    null,
  );
  const [options, setOptions] = useState<CalendarOptions | null>(null);
  const [pending, setPending] = useState<CalendarPendingCommand[]>([]);
  const [unknownCommand, setUnknownCommand] = useState<CreateAppointmentCommand | null>(null);
  const uncertain = useRef(new Map<string, CreateAppointmentCommand>());
  const uncertainResults = useRef(new Map<string, Map<string, SaveAppointmentResultsCommand>>());
  const [pendingResults, setPendingResults] = useState<
    Readonly<Record<string, SaveAppointmentResultsCommand>>
  >({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [error, setError] = useState<string | null>(null);
  const [cacheWarning, setCacheWarning] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const queryRef = useRef<CalendarFilter | null>(null);
  const optionsClientRef = useRef<string | undefined>(undefined);
  const readController = useRef<AbortController | null>(null);
  const optionsController = useRef<AbortController | null>(null);
  const sendController = useRef(new AbortController());
  const sending = useRef(false);
  const sendingResults = useRef(new Set<string>());
  const channel = useRef<BroadcastChannel | null>(null);
  const syncRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!unknownCommand && Object.keys(pendingResults).length === 0) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unknownCommand, pendingResults]);
  const assertCurrent = useCallback((expected: string, write = false) => {
    const value = current.current;
    if (
      value.identity !== expected ||
      !value.owner ||
      !value.canRead ||
      (write && !value.canPlan) ||
      value.period !== cachePeriod(value.readScope) ||
      (value.status !== "authenticated" && value.status !== "offline")
    )
      throw new DOMException("Calendar access changed", "AbortError");
  }, []);
  const active = useCallback(
    (expected: string, write = false) => {
      assertCurrent(expected, write);
      if (localStorage.getItem(`melodytrack.offline.blocked:${current.current.owner}`))
        throw new Error(localError);
      if (vault.current?.identity !== expected) throw new Error(localError);
      return vault.current.store;
    },
    [assertCurrent],
  );

  useEffect(() => {
    let disposed = false;
    setReady(false);
    setCalendar(null);
    setClientVacations([]);
    setOptions(null);
    setPending([]);
    setError(null);
    setClientVacationsFor(null);
    setStaffAvailability(null);
    setCalendarRange({ firstHour: 10, lastHour: 21 });
    if (owner && (!canRead || !canPlan)) uncertain.current.delete(owner);
    if (owner && (!canRead || !canSaveResults)) uncertainResults.current.delete(owner);
    setPendingResults(
      owner && canRead && canSaveResults
        ? Object.fromEntries(uncertainResults.current.get(owner) ?? [])
        : {},
    );
    setUnknownCommand(owner ? (uncertain.current.get(owner) ?? null) : null);
    setSaving(false);
    setCacheWarning(null);
    setStateIdentity(identity);
    readController.current?.abort();
    optionsController.current?.abort();
    sendController.current.abort();
    sendController.current = new AbortController();
    const open = async () => {
      // Credential authentication clears the account logout marker asynchronously.
      // The separate calendar vault must wait and retry after that boundary.
      if (!owner || accountAccessChecking) return;
      await locked(owner, async () => {
        if (!canRead) {
          await deleteOfflineVault(owner, databaseName);
          return;
        }
        assertCurrent(identity);
        if (localStorage.getItem(`melodytrack.offline.blocked:${owner}`))
          throw new Error(localError);
        let store: OfflineVault;
        try {
          store = (await hasOfflineVault(owner, databaseName))
            ? await unlockOfflineVault({ staffId: owner, databaseName })
            : await createOfflineVault({ staffId: owner, databaseName });
        } catch (cause) {
          if (!(cause instanceof OfflineVaultAlreadyExistsError)) throw cause;
          store = await unlockOfflineVault({ staffId: owner, databaseName });
        }
        try {
          const savedPolicy = (await store.get("policy"))?.value;
          if (savedPolicy !== undefined && savedPolicy !== policy) {
            const preserveWork = !reducesAccess(savedPolicy, policy);
            const savedQueue = preserveWork ? await store.get("queue") : undefined;
            const savedDraft = preserveWork ? await store.get("draft") : undefined;
            if (!preserveWork) {
              uncertain.current.delete(owner);
              setUnknownCommand(null);
            }
            store.lock();
            await deleteOfflineVault(owner, databaseName);
            assertCurrent(identity);
            store = await createOfflineVault({ staffId: owner, databaseName });
            if (savedQueue)
              await store.put({
                id: "queue",
                value: savedQueue.value,
                kind: "pending",
                pinned: true,
              });
            if (savedDraft)
              await store.put({
                id: "draft",
                value: savedDraft.value,
                kind: "pending",
                pinned: true,
              });
          }
          await store.put({ id: "policy", value: policy, kind: "cache", pinned: true });
          await store.prune();
          const queue = readQueue((await store.get("queue"))?.value, owner);
          assertCurrent(identity);
          if (disposed) {
            store.lock();
            return;
          }
          await store.put({ id: "queue", value: queue, kind: "pending", pinned: true });
          assertCurrent(identity);
          if (disposed) {
            store.lock();
            return;
          }
          vault.current = { identity, store };
          setPending(queue.commands);
          setReady(true);
        } catch (cause) {
          store.lock();
          throw cause;
        }
      });
    };
    void open().catch(() => {
      if (!disposed && !localStorage.getItem(`melodytrack.offline.blocked:${owner}`))
        setCacheWarning(localError);
    });
    return () => {
      disposed = true;
      readController.current?.abort();
      optionsController.current?.abort();
      sendController.current.abort();
      if (vault.current?.identity === identity) {
        vault.current.store.lock();
        vault.current = null;
      }
    };
  }, [
    identity,
    owner,
    canRead,
    canPlan,
    canSaveResults,
    policy,
    assertCurrent,
    accountAccessChecking,
  ]);

  const storage = useCallback(
    (expected: string) =>
      vault.current?.identity === expected &&
      !localStorage.getItem(`melodytrack.offline.blocked:${current.current.owner}`)
        ? {
            get: async (key: string) => (await active(expected).get(key))?.value,
            put: async (key: string, value: unknown) => {
              await active(expected).put({ id: key, value, kind: "cache" });
            },
          }
        : null,
    [active],
  );
  const refresh = useCallback(
    async (query: CalendarFilter) => {
      const sameQuery = JSON.stringify(queryRef.current) === JSON.stringify(query);
      queryRef.current = query;
      const expected = identity;
      readController.current?.abort();
      const controller = new AbortController();
      readController.current = controller;
      setLoading(true);
      setError(null);
      if (!sameQuery) {
        setClientVacations([]);
        setClientVacationsFor(null);
        setStaffAvailability(null);
      }
      try {
        assertCurrent(expected);
        // A scoped snapshot from yesterday or a previous month is no longer authorized today.
        const result = await readWithServerCache(
          storage(expected),
          `calendar:v${calendarCacheVersion}:${period}:${JSON.stringify(query)}`,
          () => request((api, signal) => getCalendar(api, signal, query), controller.signal),
          (value) => {
            const snapshot = readCalendarSnapshot(value);
            if (!snapshot.hasAggregateRange)
              throw new ApiError(
                "Локальный календарь устарел. Подключитесь к сети, чтобы загрузить общий диапазон времени.",
                0,
              );
            return snapshot;
          },
          controller.signal,
        );
        assertCurrent(expected);
        controller.signal.throwIfAborted();
        setCalendar(result.value.appointments);
        setClientVacations(result.value.clientVacations);
        setOffline(result.source === "cache");
        setCalendarRange({ firstHour: result.value.firstHour, lastHour: result.value.lastHour });
        setClientVacationsFor(query.clientId ?? null);
        setStaffAvailability(result.value.staffAvailability ?? null);
        setCacheWarning(
          localStorage.getItem(`melodytrack.offline.blocked:${current.current.owner}`)
            ? null
            : result.cacheError
              ? "Календарь загружен, но не сохранён на устройстве."
              : vault.current?.identity === expected
                ? null
                : localError,
        );
      } catch (cause) {
        if (!isAbortError(cause) && current.current.identity === expected) {
          setCalendar(null);
          setClientVacations([]);
          setStaffAvailability(null);
          setError(toApiError(cause).message);
        }
      } finally {
        if (readController.current === controller) setLoading(false);
      }
    },
    [identity, request, storage, assertCurrent, period],
  );
  const loadOptions = useCallback(
    async (clientId?: string) => {
      optionsClientRef.current = clientId;
      const expected = identity;
      optionsController.current?.abort();
      const controller = new AbortController();
      optionsController.current = controller;
      try {
        assertCurrent(expected);
        const result = await readWithServerCache(
          storage(expected),
          `options:${period}:${clientId ?? "all"}`,
          () =>
            request((api, signal) => getCalendarOptions(api, signal, clientId), controller.signal),
          readCalendarOptions,
          controller.signal,
        );
        assertCurrent(expected);
        controller.signal.throwIfAborted();
        setOptions(result.value);
        if (result.source === "cache") setOffline(true);
        if (localStorage.getItem(`melodytrack.offline.blocked:${current.current.owner}`))
          setCacheWarning(null);
        else if (result.cacheError)
          setCacheWarning("Списки загружены, но не сохранены на устройстве.");
      } catch (cause) {
        if (!isAbortError(cause) && current.current.identity === expected) {
          setOptions(null);
          setError(toApiError(cause).message);
        }
      }
    },
    [identity, request, storage, assertCurrent, period],
  );

  const persist = useCallback(
    async (expected: string, queue: Queue) => {
      await active(expected, true).put({
        id: "queue",
        value: queue,
        kind: "pending",
        pinned: true,
      });
      assertCurrent(expected, true);
      setPending(queue.commands);
      channel.current?.postMessage("changed");
    },
    [active, assertCurrent],
  );
  const sync = useCallback(async () => {
    const expected = identity;
    if (
      !owner ||
      !ready ||
      !canPlan ||
      status !== "authenticated" ||
      !navigator.onLine ||
      sending.current
    )
      return;
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      await locked(owner, async () => {
        assertCurrent(expected, true);
        let queue = readQueue((await active(expected, true).get("queue"))?.value, owner);
        for (const entry of [...queue.commands]) {
          if (entry.state !== "pending") continue;
          assertCurrent(expected, true);
          // Persist the send boundary before network I/O. Uncertain commands cannot be discarded.
          queue = {
            ...queue,
            commands: queue.commands.map((item) =>
              item.command.commandId === entry.command.commandId
                ? { ...item, attempted: true }
                : item,
            ),
          };
          await persist(expected, queue);
          try {
            await mutate(
              (api, signal) => createAppointment(api, signal, entry.command),
              AbortSignal.any([sendController.current.signal, AbortSignal.timeout(20_000)]),
            );
            assertCurrent(expected, true);
            queue = {
              ...queue,
              commands: queue.commands.filter(
                (item) => item.command.commandId !== entry.command.commandId,
              ),
              accepted: [...queue.accepted, { command: entry.command, acceptedAt: Date.now() }],
            };
            await persist(expected, queue);
            setRevision((value) => value + 1);
            emitDataChange();
          } catch (cause) {
            assertCurrent(expected, true);
            const failure = toApiError(cause);
            const definitive =
              failure.status >= 400 && failure.status < 500 && failure.status !== 429;
            const message = definitive
              ? failure.message
              : `${failure.message} Результат сохранения не подтверждён. Повторите отправку вручную.`;
            setError(message);
            queue = {
              ...queue,
              commands: queue.commands.map((item) =>
                item.command.commandId === entry.command.commandId
                  ? {
                      ...item,
                      state: "conflict" as const,
                      attempted: !definitive,
                      error: message,
                    }
                  : item,
              ),
            };
            await persist(expected, queue);
            if (failure.status === 0) setOffline(true);
            break;
          }
        }
      });
    } catch (cause) {
      if (!isAbortError(cause) && current.current.identity === expected) setError(localError);
    } finally {
      sending.current = false;
      if (current.current.identity === expected) setSaving(false);
      else void syncRef.current();
    }
  }, [identity, owner, ready, canPlan, status, active, assertCurrent, persist, mutate]);
  syncRef.current = sync;
  useEffect(() => {
    if (ready) void sync();
  }, [ready, sync]);
  useEffect(() => {
    if (!ready) return;
    if (queryRef.current) void refresh(queryRef.current);
    void loadOptions(optionsClientRef.current);
  }, [ready, refresh, loadOptions]);
  useEffect(() => {
    const update = () => {
      if (queryRef.current) void refresh(queryRef.current);
      void loadOptions(optionsClientRef.current);
      void syncRef.current();
    };
    const disconnect = () => setOffline(true);
    const unsubscribe = subscribeDataChanges(update);
    window.addEventListener("online", update);
    window.addEventListener("offline", disconnect);
    return () => {
      unsubscribe();
      window.removeEventListener("online", update);
      window.removeEventListener("offline", disconnect);
    };
  }, [refresh, loadOptions]);
  useEffect(() => {
    if (!owner || !ready) return;
    let updates: BroadcastChannel | null = null;
    try {
      updates = new BroadcastChannel(`melodytrack-calendar:${owner}`);
      channel.current = updates;
      updates.onmessage = () => {
        void locked(owner, async () => {
          const queue = readQueue((await active(identity).get("queue"))?.value, owner);
          assertCurrent(identity);
          setPending(queue.commands);
          setRevision((value) => value + 1);
        })
          .then(() => {
            if (current.current.identity !== identity) return;
            if (queryRef.current) void refresh(queryRef.current);
            void loadOptions(optionsClientRef.current);
            void syncRef.current();
          })
          .catch(() => {
            if (current.current.identity === identity) setCacheWarning(localError);
          });
      };
    } catch {
      /* Web Locks and durable queue remain authoritative across tabs. */
    }
    return () => {
      updates?.close();
      if (channel.current === updates) channel.current = null;
    };
  }, [owner, ready, identity, active, assertCurrent, refresh, loadOptions]);

  const create = useCallback(
    async (command: CreateAppointmentCommand): Promise<{ queued: boolean }> => {
      if (!owner || !isCommand(command)) throw new ApiError("Проверьте параметры занятия.", 400);
      const copy: CreateAppointmentCommand = { ...command, clientIds: [...command.clientIds] };
      const unresolved = uncertain.current.get(owner);
      if (unresolved && payload(unresolved) !== payload(copy))
        throw new Error("Сначала повторите исходную команду с неизвестным ответом сервера.");
      if (status === "authenticated" && navigator.onLine) {
        assertCurrent(identity, true);
        if (sending.current) throw new ApiError("Дождитесь завершения текущего сохранения.", 409);
        sending.current = true;
        setSaving(true);
        setError(null);
        uncertain.current.set(owner, copy);
        setUnknownCommand(copy);
        try {
          await mutate(
            (api, signal) => createAppointment(api, signal, copy),
            AbortSignal.any([sendController.current.signal, AbortSignal.timeout(20_000)]),
          );
          assertCurrent(identity, true);
          uncertain.current.delete(owner);
          setUnknownCommand(null);
          emitDataChange();
          return { queued: false };
        } catch (cause) {
          const failure = toApiError(cause);
          if (
            current.current.identity === identity &&
            failure.status >= 400 &&
            failure.status < 500 &&
            failure.status !== 429
          ) {
            uncertain.current.delete(owner);
            setUnknownCommand(null);
          }
          if (current.current.owner === owner && uncertain.current.has(owner))
            throw new CalendarSubmissionUnknownError(failure.message);
          throw cause;
        } finally {
          sending.current = false;
          if (current.current.identity === identity) setSaving(false);
        }
      }
      if (unresolved)
        throw new CalendarSubmissionUnknownError(
          "Нет подключения к серверу. Результат предыдущей отправки не подтверждён.",
        );
      if (!ready) throw new Error(localError);
      await locked(owner, async () => {
        const queue = readQueue((await active(identity, true).get("queue"))?.value, owner);
        const existing =
          queue.commands.find((item) => item.command.commandId === copy.commandId)?.command ??
          queue.accepted.find((item) => item.command.commandId === copy.commandId)?.command;
        if (existing) {
          if (payload(existing) !== payload(copy))
            throw new Error("Эта команда уже сохранена с другими параметрами.");
          return;
        }
        await persist(identity, {
          ...queue,
          commands: [
            ...queue.commands,
            { command: copy, state: "pending", attempted: Boolean(unresolved) },
          ],
        });
      });
      assertCurrent(identity, true);
      uncertain.current.delete(owner);
      setUnknownCommand(null);
      void syncRef.current();
      return { queued: true };
    },
    [owner, identity, ready, active, assertCurrent, persist, mutate, status],
  );
  const retry = useCallback(
    async (commandId: string) => {
      if (!owner) return;
      await locked(owner, async () => {
        const queue = readQueue((await active(identity, true).get("queue"))?.value, owner);
        await persist(identity, {
          ...queue,
          commands: queue.commands.map((item) =>
            item.command.commandId === commandId
              ? { command: item.command, state: "pending", attempted: item.attempted }
              : item,
          ),
        });
      });
      await syncRef.current();
    },
    [owner, identity, active, persist],
  );

  const saveResults = useCallback(
    async (appointmentId: string, command: SaveAppointmentResultsCommand): Promise<void> => {
      if (!owner || !isId(appointmentId) || !isResultCommand(command))
        throw new ApiError("Проверьте выбранные результаты занятия.", 400);
      if (status !== "authenticated" || !navigator.onLine)
        throw new ApiError("Подключитесь к сети, чтобы сохранить результаты занятия.", 400);
      assertCurrent(identity);
      if (!current.current.canSaveResults)
        throw new ApiError("Недостаточно прав для изменения результата занятия.", 403);
      const copy: SaveAppointmentResultsCommand = {
        commandId: command.commandId,
        ...(command.comment === undefined ? {} : { comment: command.comment }),
        participants: command.participants.map((participant) => ({ ...participant })),
      };
      const ownerCommands =
        uncertainResults.current.get(owner) ?? new Map<string, SaveAppointmentResultsCommand>();
      const unresolved = ownerCommands.get(appointmentId);
      if (unresolved && resultPayload(unresolved) !== resultPayload(copy))
        throw new ApiError("Сначала повторите сохранение результата без изменений.", 409);
      if (sendingResults.current.has(appointmentId))
        throw new CalendarSubmissionUnknownError(
          "Сохранение результата ещё выполняется. Повторите позже.",
        );

      ownerCommands.set(appointmentId, copy);
      uncertainResults.current.set(owner, ownerCommands);
      setPendingResults(Object.fromEntries(ownerCommands));
      sendingResults.current.add(appointmentId);
      try {
        await mutate(
          (api, signal) => saveAppointmentResults(api, signal, appointmentId, copy),
          AbortSignal.any([sendController.current.signal, AbortSignal.timeout(20_000)]),
        );
        assertCurrent(identity);
        setCalendar(
          (appointments) =>
            appointments?.map((appointment) =>
              appointment.id === appointmentId
                ? {
                    ...appointment,
                    participants: appointment.participants.map((participant) => {
                      const saved = copy.participants.find(
                        (item) => item.clientId === participant.clientId,
                      );
                      return saved ? { ...participant, status: saved.status } : participant;
                    }),
                  }
                : appointment,
            ) ?? null,
        );
        ownerCommands.delete(appointmentId);
        if (ownerCommands.size === 0) uncertainResults.current.delete(owner);
        setPendingResults(Object.fromEntries(ownerCommands));
        emitDataChange();
      } catch (cause) {
        const failure = toApiError(cause);
        if (failure.status >= 400 && failure.status < 500 && failure.status !== 429) {
          ownerCommands.delete(appointmentId);
          if (ownerCommands.size === 0) uncertainResults.current.delete(owner);
          if (
            current.current.owner === owner &&
            current.current.canRead &&
            current.current.canSaveResults
          )
            setPendingResults(Object.fromEntries(ownerCommands));
          throw failure;
        }
        if (
          current.current.owner !== owner ||
          !current.current.canRead ||
          !current.current.canSaveResults
        ) {
          ownerCommands.delete(appointmentId);
          if (ownerCommands.size === 0) uncertainResults.current.delete(owner);
          throw new DOMException("Calendar access changed", "AbortError");
        }
        throw new CalendarSubmissionUnknownError(failure.message);
      } finally {
        sendingResults.current.delete(appointmentId);
      }
    },
    [owner, status, identity, assertCurrent, mutate],
  );

  const discard = useCallback(
    async (commandId: string) => {
      if (!owner) return;
      await locked(owner, async () => {
        const queue = readQueue((await active(identity, true).get("queue"))?.value, owner);
        if (queue.commands.find((item) => item.command.commandId === commandId)?.attempted)
          throw new Error(
            "Ответ сервера неизвестен. Повторите исходную команду перед удалением из очереди.",
          );
        await persist(identity, {
          ...queue,
          commands: queue.commands.filter((item) => item.command.commandId !== commandId),
        });
      });
    },
    [owner, identity, active, persist],
  );
  const readDraft = useCallback(async (): Promise<CalendarDraft | null> => {
    if (!ready) return null;
    const saved = (await active(identity).get("draft"))?.value;
    if (saved === undefined) return null;
    if (!isObject(saved) || saved.schemaVersion !== 1 || !isDraft(saved.value))
      throw new Error(localError);
    return saved.value;
  }, [identity, ready, active]);
  const saveDraft = useCallback(
    async (draft: CalendarDraft) => {
      if (!isDraft(draft)) throw new Error("Не удалось сохранить черновик занятия.");
      await active(identity, true).put({
        id: "draft",
        value: { schemaVersion: 1, value: draft },
        kind: "pending",
        pinned: true,
      });
    },
    [identity, active],
  );
  const removeDraft = useCallback(async () => {
    if (ready) await active(identity, true).delete("draft");
  }, [identity, ready, active]);
  const visible = stateIdentity === identity && canRead;
  return (
    <Context.Provider
      value={{
        ready: visible && ready,
        calendar: visible ? calendar : null,
        calendarRange,
        clientVacations: visible ? clientVacations : [],
        clientVacationsFor: visible ? clientVacationsFor : null,
        staffAvailability: visible ? staffAvailability : null,
        unknownCommand: visible ? unknownCommand : null,
        pendingResults: visible && resultGrant ? pendingResults : {},
        options: visible ? options : null,
        loading,
        saving,
        offline,
        error: visible ? error : null,
        cacheWarning,
        pending: visible ? pending : [],
        revision,
        refresh,
        loadOptions,
        create,
        saveResults,
        retry,
        discard,
        readDraft,
        saveDraft,
        removeDraft,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function useCalendarOffline() {
  const value = useContext(Context);
  if (!value) throw new Error("CalendarOfflineProvider is required.");
  return value;
}
