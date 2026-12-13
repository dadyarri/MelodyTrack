import { PaperTooltip } from "../paper/PaperTooltip";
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
        <PaperTooltip title={hint}>
          <span role="status">Снимок от {format.format(receivedAt)}</span>
        </PaperTooltip>
      ) : null}
    </div>
  );
}
