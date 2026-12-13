import { NumberField } from "@base-ui/react/number-field";
import type { ComponentProps } from "react";
import { Icon } from "../Icon";
import styles from "./PaperNumberInput.module.css";
import { PaperTooltip } from "./PaperTooltip";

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
        <PaperTooltip title="Увеличить">
          <NumberField.Increment data-paper-icon-button="" aria-label="Увеличить">
            <Icon name="plus" />
          </NumberField.Increment>
        </PaperTooltip>
        <PaperTooltip title="Уменьшить">
          <NumberField.Decrement data-paper-icon-button="" aria-label="Уменьшить">
            <Icon name="minus" />
          </NumberField.Decrement>
        </PaperTooltip>
      </NumberField.Group>
    </NumberField.Root>
  );
}
