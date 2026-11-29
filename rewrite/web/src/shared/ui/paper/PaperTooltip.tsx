import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";
import styles from "./PaperTooltip.module.css";

export function PaperTooltip({
  title,
  children,
  side,
}: {
  title: ReactNode;
  children: ReactElement;
  side?: "top" | "right" | "bottom" | "left";
}) {
  if (title === null || title === undefined || title === false) return children;

  return (
    <Tooltip.Provider>
      <Tooltip.Root>
        <Tooltip.Trigger render={children} />
        <Tooltip.Portal>
          <Tooltip.Positioner side={side} sideOffset={8} className={styles.positioner}>
            <Tooltip.Popup className={styles.tooltip}>{title}</Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
