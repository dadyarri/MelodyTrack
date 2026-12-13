import styles from "./snapshot-label.module.css";

const format = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "short",
  timeStyle: "short",
});

export function SnapshotLabel({
  receivedAt,
  hint,
}: {
  receivedAt: number | null;
  hint?: string | undefined;
}) {
  return (
    <div className={styles.slot}>
      {receivedAt !== null && Number.isFinite(new Date(receivedAt).getTime()) ? (
        <span role="status" title={hint}>
          Снимок от {format.format(receivedAt)}
        </span>
      ) : null}
    </div>
  );
}
