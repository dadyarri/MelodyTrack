import { type ReactNode, useEffect, useRef } from "react";
import { Icon } from "@/shared/ui/Icon";
import { LoadingIndicator } from "@/shared/ui/loading";
import { SnapshotLabel } from "@/shared/ui/notifications";
import { PaperButton, PaperPagination, PaperTooltip } from "@/shared/ui/paper";
import inputStyles from "@/shared/ui/paper/PaperInput.module.css";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import styles from "./data-view.module.css";

export type DataViewSort = { key: string; direction: "asc" | "desc" };
export type DataViewColumn<T> = {
  key: string;
  title: string;
  render: (item: T) => ReactNode;
  sortable?: boolean;
  sortDisabledReason?: string;
};
export type DataViewProps<T> = {
  ariaLabel: string;
  columns: readonly DataViewColumn<T>[];
  items: readonly T[];
  rowKey: (item: T) => string;
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number, pageSize: number) => void;
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  sort?: readonly DataViewSort[];
  onSortChange?: (sort: DataViewSort[]) => void;
  filters?: ReactNode;
  actions?: ReactNode;
  activeFilterCount?: number;
  onResetFilters?: () => void;
  loading?: boolean;
  /** Describes an empty failed read. */
  error?: ReactNode;
  onRetry?: (() => void) | undefined;
  snapshotAt?: number | null;
  snapshotHint?: string;
  emptyDescription?: ReactNode;
  /** Keeps controls visible while the table scrolls within the available height. */
  fitHeight?: boolean;
  /** Pointer convenience; provide a normal button/link in a cell for keyboard activation. */
  onRowClick?: (item: T) => void;
};

/** A controlled, compact server table. Rows are never sorted or filtered locally. */
export function CollectionDataView<T>({
  ariaLabel,
  columns,
  items,
  rowKey,
  total,
  page,
  pageSize,
  onPageChange,
  search,
  onSearchChange,
  searchPlaceholder = "Поиск",
  sort = [],
  onSortChange,
  filters,
  actions,
  activeFilterCount = 0,
  onResetFilters,
  loading = false,
  error,
  onRetry,
  snapshotAt,
  snapshotHint,
  emptyDescription = "Ничего не найдено",
  fitHeight = false,
  onRowClick,
}: DataViewProps<T>) {
  const table = useRef<HTMLTableElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const element = table.current;
    if (!element || !onRowClick) return;
    // Native delegation preserves table semantics. The visible name button supplies keyboard access.
    function activate(event: MouseEvent) {
      if (event.button !== 0 || event.defaultPrevented || window.getSelection()?.toString().trim())
        return;
      const target = event.target;
      if (
        !(target instanceof Element) ||
        target.closest(
          "a,button,input,select,textarea,summary,[role='button'],[role='menuitem'],[contenteditable='true']",
        )
      )
        return;
      const row = target.closest<HTMLTableRowElement>("tr[data-row-id]");
      if (!row || !element?.contains(row)) return;
      const item = items.find((entry) => rowKey(entry) === row.dataset.rowId);
      if (item !== undefined) onRowClick?.(item);
    }
    element.addEventListener("click", activate);
    return () => element.removeEventListener("click", activate);
  }, [items, rowKey, onRowClick]);

  function toggleSort(key: string) {
    const selected = sort.find((entry) => entry.key === key);
    onSortChange?.(
      !selected
        ? [...sort, { key, direction: "asc" }]
        : selected.direction === "asc"
          ? sort.map((entry) => (entry.key === key ? { ...entry, direction: "desc" } : entry))
          : sort.filter((entry) => entry.key !== key),
    );
  }

  return (
    <section
      className={styles.dataView}
      data-fit-height={fitHeight || undefined}
      aria-label={ariaLabel}
    >
      {(onSearchChange || actions) && (
        <div className={styles.toolbar}>
          {onSearchChange && (
            <div className={styles.searchField}>
              <input
                ref={searchInput}
                type="search"
                className={`${inputStyles.input} ${styles.search}`}
                value={search ?? ""}
                onChange={(event) => onSearchChange(event.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
              />
              {search && (
                <PaperTooltip title="Очистить поиск">
                  <PaperButton
                    iconOnly
                    className={styles.clearSearch}
                    aria-label="Очистить поиск"
                    icon={<Icon name="close" />}
                    onClick={() => {
                      onSearchChange("");
                      searchInput.current?.focus();
                    }}
                  />
                </PaperTooltip>
              )}
            </div>
          )}
          {actions && <div className={styles.toolbarActions}>{actions}</div>}
        </div>
      )}
      {(filters || activeFilterCount > 0) && (
        <div className={styles.filterbar}>
          {filters}
          {activeFilterCount > 0 && onResetFilters && (
            <PaperButton
              onClick={onResetFilters}
              aria-label={`Сбросить фильтры: ${activeFilterCount}`}
            >
              Сбросить
              <span className={styles.filterCount} aria-hidden="true">
                {activeFilterCount}
              </span>
            </PaperButton>
          )}
        </div>
      )}
      {snapshotAt !== undefined ? (
        <SnapshotLabel receivedAt={snapshotAt} hint={snapshotHint} />
      ) : null}
      <div className={styles.results} aria-busy={loading}>
        {loading && items.length > 0 && (
          <div className={styles.updating} role="status">
            <LoadingIndicator size="small" />
            <span className={styles.srOnly}>Обновление…</span>
          </div>
        )}
        <section
          className={styles.tableScroll}
          aria-label={`${ariaLabel}: таблица`}
          tabIndex={fitHeight ? 0 : undefined}
        >
          <table
            ref={table}
            className={`${styles.table}${onRowClick ? ` ${styles.tableInteractive}` : ""}`}
          >
            <caption className={styles.srOnly}>{ariaLabel}</caption>
            <thead>
              <tr>
                {columns.map((column) => {
                  const priority = sort.findIndex((entry) => entry.key === column.key);
                  const selected = sort[priority];
                  const sortable = Boolean(column.sortable && onSortChange);
                  return (
                    <th
                      key={column.key}
                      data-column={column.key}
                      scope="col"
                      aria-sort={
                        sortable
                          ? selected
                            ? priority === 0
                              ? selected.direction === "asc"
                                ? "ascending"
                                : "descending"
                              : "other"
                            : "none"
                          : undefined
                      }
                    >
                      <div className={styles.heading}>
                        <span>{column.title}</span>
                        {sortable && (
                          <PaperTooltip
                            disabled={Boolean(column.sortDisabledReason)}
                            title={
                              column.sortDisabledReason ??
                              (selected
                                ? `${selected.direction === "asc" ? "По возрастанию" : "По убыванию"}, приоритет ${priority + 1}`
                                : "Сортировать по возрастанию")
                            }
                          >
                            <button
                              type="button"
                              className={`${styles.sort}${selected ? ` ${styles.sortActive}` : ""}`}
                              aria-label={`Сортировка: ${column.title}`}
                              aria-pressed={Boolean(selected)}
                              disabled={Boolean(column.sortDisabledReason)}
                              onClick={() => toggleSort(column.key)}
                            >
                              <Icon
                                name={
                                  selected
                                    ? selected.direction === "asc"
                                      ? "sortAscending"
                                      : "sortDescending"
                                    : "sort"
                                }
                                size={18}
                              />
                              {selected && <sup aria-hidden="true">{priority + 1}</sup>}
                            </button>
                          </PaperTooltip>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={columns.length}>
                    <div className={styles.state} role={loading || !error ? "status" : undefined}>
                      {loading ? (
                        <>
                          <LoadingIndicator />
                          <span>Загрузка…</span>
                        </>
                      ) : error ? (
                        <>
                          <div className={recordStyles.inlineError} role="alert">
                            {error}
                          </div>
                          {onRetry ? <PaperButton onClick={onRetry}>Повторить</PaperButton> : null}
                        </>
                      ) : (
                        emptyDescription
                      )}
                    </div>
                  </td>
                </tr>
              )}
              {items.map((item) => (
                <tr key={rowKey(item)} data-row-id={rowKey(item)}>
                  {columns.map((column) => (
                    <td key={column.key}>{column.render(item)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
      <div className={styles.pagination}>
        <PaperPagination
          page={page}
          pageSize={pageSize}
          total={total}
          disabled={loading}
          onChange={onPageChange}
          itemRange={
            loading && items.length === 0
              ? ""
              : items.length === 0
                ? `Всего: ${total}`
                : `${(page - 1) * pageSize + 1}–${Math.min((page - 1) * pageSize + items.length, total)} из ${total}`
          }
        />
      </div>
    </section>
  );
}
