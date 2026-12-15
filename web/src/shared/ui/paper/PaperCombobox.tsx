import { Combobox } from "@base-ui/react/combobox";
import { type InputHTMLAttributes, useEffect, useState } from "react";
import { Icon } from "../Icon";
import styles from "./PaperCombobox.module.css";
import inputStyles from "./PaperInput.module.css";
import selectStyles from "./PaperSelect.module.css";
import { PaperTooltip } from "./PaperTooltip";

type Option = { value: string; label: string };
type PaperComboboxProps = Pick<
  InputHTMLAttributes<HTMLInputElement>,
  "id" | "disabled" | "aria-label" | "placeholder"
> & {
  value: string | null;
  options: Option[];
  onValueChange: (value: string) => void;
  onSearchChange: (query: string) => void;
};

export function PaperCombobox({
  value,
  options,
  onValueChange,
  onSearchChange,
  disabled,
  ...props
}: PaperComboboxProps) {
  const selectedLabel = options.find((option) => option.value === value)?.label ?? "";
  const [inputValue, setInputValue] = useState(selectedLabel);

  useEffect(() => {
    setInputValue(value ? selectedLabel : "");
  }, [value, selectedLabel]);

  return (
    <Combobox.Root<Option>
      items={options}
      value={options.find((option) => option.value === value) ?? null}
      inputValue={inputValue}
      isItemEqualToValue={(item, selected) => item.value === selected.value}
      filter={null}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next.value);
      }}
      onInputValueChange={(query, details) => {
        setInputValue(query);
        if (
          details.reason === "input-change" ||
          details.reason === "input-clear" ||
          details.reason === "clear-press"
        ) {
          onSearchChange(query);
        }
      }}
    >
      <span className={styles.field}>
        <Combobox.Input {...props} className={`${inputStyles.input} ${styles.input}`} />
        {inputValue !== "" ? (
          <PaperTooltip title="Очистить поиск клиента">
            <Combobox.Clear
              data-paper-icon-button=""
              keepMounted
              tabIndex={0}
              className={styles.clear}
              aria-label="Очистить поиск клиента"
            >
              <Icon name="close" />
            </Combobox.Clear>
          </PaperTooltip>
        ) : null}
      </span>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={6} align="start" className={selectStyles.positioner}>
          <Combobox.Popup className={selectStyles.popup} data-popup-scroll-boundary="">
            <Combobox.List className={selectStyles.list}>
              {(option: Option) => (
                <Combobox.Item key={option.value} value={option} className={selectStyles.item}>
                  {option.label}
                  <Combobox.ItemIndicator>
                    <Icon name="check" size={16} />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
