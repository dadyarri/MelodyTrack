import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import {
  type CatalogueEntry,
  type CatalogueType,
  contactKindConversion,
  contactKindIcon,
  projectCatalogueEntries,
} from "@/entities/catalogues/model/catalogueOffline";
import type {
  ContactConversion,
  ContactFormat,
  ContactIcon,
} from "@/entities/catalogues/model/catalogues";
import { useStaffSession } from "@/entities/session";
import { useCatalogueOffline } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { useEmployeeTraining } from "@/features/employee-training";
import { isAbortError, subscribeDataChanges } from "@/shared/api";
import {
  DataView as CollectionDataView,
  type DataViewColumn,
  type DataViewSort,
} from "@/shared/ui/data-view";
import { Icon } from "@/shared/ui/Icon";
import { LoadingState } from "@/shared/ui/loading";
import { useErrorNotification } from "@/shared/ui/notifications";
import {
  PaperButton,
  PaperConfirm,
  PaperDrawer,
  PaperInput,
  PaperSelect,
  PaperTooltip,
} from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { useCatalogueCache } from "../model/useCatalogueCache";
import { useCatalogueDraft } from "../model/useCatalogueDraft";
import styles from "./catalogues.module.css";

const formats: { value: ContactFormat; label: string }[] = [
  { value: "phone", label: "Телефон" },
  { value: "email", label: "Email" },
  { value: "link", label: "Ссылка" },
];
const contactIconOptions: { value: ContactIcon; label: string }[] = [
  { value: "telegram", label: "Telegram" },
  { value: "vk", label: "ВКонтакте" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "instagram", label: "Instagram" },
  { value: "phone", label: "Телефон" },
  { value: "mail", label: "Почта" },
  { value: "viber", label: "Viber" },
  { value: "link", label: "Ссылка" },
];
const contactConversionOptions: Record<
  ContactFormat,
  { value: ContactConversion; label: string }[]
> = {
  phone: [
    { value: "phone", label: "Телефон" },
    { value: "telegram", label: "Telegram" },
    { value: "whatsapp", label: "WhatsApp" },
    { value: "viber", label: "Viber" },
  ],
  email: [{ value: "email", label: "Email" }],
  link: [
    { value: "link", label: "Ссылка" },
    { value: "telegram", label: "Telegram" },
    { value: "vk", label: "ВКонтакте" },
    { value: "whatsapp", label: "WhatsApp" },
    { value: "instagram", label: "Instagram" },
    { value: "viber", label: "Viber" },
  ],
};

export function CataloguesPage() {
  const { pathname } = useLocation();
  const type = pathname.endsWith("contact-kinds")
    ? "contact-kinds"
    : pathname.endsWith("expense-categories")
      ? "expense-categories"
      : "client-sources";
  return <CatalogueWorkspace key={type} type={type} />;
}

function CatalogueWorkspace({ type }: { type: CatalogueType }) {
  const { staff, status } = useStaffSession();
  const training = useEmployeeTraining();
  const offline = useCatalogueOffline();
  const cache = useCatalogueCache(type);
  const editor = useCatalogueDraft(type);
  const formId = useId();
  const [serverEntries, setServerEntries] = useState<CatalogueEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<DataViewSort[]>([{ key: "name", direction: "asc" }]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const version = useRef(0);
  const isContactKinds = type === "contact-kinds";
  const isExpenseCategories = type === "expense-categories";
  const title = isContactKinds
    ? "Виды контактов"
    : isExpenseCategories
      ? "Категории расходов"
      : "Источники клиентов";
  const commands = offline.commands.filter((command) => command.type === type);
  const acceptedDraft =
    editor.draft !== null && offline.acceptedCommandIds.includes(editor.draft.commandId);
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
          setServerEntries(entries);
          setError(null);
        }
      } catch (failure) {
        if (!signal.aborted && current === version.current && !isAbortError(failure))
          setError(failure instanceof Error ? failure.message : "Не удалось загрузить справочник.");
      } finally {
        if (!signal.aborted && current === version.current) setLoading(false);
      }
    },
    [cache.load],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload the persisted snapshot after queue delivery and session transitions.
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const unsubscribe = subscribeDataChanges(() => void load(controller.signal, true));
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [load, offline.revision, status]);

  const entries = useMemo(
    () => projectCatalogueEntries(type, serverEntries, offline.commands),
    [type, serverEntries, offline.commands],
  );
  const filteredEntries = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("ru");
    return entries
      .filter((entry) => entry.name.toLocaleLowerCase("ru").includes(query))
      .sort((a, b) => {
        for (const field of sort) {
          const value = (entry: CatalogueEntry) =>
            field.key === "format"
              ? (formats.find((item) => "format" in entry && item.value === entry.format)?.label ??
                "")
              : field.key === "state"
                ? "isArchived" in entry && entry.isArchived
                  ? "Архив"
                  : "Активен"
                : entry.name;
          const comparison = value(a).localeCompare(value(b), "ru", { numeric: true });
          if (comparison) return field.direction === "asc" ? comparison : -comparison;
        }
        return 0;
      });
  }, [entries, search, sort]);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filteredEntries.length / pageSize)));
  useErrorNotification(error ?? editor.error ?? offline.error, { title: "Ошибка справочника" });

  if (staff?.role !== "superuser") return null;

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
    const draft = editor.draft;
    if (!canMutate || !draft?.name.trim() || acceptedDraft) return;
    await act(async () => {
      await editor.flush();
      const entry: CatalogueEntry = isContactKinds
        ? {
            id: draft.id,
            name: draft.name.trim(),
            format: draft.format ?? "phone",
            conversion: draft.conversion ?? draft.format ?? "phone",
            icon:
              draft.icon ??
              (draft.format === "email" ? "mail" : draft.format === "link" ? "link" : "phone"),
            isArchived: draft.base && "isArchived" in draft.base ? draft.base.isArchived : false,
            hasBeenUsed: draft.base && "hasBeenUsed" in draft.base ? draft.base.hasBeenUsed : false,
          }
        : {
            id: draft.id,
            name: draft.name.trim(),
            isUsed: draft.base && "isUsed" in draft.base ? draft.base.isUsed : false,
          };
      await offline.enqueue(
        {
          type,
          operation: draft.base ? "update" : "create",
          entry,
          base: draft.base,
          commandId: draft.commandId,
        },
        draft,
      );
      await editor.clear();
    });
  }

  const columns: DataViewColumn<CatalogueEntry>[] = [
    {
      key: "name",
      title: "Название",
      sortable: true,
      render: (entry) => {
        const pending = commands.find((command) => command.entry.id === entry.id);
        return (
          <span className={isContactKinds ? styles.contactKindName : undefined}>
            {isContactKinds && "format" in entry ? (
              <Icon name={contactKindIcon(entry)} size={18} />
            ) : null}
            <span>{entry.name}</span>
            {pending ? (
              <span className={styles.pending}>
                {pending.status === "pending"
                  ? "В очереди"
                  : pending.status === "conflict"
                    ? "Конфликт"
                    : "Не отправлено"}
              </span>
            ) : null}
          </span>
        );
      },
    },
    ...(isContactKinds
      ? [
          {
            key: "format",
            title: "Формат",
            sortable: true,
            render: (entry: CatalogueEntry) =>
              "format" in entry ? formats.find((item) => item.value === entry.format)?.label : null,
          },
          {
            key: "state",
            title: "Состояние",
            sortable: true,
            render: (entry: CatalogueEntry) =>
              "isArchived" in entry && entry.isArchived ? (
                <span className={styles.archived}>Архив</span>
              ) : (
                "Активен"
              ),
          },
          {
            key: "conversion",
            title: "Преобразование",
            render: (entry: CatalogueEntry) =>
              "format" in entry
                ? contactConversionOptions[entry.format].find(
                    (option) => option.value === contactKindConversion(entry),
                  )?.label
                : null,
          },
        ]
      : []),
    {
      key: "actions",
      title: "Действия",
      render: (entry) => {
        const kind = "format" in entry ? entry : null;
        const isUsed = kind ? kind.hasBeenUsed : "isUsed" in entry && entry.isUsed;
        const usedReason = kind
          ? "вид контакта уже использовался"
          : isExpenseCategories
            ? "категория уже использовалась"
            : "источник связан с клиентами";
        const blocked = commands.some(
          (command) => command.entry.id === entry.id && command.status !== "pending",
        );
        return (
          <div className={recordStyles.rowActions}>
            <button
              type="button"
              aria-label={`Изменить ${entry.name}`}
              title="Изменить"
              data-guide-action="edit"
              disabled={
                saving ||
                !canMutate ||
                blocked ||
                Boolean(editor.draft && editor.draft.id !== entry.id)
              }
              onClick={() => (editor.draft ? editor.resume() : editor.begin(entry))}
            >
              <Icon name="edit" size={18} />
            </button>
            {kind ? (
              <button
                type="button"
                aria-label={`${kind.isArchived ? "Восстановить" : "Архивировать"} ${kind.name}`}
                title={kind.isArchived ? "Восстановить" : "Архивировать"}
                data-guide-action={kind.isArchived ? "restore" : "archive"}
                disabled={saving || !canMutate || blocked}
                onClick={() =>
                  void act(() =>
                    offline.enqueue({
                      type,
                      operation: kind.isArchived ? "restore" : "archive",
                      base: kind,
                      entry: { ...kind, isArchived: !kind.isArchived },
                    }),
                  )
                }
              >
                <Icon name={kind.isArchived ? "restore" : "archive"} size={18} />
              </button>
            ) : null}
            <PaperConfirm
              title={`Удалить «${entry.name}»?`}
              confirmLabel="Удалить"
              loading={saving}
              disabled={isUsed || !canMutate || blocked}
              onConfirm={(close) =>
                void act(async () => {
                  await offline.enqueue({ type, operation: "delete", entry, base: entry });
                  close();
                })
              }
              trigger={
                <button
                  type="button"
                  aria-label={
                    isUsed ? `Удаление недоступно: ${usedReason}` : `Удалить ${entry.name}`
                  }
                  title={
                    isUsed
                      ? kind
                        ? "Вид контакта уже использовался"
                        : isExpenseCategories
                          ? "Категория уже использовалась"
                          : "Источник связан с клиентами"
                      : "Удалить"
                  }
                  data-guide-action="delete"
                  className={recordStyles.danger}
                >
                  <Icon name="trash" size={18} />
                </button>
              }
            />
          </div>
        );
      },
    },
  ];

  return (
    <div className={recordStyles.page} data-guide-target="catalogue-page">
      <header className={recordStyles.heading}>
        <h1>{title}</h1>
        {editor.draft ? (
          <PaperButton disabled={!canMutate || saving} onClick={editor.resume}>
            Продолжить черновик
          </PaperButton>
        ) : (
          <PaperButton
            variant="primary"
            icon={<Icon name="plus" />}
            data-guide-target="catalogue-create"
            disabled={!canMutate || saving}
            onClick={() => editor.begin(null)}
          >
            {isContactKinds
              ? "Добавить вид контакта"
              : isExpenseCategories
                ? "Добавить категорию"
                : "Добавить источник"}
          </PaperButton>
        )}
      </header>
      {status === "offline" || cache.state?.source === "cache" ? (
        <p className={styles.offline} role="status">
          Нет связи. Показаны сохранённые данные
          {cache.state ? ` от ${new Date(cache.state.receivedAt).toLocaleString("ru")}` : ""}.
          Изменения сохраняются в очередь и отправятся после подключения.
        </p>
      ) : null}
      {cache.state?.cacheError ? (
        <p role="alert">Список загружен с сервера, но не сохранён для работы без сети.</p>
      ) : null}
      {!offline.ready ? (
        <p>
          {offline.error ? (
            <span role="status">{offline.error}</span>
          ) : (
            <LoadingState
              label="Подготавливаем локальные данные. Изменения пока недоступны."
              inline
            />
          )}
        </p>
      ) : null}
      <div className={styles.collection} data-guide-target="catalogue-table">
        <CollectionDataView
          ariaLabel={title}
          columns={columns}
          items={filteredEntries.slice((currentPage - 1) * pageSize, currentPage * pageSize)}
          rowKey={(entry) => entry.id}
          total={filteredEntries.length}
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
          sort={sort}
          onSortChange={(value) => {
            setSort(value);
            setPage(1);
          }}
          loading={loading}
          error={error}
          emptyDescription={search.trim() ? "Ничего не найдено" : "Записей пока нет"}
          actions={
            <>
              <PaperTooltip title="Помощь">
                <PaperButton
                  aria-label="Помощь"
                  icon={<Icon name="help" />}
                  data-guide-target="catalogue-help"
                  onClick={() => training.openCatalogueGuide(type)}
                />
              </PaperTooltip>
              <PaperTooltip title="Обновить">
                <PaperButton
                  aria-label="Обновить"
                  icon={<Icon name="refresh" />}
                  data-guide-target="catalogue-refresh"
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
            <div className={styles.queueItem} key={command.commandId}>
              <p>
                {command.entry.name} —{" "}
                {command.operation === "create"
                  ? "создание"
                  : command.operation === "update"
                    ? "изменение"
                    : command.operation === "delete"
                      ? "удаление"
                      : command.operation === "archive"
                        ? "архивирование"
                        : "восстановление"}
                .
                {command.error
                  ? ` ${command.error}`
                  : command.status === "pending"
                    ? " Ожидает отправки."
                    : " Проверьте изменение."}
              </p>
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
                    onConfirm={(close) =>
                      void act(async () => {
                        await offline.discard(command.commandId);
                        close();
                      })
                    }
                    trigger={<PaperButton variant="danger">Отказаться от изменения</PaperButton>}
                  />
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}

      <PaperDrawer
        title={
          editor.draft?.base
            ? isContactKinds
              ? "Изменить вид контакта"
              : isExpenseCategories
                ? "Изменить категорию расхода"
                : "Изменить источник"
            : isContactKinds
              ? "Новый вид контакта"
              : isExpenseCategories
                ? "Новая категория расхода"
                : "Новый источник"
        }
        open={editor.open && editor.draft !== null}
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
              disabled={!canMutate || saving || !editor.draft?.name.trim() || acceptedDraft}
            >
              Сохранить
            </PaperButton>
          </div>
        }
      >
        {editor.error ? <p role="alert">{editor.error}</p> : null}
        {acceptedDraft ? (
          <p role="status">
            Изменение уже добавлено в очередь. Удалите оставшийся черновик, чтобы продолжить.
          </p>
        ) : null}
        <form
          id={formId}
          aria-label={editor.draft?.base ? "Изменить запись" : "Новая запись"}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset
            className={recordStyles.formFields}
            disabled={saving || !canMutate || acceptedDraft}
          >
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
                aria-label="Название"
                aria-required="true"
                value={editor.draft?.name ?? ""}
                data-guide-target="catalogue-name"
                onChange={(event) => editor.update({ name: event.currentTarget.value })}
              />
            </label>
            {isContactKinds ? (
              <>
                <label className={recordStyles.field} htmlFor={`${formId}-format`}>
                  <span>
                    Формат контакта
                    <span className={recordStyles.required} aria-hidden="true">
                      *
                    </span>
                  </span>
                  <PaperSelect
                    id={`${formId}-format`}
                    aria-label="Формат контакта"
                    aria-required="true"
                    value={editor.draft?.format ?? "phone"}
                    options={formats}
                    disabled={
                      saving ||
                      !canMutate ||
                      acceptedDraft ||
                      Boolean(
                        editor.draft?.base &&
                          "hasBeenUsed" in editor.draft.base &&
                          editor.draft.base.hasBeenUsed,
                      )
                    }
                    onValueChange={(value) => editor.update({ format: value as ContactFormat })}
                  />
                  {editor.draft?.base &&
                  "hasBeenUsed" in editor.draft.base &&
                  editor.draft.base.hasBeenUsed ? (
                    <span className={styles.hint}>
                      Формат нельзя менять после первого использования.
                    </span>
                  ) : null}
                </label>
                <label className={recordStyles.field} htmlFor={`${formId}-conversion`}>
                  <span>Преобразование</span>
                  <PaperSelect
                    id={`${formId}-conversion`}
                    aria-label="Преобразование контакта"
                    value={editor.draft?.conversion ?? editor.draft?.format ?? "phone"}
                    options={contactConversionOptions[editor.draft?.format ?? "phone"]}
                    disabled={saving || !canMutate || acceptedDraft}
                    onValueChange={(value) =>
                      editor.update({ conversion: value as ContactConversion })
                    }
                  />
                </label>
                <label className={recordStyles.field} htmlFor={`${formId}-icon`}>
                  <span>Иконка</span>
                  <span className={styles.iconPreview}>
                    <Icon name={editor.draft?.icon ?? "phone"} size={22} />
                    <PaperSelect
                      id={`${formId}-icon`}
                      aria-label="Иконка типа контакта"
                      value={editor.draft?.icon ?? "phone"}
                      options={contactIconOptions}
                      disabled={saving || !canMutate || acceptedDraft}
                      onValueChange={(value) => editor.update({ icon: value as ContactIcon })}
                    />
                  </span>
                </label>
              </>
            ) : null}
          </fieldset>
        </form>
      </PaperDrawer>
    </div>
  );
}
