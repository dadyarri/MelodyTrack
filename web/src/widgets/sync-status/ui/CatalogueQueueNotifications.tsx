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
  sendingCommandId,
  retry,
  discard,
}: {
  commands: readonly CatalogueCommand[];
  online: boolean;
  sendingCommandId?: string | null | undefined;
  retry: (commandId: string) => Promise<void>;
  discard: (commandId: string) => Promise<void>;
}) {
  return commands.map((command) => {
    const price = command.servicePrice;
    const priceDescription = price
      ? `${money.format(price.amount)} · ${
          price.effectiveFrom
            ? `${dateTime.format(new Date(price.effectiveFrom))} МСК`
            : "с момента сохранения на сервере"
        }.`
      : undefined;
    const roomConflict =
      command.type === "rooms" && command.operation === "restore" && command.status === "conflict";
    return (
      <PendingChangeNotification
        key={`${command.ownerStaffId}:${command.commandId}`}
        commandId={command.commandId}
        title={`${command.entry.name} — ${operations[command.operation]}`}
        description={
          roomConflict
            ? "Проверьте название помещения и обновите справочник перед повторным восстановлением."
            : priceDescription
        }
        error={command.error}
        status={sendingCommandId === command.commandId ? "sending" : command.status}
        online={online}
        discardTitle={`Отказаться от изменения «${command.entry.name}»?`}
        retry={command.status === "rejected" ? retry : undefined}
        discard={command.status !== "pending" ? discard : undefined}
      />
    );
  });
}
