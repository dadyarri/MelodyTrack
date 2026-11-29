import { useState } from "react";
import { PaperButton, PaperConfirm } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { useErrorNotification } from "./useErrorNotification";

type Props = {
  commandId: string;
  title: string;
  description: string;
  status: "pending" | "conflict" | "rejected";
  hasError: boolean;
  online: boolean;
  canRetry: boolean;
  discardTitle: string;
  retry: (commandId: string) => Promise<void>;
  discard: (commandId: string) => Promise<void>;
};

type ActionProps = Pick<
  Props,
  "commandId" | "online" | "canRetry" | "discardTitle" | "retry" | "discard"
>;

function Actions({ commandId, online, canRetry, discardTitle, retry, discard }: ActionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useErrorNotification(error, { title: "Не удалось обработать изменение" });

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось обработать изменение.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={recordStyles.footer}>
      {canRetry ? (
        <PaperButton disabled={busy || !online} onClick={() => void run(() => retry(commandId))}>
          Повторить
        </PaperButton>
      ) : null}
      <PaperConfirm
        title={discardTitle}
        confirmLabel="Отказаться"
        loading={busy}
        trigger={<PaperButton variant="danger">Отказаться от изменения</PaperButton>}
        onConfirm={(close) =>
          void run(async () => {
            await discard(commandId);
            close();
          })
        }
      />
    </div>
  );
}

/** A durable change shown in the header's synchronization menu. */
export function PendingChangeNotification(props: Props) {
  return (
    <article aria-label={props.title}>
      <strong>{props.title}</strong>
      <p>{props.description}</p>
      {props.status !== "pending" ? <Actions {...props} /> : null}
    </article>
  );
}
