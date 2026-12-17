import { type ReactNode, useMemo } from "react";
import { Icon } from "@/shared/ui/Icon";
import { LoadingIndicator } from "@/shared/ui/loading";
import { PaperButton, PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import styles from "./StaffNotificationInbox.module.css";

export type StaffNotificationEventKind =
  | "courseAssigned"
  | "homeworkAssigned"
  | "topicsOpened"
  | "appointmentCreated"
  | "appointmentMoved"
  | "appointmentCancelled"
  | "calendarSeriesChanged"
  | "vacationRequestChanged"
  | "vacationChanged"
  | "workingScheduleChanged"
  | "workingScheduleRequestCreated";

export type StaffNotification = {
  id: string;
  eventKind: StaffNotificationEventKind;
  subjectId: string;
  relatedId?: string;
  topicIds?: readonly string[];
  previousStart?: string;
  currentStart?: string;
  movedCount?: number;
  transferredCount?: number;
  assignedCount?: number;
  cancelledCount?: number;
  createdAt: string;
  readAt?: string;
};

type Props = {
  open: boolean;
  onClose: () => void;
  notifications: readonly StaffNotification[];
  loading: boolean;
  error: string | null;
  offline: boolean;
  canQueueReads: boolean;
  receivedAt: number | null;
  markingId: string | null;
  pendingReadIds: ReadonlySet<string>;
  onRefresh: () => void;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onOpenAppointment?: (item: StaffNotification) => void;
  onOpenVacation?: (item: StaffNotification) => void;
  onOpenWorkingSchedule?: (item: StaffNotification) => void;
};

function title(item: StaffNotification): string {
  switch (item.eventKind) {
    case "courseAssigned":
      return "Вам назначен курс";
    case "homeworkAssigned":
      return "Вам назначено домашнее задание";
    case "topicsOpened":
      return item.topicIds?.length
        ? `Для вас открыты новые темы: ${item.topicIds.length}`
        : "Для вас открыты новые темы";
    case "appointmentCreated":
      return "Создано занятие";
    case "appointmentMoved":
      return "Занятие перенесено";
    case "appointmentCancelled":
      return "Занятие отменено";
    case "calendarSeriesChanged":
      return "Изменения в серии занятий";
    case "vacationRequestChanged":
      return "Заявка на отпуск обновлена";
    case "vacationChanged":
      return "Отпуск обновлён";
    case "workingScheduleChanged":
      return "График сотрудника обновлён";
    case "workingScheduleRequestCreated":
      return "Новая заявка на изменение графика";
  }
}

function formatDate(value: string): string | null {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Moscow",
  }).format(date);
}

function description(item: StaffNotification): ReactNode {
  if (item.eventKind === "calendarSeriesChanged") {
    const counts = [
      ["Перенесено", item.movedCount],
      ["Передано другому преподавателю", item.transferredCount],
      ["Назначено вам", item.assignedCount],
      ["Отменено", item.cancelledCount],
    ]
      .filter(([, count]) => Boolean(count))
      .map(([label, count]) => `${label}: ${count}`)
      .join(" · ");
    const slotFormat = new Intl.DateTimeFormat("ru-RU", {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/Moscow",
    });
    return (
      <div className={styles.seriesDetails}>
        <span>{counts}</span>
        {item.previousStart && item.currentStart ? (
          <span className={styles.details}>
            <span>{slotFormat.format(new Date(item.previousStart))}</span>
            <Icon name="arrow" size={16} />
            <span>{slotFormat.format(new Date(item.currentStart))}</span>
          </span>
        ) : null}
      </div>
    );
  }
  if (item.eventKind === "appointmentMoved" && item.previousStart && item.currentStart) {
    const previous = formatDate(item.previousStart);
    const current = formatDate(item.currentStart);
    if (previous && current)
      return (
        <>
          <span>{previous}</span>
          <Icon name="arrow" size={16} />
          <span>{current}</span>
        </>
      );
  }
  return null;
}

export function StaffNotificationInbox({
  open,
  onClose,
  notifications,
  loading,
  error,
  offline,
  canQueueReads,
  receivedAt,
  markingId,
  pendingReadIds,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onOpenAppointment,
  onOpenVacation,
  onOpenWorkingSchedule,
}: Props) {
  const unreadCount = useMemo(
    () => notifications.filter((item) => !item.readAt && !pendingReadIds.has(item.id)).length,
    [notifications, pendingReadIds],
  );

  return (
    <PaperDrawer title="Уведомления" open={open} onClose={onClose} className={styles.drawer}>
      <div className={styles.content}>
        {offline ? (
          <p className={styles.notice} role="status">
            Показан сохранённый список.{" "}
            {canQueueReads
              ? "Отметки прочтения синхронизируются после подключения к сети."
              : "Чтобы сохранить отметку прочтения, откройте приложение при подключении к сети."}
            {receivedAt ? ` Обновлён ${formatDate(new Date(receivedAt).toISOString())}.` : ""}
          </p>
        ) : null}

        {loading && notifications.length === 0 ? (
          <div className={styles.state} role="status">
            <LoadingIndicator />
            <span>Загружаем уведомления…</span>
          </div>
        ) : null}
        {error ? (
          <div className={styles.error} role="alert">
            <p>{error}</p>
            <PaperButton onClick={onRefresh} icon={<Icon name="refresh" />}>
              Повторить
            </PaperButton>
          </div>
        ) : null}
        {!loading && !error && notifications.length === 0 ? (
          <div className={styles.state}>
            <span>Новых уведомлений пока нет.</span>
          </div>
        ) : notifications.length > 0 ? (
          <>
            <div className={styles.summary} aria-live="polite">
              {unreadCount === 0 ? "Все уведомления прочитаны" : `Непрочитанных: ${unreadCount}`}
              {loading ? <LoadingIndicator size="small" /> : null}
              <PaperTooltip title="Прочитать все">
                <PaperButton
                  iconOnly
                  className={styles.readAll}
                  aria-label="Прочитать все уведомления"
                  icon={<Icon name="checks" />}
                  disabled={unreadCount === 0 || markingId !== null || (offline && !canQueueReads)}
                  loading={markingId === "all"}
                  onClick={onMarkAllRead}
                />
              </PaperTooltip>
            </div>
            <ol className={styles.list}>
              {notifications.map((item) => {
                const createdAt = formatDate(item.createdAt);
                const pendingRead = pendingReadIds.has(item.id);
                const unread = !item.readAt && !pendingRead;
                const details = description(item);
                const itemTitle = title(item);
                return (
                  <li key={item.id} className={`${styles.item} ${unread ? styles.unread : ""}`}>
                    <div className={styles.itemHeading}>
                      <span className={styles.itemTitle}>{itemTitle}</span>
                      {pendingRead ? (
                        <span className={styles.pendingStatus}>Ожидает отправки</span>
                      ) : unread ? (
                        <span className={styles.unreadStatus}>
                          <span className={styles.unreadMark} aria-hidden="true" />
                          Непрочитанное
                        </span>
                      ) : null}
                      {(item.eventKind === "workingScheduleChanged" ||
                        item.eventKind === "workingScheduleRequestCreated") &&
                      onOpenWorkingSchedule ? (
                        <PaperButton
                          size="small"
                          onClick={() => {
                            if (unread) onMarkRead(item.id);
                            onOpenWorkingSchedule(item);
                          }}
                        >
                          {item.eventKind === "workingScheduleRequestCreated"
                            ? "Открыть заявку"
                            : "Открыть график"}
                        </PaperButton>
                      ) : null}
                    </div>
                    {details ? <div className={styles.details}>{details}</div> : null}
                    <div className={styles.itemFooter}>
                      <time dateTime={item.createdAt}>{createdAt ?? "Дата не указана"}</time>
                      {(item.eventKind === "vacationChanged" ||
                        item.eventKind === "vacationRequestChanged") &&
                      onOpenVacation ? (
                        <PaperButton
                          size="small"
                          onClick={() => {
                            if (unread) onMarkRead(item.id);
                            onOpenVacation(item);
                          }}
                        >
                          {item.eventKind === "vacationChanged"
                            ? "Открыть отпуск"
                            : "Открыть заявку"}
                        </PaperButton>
                      ) : null}
                      {item.eventKind === "appointmentCreated" && onOpenAppointment ? (
                        <PaperButton
                          size="small"
                          onClick={() => {
                            if (unread) onMarkRead(item.id);
                            onOpenAppointment(item);
                          }}
                        >
                          Открыть занятие
                        </PaperButton>
                      ) : null}
                      {unread || pendingRead ? (
                        <PaperTooltip title={pendingRead ? "Ожидает синхронизации" : "Прочитать"}>
                          <PaperButton
                            iconOnly
                            icon={<Icon name="check" />}
                            disabled={
                              pendingRead || markingId !== null || (offline && !canQueueReads)
                            }
                            loading={markingId === item.id || pendingRead}
                            onClick={() => onMarkRead(item.id)}
                            aria-label={`Отметить прочитанным: ${itemTitle}`}
                          />
                        </PaperTooltip>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        ) : null}
      </div>
    </PaperDrawer>
  );
}
