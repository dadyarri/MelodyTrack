import { type ComponentPropsWithRef, useState } from "react";
import { Icon } from "../Icon";
import styles from "./PaperPasswordInput.module.css";
import { PaperTooltip } from "./PaperTooltip";

type PaperPasswordInputProps = ComponentPropsWithRef<"input"> & {
  toggleLabel?: string;
  visible?: boolean;
  onVisibilityChange?: (visible: boolean) => void;
};

export function PaperPasswordInput({
  className = "",
  disabled = false,
  toggleLabel = "пароль",
  visible: controlledVisible,
  onVisibilityChange,
  ...props
}: PaperPasswordInputProps) {
  const [localVisible, setLocalVisible] = useState(false);
  const visible = controlledVisible ?? localVisible;

  return (
    <span className={styles.field}>
      <input
        {...props}
        className={[styles.input, className].filter(Boolean).join(" ")}
        disabled={disabled}
        type={visible ? "text" : "password"}
      />
      <PaperTooltip title={`${visible ? "Скрыть" : "Показать"} ${toggleLabel}`}>
        <button
          data-paper-icon-button=""
          type="button"
          className={styles.toggle}
          disabled={disabled}
          aria-pressed={visible}
          aria-label={`${visible ? "Скрыть" : "Показать"} ${toggleLabel}`}
          onClick={() => {
            setLocalVisible(!visible);
            onVisibilityChange?.(!visible);
          }}
        >
          <Icon name={visible ? "eyeOff" : "eye"} />
        </button>
      </PaperTooltip>
    </span>
  );
}
