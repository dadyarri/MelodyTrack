import { Dialog } from "@base-ui/react/dialog";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "../Icon";
import styles from "./PaperDialog.module.css";
import { PaperTooltip } from "./PaperTooltip";

export function PaperDialog({
  open,
  onClose,
  title,
  children,
  footer,
  className = "",
  transparentBackdrop = false,
  popupStyle,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string | undefined;
  transparentBackdrop?: boolean | undefined;
  popupStyle?: CSSProperties | undefined;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop
          className={`${styles.backdrop} ${transparentBackdrop ? styles.transparentBackdrop : ""}`}
        />
        <Dialog.Popup className={`${styles.popup} ${className}`} style={popupStyle}>
          <header className={styles.header}>
            <Dialog.Title className={styles.title}>{title}</Dialog.Title>
            <PaperTooltip title="Закрыть окно">
              <Dialog.Close data-paper-icon-button="" aria-label="Закрыть окно">
                <Icon name="close" />
              </Dialog.Close>
            </PaperTooltip>
          </header>
          <div className={styles.body}>{children}</div>
          {footer !== undefined && <footer className={styles.footer}>{footer}</footer>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
