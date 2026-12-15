import { useCallback, useEffect, useRef, useState } from "react";
import {
  readContactKinds,
  readExpenseCategories,
  readRooms,
  readServices,
  readSources,
} from "@/entities/catalogues/api/cataloguesApi";
import {
  type CatalogueType,
  catalogueOfflineKey,
  isCatalogueQueue,
  isServicePriceCommand,
  type ServicePriceCommand,
} from "@/entities/catalogues/model/catalogueOffline";
import type {
  ClientSource,
  ContactConversion,
  ContactFormat,
  ContactIcon,
  ContactKind,
  ExpenseCategory,
  Room,
  ServiceCatalogueEntry,
} from "@/entities/catalogues/model/catalogues";
import { isContactConversionCompatible } from "@/entities/catalogues/model/catalogues";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import { isObject } from "@/shared/api";
import { readContactIcon } from "@/shared/lib/contact-icons";
import { readContactConversion } from "@/shared/lib/contact-links";
import { uuidv7 } from "@/shared/lib/uuidv7";

type Draft = {
  schemaVersion: 1;
  ownerStaffId: string;
  type: CatalogueType;
  commandId: string;
  id: string;
  base: ClientSource | ContactKind | ExpenseCategory | Room | ServiceCatalogueEntry | null;
  name: string;
  comment?: string;
  operation?: "create" | "update" | "price" | "restore";
  publicName?: string;
  durationMinutes?: ServiceCatalogueEntry["durationMinutes"];
  isConsultation?: boolean;
  initialPrice?: number;
  price?: ServicePriceCommand;
  format?: ContactFormat;
  conversion?: ContactConversion;
  icon?: ContactIcon;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function withCatalogueDraftLock<T>(owner: string, work: () => Promise<T>): Promise<T> {
  if (!navigator.locks?.request)
    throw new Error("Браузер не поддерживает безопасную запись черновиков.");
  const signal = AbortSignal.timeout(10_000);
  const outcome = await navigator.locks
    .request(`melodytrack.catalogue-work:${owner}`, { signal }, async () => {
      try {
        return { ok: true as const, value: await work() };
      } catch (cause) {
        return { ok: false as const, cause };
      }
    })
    .catch((cause: unknown) => {
      if (signal.aborted)
        throw new Error(
          "Черновик занят другой операцией. Повторите попытку через несколько секунд.",
        );
      throw cause;
    });
  if (!outcome.ok) throw outcome.cause;
  return outcome.value;
}

export function readCatalogueDraft(
  value: unknown,
  type: CatalogueType,
  staffId: string,
): Draft | null {
  if (value === undefined) return null;
  if (
    !isObject(value) ||
    value.schemaVersion !== 1 ||
    value.ownerStaffId !== staffId ||
    value.type !== type ||
    typeof value.commandId !== "string" ||
    !uuid.test(value.commandId) ||
    typeof value.id !== "string" ||
    !uuid.test(value.id) ||
    typeof value.name !== "string" ||
    (type === "contact-kinds" && !["phone", "email", "link"].includes(String(value.format))) ||
    (type === "client-sources" &&
      value.format !== undefined &&
      !["phone", "email", "link"].includes(String(value.format))) ||
    (type === "expense-categories" &&
      (value.format !== undefined || value.icon !== undefined || value.conversion !== undefined)) ||
    (type === "rooms" &&
      (typeof value.comment !== "string" ||
        !["create", "update", "restore"].includes(String(value.operation)) ||
        (value.operation === "create") !== (value.base === null) ||
        (value.operation === "restore" && value.base === null) ||
        value.format !== undefined ||
        value.icon !== undefined ||
        value.conversion !== undefined)) ||
    (type !== "rooms" && value.comment !== undefined) ||
    (type !== "contact-kinds" && value.conversion !== undefined)
  ) {
    throw new Error("Не удалось прочитать черновик справочника. Данные сохранены без изменений.");
  }
  if (value.base !== null) {
    const base =
      type === "contact-kinds"
        ? readContactKinds([value.base])[0]
        : type === "expense-categories"
          ? readExpenseCategories([value.base])[0]
          : type === "rooms"
            ? readRooms([value.base])[0]
            : type === "services"
              ? readServices([value.base])[0]
              : readSources([value.base])[0];
    if (!base || base.id !== value.id) throw new Error("Некорректный черновик справочника.");
  }
  if (type === "services") {
    if (
      !["create", "update", "price"].includes(String(value.operation)) ||
      (value.operation === "create") !== (value.base === null) ||
      (value.operation === "price" && value.base === null) ||
      typeof value.publicName !== "string" ||
      typeof value.durationMinutes !== "number" ||
      !Number.isInteger(value.durationMinutes) ||
      value.durationMinutes < 5 ||
      value.durationMinutes > 2_147_483_647 ||
      value.durationMinutes % 5 !== 0 ||
      typeof value.isConsultation !== "boolean" ||
      (value.operation === "create" &&
        (typeof value.initialPrice !== "number" ||
          !Number.isFinite(value.initialPrice) ||
          value.initialPrice < 0 ||
          (value.isConsultation && value.initialPrice !== 0))) ||
      (value.operation !== "create" && value.initialPrice !== undefined) ||
      (value.operation === "price" && !isServicePriceCommand(value.price)) ||
      (value.operation !== "price" && value.price !== undefined)
    )
      throw new Error("Не удалось прочитать черновик услуги. Данные сохранены без изменений.");
    return value as Draft;
  }
  if (type !== "contact-kinds") return value as Draft;
  const contactFormat = value.format as ContactFormat;
  const conversion = readContactConversion(value.conversion, contactFormat);
  if (!isContactConversionCompatible(contactFormat, conversion))
    throw new Error("Некорректное преобразование в черновике типа контакта.");
  return {
    ...value,
    conversion,
    icon: readContactIcon(value.icon, contactFormat),
  } as Draft;
}

export function useCatalogueDraft(type: CatalogueType) {
  const storage = useOfflineStorage();
  const { staff } = useStaffSession();
  const owner = staff?.staffId;
  const roomsAccess =
    staff?.permissions.some((grant) => grant.permission === "cataloguesManage" && grant.allowed) ??
    false;
  const ready = storage?.status === "unlocked" && storage.staffId === owner;
  const get = storage?.get;
  const put = storage?.put;
  const remove = storage?.remove;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const epoch = useRef(0);
  const writes = useRef(Promise.resolve());
  const pendingWrite = useRef<(() => void) | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const observed = useRef<string | undefined>(undefined);
  const key = `catalogue-work:draft:${type}`;

  const cancelPendingWrite = useCallback(() => {
    if (debounceTimer.current !== null) clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
    pendingWrite.current = null;
  }, []);

  const flushPendingWrite = useCallback(() => {
    const write = pendingWrite.current;
    cancelPendingWrite();
    write?.();
  }, [cancelPendingWrite]);

  async function withDraftLock<T>(work: () => Promise<T>): Promise<T> {
    if (!owner) throw new Error("Браузер не поддерживает безопасную запись черновиков.");
    return withCatalogueDraftLock(owner, work);
  }

  useEffect(() => {
    const generation = ++epoch.current;
    setDraft(null);
    setOpen(false);
    setLoaded(false);
    setError(null);
    observed.current = undefined;
    if (!ready || !get || !owner || (type === "rooms" ? !roomsAccess : staff?.role !== "superuser"))
      return;
    void get(key)
      .then((value) => {
        if (epoch.current !== generation) return;
        setDraft(readCatalogueDraft(value, type, owner));
        observed.current = JSON.stringify(value);
        setLoaded(true);
      })
      .catch(() => {
        if (epoch.current === generation)
          setError("Черновик недоступен или имеет неизвестный формат. Он не перезаписан.");
      });
    return () => {
      flushPendingWrite();
      ++epoch.current;
    };
  }, [get, key, owner, ready, type, staff?.role, roomsAccess, flushPendingWrite]);

  const persist = useCallback(
    (next: Draft) => {
      if (!put || !get || !ready || !loaded) return;
      const generation = epoch.current;
      // Register each lock immediately so navigation cannot drop pending autosaves
      // or let an access-revocation cleanup overtake already queued writes.
      const task = (async () => {
        await withCatalogueDraftLock(next.ownerStaffId, async () => {
          const current = await get(key);
          if (JSON.stringify(current) !== observed.current)
            throw new Error(
              "Черновик изменён в другой вкладке. Обновите страницу перед продолжением.",
            );
          const queue = await get(catalogueOfflineKey);
          if (queue !== undefined) {
            if (!isCatalogueQueue(queue, next.ownerStaffId))
              throw new Error("Очередь недоступна. Черновик не перезаписан.");
            if (queue.acceptedCommandIds.includes(next.commandId))
              throw new Error(
                "Изменение уже добавлено в очередь. Обновите страницу перед продолжением.",
              );
          }
          await put(key, next, "pending");
          observed.current = JSON.stringify(next);
        });
        if (epoch.current === generation) setError(null);
      })();
      writes.current = task;
      void task.catch((failure: unknown) => {
        if (epoch.current === generation)
          setError(
            failure instanceof Error
              ? failure.message
              : "Не удалось сохранить черновик. Не закрывайте форму и повторите изменение.",
          );
      });
    },
    [put, get, ready, loaded, key],
  );

  function begin(
    base: ClientSource | ContactKind | ExpenseCategory | Room | ServiceCatalogueEntry | null,
    serviceOperation?: "create" | "update" | "price",
    roomOperation?: "create" | "update" | "restore",
  ) {
    if (!loaded || !ready || !owner) return;
    if (draft) {
      setOpen(true);
      return;
    }
    const next: Draft = {
      schemaVersion: 1,
      ownerStaffId: owner,
      type,
      commandId: uuidv7(),
      id: base?.id ?? uuidv7(),
      base,
      name: base?.name ?? "",
      ...(type === "rooms"
        ? {
            operation: roomOperation ?? (base === null ? "create" : "update"),
            comment: base && "comment" in base ? (base.comment ?? "") : "",
          }
        : {}),
      ...(type === "services"
        ? {
            operation: serviceOperation ?? (base === null ? "create" : "update"),
            publicName: base && "publicName" in base ? (base.publicName ?? "") : "",
            durationMinutes: base && "durationMinutes" in base ? base.durationMinutes : 60,
            isConsultation: base && "isConsultation" in base ? base.isConsultation : false,
            ...((serviceOperation ?? (base === null ? "create" : "update")) === "create"
              ? { initialPrice: base && "prices" in base ? (base.prices[0]?.amount ?? 0) : 0 }
              : {}),
            ...(serviceOperation === "price"
              ? {
                  price: {
                    amount: base && "prices" in base ? (base.prices[0]?.amount ?? 0) : 0,
                    effectiveFrom: null,
                  },
                }
              : {}),
          }
        : {}),
      ...(type === "expense-categories" || type === "rooms" || type === "services"
        ? {}
        : {
            format: base && "format" in base ? base.format : "phone",
            ...(type === "contact-kinds"
              ? {
                  icon: readContactIcon(
                    base && "format" in base ? base.icon : undefined,
                    base && "format" in base ? base.format : "phone",
                  ),
                  conversion: readContactConversion(
                    base && "format" in base ? base.conversion : undefined,
                    base && "format" in base ? base.format : "phone",
                  ),
                }
              : {}),
          }),
    };
    if (type === "services" && serviceOperation === "price" && base && "prices" in base) {
      next.price = { amount: currentServicePrice(base.prices), effectiveFrom: null };
    }
    setDraft(next);
    setOpen(true);
    persist(next);
  }

  function update(
    patch: Partial<
      Pick<
        Draft,
        | "name"
        | "comment"
        | "format"
        | "conversion"
        | "icon"
        | "publicName"
        | "durationMinutes"
        | "isConsultation"
        | "initialPrice"
        | "price"
      >
    >,
  ) {
    if (!draft || !ready || !loaded) return;
    const next = { ...draft, ...patch };
    if (
      type === "contact-kinds" &&
      patch.format &&
      patch.format !== draft.format &&
      !isContactConversionCompatible(
        patch.format,
        readContactConversion(next.conversion, patch.format),
      )
    )
      next.conversion = patch.format;
    setDraft(next);
    cancelPendingWrite();
    pendingWrite.current = () => persist(next);
    debounceTimer.current = setTimeout(flushPendingWrite, 350);
  }

  async function clear() {
    if (!remove || !ready) throw new Error("Локальное хранилище недоступно.");
    cancelPendingWrite();
    const generation = epoch.current;
    await writes.current.catch(() => undefined);
    if (epoch.current !== generation) throw new DOMException("Account changed", "AbortError");
    await withDraftLock(async () => {
      if (epoch.current !== generation) throw new DOMException("Account changed", "AbortError");
      const current = await get?.(key);
      if (epoch.current !== generation) throw new DOMException("Account changed", "AbortError");
      if (JSON.stringify(current) !== observed.current)
        throw new Error("Черновик изменён в другой вкладке. Обновите страницу перед продолжением.");
      await remove(key);
      observed.current = undefined;
    });
    if (epoch.current !== generation) return;
    setDraft(null);
    setOpen(false);
    setError(null);
  }

  async function close() {
    flushPendingWrite();
    await writes.current;
    setOpen(false);
  }

  async function flush() {
    flushPendingWrite();
    const generation = epoch.current;
    await writes.current;
    await withDraftLock(async () => {
      const current = await get?.(key);
      if (epoch.current !== generation) throw new DOMException("Account changed", "AbortError");
      if (JSON.stringify(current) !== observed.current)
        throw new Error("Черновик изменён в другой вкладке. Обновите страницу перед продолжением.");
    });
  }

  return {
    draft,
    open,
    loaded: loaded && ready,
    error,
    begin,
    update,
    clear,
    close,
    flush,
    resume: () => {
      if (draft && ready) setOpen(true);
    },
  };
}

function currentServicePrice(prices: ServiceCatalogueEntry["prices"]): number {
  const now = Date.now();
  return (
    prices.reduce(
      (current, price) =>
        Date.parse(price.effectiveFrom) <= now &&
        (!current || Date.parse(price.effectiveFrom) > Date.parse(current.effectiveFrom))
          ? price
          : current,
      undefined as ServiceCatalogueEntry["prices"][number] | undefined,
    )?.amount ?? 0
  );
}
