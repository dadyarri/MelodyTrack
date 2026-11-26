import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { projectCatalogueEntries } from "@/entities/catalogues/model/catalogueOffline";
import type { ServiceCatalogueEntry } from "@/entities/catalogues/model/catalogues";
import { useStaffSession } from "@/entities/session";
import { useCatalogueOffline } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { useEmployeeTraining } from "@/features/employee-training";
import { isAbortError, subscribeDataChanges } from "@/shared/api";
import {
  DataView as CatalogueDataView,
  type DataViewColumn,
  type DataViewSort,
} from "@/shared/ui/data-view";
import { DateTimeInput } from "@/shared/ui/date-time";
import { Icon } from "@/shared/ui/Icon";
import { useErrorNotification, useOfflineNotifications } from "@/shared/ui/notifications";
import {
  PaperButton,
  PaperConfirm,
  PaperDrawer,
  PaperInput,
  PaperNumberInput,
  PaperSelect,
  PaperTooltip,
} from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { useCatalogueCache } from "../model/useCatalogueCache";
import { useCatalogueDraft } from "../model/useCatalogueDraft";
import styles from "./catalogues.module.css";
import { ServicePriceHistory } from "./ServicePriceHistory";

const serviceDurations = [30, 45, 60, 90, 120] as const;
const durationOptions = serviceDurations.map((value) => ({
  value: String(value),
  label: `${value} мин`,
}));
const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const dateTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "short",
  timeStyle: "short",
});

export function currentServicePrice(entry: ServiceCatalogueEntry, now: number): number | null {
  return (
    [...entry.prices]
      .filter((price) => Date.parse(price.effectiveFrom) <= now)
      .sort((a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom))[0]?.amount ?? null
  );
}

function moscowInput(value: string | null): string {
  if (!value) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${read("year")}-${read("month")}-${read("day")}T${read("hour")}:${read("minute")}`;
}

export function ServicesPage() {
  const { staff, status } = useStaffSession();
  const offline = useCatalogueOffline();
  const training = useEmployeeTraining();
  const cache = useCatalogueCache("services");
  const editor = useCatalogueDraft("services");
  const formId = useId();
  const [serverEntries, setServerEntries] = useState<ServiceCatalogueEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [archiveFilter, setArchiveFilter] = useState("active");
  const [sort, setSort] = useState<DataViewSort[]>([{ key: "name", direction: "asc" }]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const version = useRef(0);
  const owner = `${staff?.staffId}:${staff?.role}`;
  const draft = editor.draft;
  const isPrice = draft?.operation === "price";
  const commands = offline.commands.filter((command) => command.type === "services");
  const acceptedDraft = draft !== null && offline.acceptedCommandIds.includes(draft.commandId);
  const canMutate =
    offline.ready &&
    editor.loaded &&
    !loading &&
    staff?.role === "superuser" &&
    (status === "authenticated" || status === "offline");

  const load = useCallback(
    async (signal: AbortSignal, quiet = false) => {
      const current = ++version.current;
      if (!quiet) setLoading(true);
      try {
        const entries = await cache.load(signal);
        if (!signal.aborted && current === version.current) {
          setServerEntries(
            entries.filter((entry): entry is ServiceCatalogueEntry => "prices" in entry),
          );
          setNow(Date.now());
          setError(null);
        }
      } catch (failure) {
        if (!signal.aborted && current === version.current && !isAbortError(failure))
          setError(failure instanceof Error ? failure.message : "Не удалось загрузить услуги.");
      } finally {
        if (!signal.aborted && current === version.current) setLoading(false);
      }
    },
    [cache.load],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: Queue delivery and session transitions invalidate the server snapshot.
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const unsubscribe = subscribeDataChanges(() => void load(controller.signal, true));
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [load, offline.revision, status]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Clear personal view state when ownership changes.
  useEffect(() => {
    setHistoryId(null);
    setServerEntries([]);
  }, [owner]);

  const entries = useMemo(
    () => projectCatalogueEntries("services", serverEntries, offline.commands),
    [serverEntries, offline.commands],
  );
  useEffect(() => {
    // Advance the displayed current price at the next tariff boundary, including after backgrounding.
    const next = entries
      .flatMap((entry) => entry.prices.map((price) => Date.parse(price.effectiveFrom)))
      .filter((time) => time > now)
      .sort((a, b) => a - b)[0];
    const refresh = () => setNow(Date.now());
    const timer =
      next === undefined
        ? undefined
        : window.setTimeout(refresh, Math.min(Math.max(next - Date.now(), 1), 2_147_483_647));
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [entries, now]);

  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("ru");
    return entries
      .filter(
        (entry) => archiveFilter === "all" || entry.isArchived === (archiveFilter === "archived"),
      )
      .filter((entry) =>
        `${entry.name} ${entry.publicName ?? ""}`.toLocaleLowerCase("ru").includes(query),
      )
      .sort((a, b) => {
        for (const field of sort) {
          const comparison =
            field.key === "duration"
              ? a.durationMinutes - b.durationMinutes
              : field.key === "price"
                ? (currentServicePrice(a, now) ?? -1) - (currentServicePrice(b, now) ?? -1)
                : field.key === "kind"
                  ? Number(a.isConsultation) - Number(b.isConsultation)
                  : field.key === "publicName"
                    ? (a.publicName ?? a.name).localeCompare(b.publicName ?? b.name, "ru")
                    : a.name.localeCompare(b.name, "ru", { numeric: true });
          if (comparison) return field.direction === "asc" ? comparison : -comparison;
        }
        return 0;
      });
  }, [entries, search, sort, now, archiveFilter]);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const history = entries.find((entry) => entry.id === historyId) ?? null;
  useErrorNotification(error ?? editor.error ?? offline.error, {
    title: "Ошибка справочника услуг",
  });
  useOfflineNotifications({
    preparing: staff?.role === "superuser" && !offline.ready && !offline.error,
    snapshots: [
      {
        label: "Услуги",
        state: staff?.role === "superuser" ? cache.state : null,
        hint: "Изменения отправятся после подключения.",
      },
    ],
  });

  async function act(action: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      if (!isAbortError(failure))
        setError(
          failure instanceof Error
            ? failure.message
            : "Не удалось сохранить изменение на устройстве.",
        );
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!draft || !canMutate || acceptedDraft || !draft.name.trim()) return;
    await act(async () => {
      await editor.flush();
      const base = draft.base && "prices" in draft.base ? draft.base : null;
      const entry: ServiceCatalogueEntry = {
        ...(base ?? {
          canArchive: false,
          archiveBlockedReason: "Архивирование недоступно до подключения занятий, серий и оплат.",
        }),
        id: draft.id,
        name: draft.name.trim(),
        publicName: draft.publicName?.trim() || null,
        durationMinutes: draft.durationMinutes ?? 60,
        isConsultation: draft.isConsultation ?? false,
        isArchived: base?.isArchived ?? false,
        revision: base?.revision ?? 0,
        prices: base?.prices ?? [],
      };
      if (isPrice && !draft.price) throw new Error("Не указана новая цена.");
      if (
        isPrice &&
        draft.price?.effectiveFrom &&
        Date.parse(draft.price.effectiveFrom) < Date.now()
      )
        throw new Error("Нельзя назначить цену задним числом.");
      if (
        base &&
        !base.isConsultation &&
        entry.isConsultation &&
        currentServicePrice(base, Date.now()) !== 0
      )
        throw new Error("Для консультации текущая цена должна быть нулевой.");
      await offline.enqueue(
        {
          type: "services",
          operation: isPrice ? "price" : base ? "update" : "create",
          entry,
          base,
          ...(isPrice && draft.price
            ? { servicePrice: draft.price }
            : base
              ? {}
              : { initialPrice: entry.isConsultation ? 0 : (draft.initialPrice ?? 0) }),
          commandId: draft.commandId,
        },
        draft,
      );
      await editor.clear();
    });
  }

  if (staff?.role !== "superuser") return null;

  const columns: DataViewColumn<ServiceCatalogueEntry>[] = [
    {
      key: "name",
      title: "Название",
      sortable: true,
      render: (entry) => (
        <>
          <span>{entry.name}</span>
          {entry.isArchived ? <span className={styles.pending}>Архив</span> : null}
          {commands.some((command) => command.entry.id === entry.id) ? (
            <span className={styles.pending}>
              {commands.some(
                (command) => command.entry.id === entry.id && command.status !== "pending",
              )
                ? "Требует внимания"
                : "В очереди"}
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "publicName",
      title: "Публичное название",
      sortable: true,
      render: (entry) => entry.publicName ?? entry.name,
    },
    {
      key: "duration",
      title: "Длительность",
      sortable: true,
      render: (entry) => `${entry.durationMinutes} мин`,
    },
    {
      key: "kind",
      title: "Вид",
      sortable: true,
      render: (entry) => (entry.isConsultation ? "Консультация" : "Занятие"),
    },
    {
      key: "price",
      title: "Цена",
      sortable: true,
      render: (entry) => {
        const amount =
          currentServicePrice(entry, now) ??
          commands.find(
            (command) => command.entry.id === entry.id && command.operation === "create",
          )?.initialPrice;
        return amount == null ? "—" : money.format(amount);
      },
    },
    {
      key: "actions",
      title: "Действия",
      render: (entry) => {
        const blocked = commands.some((command) => command.entry.id === entry.id);
        const disabled = !canMutate || saving || blocked || Boolean(draft && draft.id !== entry.id);
        const restoreDisabled = disabled || !entry.isArchived;
        return (
          <div className={recordStyles.rowActions}>
            <PaperTooltip title="Изменить">
              <button
                type="button"
                aria-label={`Изменить ${entry.name}`}
                data-guide-action="edit"
                disabled={disabled}
                onClick={() => (draft ? editor.resume() : editor.begin(entry))}
              >
                <Icon name="edit" size={18} />
              </button>
            </PaperTooltip>
            <PaperTooltip title="История цен">
              <button
                type="button"
                aria-label={`История цен: ${entry.name}`}
                data-guide-action="history"
                onClick={() => setHistoryId(entry.id)}
              >
                <Icon name="history" size={18} />
              </button>
            </PaperTooltip>
            <PaperTooltip
              title={entry.isConsultation ? "Консультация бесплатна" : "Назначить цену"}
            >
              <button
                type="button"
                aria-label={`Назначить цену: ${entry.name}`}
                data-guide-action="price"
                disabled={disabled || entry.isConsultation}
                onClick={() => (draft ? editor.resume() : editor.begin(entry, "price"))}
              >
                <Icon name="editPrice" size={18} />
              </button>
            </PaperTooltip>
            {entry.isArchived ? (
              <PaperConfirm
                title={`Восстановить «${entry.name}»?`}
                confirmLabel="Восстановить"
                loading={saving}
                disabled={restoreDisabled}
                onConfirm={(close) =>
                  void act(async () => {
                    await offline.enqueue({
                      type: "services",
                      operation: "restore",
                      entry: { ...entry, isArchived: false },
                      base: entry,
                    });
                    close();
                  })
                }
                trigger={
                  <button
                    type="button"
                    aria-label={`Восстановить ${entry.name}`}
                    data-guide-action="restore"
                    disabled={restoreDisabled}
                  >
                    <Icon name="restore" size={18} />
                  </button>
                }
              />
            ) : (
              <PaperTooltip
                title={
                  entry.archiveBlockedReason ||
                  "Архивирование недоступно до подключения занятий, серий и оплат."
                }
              >
                <span>
                  <button
                    type="button"
                    aria-label={`Архивирование недоступно: ${entry.archiveBlockedReason || "не подключены занятия, серии и оплаты"}`}
                    data-guide-action="archive"
                    disabled
                    aria-disabled="true"
                  >
                    <Icon name="archive" size={18} />
                  </button>
                </span>
              </PaperTooltip>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className={recordStyles.page} data-guide-target="services-page">
      <header className={recordStyles.heading}>
        <h1>Услуги</h1>
        {draft ? (
          <PaperButton disabled={!canMutate || saving} onClick={editor.resume}>
            Продолжить черновик
          </PaperButton>
        ) : (
          <PaperButton
            variant="primary"
            icon={<Icon name="plus" />}
            data-guide-target="services-create"
            disabled={!canMutate || saving}
            onClick={() => editor.begin(null)}
          >
            Добавить услугу
          </PaperButton>
        )}
      </header>
      <div className={styles.collection} data-guide-target="services-table">
        <CatalogueDataView
          ariaLabel="Услуги"
          columns={columns}
          items={filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)}
          rowKey={(entry) => entry.id}
          total={filtered.length}
          page={currentPage}
          pageSize={pageSize}
          onPageChange={(next, size) => {
            setPage(size === pageSize ? next : 1);
            setPageSize(size);
          }}
          search={search}
          searchPlaceholder="Поиск по названию"
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          filters={
            <label className={recordStyles.field} htmlFor={`${formId}-state-filter`}>
              <span>Состояние</span>
              <PaperSelect
                id={`${formId}-state-filter`}
                aria-label="Состояние услуг"
                value={archiveFilter}
                options={[
                  { value: "active", label: "Активные" },
                  { value: "archived", label: "Архив" },
                  { value: "all", label: "Все" },
                ]}
                onValueChange={(value) => {
                  setArchiveFilter(value);
                  setPage(1);
                }}
              />
            </label>
          }
          activeFilterCount={archiveFilter === "active" ? 0 : 1}
          onResetFilters={() => {
            setArchiveFilter("active");
            setPage(1);
          }}
          sort={sort}
          onSortChange={(value) => {
            setSort(value);
            setPage(1);
          }}
          loading={loading}
          error={error}
          emptyDescription={
            search.trim()
              ? "Ничего не найдено"
              : archiveFilter === "archived"
                ? "В архиве пока нет услуг"
                : "Услуг пока нет"
          }
          actions={
            <>
              <PaperTooltip title="Помощь">
                <PaperButton
                  aria-label="Помощь"
                  icon={<Icon name="help" />}
                  data-guide-target="services-help"
                  onClick={() => training.openCatalogueGuide("services")}
                />
              </PaperTooltip>
              <PaperTooltip title="Обновить">
                <PaperButton
                  aria-label="Обновить"
                  icon={<Icon name="refresh" />}
                  data-guide-target="services-refresh"
                  disabled={loading}
                  onClick={() => void load(new AbortController().signal)}
                />
              </PaperTooltip>
            </>
          }
        />
      </div>
      {commands.length ? (
        <section className={styles.queue} aria-label="Очередь изменений">
          <h2>Изменения на устройстве</h2>
          {commands.map((command) => (
            <div key={command.commandId} className={styles.queueItem}>
              <p>
                {command.entry.name} —{" "}
                {command.operation === "create"
                  ? "создание"
                  : command.operation === "price"
                    ? "новая цена"
                    : command.operation === "restore"
                      ? "восстановление"
                      : "изменение"}
                .{" "}
                {command.error ??
                  (command.status === "pending" ? "Ожидает отправки." : "Проверьте изменение.")}
              </p>
              {command.servicePrice ? (
                <p>
                  {money.format(command.servicePrice.amount)} ·{" "}
                  {command.servicePrice.effectiveFrom
                    ? `${dateTime.format(new Date(command.servicePrice.effectiveFrom))} МСК`
                    : "с момента сохранения на сервере"}
                </p>
              ) : null}
              {command.status !== "pending" ? (
                <div className={recordStyles.footer}>
                  {command.status === "rejected" ? (
                    <PaperButton
                      disabled={saving || status !== "authenticated"}
                      onClick={() => void act(() => offline.retry(command.commandId))}
                    >
                      Повторить
                    </PaperButton>
                  ) : null}
                  <PaperConfirm
                    title={`Отказаться от изменения «${command.entry.name}»?`}
                    confirmLabel="Отказаться"
                    loading={saving}
                    trigger={<PaperButton variant="danger">Отказаться</PaperButton>}
                    onConfirm={(close) =>
                      void act(async () => {
                        await offline.discard(command.commandId);
                        close();
                      })
                    }
                  />
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      <PaperDrawer
        title={history ? `Цены · ${history.name}` : "История цен"}
        open={history !== null}
        onClose={() => setHistoryId(null)}
      >
        {history ? <ServicePriceHistory entry={history} now={now} /> : null}
      </PaperDrawer>
      <PaperDrawer
        title={
          isPrice
            ? `Новая цена · ${draft?.name}`
            : draft?.base
              ? `Изменить · ${draft.name}`
              : "Новая услуга"
        }
        open={editor.open && draft !== null}
        onClose={() => {
          if (!saving) void act(editor.close);
        }}
        footer={
          <div className={`${recordStyles.footer} ${styles.editorFooter}`}>
            <PaperButton
              className={styles.deleteDraft}
              variant="danger"
              disabled={saving || !canMutate}
              onClick={() => void act(editor.clear)}
            >
              Удалить черновик
            </PaperButton>
            <PaperButton disabled={saving} onClick={() => void act(editor.close)}>
              Отмена
            </PaperButton>
            <PaperButton
              type="submit"
              form={formId}
              variant="primary"
              loading={saving}
              disabled={!canMutate || saving || !draft?.name.trim() || acceptedDraft}
            >
              Сохранить
            </PaperButton>
          </div>
        }
      >
        {acceptedDraft ? (
          <p role="status">
            Изменение уже добавлено в очередь. Удалите оставшийся черновик, чтобы продолжить.
          </p>
        ) : null}
        <form
          id={formId}
          aria-label={isPrice ? "Новая цена" : "Услуга"}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset
            className={recordStyles.formFields}
            disabled={saving || !canMutate || acceptedDraft}
          >
            {isPrice ? (
              <>
                <label className={recordStyles.field} htmlFor={`${formId}-amount`}>
                  <span>Цена, ₽</span>
                  <PaperNumberInput
                    id={`${formId}-amount`}
                    autoFocus
                    min={0}
                    step={0.01}
                    required
                    value={draft?.price?.amount ?? 0}
                    onValueChange={(value) =>
                      editor.update({
                        price: {
                          amount: value ?? 0,
                          effectiveFrom: draft?.price?.effectiveFrom ?? null,
                        },
                      })
                    }
                  />
                </label>
                <div className={recordStyles.field}>
                  <span>Действует с</span>
                  <DateTimeInput
                    id={`${formId}-effective`}
                    aria-label="Действует с"
                    disabled={saving || !canMutate || acceptedDraft}
                    min={moscowInput(new Date(now).toISOString())}
                    value={moscowInput(draft?.price?.effectiveFrom ?? null) || null}
                    onChange={(value) => {
                      const date = value ? new Date(`${value}:00+03:00`) : null;
                      if (date && !Number.isFinite(date.getTime())) return;
                      editor.update({
                        price: {
                          amount: draft?.price?.amount ?? 0,
                          effectiveFrom: date?.toISOString() ?? null,
                        },
                      });
                    }}
                  />
                  <span className={styles.hint}>
                    Если не указать дату, цена начнёт действовать после сохранения.
                  </span>
                </div>
              </>
            ) : (
              <>
                <label className={recordStyles.field} htmlFor={`${formId}-name`}>
                  <span>
                    Название
                    <span className={recordStyles.required} aria-hidden="true">
                      *
                    </span>
                  </span>
                  <PaperInput
                    id={`${formId}-name`}
                    autoFocus
                    required
                    value={draft?.name ?? ""}
                    onChange={(event) => editor.update({ name: event.currentTarget.value })}
                  />
                </label>
                <label className={recordStyles.field} htmlFor={`${formId}-public`}>
                  <span>Публичное название</span>
                  <PaperInput
                    id={`${formId}-public`}
                    value={draft?.publicName ?? ""}
                    onChange={(event) => editor.update({ publicName: event.currentTarget.value })}
                  />
                </label>
                <label className={recordStyles.field} htmlFor={`${formId}-duration`}>
                  <span>Длительность</span>
                  <PaperSelect
                    id={`${formId}-duration`}
                    value={String(draft?.durationMinutes ?? 60)}
                    options={durationOptions}
                    onValueChange={(value) => {
                      const durationMinutes = serviceDurations.find(
                        (entry) => String(entry) === value,
                      );
                      if (durationMinutes !== undefined) editor.update({ durationMinutes });
                    }}
                  />
                </label>
                <label className={recordStyles.field} htmlFor={`${formId}-consultation`}>
                  <span>Консультация</span>
                  <PaperSelect
                    id={`${formId}-consultation`}
                    value={draft?.isConsultation ? "yes" : "no"}
                    disabled={Boolean(
                      draft?.base &&
                        "prices" in draft.base &&
                        !draft.base.isConsultation &&
                        currentServicePrice(draft.base, now) !== 0,
                    )}
                    options={[
                      { value: "no", label: "Нет" },
                      { value: "yes", label: "Да" },
                    ]}
                    onValueChange={(value) =>
                      editor.update({
                        isConsultation: value === "yes",
                        ...(!draft?.base && value === "yes" ? { initialPrice: 0 } : {}),
                      })
                    }
                  />
                </label>
                {!draft?.base ? (
                  <label className={recordStyles.field} htmlFor={`${formId}-initial`}>
                    <span>Начальная цена, ₽</span>
                    <PaperNumberInput
                      id={`${formId}-initial`}
                      min={0}
                      step={0.01}
                      required
                      disabled={draft?.isConsultation}
                      value={draft?.isConsultation ? 0 : (draft?.initialPrice ?? 0)}
                      onValueChange={(value) => editor.update({ initialPrice: value ?? 0 })}
                    />
                  </label>
                ) : null}
              </>
            )}
          </fieldset>
        </form>
      </PaperDrawer>
    </div>
  );
}
