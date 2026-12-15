import { Tooltip } from "@base-ui/react/tooltip";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import styles from "./PaperTooltip.module.css";
import "./PaperIconButton.module.css";

export function PaperTooltip({
  title,
  children,
  side,
  disabled = false,
}: {
  title: ReactNode;
  children: ReactElement;
  side?: "top" | "right" | "bottom" | "left";
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (title === null || title === undefined || title === false) return children;

  return (
    <Tooltip.Provider>
      <Tooltip.Root open={open} onOpenChange={setOpen} disableHoverablePopup>
        <Tooltip.Trigger
          aria-describedby={open ? id : undefined}
          render={
            disabled ? (
              // biome-ignore lint/a11y/noNoninteractiveTabindex: Native disabled controls cannot receive focus; the wrapper exposes their explanation without nesting buttons.
              <span className={styles.disabledTrigger} tabIndex={0}>
                {children}
              </span>
            ) : (
              children
            )
          }
        />
        <Tooltip.Portal>
          <Tooltip.Positioner side={side} sideOffset={8} className={styles.positioner}>
            <Tooltip.Popup id={id} role="tooltip" className={styles.tooltip}>
              {title}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
