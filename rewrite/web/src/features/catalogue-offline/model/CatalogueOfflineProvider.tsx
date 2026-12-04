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
  archiveClientSource,
  archiveExpenseCategory,
  archiveRoom,
  archiveService,
  createClientSource,
  createContactKind,
  createExpenseCategory,
  createRoom,
  createService,
  deleteClientSource,
  deleteContactKind,
  deleteExpenseCategory,
  deleteRoom,
  getServices,
  readContactKinds,
  readExpenseCategories,
  readRooms,
  readSources,
  restoreClientSource,
  restoreExpenseCategory,
  restoreRoom,
  restoreService,
  scheduleServicePrice,
  setContactKindArchived,
  updateClientSource,
  updateContactKind,
  updateExpenseCategory,
  updateRoom,
  updateService,
} from "@/entities/catalogues/api/cataloguesApi";
import {
  type CatalogueCommand,
  type CatalogueCommandInput,
  type CatalogueEntry,
  type CatalogueQueue,
  type CatalogueType,
  catalogueCommandPayload,
  catalogueDraftKeys,
  catalogueNoLockError,
  catalogueOfflineError,
  catalogueOfflineKey,
  contactKindState,
  isCatalogueEntry,
  isCatalogueQueue,
  isServicePriceCommand,
  matchesCatalogueCommandPayload,
  projectCatalogueEntries,
  sameCatalogueDraft,
  samePayload,
  validateCatalogueCommandInput,
} from "@/entities/catalogues/model/catalogueOffline";
import type {
  ContactKind,
  ExpenseCategory,
  Room,
  ServiceCatalogueEntry,
} from "@/entities/catalogues/model/catalogues";
import { isContactConversionCompatible } from "@/entities/catalogues/model/catalogues";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { isAbortError, isObject, toApiError } from "@/shared/api";
import { emitDataChange } from "@/shared/api/live-data";
import { readContactIcon } from "@/shared/lib/contact-icons";
import { readContactConversion } from "@/shared/lib/contact-links";
import { uuidv7 } from "@/shared/lib/uuidv7";

type CatalogueOfflineContextValue = {
  ready: boolean;
  syncing: boolean;
  error: string | null;
  commands: CatalogueCommand[];
  enqueue(input: CatalogueCommandInput, expectedDraft?: unknown): Promise<void>;
  retry(commandId: string): Promise<void>;
  discard(commandId: string): Promise<void>;
  revision: number;
  acceptedCommandIds: string[];
};

const Context = createContext<CatalogueOfflineContextValue | null>(null);
const emptyQueue = (ownerStaffId: string): CatalogueQueue => ({
  schemaVersion: 1,
  ownerStaffId,
  commands: [],
  acceptedCommandIds: [],
  acceptedPayloads: {},
});
const safeLockName = (staffId: string) => `melodytrack.catalogue-work:${staffId}`;
const safeStatus = (status: number) =>
  status === 409
    ? "Изменение конфликтует с текущим состоянием записи. Откажитесь от него и проверьте актуальные данные."
    : "Сервер отклонил изменение. Можно повторить исходную команду или отказаться от неё и исправить данные.";
const safeLocalError = (cause: unknown) =>
  cause instanceof Error && cause.message === catalogueNoLockError
    ? catalogueNoLockError
    : catalogueOfflineError;
const cacheConfirmError =
  "Изменение применено сервером, но локальное подтверждение не сохранено. Синхронизация повторит его.";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canManageRooms = (staff: ReturnType<typeof useStaffSession>["staff"]) =>
  staff?.permissions.some((grant) => grant.permission === "cataloguesManage" && grant.allowed) ??
  false;
const purgeKey = "server-cache:catalogues:purge-required";
const catalogueRecords = [
  catalogueOfflineKey,
  ...catalogueDraftKeys,
  "server-cache:catalogues:client-sources",
  "server-cache:catalogues:contact-kinds",
  "server-cache:catalogues:expense-categories",
  "server-cache:catalogues:rooms",
  "server-cache:catalogues:services",
];

function isKnownDraft(
  value: unknown,
  type: CatalogueType,
  ownerStaffId: string,
): value is {
  schemaVersion: 1;
  ownerStaffId: string;
  type: string;
  commandId: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const draft = value as Record<string, unknown>;
  const requiredKeys =
    type === "services"
      ? [
          "schemaVersion",
          "ownerStaffId",
          "type",
          "commandId",
          "id",
          "base",
          "name",
          "operation",
          "publicName",
          "durationMinutes",
          "isConsultation",
        ]
      : type === "rooms"
        ? [
            "schemaVersion",
            "ownerStaffId",
            "type",
            "commandId",
            "id",
            "base",
            "name",
            "operation",
            "comment",
          ]
        : type === "expense-categories"
          ? ["schemaVersion", "ownerStaffId", "type", "commandId", "id", "base", "name"]
          : ["schemaVersion", "ownerStaffId", "type", "commandId", "id", "base", "name", "format"];
  const allowedKeys =
    type === "contact-kinds"
      ? [...requiredKeys, "icon", "conversion"]
      : type === "services"
        ? [...requiredKeys, "price", "initialPrice"]
        : requiredKeys;
  let iconValid = true;
  let conversionValid = true;
  if (type === "contact-kinds") {
    try {
      readContactIcon(draft.icon, draft.format as "phone" | "email" | "link");
    } catch {
      iconValid = false;
    }
    try {
      conversionValid = isContactConversionCompatible(
        draft.format as "phone" | "email" | "link",
        readContactConversion(draft.conversion, draft.format as "phone" | "email" | "link"),
      );
    } catch {
      conversionValid = false;
    }
  }
  return (
    Object.keys(draft).every((key) => allowedKeys.includes(key)) &&
    requiredKeys.every((key) => key in draft) &&
    draft.schemaVersion === 1 &&
    draft.ownerStaffId === ownerStaffId &&
    draft.type === type &&
    typeof draft.commandId === "string" &&
    uuid.test(draft.commandId) &&
    typeof draft.id === "string" &&
    uuid.test(draft.id) &&
    typeof draft.name === "string" &&
    (type === "rooms"
      ? typeof draft.comment === "string" &&
        ["create", "update", "restore"].includes(String(draft.operation)) &&
        (draft.operation === "create") === (draft.base === null)
      : draft.comment === undefined) &&
    (type !== "services" ||
      ((draft.operation === "create" ||
        draft.operation === "update" ||
        draft.operation === "price") &&
        (draft.operation === "create") === (draft.base === null) &&
        (draft.operation !== "price" || draft.base !== null) &&
        typeof draft.publicName === "string" &&
        Number.isInteger(draft.durationMinutes) &&
        Number(draft.durationMinutes) >= 5 &&
        Number(draft.durationMinutes) <= 2_147_483_647 &&
        Number(draft.durationMinutes) % 5 === 0 &&
        typeof draft.isConsultation === "boolean" &&
        (draft.operation === "create") === (typeof draft.initialPrice === "number") &&
        (draft.initialPrice === undefined ||
          (typeof draft.initialPrice === "number" &&
            Number.isFinite(draft.initialPrice) &&
            draft.initialPrice >= 0 &&
            (!draft.isConsultation || draft.initialPrice === 0))) &&
        (draft.operation === "price") === (draft.price !== undefined) &&
        (draft.price === undefined || isServicePriceCommand(draft.price)))) &&
    (type === "services" ||
      type === "expense-categories" ||
      draft.format === "phone" ||
      draft.format === "email" ||
      draft.format === "link") &&
    iconValid &&
    conversionValid &&
    (type !== "expense-categories" || draft.format === undefined) &&
    (draft.base === null || (isCatalogueEntry(draft.base, type) && draft.base.id === draft.id))
  );
}

function requireLocks(): LockManager {
  if (typeof navigator === "undefined" || !navigator.locks?.request)
    throw new Error(catalogueNoLockError);
  return navigator.locks;
}

export function CatalogueOfflineProvider({ children }: { children: ReactNode }) {
  const storage = useOfflineStorage();
  const session = useStaffSession();
  const staff = session.staff;
  const staffId = staff?.staffId ?? null;
  const storageStatus = storage?.status;
  const storageStaffId = storage?.staffId;
  const storageGet = storage?.get;
  const storagePut = storage?.put;
  const storageRemove = storage?.remove;
  const vaultReady = storageStatus === "unlocked" && storageStaffId === staffId;
  const superuser = staff?.role === "superuser";
  const roomsAccess = canManageRooms(staff);
  const catalogueAccess = superuser || roomsAccess;
  const canQueue =
    vaultReady &&
    (session.status === "authenticated" || session.status === "offline") &&
    catalogueAccess;
  const canSync = vaultReady && session.status === "authenticated" && catalogueAccess;
  const [commands, setCommands] = useState<CatalogueCommand[]>([]);
  const [acceptedCommandIds, setAcceptedCommandIds] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const alive = useRef(true);
  const currentStaffId = useRef<string | null>(staffId);
  const controller = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const pumpRef = useRef<() => Promise<void>>(async () => {});
  const pumping = useRef(false);
  const autoRetryPaused = useRef(new Set<string>());
  const access = useRef({ canQueue, canSync, superuser, roomsAccess });

  currentStaffId.current = staffId;
  access.current = { canQueue, canSync, superuser, roomsAccess };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
      generation.current += 1;
    };
  }, []);

  const withQueueLock = useCallback(
    async <T,>(ownerStaffId: string, work: () => Promise<T>): Promise<T> => {
      const locks = requireLocks();
      const epoch = generation.current;
      // Keep callback promises fulfilled: cancellation must be handled by the
      // caller, without a rejected promise escaping the native Web Locks callback.
      const outcome = await locks.request(
        safeLockName(ownerStaffId),
        { mode: "exclusive" },
        async () => {
          if (
            !alive.current ||
            currentStaffId.current !== ownerStaffId ||
            generation.current !== epoch
          )
            return { ok: false as const, cause: new DOMException("Account changed", "AbortError") };
          try {
            return { ok: true as const, value: await work() };
          } catch (cause) {
            return { ok: false as const, cause };
          }
        },
      );
      if (!outcome.ok) throw outcome.cause;
      return outcome.value;
    },
    [],
  );

  const readQueue = useCallback(
    async (ownerStaffId: string): Promise<CatalogueQueue> => {
      const value = await storageGet?.(catalogueOfflineKey);
      if (value === undefined) return emptyQueue(ownerStaffId);
      if (!isCatalogueQueue(value, ownerStaffId)) throw new Error(catalogueOfflineError);
      return value;
    },
    [storageGet],
  );

  const saveQueue = useCallback(
    async (queue: CatalogueQueue) => {
      if (!storagePut || storageStatus !== "unlocked" || storageStaffId !== queue.ownerStaffId)
        throw new DOMException("Local vault changed", "AbortError");
      const draftIds = new Set<string>();
      for (const type of [
        "client-sources",
        "contact-kinds",
        "expense-categories",
        "services",
      ] as const) {
        const draft = await storageGet?.(`catalogue-work:draft:${type}`);
        if (draft === undefined) continue;
        if (!isKnownDraft(draft, type, queue.ownerStaffId)) {
          await storagePut(catalogueOfflineKey, queue, "pending");
          return queue;
        }
        draftIds.add(draft.commandId);
      }
      const activeIds = new Set(queue.commands.map((command) => command.commandId));
      const completed = queue.acceptedCommandIds.filter((id) => !activeIds.has(id));
      const retainedIds = new Set([...activeIds, ...draftIds, ...completed.slice(-100)]);
      const compacted: CatalogueQueue = {
        ...queue,
        acceptedCommandIds: queue.acceptedCommandIds.filter((id) => retainedIds.has(id)),
        acceptedPayloads: Object.fromEntries(
          Object.entries(queue.acceptedPayloads).filter(([id]) => retainedIds.has(id)),
        ),
      };
      await storagePut(catalogueOfflineKey, compacted, "pending");
      return compacted;
    },
    [storageGet, storagePut, storageStatus, storageStaffId],
  );

  const updateCachedSnapshot = useCallback(
    async (command: CatalogueCommand, signal: AbortSignal) => {
      if (
        !storageGet ||
        !storagePut ||
        storageStatus !== "unlocked" ||
        storageStaffId !== command.ownerStaffId ||
        signal.aborted
      )
        throw new Error(cacheConfirmError);
      const key = `server-cache:catalogues:${command.type}`;
      if (command.type === "services") {
        const refreshSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
        const entries = await session.request(
          (api, requestSignal) => getServices(api, requestSignal),
          refreshSignal,
        );
        if (
          refreshSignal.aborted ||
          !alive.current ||
          currentStaffId.current !== command.ownerStaffId ||
          storageStatus !== "unlocked" ||
          storageStaffId !== command.ownerStaffId
        )
          throw new Error(cacheConfirmError);
        await storagePut(
          key,
          { schemaVersion: 1, receivedAt: Date.now(), value: entries },
          "cache",
        );
        return;
      }
      const saved = await storageGet(key);
      if (saved === undefined) return;
      if (
        !isObject(saved) ||
        Object.keys(saved).some(
          (name) => !["schemaVersion", "receivedAt", "value"].includes(name),
        ) ||
        Object.keys(saved).length !== 3 ||
        saved.schemaVersion !== 1 ||
        typeof saved.receivedAt !== "number" ||
        !Number.isFinite(new Date(saved.receivedAt).getTime()) ||
        saved.receivedAt <= 0
      )
        throw new Error(cacheConfirmError);
      const entries =
        command.type === "contact-kinds"
          ? readContactKinds(saved.value)
          : command.type === "rooms"
            ? readRooms(saved.value)
            : command.type === "expense-categories"
              ? readExpenseCategories(saved.value)
              : readSources(saved.value);
      const value = projectCatalogueEntries<CatalogueEntry>(command.type, entries, [command]);
      await storagePut(key, { schemaVersion: 1, receivedAt: saved.receivedAt, value }, "cache");
    },
    [session, storageGet, storagePut, storageStatus, storageStaffId],
  );

  const publishQueue = useCallback((queue: CatalogueQueue) => {
    if (!alive.current) return;
    setCommands(queue.commands);
    setAcceptedCommandIds(queue.acceptedCommandIds);
    setError(null);
    try {
      channel.current?.postMessage("changed");
    } catch {
      /* A later focus reloads the durable queue. */
    }
  }, []);

  const loadQueue = useCallback(
    async (ownerStaffId: string) => {
      try {
        const queue = await withQueueLock(ownerStaffId, async () => {
          const purge = await storageGet?.(purgeKey);
          if (purge !== undefined) {
            if (
              !isObject(purge) ||
              purge.schemaVersion !== 1 ||
              purge.ownerStaffId !== ownerStaffId ||
              !storageRemove
            )
              throw new Error(catalogueOfflineError);
            for (const key of catalogueRecords) await storageRemove(key);
            await storageRemove(purgeKey);
          }
          return readQueue(ownerStaffId);
        });
        if (!alive.current || currentStaffId.current !== ownerStaffId) return;
        setCommands(queue.commands);
        setAcceptedCommandIds(queue.acceptedCommandIds);
        setError(null);
        setReady(true);
      } catch (cause) {
        if (isAbortError(cause)) return;
        if (alive.current && currentStaffId.current === ownerStaffId) {
          setError(safeLocalError(cause));
          setReady(false);
        }
      }
    },
    [readQueue, withQueueLock, storageGet, storageRemove],
  );

  useEffect(() => {
    generation.current += 1;
    const effectEpoch = generation.current;
    controller.current?.abort();
    controller.current = null;
    const cleanup = () => {
      controller.current?.abort();
      generation.current += 1;
    };
    setReady(false);
    setCommands([]);
    setAcceptedCommandIds([]);
    setError(null);
    if (!staffId || !vaultReady) return cleanup;
    if (!catalogueAccess) {
      const owner = staffId;
      const clearKnownRecords = storageRemove
        ? withQueueLock(owner, async () => {
            if (!storagePut) throw new Error(catalogueOfflineError);
            await storagePut(purgeKey, { schemaVersion: 1, ownerStaffId: owner }, "cache", {
              pinned: true,
            });
            for (const key of catalogueRecords) await storageRemove(key);
            await storageRemove(purgeKey);
          })
        : Promise.reject(new Error(catalogueOfflineError));
      void clearKnownRecords
        .then(() => {
          if (
            alive.current &&
            generation.current === effectEpoch &&
            currentStaffId.current === owner
          ) {
            setCommands([]);
            setAcceptedCommandIds([]);
            setReady(true);
          }
        })
        .catch(() => {
          if (alive.current && generation.current === effectEpoch) {
            setReady(false);
            setError("Не удалось очистить локальные данные справочников после отзыва доступа.");
          }
        });
      return cleanup;
    }
    void loadQueue(staffId);
    return cleanup;
  }, [staffId, catalogueAccess, vaultReady, loadQueue, storageRemove, storagePut, withQueueLock]);

  useEffect(() => {
    let updates: BroadcastChannel | null = null;
    try {
      updates = new BroadcastChannel("melodytrack-catalogue-work");
      channel.current = updates;
      updates.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data === "changed" && staffId && canQueue) void loadQueue(staffId);
      };
    } catch {
      /* Queue remains durable; focus reloads it. */
    }
    const refresh = () => {
      if (staffId && canQueue) void loadQueue(staffId);
    };
    const sync = () => {
      void pumpRef.current();
    };
    const focus = () => {
      refresh();
      sync();
    };
    window.addEventListener("online", sync);
    window.addEventListener("focus", focus);
    const timer = window.setInterval(sync, 30_000);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", focus);
      updates?.close();
      channel.current = null;
      window.clearInterval(timer);
    };
  }, [staffId, canQueue, loadQueue]);

  const send = useCallback(
    async (command: CatalogueCommand, signal: AbortSignal) => {
      await session.request(async (api, requestSignal) => {
        const id = command.entry.id;
        if (command.type === "services") {
          const entry = command.entry as ServiceCatalogueEntry;
          const base = command.base as ServiceCatalogueEntry | null;
          if (command.operation === "create") {
            if (command.initialPrice === undefined)
              throw new Error("Отсутствует начальная цена услуги.");
            return createService(api, requestSignal, {
              id,
              commandId: command.commandId,
              name: entry.name,
              publicName: entry.publicName,
              durationMinutes: entry.durationMinutes,
              isConsultation: entry.isConsultation,
              initialPrice: command.initialPrice,
            });
          }
          if (!base) throw new Error("Отсутствует исходное состояние записи справочника.");
          if (command.operation === "update")
            return updateService(api, requestSignal, {
              id,
              commandId: command.commandId,
              expectedRevision: base.revision,
              name: entry.name,
              publicName: entry.publicName,
              durationMinutes: entry.durationMinutes,
              ...(entry.isConsultation !== base.isConsultation
                ? { isConsultation: entry.isConsultation }
                : {}),
            });
          if (command.operation === "price") {
            if (!command.servicePrice) throw new Error("Отсутствует новая цена услуги.");
            return scheduleServicePrice(api, requestSignal, id, {
              commandId: command.commandId,
              expectedRevision: base.revision,
              amount: command.servicePrice.amount,
              effectiveFrom: command.servicePrice.effectiveFrom,
            });
          }
          if (command.operation === "restore")
            return restoreService(api, requestSignal, id, command.commandId, base.revision);
          if (command.operation === "archive")
            return archiveService(api, requestSignal, id, command.commandId, base.revision);
          throw new Error("Неизвестная операция услуги.");
        }
        if (command.type === "rooms") {
          const entry = command.entry as Room;
          const base = command.base as Room | null;
          const comment = entry.comment?.trim() || null;
          if (command.operation === "create")
            return createRoom(api, requestSignal, {
              id,
              commandId: command.commandId,
              name: entry.name,
              comment,
            });
          if (!base) throw new Error("Отсутствует исходное состояние помещения.");
          const expected = {
            commandId: command.commandId,
            expectedName: base.name,
            expectedComment: base.comment,
            expectedIsArchived: base.isArchived,
          };
          if (command.operation === "update")
            return updateRoom(api, requestSignal, id, {
              ...expected,
              name: entry.name,
              comment,
            });
          if (command.operation === "delete") return deleteRoom(api, requestSignal, id, expected);
          if (command.operation === "archive") return archiveRoom(api, requestSignal, id, expected);
          if (command.operation === "restore")
            return restoreRoom(api, requestSignal, id, {
              ...expected,
              name: entry.name,
              comment,
            });
          throw new Error("Неизвестная операция помещения.");
        }
        if (command.type === "expense-categories") {
          const entry = command.entry as ExpenseCategory;
          const base = command.base as ExpenseCategory | null;
          if (command.operation === "create")
            return createExpenseCategory(api, requestSignal, {
              id,
              name: entry.name,
              commandId: command.commandId,
            });
          if (!base) throw new Error("Отсутствует исходное состояние записи справочника.");
          if (command.operation === "update")
            return updateExpenseCategory(api, requestSignal, {
              id,
              name: entry.name,
              expectedName: base.name,
              commandId: command.commandId,
            });
          if (command.operation === "archive" || command.operation === "restore")
            return command.operation === "archive"
              ? archiveExpenseCategory(
                  api,
                  requestSignal,
                  id,
                  command.commandId,
                  base.name,
                  base.isArchived ?? false,
                )
              : restoreExpenseCategory(
                  api,
                  requestSignal,
                  id,
                  command.commandId,
                  base.name,
                  base.isArchived ?? false,
                );
          return deleteExpenseCategory(api, requestSignal, id, command.commandId, base.name);
        }
        if (command.type === "client-sources") {
          const entry = command.entry as Extract<CatalogueEntry, { isUsed: boolean }>;
          const base = command.base as Extract<CatalogueEntry, { isUsed: boolean }> | null;
          if (command.operation === "create")
            return createClientSource(api, requestSignal, {
              id,
              name: entry.name,
              commandId: command.commandId,
            });
          if (!base) throw new Error("Отсутствует исходное состояние записи справочника.");
          if (command.operation === "update")
            return updateClientSource(api, requestSignal, {
              id,
              name: entry.name,
              expectedName: base.name,
              commandId: command.commandId,
            });
          if (command.operation === "archive" || command.operation === "restore")
            return command.operation === "archive"
              ? archiveClientSource(
                  api,
                  requestSignal,
                  id,
                  command.commandId,
                  base.name,
                  base.isArchived ?? false,
                )
              : restoreClientSource(
                  api,
                  requestSignal,
                  id,
                  command.commandId,
                  base.name,
                  base.isArchived ?? false,
                );
          return deleteClientSource(api, requestSignal, id, command.commandId, base.name);
        }
        const entry = command.entry as Extract<CatalogueEntry, { format: string }>;
        const base = command.base as Extract<CatalogueEntry, { format: string }> | null;
        if (command.operation === "create")
          return createContactKind(api, requestSignal, {
            id,
            name: entry.name,
            format: entry.format,
            conversion: readContactConversion(entry.conversion, entry.format),
            icon: readContactIcon(entry.icon, entry.format),
            commandId: command.commandId,
          });
        if (!base) throw new Error("Отсутствует исходное состояние записи справочника.");
        if (command.operation === "update")
          return updateContactKind(api, requestSignal, {
            id,
            name: entry.name,
            format: entry.format,
            conversion: readContactConversion(entry.conversion, entry.format),
            icon: readContactIcon(entry.icon, entry.format),
            commandId: command.commandId,
            expectedState: contactKindState(base as ContactKind),
          });
        if (command.operation === "delete")
          return deleteContactKind(
            api,
            requestSignal,
            id,
            command.commandId,
            contactKindState(base as ContactKind),
          );
        return setContactKindArchived(
          api,
          requestSignal,
          id,
          command.commandId,
          command.operation === "archive",
          base.isArchived,
        );
      }, signal);
    },
    [session],
  );

  const pump = useCallback(async () => {
    if (!canSync || !staffId || pumping.current) return;
    pumping.current = true;
    const owner = staffId;
    const epoch = generation.current;
    const abort = new AbortController();
    controller.current = abort;
    try {
      await withQueueLock(owner, async () => {
        if (!access.current.canSync) return;
        const queue = await readQueue(owner);
        const blocked = new Set<string>();
        for (const candidate of [...queue.commands]) {
          if (
            abort.signal.aborted ||
            !alive.current ||
            currentStaffId.current !== owner ||
            generation.current !== epoch
          )
            return;
          if (candidate.type === "rooms" ? !access.current.roomsAccess : !access.current.superuser)
            continue;
          const aggregate = `${candidate.type}:${candidate.aggregateId}`;
          if (blocked.has(aggregate)) continue;
          if (candidate.status !== "pending") {
            blocked.add(aggregate);
            continue;
          }
          let serverCommitted = false;
          try {
            setSyncing(true);
            await send(candidate, AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]));
            serverCommitted = true;
            if (
              abort.signal.aborted ||
              !alive.current ||
              currentStaffId.current !== owner ||
              generation.current !== epoch
            )
              return;
            await updateCachedSnapshot(candidate, abort.signal);
            autoRetryPaused.current.delete(candidate.commandId);
            const next = {
              ...queue,
              commands: queue.commands.filter((item) => item.commandId !== candidate.commandId),
            };
            const saved = await saveQueue(next);
            Object.assign(queue, saved);
            publishQueue(saved);
            setRevision((value) => value + 1);
            emitDataChange();
          } catch (cause) {
            if (isAbortError(cause) || abort.signal.aborted) return;
            if (serverCommitted) {
              autoRetryPaused.current.add(candidate.commandId);
              const next = {
                ...queue,
                commands: queue.commands.map((item) =>
                  item.commandId === candidate.commandId
                    ? { ...item, status: "pending" as const, error: cacheConfirmError }
                    : item,
                ),
              };
              try {
                const saved = await saveQueue(next);
                Object.assign(queue, saved);
                publishQueue(saved);
              } catch {
                /* Leave the last durable pending command untouched. */
              }
              setError(cacheConfirmError);
              return;
            }
            const apiError = toApiError(cause);
            if (apiError.status === 401 || apiError.status === 403) {
              if (apiError.status === 403)
                void session
                  .synchronizeIdentity(new AbortController().signal)
                  .catch(() => undefined);
              return;
            }
            if (
              apiError.status === 409 ||
              (apiError.status >= 400 && apiError.status < 500 && apiError.status !== 429)
            ) {
              const status = apiError.status === 409 ? "conflict" : "rejected";
              const nextCommand = {
                ...candidate,
                status,
                error: safeStatus(apiError.status),
              } as CatalogueCommand;
              const next = {
                ...queue,
                commands: queue.commands.map((item) =>
                  item.commandId === candidate.commandId ? nextCommand : item,
                ),
              };
              const saved = await saveQueue(next);
              Object.assign(queue, saved);
              publishQueue(saved);
              blocked.add(aggregate);
              continue;
            }
            blocked.add(aggregate);
            if (!apiError.transient) return;
          }
        }
      });
    } catch (cause) {
      if (!isAbortError(cause) && alive.current && currentStaffId.current === owner)
        setError(safeLocalError(cause));
    } finally {
      setSyncing(false);
      if (controller.current === abort) controller.current = null;
      pumping.current = false;
    }
  }, [
    canSync,
    staffId,
    withQueueLock,
    readQueue,
    send,
    saveQueue,
    publishQueue,
    updateCachedSnapshot,
    session,
  ]);

  useEffect(() => {
    pumpRef.current = pump;
  }, [pump]);

  useEffect(() => {
    if (
      ready &&
      canSync &&
      commands.some(
        (command) =>
          command.status === "pending" && !autoRetryPaused.current.has(command.commandId),
      )
    )
      void pumpRef.current();
  }, [ready, canSync, commands]);

  const enqueue = useCallback(
    async (input: CatalogueCommandInput, expectedDraft?: unknown) => {
      validateCatalogueCommandInput(input);
      if (!canQueue || !staffId || (input.type === "rooms" ? !roomsAccess : !superuser))
        throw new Error(
          "Недостаточно прав для изменения этого справочника или локальное хранилище закрыто.",
        );
      const owner = staffId;
      const commandId = input.commandId ?? uuidv7();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(commandId))
        throw new Error("Некорректный идентификатор команды.");
      await withQueueLock(owner, async () => {
        if (
          !access.current.canQueue ||
          (input.type === "rooms" ? !access.current.roomsAccess : !access.current.superuser)
        )
          throw new DOMException("Access changed", "AbortError");
        if (expectedDraft !== undefined) {
          const savedDraft = await storageGet?.(`catalogue-work:draft:${input.type}`);
          if (!sameCatalogueDraft(savedDraft, expectedDraft, input.type))
            throw new Error(
              "Черновик изменён в другой вкладке. Обновите страницу перед продолжением.",
            );
        }
        const queue = await readQueue(owner);
        const existing = queue.commands.find((item) => item.commandId === commandId);
        const payload = catalogueCommandPayload(input);
        if (existing) {
          if (!samePayload(existing, input))
            throw new Error("Идентификатор команды уже использован для другого изменения.");
          return;
        }
        const acceptedPayload = queue.acceptedPayloads[commandId];
        if (acceptedPayload !== undefined) {
          if (!matchesCatalogueCommandPayload(acceptedPayload, input))
            throw new Error("Идентификатор команды уже использован для другого изменения.");
          return;
        }
        const command: CatalogueCommand = {
          schemaVersion: 1,
          commandId,
          ownerStaffId: owner,
          type: input.type,
          operation: input.operation,
          entry: input.entry,
          base: input.base,
          aggregateId: input.entry.id,
          createdAt: Date.now(),
          status: "pending",
          ...(input.servicePrice !== undefined ? { servicePrice: input.servicePrice } : {}),
          ...(input.initialPrice !== undefined ? { initialPrice: input.initialPrice } : {}),
        };
        const next: CatalogueQueue = {
          ...queue,
          commands: [...queue.commands, command],
          acceptedCommandIds: [...queue.acceptedCommandIds, commandId],
          acceptedPayloads: { ...queue.acceptedPayloads, [commandId]: payload },
        };
        const saved = await saveQueue(next);
        publishQueue(saved);
        setReady(true);
      });
      void pumpRef.current();
    },
    [
      canQueue,
      staffId,
      superuser,
      roomsAccess,
      withQueueLock,
      readQueue,
      saveQueue,
      publishQueue,
      storageGet,
    ],
  );

  const retry = useCallback(
    async (commandId: string) => {
      if (!canQueue || !staffId) throw new Error("Очередь справочников недоступна.");
      await withQueueLock(staffId, async () => {
        if (!access.current.canQueue) throw new DOMException("Access changed", "AbortError");
        const queue = await readQueue(staffId);
        const target = queue.commands.find((item) => item.commandId === commandId);
        if (
          target &&
          (target.type === "rooms" ? !access.current.roomsAccess : !access.current.superuser)
        )
          throw new DOMException("Access changed", "AbortError");
        if (!target || (target.status !== "conflict" && target.status !== "rejected"))
          throw new Error("Повторить можно только отклонённую команду.");
        const next = {
          ...queue,
          commands: queue.commands.map((item) =>
            item.commandId === commandId
              ? { ...item, status: "pending" as const, error: undefined }
              : item,
          ),
        };
        const saved = await saveQueue(next);
        publishQueue(saved);
      });
      void pumpRef.current();
    },
    [canQueue, staffId, withQueueLock, readQueue, saveQueue, publishQueue],
  );

  const discard = useCallback(
    async (commandId: string) => {
      if (!canQueue || !staffId) throw new Error("Очередь справочников недоступна.");
      await withQueueLock(staffId, async () => {
        if (!access.current.canQueue) throw new DOMException("Access changed", "AbortError");
        const queue = await readQueue(staffId);
        const index = queue.commands.findIndex((item) => item.commandId === commandId);
        const target = queue.commands[index];
        if (
          target &&
          (target.type === "rooms" ? !access.current.roomsAccess : !access.current.superuser)
        )
          throw new DOMException("Access changed", "AbortError");
        if (!target || (target.status !== "conflict" && target.status !== "rejected"))
          throw new Error("Удалить можно только отклонённую команду.");
        const dependencyIds = new Set(
          queue.commands
            .slice(index)
            .filter((item) => item.type === target.type && item.aggregateId === target.aggregateId)
            .map((item) => item.commandId),
        );
        const next = {
          ...queue,
          commands: queue.commands.filter((item) => !dependencyIds.has(item.commandId)),
        };
        const saved = await saveQueue(next);
        publishQueue(saved);
        setRevision((value) => value + 1);
        emitDataChange();
      });
    },
    [canQueue, staffId, withQueueLock, readQueue, saveQueue, publishQueue],
  );

  const value = useMemo(
    () => ({
      ready,
      syncing: canSync && syncing,
      error,
      commands,
      enqueue,
      retry,
      discard,
      revision,
      acceptedCommandIds,
    }),
    [
      ready,
      canSync,
      syncing,
      error,
      commands,
      enqueue,
      retry,
      discard,
      revision,
      acceptedCommandIds,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useCatalogueOffline(): CatalogueOfflineContextValue {
  const value = useContext(Context);
  if (!value) throw new Error("CatalogueOfflineProvider is required.");
  return value;
}
