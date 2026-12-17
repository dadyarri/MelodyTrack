import { Popover } from "@base-ui/react/popover";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { PaperButton } from "./PaperButton";
import styles from "./PaperConfirm.module.css";
import { PaperTooltip } from "./PaperTooltip";

/** Anchored confirmation. Call close only after the action succeeds; keep errors in the caller. */
export function PaperConfirm({
  trigger,
  title,
  children,
  controls,
  confirmLabel,
  onConfirm,
  loading = false,
  disabled = false,
  variant = "danger",
  tooltip,
}: {
  trigger: ReactElement;
  title: ReactNode;
  children?: ReactNode;
  controls?: ReactNode;
  confirmLabel: string;
  onConfirm: (close: () => void) => void;
  loading?: boolean;
  disabled?: boolean;
  variant?: "primary" | "danger";
  tooltip?: string;
}) {
  const [open, setOpen] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        if (loading || (next && disabled)) details.cancel();
        else setOpen(next);
      }}
    >
      <PaperTooltip title={tooltip} disabled={disabled || loading}>
        <Popover.Trigger render={trigger} disabled={disabled || loading} />
      </PaperTooltip>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          collisionAvoidance={{ side: "flip", align: "shift" }}
          positionMethod="fixed"
          className={styles.positioner}
        >
          <Popover.Popup
            className={styles.popup}
            initialFocus={cancel}
            data-popup-scroll-boundary=""
          >
            <Popover.Title className={styles.title}>{title}</Popover.Title>
            {children ? (
              <Popover.Description className={styles.description}>{children}</Popover.Description>
            ) : null}
            {controls ? <div className={styles.controls}>{controls}</div> : null}
            <div className={styles.actions}>
              <Popover.Close render={<PaperButton />} ref={cancel} disabled={loading}>
                Отмена
              </Popover.Close>
              <PaperButton
                variant={variant}
                loading={loading}
                disabled={disabled || loading}
                onClick={() => onConfirm(() => setOpen(false))}
              >
                {confirmLabel}
              </PaperButton>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
