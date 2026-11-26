import { NumberField } from "@base-ui/react/number-field";
import type { ComponentProps } from "react";
import { Icon } from "../Icon";
import styles from "./PaperNumberInput.module.css";

type PaperNumberInputProps = Pick<
  ComponentProps<typeof NumberField.Root>,
  | "id"
  | "value"
  | "onValueChange"
  | "min"
  | "max"
  | "step"
  | "disabled"
  | "readOnly"
  | "required"
  | "name"
> & { autoFocus?: boolean; "aria-label"?: string };

export function PaperNumberInput({
  autoFocus,
  "aria-label": label,
  ...props
}: PaperNumberInputProps) {
  return (
    <NumberField.Root {...props} allowOutOfRange className={styles.root}>
      <NumberField.Group className={styles.group}>
        <NumberField.Input autoFocus={autoFocus} aria-label={label} className={styles.input} />
        <NumberField.Increment className={styles.button} aria-label="Увеличить">
          <Icon name="plus" size={14} />
        </NumberField.Increment>
        <NumberField.Decrement className={styles.button} aria-label="Уменьшить">
          <span aria-hidden="true">−</span>
        </NumberField.Decrement>
      </NumberField.Group>
    </NumberField.Root>
  );
}
