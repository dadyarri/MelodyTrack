import { Dialog } from "@base-ui/react/dialog";
import { type CSSProperties, type ReactNode, useId, useRef } from "react";
import { Icon } from "../Icon";
import { PaperButton } from "./PaperButton";
import styles from "./PaperDrawer.module.css";
import { PaperTooltip } from "./PaperTooltip";
import { ParentDrawerContext, useDrawerStack } from "./paperDrawerStackContext";

export function PaperDrawer({
  open,
  onClose,
  title,
  children,
  footer,
  className,
  width,
  autoFocus = true,
  "aria-label": label,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string | undefined;
  /** Preferred root width. Child drawers inherit the root's width, including on exit. */
  width?: string | undefined;
  autoFocus?: boolean;
  "aria-label"?: string;
}) {
  const id = useId();
  const {
    active,
    hasPrevious,
    depth,
    returning,
    width: inheritedWidth,
  } = useDrawerStack(id, open, width);
  const covered = open && !active;
  const lastFocused = useRef<HTMLElement | null>(null);
  const layerStyle = { "--drawer-depth": depth, "--drawer-width": inheritedWidth } as CSSProperties;
  return (
    <ParentDrawerContext.Provider value={id}>
      <Dialog.Root
        open={active}
        modal={!covered}
        onOpenChange={(next) => {
          if (!next && active) onClose();
        }}
      >
        <Dialog.Portal keepMounted={open}>
          <Dialog.Backdrop
            forceRender
            className={styles.backdrop}
            style={layerStyle}
            data-child={hasPrevious || undefined}
            data-covered={covered || undefined}
            data-returning={returning || undefined}
            {...(covered ? { hidden: false } : {})}
          />
          <Dialog.Popup
            className={[styles.drawer, className].filter(Boolean).join(" ")}
            style={layerStyle}
            data-covered={covered || undefined}
            data-returning={returning || undefined}
            aria-label={label}
            initialFocus={
              autoFocus
                ? () => (lastFocused.current?.isConnected ? lastFocused.current : true)
                : false
            }
            onFocusCapture={(event) => {
              if (event.currentTarget.contains(event.target)) lastFocused.current = event.target;
            }}
            {...(covered ? { inert: true, "aria-hidden": true, finalFocus: false } : {})}
          >
            <header className={styles.header}>
              {hasPrevious ? (
                <PaperTooltip title="Назад">
                  <PaperButton
                    iconOnly
                    aria-label="Назад"
                    icon={<Icon name="previous" />}
                    onClick={onClose}
                  />
                </PaperTooltip>
              ) : null}
              <Dialog.Title className={styles.title}>{title}</Dialog.Title>
              <PaperTooltip title="Закрыть">
                <Dialog.Close
                  render={
                    <PaperButton iconOnly aria-label="Закрыть" icon={<Icon name="close" />} />
                  }
                />
              </PaperTooltip>
            </header>
            <div className={styles.body}>{children}</div>
            {footer ? <footer className={styles.footer}>{footer}</footer> : null}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </ParentDrawerContext.Provider>
  );
}
