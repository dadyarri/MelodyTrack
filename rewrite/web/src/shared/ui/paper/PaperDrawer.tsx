import { Dialog } from "@base-ui/react/dialog";
import { type ReactNode, useId, useRef } from "react";
import { Icon } from "../Icon";
import { PaperButton } from "./PaperButton";
import styles from "./PaperDrawer.module.css";
import { ParentDrawerContext, useDrawerStack } from "./PaperDrawerStack";

export function PaperDrawer({
  open,
  onClose,
  title,
  children,
  footer,
  className,
  "aria-label": label,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string | undefined;
  "aria-label"?: string;
}) {
  const id = useId();
  const { active, hasPrevious } = useDrawerStack(id, open);
  const covered = open && !active;
  const lastFocused = useRef<HTMLElement | null>(null);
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
            {...(covered ? { hidden: true } : {})}
          />
          <Dialog.Popup
            className={[styles.drawer, className].filter(Boolean).join(" ")}
            aria-label={label}
            initialFocus={() => (lastFocused.current?.isConnected ? lastFocused.current : true)}
            onFocusCapture={(event) => {
              if (event.currentTarget.contains(event.target)) lastFocused.current = event.target;
            }}
            {...(covered ? { hidden: true, inert: true, finalFocus: false } : {})}
          >
            <header className={styles.header}>
              {hasPrevious ? (
                <PaperButton
                  aria-label="Назад"
                  title="Назад"
                  icon={<Icon name="previous" />}
                  onClick={onClose}
                />
              ) : null}
              <Dialog.Title className={styles.title}>{title}</Dialog.Title>
              <Dialog.Close
                render={<PaperButton aria-label="Закрыть" icon={<Icon name="close" />} />}
              />
            </header>
            <div className={styles.body}>{children}</div>
            {footer ? <footer className={styles.footer}>{footer}</footer> : null}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </ParentDrawerContext.Provider>
  );
}
