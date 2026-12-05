import { useState } from "react";
import { useStaffSession } from "@/entities/session";
import { useCatalogueOffline } from "@/features/catalogue-offline/model/CatalogueOfflineProvider";
import { usePaymentOffline } from "@/features/payment-offline/model/PaymentOfflineProvider";
import { Icon } from "@/shared/ui/Icon";
import { PendingChangeNotification } from "@/shared/ui/notifications";
import { PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import { CatalogueQueueNotifications } from "./CatalogueQueueNotifications";
import styles from "./sync-status.module.css";

export function SyncStatusMenu() {
  const [open, setOpen] = useState(false);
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
    <>
      <PaperTooltip title={label}>
        <button
          type="button"
          className={styles.trigger}
          aria-label={`Синхронизация: ${label}`}
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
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
