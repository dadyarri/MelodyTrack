import type { ReactNode } from "react";
import { Icon, type IconName } from "../Icon";
import styles from "./PaperBadge.module.css";

export function PaperBadge({
  icon,
  children,
  tone = "neutral",
}: {
  icon: IconName;
  children: ReactNode;
  tone?: "neutral" | "muted" | "error";
}) {
  return (
    <span className={`${styles.badge} ${styles[tone]}`}>
      <Icon name={icon} size={14} />
      {children}
    </span>
  );
}
