import { useEffect, useId } from "react";
import { toast } from "sonner";
import type { CacheRead } from "@/shared/offline/serverCache";

type Snapshot = {
  label: string;
  state: Omit<CacheRead<unknown>, "value"> | null | undefined;
  hint?: string;
  shownInline?: boolean;
};

function useStatusNotification(
  title: string | null,
  description: string | undefined,
  warning = false,
) {
  const id = useId();
  useEffect(() => {
    if (!title) return;
    const notify = warning ? toast.warning : toast.info;
    notify(title, { id, description, duration: Number.POSITIVE_INFINITY });
    return () => {
      toast.dismiss(id);
    };
  }, [id, title, description, warning]);
}

/** Status belongs to the notification stack, never to the page layout. */
export function useOfflineNotifications({
  offline = false,
  preparing = false,
  snapshots = [],
}: {
  offline?: boolean;
  preparing?: boolean;
  snapshots?: readonly Snapshot[];
}) {
  const cached = snapshots.flatMap(({ state, shownInline, ...snapshot }) =>
    state?.source === "cache" && !shownInline ? [{ ...snapshot, state }] : [],
  );
  const unsaved = snapshots.filter((snapshot) => snapshot.state?.cacheError);
  const description = cached
    .map(
      ({ label, state, hint }) =>
        `${label} на устройстве · ${new Date(state.receivedAt).toLocaleString("ru-RU")}.${hint ? ` ${hint}` : ""}`,
    )
    .join("\n");

  useStatusNotification(
    cached.length
      ? "Показаны сохранённые данные"
      : offline
        ? "Нет связи с сервером"
        : preparing
          ? "Подготавливаем локальные данные"
          : null,
    description || (preparing ? "Изменения пока недоступны." : undefined),
  );
  useStatusNotification(
    unsaved.length ? "Данные не сохранены на устройстве" : null,
    unsaved.length
      ? `${unsaved.map(({ label }) => label).join(", ")}: получены с сервера, но недоступны для работы без сети.`
      : undefined,
    true,
  );
}
