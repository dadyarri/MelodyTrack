import { Popover } from "@base-ui/react/popover";
import { useStaffSession } from "@/entities/session";
import { useCatalogueOffline } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { usePaymentOffline } from "@/features/payment-offline/model/PaymentOfflineProvider";
import { Icon } from "@/shared/ui/Icon";
import { PendingChangeNotification } from "@/shared/ui/notifications";
import { PaperTooltip } from "@/shared/ui/paper";
import { CatalogueQueueNotifications } from "./CatalogueQueueNotifications";
import styles from "./sync-status.module.css";

export function SyncStatusMenu() {
  const { status } = useStaffSession();
  const catalogues = useCatalogueOffline();
  const payments = usePaymentOffline();
  const online = status === "authenticated";
  const count = catalogues.commands.length + payments.commands.length;
  const syncing = catalogues.syncing || payments.syncing;
  const ready = catalogues.ready && payments.ready;
  const error = catalogues.error || payments.error;
  const attention =
    Boolean(error) ||
    [...catalogues.commands, ...payments.commands].some(
      (command) => command.status !== "pending" || command.error,
    );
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
    <Popover.Root>
      <PaperTooltip title={label}>
        <Popover.Trigger className={styles.trigger} aria-label={`Синхронизация: ${label}`}>
          <span className={styles.icons} aria-hidden="true">
            <span className={styles.layer} data-visible={state === "synced"}>
              <Icon name="cloudCheck" size={24} />
            </span>
            <span className={styles.layer} data-visible={state === "offline"}>
              <Icon name="cloudOff" size={24} />
            </span>
            <span
              className={styles.layer}
              data-visible={state === "syncing" || state === "waiting"}
            >
              <Icon name="cloudUpload" size={24} />
              {state === "syncing" ? <span className={styles.spinner} /> : null}
            </span>
            <span className={styles.layer} data-visible={state === "attention"}>
              <Icon name="cloudWarning" size={24} />
            </span>
          </span>
          {count ? <span className={styles.count}>{count}</span> : null}
        </Popover.Trigger>
      </PaperTooltip>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className={styles.positioner}
        >
          <Popover.Popup className={styles.popup} data-popup-scroll-boundary>
            <Popover.Title className={styles.title}>Синхронизация</Popover.Title>
            <p className={styles.status} role="status">
              {label}
            </p>
            {error ? <p role="alert">{error}</p> : null}
            {!count && !error ? (
              <p>
                {ready ? "Нет изменений, ожидающих отправки." : "Читаем сохранённые изменения…"}
              </p>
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
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
