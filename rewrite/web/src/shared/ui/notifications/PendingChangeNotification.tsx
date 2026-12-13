import { type ReactNode, useState } from "react";
import { PaperButton, PaperConfirm } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";

const statusLabel = {
  pending: "Ожидает отправки.",
  sending: "Отправляется.",
  conflict: "Конфликт изменений.",
  rejected: "Изменение отклонено.",
  unknown: "Ответ сервера неизвестен.",
};

type Props = {
  commandId: string;
  title: string;
  description?: string | undefined;
  error?: string | null | undefined;
  status: keyof typeof statusLabel;
  online: boolean;
  disabled?: boolean | undefined;
  discardTitle?: string;
  retry?: ((commandId: string) => Promise<void>) | undefined;
  discard?: ((commandId: string) => Promise<void>) | undefined;
  action?: ReactNode;
};

export function PendingChangeNotification({
  commandId,
  title,
  description,
  error,
  status,
  online,
  disabled,
  discardTitle,
  retry,
  discard,
  action,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const blocked = busy || disabled || status === "sending";

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (failure) {
      setActionError(
        failure instanceof Error ? failure.message : "Не удалось обработать изменение.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <article aria-label={title}>
      <strong>{title}</strong>
      <p>{statusLabel[status]}</p>
      {description ? <p>{description}</p> : null}
      {error || actionError ? (
        <p className={recordStyles.inlineError} role="alert">
          {actionError ?? error}
        </p>
      ) : null}
      {retry || discard || action ? (
        <div className={recordStyles.footer}>
          {retry ? (
            <PaperButton
              disabled={blocked || !online}
              onClick={() => void run(() => retry(commandId))}
            >
              {status === "unknown" ? "Повторить исходную команду" : "Повторить"}
            </PaperButton>
          ) : null}
          {discard && discardTitle ? (
            <PaperConfirm
              title={discardTitle}
              confirmLabel="Отказаться"
              loading={busy}
              trigger={
                <PaperButton disabled={blocked} variant="danger">
                  Отказаться от изменения
                </PaperButton>
              }
              onConfirm={(close) =>
                void run(async () => {
                  if (blocked) return;
                  await discard(commandId);
                  close();
                })
              }
            />
          ) : null}
          {action}
        </div>
      ) : null}
    </article>
  );
}
