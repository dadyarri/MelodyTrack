import { useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router";
import { useStaffSession } from "@/entities/session";
import { useCalendarOffline } from "@/features/calendar-offline";
import { useCatalogueOffline } from "@/features/catalogue-offline/model/catalogueOfflineContext";
import { usePaymentOffline } from "@/features/payment-offline";
import { Icon } from "@/shared/ui/Icon";
import { PendingChangeNotification } from "@/shared/ui/notifications";
import { PaperButton, PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { CatalogueQueueNotifications } from "./CatalogueQueueNotifications";
import styles from "./sync-status.module.css";

const appointmentDate = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "short",
  timeStyle: "short",
});

function subscribeConnection(update: () => void) {
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
}

export function SyncStatusMenu() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const { status, staff } = useStaffSession();
  const catalogues = useCatalogueOffline();
  const calendar = useCalendarOffline();
  const payments = usePaymentOffline();
  const connected = useSyncExternalStore(subscribeConnection, () => navigator.onLine);
  const online = status === "authenticated" && connected;
  const canReadCalendar =
    staff?.permissions.some(
      (permission) => permission.permission === "scheduleRead" && permission.allowed,
    ) === true;
  const calendarCommands = canReadCalendar ? calendar.pending : [];
  const calendarUnknown = canReadCalendar ? calendar.unknownCommand : null;
  const retrySearch = new URLSearchParams(location.pathname === "/calendar" ? location.search : "");
  retrySearch.set("retryCreation", "1");
  const calendarCount = calendarCommands.length + Number(Boolean(calendarUnknown));
  const count = catalogues.commands.length + payments.commands.length + calendarCount;
  const syncing = catalogues.syncing || payments.syncing || (canReadCalendar && calendar.saving);
  const calendarReady = !canReadCalendar || calendar.ready || Boolean(calendar.cacheWarning);
  const ready = catalogues.ready && payments.ready && calendarReady;
  const errors = new Set(
    [
      catalogues.error,
      payments.error,
      canReadCalendar ? calendar.queueError : null,
      canReadCalendar && !calendar.ready ? calendar.cacheWarning : null,
    ].filter((error): error is string => Boolean(error)),
  );
  const attention =
    errors.size > 0 ||
    [...catalogues.commands, ...payments.commands].some(
      (command) => command.status !== "pending" || command.error,
    ) ||
    Boolean(calendarUnknown) ||
    calendarCommands.some((command) => command.state !== "pending" || command.error);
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

  function describeAppointment(command: NonNullable<typeof calendarUnknown>) {
    const options = calendar.options;
    const date = `${appointmentDate.format(new Date(command.startsAt))} МСК`;
    const clients = command.clientIds.map(
      (id) => options?.clients.find((item) => item.id === id)?.name ?? "Клиент недоступен",
    );
    const service = options?.services.find((item) => item.id === command.serviceId)?.name;
    const staff = options?.staff.find((item) => item.id === command.staffId)?.name;
    const room = options?.rooms.find((item) => item.id === command.roomId)?.name;
    return [date, clients.join(" + "), service, staff, room].filter(Boolean).join(" · ");
  }

  return (
    <>
      <PaperTooltip title={label}>
        <PaperButton
          iconOnly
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
        </PaperButton>
      </PaperTooltip>
      <PaperDrawer title="Синхронизация" open={open} onClose={() => setOpen(false)}>
        {[...errors].map((error) => (
          <p key={error} role="alert" className={recordStyles.inlineError}>
            {error}
          </p>
        ))}
        {!count && !errors.size ? (
          <p className={styles.state} role="status">
            {ready ? "Нет ожидающих изменений" : "Загрузка очереди…"}
          </p>
        ) : null}
        {count > 0 ? (
          <p className={styles.summary} role="status">
            {label} · {count}
          </p>
        ) : null}
        <div className={styles.changes}>
          <CatalogueQueueNotifications
            commands={catalogues.commands}
            online={online}
            sendingCommandId={catalogues.sendingCommandId}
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
              error={command.error}
              status={payments.sendingCommandId === command.commandId ? "sending" : command.status}
              online={online}
              discardTitle="Отказаться от изменения платежа?"
              retry={command.status !== "pending" ? payments.retry : undefined}
              discard={command.status !== "pending" ? payments.discard : undefined}
            />
          ))}
          {calendarCommands.map(({ command, state, attempted, error }) => (
            <PendingChangeNotification
              key={command.commandId}
              commandId={command.commandId}
              title="Создание занятия"
              description={describeAppointment(command)}
              error={error}
              status={
                calendar.sendingCommandId === command.commandId
                  ? "sending"
                  : attempted
                    ? "unknown"
                    : state
              }
              online={online}
              disabled={calendar.saving}
              retry={state !== "pending" ? calendar.retry : undefined}
              discard={attempted ? undefined : calendar.discard}
              discardTitle="Отказаться от создания занятия?"
            />
          ))}
          {calendarUnknown ? (
            <PendingChangeNotification
              commandId={calendarUnknown.commandId}
              title="Создание занятия"
              description={describeAppointment(calendarUnknown)}
              status={
                calendar.sendingCommandId === calendarUnknown.commandId ? "sending" : "unknown"
              }
              online={online}
              action={
                calendar.saving ? null : (
                  <Link
                    to={{ pathname: "/calendar", search: `?${retrySearch}` }}
                    onClick={() => setOpen(false)}
                  >
                    Проверить исходную команду
                  </Link>
                )
              }
            />
          ) : null}
        </div>
      </PaperDrawer>
    </>
  );
}
