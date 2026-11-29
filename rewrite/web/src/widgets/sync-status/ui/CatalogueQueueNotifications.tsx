import type { CatalogueCommand } from "@/entities/catalogues/model/catalogueOffline";
import { PendingChangeNotification } from "@/shared/ui/notifications";

const operations = {
  create: "создание",
  update: "изменение",
  delete: "удаление",
  archive: "архивирование",
  restore: "восстановление",
  price: "новая цена",
};
const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const dateTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  dateStyle: "short",
  timeStyle: "short",
});

export function CatalogueQueueNotifications({
  commands,
  online,
  retry,
  discard,
}: {
  commands: readonly CatalogueCommand[];
  online: boolean;
  retry: (commandId: string) => Promise<void>;
  discard: (commandId: string) => Promise<void>;
}) {
  return commands.map((command) => {
    const price = command.servicePrice;
    const priceDescription = price
      ? ` ${money.format(price.amount)} · ${
          price.effectiveFrom
            ? `${dateTime.format(new Date(price.effectiveFrom))} МСК`
            : "с момента сохранения на сервере"
        }.`
      : "";
    const description =
      command.error ??
      (command.status === "pending"
        ? "Ожидает отправки."
        : command.status === "conflict"
          ? "Конфликт изменений."
          : "Изменение отклонено.");
    return (
      <PendingChangeNotification
        key={`${command.ownerStaffId}:${command.commandId}`}
        commandId={command.commandId}
        title={`${command.entry.name} — ${operations[command.operation]}`}
        description={description + priceDescription}
        status={command.status}
        hasError={Boolean(command.error)}
        online={online}
        canRetry={command.status === "rejected"}
        discardTitle={`Отказаться от изменения «${command.entry.name}»?`}
        retry={retry}
        discard={discard}
      />
    );
  });
}
