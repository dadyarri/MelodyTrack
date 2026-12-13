import { useState } from "react";
import { Link } from "react-router";
import { useStaffSession } from "@/entities/session";
import { useCalendarOffline } from "@/features/calendar-offline";
import { useCatalogueOffline } from "@/features/catalogue-offline/model/catalogueOfflineContext";
import { usePaymentOffline } from "@/features/payment-offline";
import { Icon } from "@/shared/ui/Icon";
import { PendingChangeNotification } from "@/shared/ui/notifications";
import { PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import { CatalogueQueueNotifications } from "./CatalogueQueueNotifications";
import styles from "./sync-status.module.css";

export function SyncStatusMenu() {
  const [open, setOpen] = useState(false);
  const { status, staff } = useStaffSession();
  const catalogues = useCatalogueOffline();
  const calendar = useCalendarOffline();
  const payments = usePaymentOffline();
  const online = status === "authenticated";
  const canReadCalendar =
    staff?.permissions.some(
      (permission) => permission.permission === "scheduleRead" && permission.allowed,
    ) === true;
  const calendarCommands = canReadCalendar ? calendar.pending : [];
  const calendarUnknown = canReadCalendar ? calendar.unknownCommand : null;
  const calendarConflict = calendarCommands.some((command) => command.state === "conflict");
  const calendarCount = calendarCommands.length + Number(Boolean(calendarUnknown));
  const count = catalogues.commands.length + payments.commands.length + calendarCount;
  const syncing = catalogues.syncing || payments.syncing || (canReadCalendar && calendar.saving);
  const calendarReady = !canReadCalendar || calendar.ready || Boolean(calendar.cacheWarning);
  const ready = catalogues.ready && payments.ready && calendarReady;
  const calendarError = canReadCalendar
    ? calendar.error ||
      calendar.cacheWarning ||
      calendarCommands.find((command) => command.error)?.error ||
      null
    : null;
  const error = catalogues.error || payments.error || calendarError;
  const attention =
    Boolean(error) ||
    [...catalogues.commands, ...payments.commands].some(
      (command) => command.status !== "pending" || command.error,
    ) ||
    Boolean(calendarUnknown) ||
    calendarCommands.some((command) => command.state === "conflict" || command.error);
  const state = !online
    ? "offline"
    : syncing
      ? "syncing"
      : attention
        ? "attention"
        : count || !ready
          ? "waiting"
          : "synced";
  const label = {
    offline: "Нет подключения",
    syncing: "Синхронизация",
    attention: "Синхронизация требует внимания",
    waiting: ready ? "Ожидает синхронизации" : "Загрузка очереди",
    synced: "Синхронизировано",
  }[state];

  return (
    <>
      <PaperTooltip title={label}>
        <button
          data-paper-icon-button=""
          type="button"
          className={styles.trigger}
          aria-label={`Синхронизация: ${label}`}
          aria-expanded={open}
          data-icon-button-open={open || undefined}
          onClick={() => setOpen(true)}
        >
          <span className={styles.icons} aria-hidden="true">
            <span className={styles.layer} data-visible={state === "synced"}>
              <Icon name="cloudCheck" />
            </span>
            <span className={styles.layer} data-visible={state === "offline"}>
              <Icon name="cloudOff" />
            </span>
            <span
              className={styles.layer}
              data-visible={state === "syncing" || state === "waiting"}
            >
              <Icon name="cloudUpload" />
              {state === "syncing" ? <span className={styles.spinner} /> : null}
            </span>
            <span className={styles.layer} data-visible={state === "attention"}>
              <Icon name="cloudWarning" />
            </span>
          </span>
          {count ? <span className={styles.count}>{count}</span> : null}
        </button>
      </PaperTooltip>
      <PaperDrawer title="Синхронизация" open={open} onClose={() => setOpen(false)}>
        {error ? <p role="alert">{error}</p> : null}
        {!count && !error ? (
          <p className={styles.state} role="status">
            {ready ? "Нет ожидающих изменений" : "Загрузка очереди…"}
          </p>
        ) : null}
        {count > 0 ? (
          <p className={styles.summary} role="status">
            {label} · {count}
          </p>
        ) : null}
        {canReadCalendar && (calendarCount > 0 || calendarError) ? (
          <section className={styles.changes} aria-label="Синхронизация календаря">
            <p role={calendarError || calendarUnknown || calendarConflict ? "alert" : "status"}>
              {calendarUnknown
                ? "Ответ сервера о создании занятия неизвестен. Повторите исходную команду в календаре."
                : calendarConflict
                  ? "Есть конфликт записи календаря. Откройте календарь и проверьте занятие."
                  : calendarError
                    ? "Не удалось синхронизировать календарь."
                    : `Ожидает синхронизации: ${calendarCount}.`}
            </p>
            <Link to="/calendar" onClick={() => setOpen(false)}>
              Открыть календарь
            </Link>
          </section>
        ) : null}
        <div className={styles.changes}>
          <CatalogueQueueNotifications
            commands={catalogues.commands}
            online={online}
            retry={catalogues.retry}
            discard={catalogues.discard}
          />
          {payments.commands.map((command) => (
            <PendingChangeNotification
              key={command.commandId}
              commandId={command.commandId}
              title={
                command.operation === "create"
                  ? "Создание платежа"
                  : command.operation === "update"
                    ? "Изменение платежа"
                    : "Удаление платежа"
              }
              description={
                command.error ??
                (command.status === "pending" ? "Ожидает отправки." : "Проверьте изменение.")
              }
              status={command.status}
              hasError={Boolean(command.error)}
              online={online}
              canRetry={command.status !== "pending"}
              discardTitle="Отказаться от изменения платежа?"
              retry={payments.retry}
              discard={payments.discard}
            />
          ))}
        </div>
      </PaperDrawer>
    </>
  );
}
