import styles from "./loading.module.css";

export function LoadingIndicator({ size = "regular" }: { size?: "small" | "regular" }) {
  return (
    <svg
      className={`${styles.indicator} ${size === "small" ? styles.small : ""}`}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle className={styles.track} cx="16" cy="16" r="13" />
      <circle className={styles.arc} cx="16" cy="16" r="13" />
    </svg>
  );
}

export function LoadingState({
  label = "Загрузка…",
  inline = false,
}: {
  label?: string;
  inline?: boolean;
}) {
  return (
    <span className={`${styles.state} ${inline ? styles.inline : ""}`} role="status">
      <LoadingIndicator size={inline ? "small" : "regular"} />
      <span>{label}</span>
    </span>
  );
}
