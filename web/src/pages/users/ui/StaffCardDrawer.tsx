import { roleLabel, type StaffDirectoryEntry, staffDisplayName } from "@/entities/users";
import { readContactIcon } from "@/shared/lib/contact-icons";
import { contactHref } from "@/shared/lib/contact-links";
import { Icon } from "@/shared/ui/Icon";
import { PaperBadge, PaperButton, PaperDrawer, PaperTooltip } from "@/shared/ui/paper";
import styles from "./users.module.css";

export function StaffCardDrawer({
  staff,
  canEdit,
  onClose,
  onEdit,
  onResetAccess,
}: {
  staff: StaffDirectoryEntry | null;
  canEdit: boolean;
  onClose: () => void;
  onEdit: (staff: StaffDirectoryEntry) => void;
  onResetAccess?: (() => void) | undefined;
}) {
  return (
    <PaperDrawer
      open={staff !== null}
      title={staff ? staffDisplayName(staff) : "Пользователь"}
      onClose={onClose}
      footer={
        onResetAccess ? (
          <PaperButton variant="danger" disabled={!canEdit} onClick={onResetAccess}>
            Сбросить доступ
          </PaperButton>
        ) : undefined
      }
    >
      {staff ? (
        <div className={styles.card}>
          <div>
            <PaperTooltip title="Редактировать профиль">
              <PaperButton
                iconOnly
                aria-label="Редактировать профиль"
                icon={<Icon name="edit" />}
                disabled={!canEdit}
                onClick={() => onEdit(staff)}
              />
            </PaperTooltip>
          </div>
          <dl className={styles.cardFields}>
            <div>
              <dt>Логин</dt>
              <dd>{staff.login}</dd>
            </div>
            <div>
              <dt>Роль</dt>
              <dd>{roleLabel(staff.role)}</dd>
            </div>
            <div>
              <dt>Состояние</dt>
              <dd>
                {staff.isBlocked ? (
                  <PaperBadge icon="lock" tone="error">
                    Заблокирован
                  </PaperBadge>
                ) : (
                  <PaperBadge icon="check">Активен</PaperBadge>
                )}
              </dd>
            </div>
          </dl>
          <section aria-label="Контакты">
            <h3>Контакты</h3>
            {staff.contacts.length ? (
              staff.contacts.map((contact) => {
                const href = contactHref(contact);
                return (
                  <div key={contact.id} className={styles.cardContact}>
                    <span className={styles.cardContactKind}>
                      <Icon name={readContactIcon(contact.icon, contact.format)} size={16} />
                      {contact.kindName}
                      {contact.isPrimary ? " · основной" : ""}
                    </span>
                    {href ? (
                      <a
                        href={href}
                        {...(/^https?:/.test(href)
                          ? { target: "_blank", rel: "noopener noreferrer" }
                          : {})}
                      >
                        {contact.value}
                      </a>
                    ) : (
                      <span>{contact.value}</span>
                    )}
                    {contact.comment ? (
                      <span className={styles.profileHint}>{contact.comment}</span>
                    ) : null}
                  </div>
                );
              })
            ) : (
              <p className={styles.profileHint}>Нет контактов</p>
            )}
          </section>
        </div>
      ) : null}
    </PaperDrawer>
  );
}
