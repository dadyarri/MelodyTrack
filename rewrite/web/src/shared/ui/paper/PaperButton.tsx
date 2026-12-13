import type { ButtonHTMLAttributes, ReactNode } from "react";
import { LoadingIndicator } from "@/shared/ui/loading";
import styles from "./PaperButton.module.css";
import "./PaperIconButton.module.css";

type PaperButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "danger";
  loading?: boolean;
  icon?: ReactNode;
  size?: "small";
  iconOnly?: boolean;
};

export function PaperButton({
  variant,
  loading,
  icon,
  size,
  iconOnly,
  className = "",
  children,
  disabled,
  type = "button",
  ...props
}: PaperButtonProps) {
  const classes = [
    iconOnly ? "" : styles.button,
    !iconOnly && variant === "primary" ? styles.primary : "",
    !iconOnly && variant === "danger" ? styles.danger : "",
    !iconOnly && size === "small" ? styles.small : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      {...props}
      type={type}
      className={classes}
      data-paper-icon-button={iconOnly ? (variant === "danger" ? "danger" : "") : undefined}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <LoadingIndicator size="small" /> : icon}
      {children}
    </button>
  );
}
