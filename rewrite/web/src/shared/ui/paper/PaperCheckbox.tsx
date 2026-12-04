import { Checkbox } from "@base-ui/react/checkbox";
import { type ReactNode, useId } from "react";
import { Icon } from "@/shared/ui/Icon";
import styles from "./PaperCheckbox.module.css";

export function PaperCheckbox({
  checked,
  disabled,
  onCheckedChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <label className={styles.label} htmlFor={id}>
      <Checkbox.Root
        id={id}
        className={styles.control}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      >
        <Checkbox.Indicator className={styles.indicator}>
          <Icon name="check" />
        </Checkbox.Indicator>
      </Checkbox.Root>
      <span>{children}</span>
    </label>
  );
}
