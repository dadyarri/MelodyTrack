import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { ContactKind } from "@/entities/catalogues/model/catalogues";
import type { StaffContact, StaffDirectoryEntry, StaffRole } from "@/entities/users";
import { staffDisplayName, staffRoles } from "@/entities/users";
import { contactValuePlaceholder, normalizeContactValue } from "@/shared/lib/contact-links";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { Icon } from "@/shared/ui/Icon";
import {
  PaperButton,
  PaperCheckbox,
  PaperDialog,
  PaperDrawer,
  PaperInput,
  PaperSelect,
  PaperTooltip,
} from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import styles from "./users.module.css";

export type StaffProfileDraft = {
  role: StaffRole;
  firstName: string;
  lastName: string;
  participatesInScheduling: boolean;
  isListedOnLanding: boolean;
  contacts: Pick<StaffContact, "id" | "kindId" | "value" | "comment" | "isPrimary">[];
};

const emptyDraft: StaffProfileDraft = {
  role: "teacher",
  firstName: "",
  lastName: "",
  participatesInScheduling: false,
  isListedOnLanding: false,
  contacts: [],
};

export function StaffProfileDrawer({
  staff,
  contactKinds,
  open,
  saving,
  roleDisabled,
  onClose,
  onSave,
}: {
  staff: StaffDirectoryEntry | null;
  contactKinds: ContactKind[];
  open: boolean;
  saving: boolean;
  roleDisabled: boolean;
  onClose: () => void;
  onSave: (draft: StaffProfileDraft) => void;
}) {
  const [draft, setDraft] = useState<StaffProfileDraft>(emptyDraft);
  const [validation, setValidation] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const initialDraft = useRef("");
  const form = useRef<HTMLFormElement>(null);
  const currentStaff = useRef(staff);
  currentStaff.current = staff;
  const formId = useId();
  const staffId = staff?.id;

  useEffect(() => {
    const selectedStaff = currentStaff.current;
    if (!open || !staffId || !selectedStaff) {
      if (!open) {
        initialDraft.current = JSON.stringify(emptyDraft);
        setDraft(emptyDraft);
        setValidation(null);
        setConfirmDiscard(false);
      }
      return;
    }
    const nextDraft = {
      role: selectedStaff.role,
      firstName: selectedStaff.firstName ?? "",
      lastName: selectedStaff.lastName ?? "",
      participatesInScheduling: selectedStaff.participatesInScheduling,
      isListedOnLanding: selectedStaff.isListedOnLanding,
      contacts: selectedStaff.contacts.map(({ id, kindId, value, comment, isPrimary }) => ({
        id,
        kindId,
        value,
        comment,
        isPrimary,
      })),
    };
    initialDraft.current = JSON.stringify(nextDraft);
    setDraft(nextDraft);
    setValidation(null);
    setConfirmDiscard(false);
  }, [open, staffId]);

  function requestClose() {
    if (saving) return;
    if (JSON.stringify(draft) !== initialDraft.current) setConfirmDiscard(true);
    else onClose();
  }

  function updateContact(index: number, patch: Partial<StaffProfileDraft["contacts"][number]>) {
    setDraft((current) => {
      const contacts = current.contacts.map((contact, itemIndex) =>
        itemIndex === index ? { ...contact, ...patch } : contact,
      );
      const updated = contacts[index];
      if (patch.isPrimary && updated) {
        for (let itemIndex = 0; itemIndex < contacts.length; itemIndex++) {
          const contact = contacts[itemIndex];
          if (itemIndex !== index && contact?.kindId === updated.kindId)
            contacts[itemIndex] = { ...contact, isPrimary: false };
        }
      }
      return { ...current, contacts };
    });
  }

  function addContact() {
    const kind = contactKinds.find((item) => !item.isArchived);
    if (!kind) return;
    setDraft((current) => ({
      ...current,
      contacts: [
        ...current.contacts,
        {
          id: uuidv7(),
          kindId: kind.id,
          value: "",
          comment: null,
          isPrimary: !current.contacts.some((item) => item.kindId === kind.id && item.isPrimary),
        },
      ],
    }));
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const incomplete = draft.contacts.some((contact) => !contact.kindId || !contact.value.trim());
    const invalidPrimary = [...new Set(draft.contacts.map((contact) => contact.kindId))].some(
      (kindId) =>
        draft.contacts.filter((contact) => contact.kindId === kindId && contact.isPrimary)
          .length !== 1,
    );
    if (incomplete || invalidPrimary) {
      setValidation(
        incomplete
          ? "Для каждого контакта выберите вид и укажите значение."
          : "Для каждого вида контакта отметьте ровно один основной контакт.",
      );
      return;
    }
    const contacts = draft.contacts.map((contact) => {
      const original = staff?.contacts.find((item) => item.id === contact.id);
      if (original?.kindId === contact.kindId && original.value === contact.value) return contact;
      const kind = contactKinds.find((item) => item.id === contact.kindId);
      const value = kind && normalizeContactValue(kind.format, kind.conversion, contact.value);
      return value ? { ...contact, value } : undefined;
    });
    if (contacts.some((contact) => contact === undefined)) {
      setValidation(
        "Проверьте значения контактов: укажите ссылку, @имя или номер с международным кодом согласно виду.",
      );
      return;
    }
    setValidation(null);
    onSave({
      ...draft,
      firstName: draft.firstName.trim(),
      lastName: draft.lastName.trim(),
      contacts: contacts
        .filter((contact) => contact !== undefined)
        .map((contact) => ({
          ...contact,
          value: contact.value.trim(),
          comment: contact.comment?.trim() || null,
        })),
    });
  }

  const activeKinds = contactKinds.filter((kind) => !kind.isArchived);
  return (
    <PaperDrawer
      title={staff ? `Профиль сотрудника «${staffDisplayName(staff)}»` : "Профиль сотрудника"}
      open={open}
      onClose={requestClose}
      footer={
        <div className={recordStyles.footer}>
          <PaperButton onClick={requestClose} disabled={saving}>
            Отмена
          </PaperButton>
          <PaperButton
            variant="primary"
            loading={saving}
            onClick={() => form.current?.requestSubmit()}
          >
            Сохранить
          </PaperButton>
        </div>
      }
    >
      <form ref={form} id={formId} className={styles.profileForm} onSubmit={save}>
        <label className={recordStyles.field} htmlFor={`${formId}-role`}>
          <span>Роль</span>
          <PaperSelect
            id={`${formId}-role`}
            aria-label="Роль сотрудника"
            value={draft.role}
            options={staffRoles}
            disabled={saving || roleDisabled}
            onValueChange={(role) =>
              setDraft((current) => ({ ...current, role: role as StaffRole }))
            }
          />
        </label>
        <label className={recordStyles.field} htmlFor={`${formId}-first-name`}>
          <span>Имя</span>
          <PaperInput
            id={`${formId}-first-name`}
            aria-label="Имя"
            value={draft.firstName}
            disabled={saving}
            onChange={(event) =>
              setDraft((current) => ({ ...current, firstName: event.target.value }))
            }
          />
        </label>
        <label className={recordStyles.field} htmlFor={`${formId}-last-name`}>
          <span>Фамилия</span>
          <PaperInput
            id={`${formId}-last-name`}
            aria-label="Фамилия"
            value={draft.lastName}
            disabled={saving}
            onChange={(event) =>
              setDraft((current) => ({ ...current, lastName: event.target.value }))
            }
          />
        </label>
        <div className={styles.profileParticipation}>
          <PaperCheckbox
            checked={draft.participatesInScheduling}
            disabled={saving}
            onCheckedChange={(checked) =>
              setDraft((current) => ({ ...current, participatesInScheduling: checked }))
            }
          >
            Участвует в расписании
          </PaperCheckbox>
          <PaperCheckbox
            checked={draft.isListedOnLanding}
            disabled={saving}
            onCheckedChange={(checked) =>
              setDraft((current) => ({ ...current, isListedOnLanding: checked }))
            }
          >
            Показывать на лендинге
          </PaperCheckbox>
        </div>
        <section className={styles.profileContacts} aria-label="Контакты">
          <div className={styles.profileSectionHeading}>
            <h3>Контакты</h3>
            <PaperButton
              icon={<Icon name="plus" />}
              disabled={!activeKinds.length || saving}
              onClick={addContact}
            >
              Добавить контакт
            </PaperButton>
          </div>
          {!draft.contacts.length ? (
            <p className={styles.profileHint}>Контакты можно добавить позже.</p>
          ) : null}
          {draft.contacts.map((contact, index) => {
            const currentKind = contactKinds.find((kind) => kind.id === contact.kindId);
            return (
              <div className={styles.profileContact} key={contact.id}>
                <label className={recordStyles.field} htmlFor={`${formId}-${contact.id}-kind`}>
                  <span>Вид контакта</span>
                  <PaperSelect
                    id={`${formId}-${contact.id}-kind`}
                    aria-label={`Вид контакта ${index + 1}`}
                    disabled={saving}
                    value={contact.kindId || null}
                    options={contactKinds
                      .filter((kind) => !kind.isArchived || kind.id === contact.kindId)
                      .map((kind) => ({ value: kind.id, label: kind.name }))}
                    onValueChange={(kindId) => updateContact(index, { kindId })}
                  />
                </label>
                <label className={recordStyles.field} htmlFor={`${formId}-${contact.id}-value`}>
                  <span>Значение</span>
                  <PaperInput
                    id={`${formId}-${contact.id}-value`}
                    aria-label={`Значение контакта ${index + 1}`}
                    type={currentKind?.format === "email" ? "email" : "text"}
                    placeholder={
                      currentKind
                        ? contactValuePlaceholder(currentKind.format, currentKind.conversion)
                        : undefined
                    }
                    autoComplete={
                      currentKind?.format === "phone"
                        ? "tel"
                        : currentKind?.format === "email"
                          ? "email"
                          : "url"
                    }
                    value={contact.value}
                    disabled={saving}
                    onChange={(event) => updateContact(index, { value: event.target.value })}
                  />
                </label>
                <label className={recordStyles.field} htmlFor={`${formId}-${contact.id}-comment`}>
                  <span>Комментарий</span>
                  <PaperInput
                    id={`${formId}-${contact.id}-comment`}
                    aria-label={`Комментарий контакта ${index + 1}`}
                    value={contact.comment ?? ""}
                    disabled={saving}
                    onChange={(event) => updateContact(index, { comment: event.target.value })}
                  />
                </label>
                <div className={styles.profileContactActions}>
                  <label>
                    <input
                      type="radio"
                      name={`${formId}-primary-${contact.kindId || index}`}
                      checked={contact.isPrimary}
                      disabled={!contact.kindId || saving}
                      onChange={() => updateContact(index, { isPrimary: true })}
                    />{" "}
                    Основной
                  </label>
                  <PaperTooltip title="Удалить контакт">
                    <PaperButton
                      iconOnly
                      variant="danger"
                      aria-label={`Удалить контакт ${index + 1}`}
                      icon={<Icon name="trash" />}
                      disabled={saving}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          contacts: current.contacts.filter((_, itemIndex) => itemIndex !== index),
                        }))
                      }
                    />
                  </PaperTooltip>
                </div>
              </div>
            );
          })}
        </section>
        {validation ? <p role="alert">{validation}</p> : null}
      </form>
      <PaperDialog
        open={open && confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        title="Отказаться от изменений?"
        footer={
          <div className={recordStyles.footer}>
            <PaperButton onClick={() => setConfirmDiscard(false)}>
              Продолжить редактирование
            </PaperButton>
            <PaperButton
              variant="danger"
              onClick={() => {
                setConfirmDiscard(false);
                onClose();
              }}
            >
              Отказаться
            </PaperButton>
          </div>
        }
      >
        <p>Введённые изменения профиля будут потеряны.</p>
      </PaperDialog>
    </PaperDrawer>
  );
}
