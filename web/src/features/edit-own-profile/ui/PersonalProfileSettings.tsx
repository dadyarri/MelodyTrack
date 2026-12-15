import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { readContactKinds } from "@/entities/catalogues/api/cataloguesApi";
import type { ContactKind } from "@/entities/catalogues/model/catalogues";
import { useStaffSession } from "@/entities/session";
import { readStaffDirectory, type StaffContact, type StaffDirectoryEntry } from "@/entities/users";
import { apiOptions } from "@/shared/api";
import { readContactIcon } from "@/shared/lib/contact-icons";
import {
  contactHref,
  contactValuePlaceholder,
  normalizeContactValue,
} from "@/shared/lib/contact-links";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { Icon } from "@/shared/ui/Icon";
import {
  PaperButton,
  PaperDialog,
  PaperDrawer,
  PaperInput,
  PaperSelect,
  PaperTooltip,
} from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import styles from "./PersonalProfileSettings.module.css";

type ContactDraft = Pick<StaffContact, "id" | "kindId" | "value" | "comment" | "isPrimary">;
type ProfileDraft = { firstName: string; lastName: string; contacts: ContactDraft[] };
type LoadedProfile = { staff: StaffDirectoryEntry; contactKinds: ContactKind[] };

const emptyDraft: ProfileDraft = { firstName: "", lastName: "", contacts: [] };

function toDraft(staff: StaffDirectoryEntry): ProfileDraft {
  return {
    firstName: staff.firstName ?? "",
    lastName: staff.lastName ?? "",
    contacts: staff.contacts.map(({ id, kindId, value, comment, isPrimary }) => ({
      id,
      kindId,
      value,
      comment,
      isPrimary,
    })),
  };
}

function keepOnePrimary(contacts: ContactDraft[], preferredId?: string): ContactDraft[] {
  const kinds = new Set(contacts.map((contact) => contact.kindId));
  for (const kindId of kinds) {
    const group = contacts.filter((contact) => contact.kindId === kindId);
    const selected =
      group.find((contact) => contact.id === preferredId && contact.isPrimary) ??
      group.find((contact) => contact.isPrimary) ??
      group[0];
    for (const contact of group) contact.isPrimary = contact.id === selected?.id;
  }
  return contacts;
}

function contactName(contact: StaffContact, kinds: ContactKind[]) {
  return kinds.find((kind) => kind.id === contact.kindId)?.name ?? contact.kindName;
}

export function PersonalProfileSettings() {
  const session = useStaffSession();
  const staffId = session.staff?.staffId ?? null;
  const authenticated = session.status === "authenticated";
  const [loaded, setLoaded] = useState<LoadedProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
  const [validation, setValidation] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saved, setSaved] = useState(false);
  const [identitySyncError, setIdentitySyncError] = useState(false);
  const initialDraft = useRef("");
  const form = useRef<HTMLFormElement>(null);
  const generation = useRef("");
  const currentStaffId = useRef(staffId);
  const writeController = useRef<AbortController | null>(null);
  const saveInProgress = useRef(false);
  const formId = useId();
  currentStaffId.current = staffId;

  useEffect(() => {
    const currentGeneration = `${staffId}:${loadAttempt}`;
    generation.current = currentGeneration;
    const controller = new AbortController();
    setLoaded(null);
    setLoadError(false);
    setLoading(authenticated && staffId !== null);
    setOpen(false);
    setConfirmDiscard(false);
    setSaved(false);
    setIdentitySyncError(false);
    setDraft(emptyDraft);
    setValidation(null);
    setSaveError(false);
    setSaving(false);
    initialDraft.current = "";
    if (!authenticated || !staffId) {
      setLoading(false);
      return () => controller.abort();
    }

    void session
      .request(async (api, signal) => {
        const [profileResponse, kindsResponse] = await Promise.all([
          api.auth.staff.profile.get(apiOptions(signal)),
          api.auth.staff.profile.contactKinds.get(apiOptions(signal)),
        ]);
        const staff = readStaffDirectory([profileResponse])[0];
        if (!staff) throw new Error("Invalid profile response");
        return { staff, contactKinds: readContactKinds(kindsResponse) };
      }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || generation.current !== currentGeneration) return;
        setLoaded(result);
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted || generation.current !== currentGeneration) return;
        setLoadError(true);
        setLoading(false);
      });

    return () => {
      controller.abort();
      writeController.current?.abort();
      saveInProgress.current = false;
    };
  }, [authenticated, staffId, loadAttempt, session.request]);

  function startEdit() {
    if (!loaded) return;
    const nextDraft = toDraft(loaded.staff);
    initialDraft.current = JSON.stringify(nextDraft);
    setDraft(nextDraft);
    setValidation(null);
    setSaveError(false);
    setSaved(false);
    setIdentitySyncError(false);
    setConfirmDiscard(false);
    setOpen(true);
  }

  function requestClose() {
    if (saving) return;
    if (JSON.stringify(draft) !== initialDraft.current) setConfirmDiscard(true);
    else setOpen(false);
  }

  function updateContact(index: number, patch: Partial<ContactDraft>) {
    setDraft((current) => {
      const contacts = current.contacts.map((contact, itemIndex) =>
        itemIndex === index ? { ...contact, ...patch } : { ...contact },
      );
      const updated = contacts[index];
      return { ...current, contacts: keepOnePrimary(contacts, updated?.id) };
    });
  }

  function addContact() {
    const kind = loaded?.contactKinds.find((item) => !item.isArchived);
    if (!kind) return;
    setDraft((current) => {
      const contacts = [
        ...current.contacts.map((item) => ({ ...item })),
        {
          id: uuidv7(),
          kindId: kind.id,
          value: "",
          comment: null,
          isPrimary: !current.contacts.some((item) => item.kindId === kind.id && item.isPrimary),
        },
      ];
      return { ...current, contacts: keepOnePrimary(contacts) };
    });
  }

  function removeContact(index: number) {
    setDraft((current) => ({
      ...current,
      contacts: keepOnePrimary(
        current.contacts
          .filter((_, itemIndex) => itemIndex !== index)
          .map((contact) => ({ ...contact })),
      ),
    }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      saveInProgress.current ||
      !loaded ||
      !staffId ||
      !authenticated ||
      session.status === "offline"
    )
      return;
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
    const normalized = draft.contacts.map((contact) => {
      const original = loaded.staff.contacts.find((item) => item.id === contact.id);
      if (original?.kindId === contact.kindId && original.value === contact.value) return contact;
      const kind = loaded.contactKinds.find((item) => item.id === contact.kindId);
      const value = kind && normalizeContactValue(kind.format, kind.conversion, contact.value);
      return value ? { ...contact, value } : undefined;
    });
    if (normalized.some((contact) => contact === undefined)) {
      setValidation(
        "Проверьте значения контактов: укажите ссылку, @имя или номер с международным кодом согласно виду.",
      );
      return;
    }

    setValidation(null);
    setSaveError(false);
    saveInProgress.current = true;
    setSaving(true);
    const accountId = staffId;
    const controller = new AbortController();
    writeController.current = controller;
    const payload = {
      firstName: draft.firstName.trim(),
      lastName: draft.lastName.trim(),
      contacts: normalized
        .filter((contact): contact is ContactDraft => contact !== undefined)
        .map((contact) => ({
          ...contact,
          value: contact.value.trim(),
          comment: contact.comment?.trim() || null,
        })),
    };
    try {
      await session.mutate(async (api, signal) => {
        await api.auth.staff.profile.put(payload, apiOptions(signal));
      }, controller.signal);
      if (currentStaffId.current !== accountId || controller.signal.aborted) return;
      const kindsById = new Map(loaded.contactKinds.map((kind) => [kind.id, kind]));
      const nextStaff: StaffDirectoryEntry = {
        ...loaded.staff,
        firstName: payload.firstName || null,
        lastName: payload.lastName || null,
        contacts: payload.contacts.map((contact) => {
          const kind = kindsById.get(contact.kindId);
          const previous = loaded.staff.contacts.find((item) => item.id === contact.id);
          const icon = kind?.icon ?? previous?.icon;
          const conversion = kind?.conversion ?? previous?.conversion;
          return {
            id: contact.id,
            kindId: contact.kindId,
            kindName: kind?.name ?? previous?.kindName ?? "Контакт",
            format: kind?.format ?? previous?.format ?? "link",
            ...(icon === undefined ? {} : { icon }),
            ...(conversion === undefined ? {} : { conversion }),
            value: contact.value,
            comment: contact.comment,
            isPrimary: contact.isPrimary,
          };
        }),
      };
      setLoaded((current) => (current ? { ...current, staff: nextStaff } : current));
      setOpen(false);
      setSaved(true);
      initialDraft.current = JSON.stringify({
        firstName: payload.firstName,
        lastName: payload.lastName,
        contacts: payload.contacts,
      });
      try {
        await session.synchronizeIdentity(controller.signal);
      } catch {
        if (!controller.signal.aborted && currentStaffId.current === accountId)
          setIdentitySyncError(true);
      }
    } catch {
      if (!controller.signal.aborted && currentStaffId.current === accountId) setSaveError(true);
    } finally {
      saveInProgress.current = false;
      if (writeController.current === controller) writeController.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const activeKinds = loaded?.contactKinds.filter((kind) => !kind.isArchived) ?? [];
  const offline = session.status === "offline";
  const profile = loaded?.staff;

  return (
    <section className={styles.section} aria-labelledby={`${formId}-heading`}>
      <div className={styles.heading}>
        <div>
          <h2 id={`${formId}-heading`}>Профиль</h2>
          <p>Ваше имя и контактные данные</p>
        </div>
        {profile ? (
          <PaperTooltip title="Изменить профиль">
            <PaperButton
              iconOnly
              aria-label="Изменить профиль"
              icon={<Icon name="edit" />}
              variant="primary"
              onClick={startEdit}
            />
          </PaperTooltip>
        ) : null}
      </div>

      {offline ? <p className={styles.notice}>Профиль доступен при подключении к сети.</p> : null}
      {loading ? (
        <p role="status" aria-live="polite" aria-busy="true">
          Загружаем профиль…
        </p>
      ) : null}
      {loadError ? (
        <div className={styles.error} role="alert">
          <span>Не удалось загрузить профиль.</span>
          <PaperTooltip title="Повторить загрузку профиля" disabled={offline}>
            <PaperButton
              iconOnly
              aria-label="Повторить загрузку профиля"
              icon={<Icon name="refresh" />}
              onClick={() => setLoadAttempt((attempt) => attempt + 1)}
              disabled={offline}
            />
          </PaperTooltip>
        </div>
      ) : null}
      {profile ? (
        <div className={styles.details}>
          <div>
            <span>Имя</span>
            <strong>{profile.firstName || "Не указано"}</strong>
          </div>
          <div>
            <span>Фамилия</span>
            <strong>{profile.lastName || "Не указана"}</strong>
          </div>
          <div className={styles.contactList}>
            <span>Контакты</span>
            {profile.contacts.length ? (
              <ul>
                {profile.contacts.map((contact) => {
                  const kind = contactName(contact, loaded.contactKinds);
                  const label = `${kind}: ${contact.value}`;
                  const href = contactHref(contact);
                  const icon = <Icon name={readContactIcon(contact.icon, contact.format)} />;
                  return (
                    <li key={contact.id}>
                      <PaperTooltip title={kind}>
                        <span className={styles.contactIcon} role="img" aria-label={kind}>
                          {icon}
                        </span>
                      </PaperTooltip>
                      {href ? (
                        <a
                          className={styles.contactAction}
                          href={href}
                          aria-label={label}
                          {...(/^https?:/.test(href)
                            ? { target: "_blank", rel: "noopener noreferrer" }
                            : {})}
                        >
                          {contact.value}
                        </a>
                      ) : (
                        <span>{contact.value}</span>
                      )}
                      {contact.isPrimary && <span className={styles.primary}>Основной</span>}
                      {contact.comment && (
                        <span className={styles.contactComment}>{contact.comment}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <strong>Не указаны</strong>
            )}
          </div>
          {saved ? (
            <div className={styles.success} role="status">
              <p>Профиль сохранён.</p>
              {identitySyncError ? <p>Имя в шапке пока не обновилось.</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <PaperDrawer
        title="Изменить профиль"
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
              disabled={offline}
              onClick={() => form.current?.requestSubmit()}
            >
              Сохранить
            </PaperButton>
          </div>
        }
      >
        {offline ? <p className={styles.notice}>Для сохранения подключитесь к сети.</p> : null}
        <form ref={form} className={styles.form} onSubmit={save}>
          <label className={recordStyles.field} htmlFor={`${formId}-first-name`}>
            <span>Имя</span>
            <PaperInput
              id={`${formId}-first-name`}
              autoComplete="given-name"
              value={draft.firstName}
              disabled={saving || offline}
              onChange={(event) =>
                setDraft((current) => ({ ...current, firstName: event.target.value }))
              }
            />
          </label>
          <label className={recordStyles.field} htmlFor={`${formId}-last-name`}>
            <span>Фамилия</span>
            <PaperInput
              id={`${formId}-last-name`}
              autoComplete="family-name"
              value={draft.lastName}
              disabled={saving || offline}
              onChange={(event) =>
                setDraft((current) => ({ ...current, lastName: event.target.value }))
              }
            />
          </label>
          <section className={styles.contacts} aria-label="Контакты">
            <div className={styles.contactHeading}>
              <h3>Контакты</h3>
              <PaperTooltip
                title="Добавить контакт"
                disabled={!activeKinds.length || saving || offline}
              >
                <PaperButton
                  iconOnly
                  aria-label="Добавить контакт"
                  icon={<Icon name="plus" />}
                  disabled={!activeKinds.length || saving || offline}
                  onClick={addContact}
                />
              </PaperTooltip>
            </div>
            {draft.contacts.length === 0 ? <p>Контакты можно добавить позже.</p> : null}
            {draft.contacts.map((contact, index) => {
              const currentKind = loaded?.contactKinds.find((kind) => kind.id === contact.kindId);
              const options =
                loaded?.contactKinds
                  .filter((kind) => !kind.isArchived || kind.id === contact.kindId)
                  .map((kind) => ({ value: kind.id, label: kind.name })) ?? [];
              return (
                <div className={styles.contact} key={contact.id}>
                  <label className={recordStyles.field} htmlFor={`${formId}-${contact.id}-kind`}>
                    <span>Вид контакта</span>
                    <PaperSelect
                      id={`${formId}-${contact.id}-kind`}
                      aria-label={`Вид контакта ${index + 1}`}
                      value={contact.kindId}
                      options={options}
                      disabled={saving || offline}
                      onValueChange={(kindId) => updateContact(index, { kindId })}
                    />
                  </label>
                  <label className={recordStyles.field} htmlFor={`${formId}-${contact.id}-value`}>
                    <span>Значение</span>
                    <PaperInput
                      id={`${formId}-${contact.id}-value`}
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
                      disabled={saving || offline}
                      onChange={(event) => updateContact(index, { value: event.target.value })}
                    />
                  </label>
                  <label className={recordStyles.field} htmlFor={`${formId}-${contact.id}-comment`}>
                    <span>Комментарий</span>
                    <PaperInput
                      id={`${formId}-${contact.id}-comment`}
                      value={contact.comment ?? ""}
                      disabled={saving || offline}
                      onChange={(event) =>
                        updateContact(index, { comment: event.target.value || null })
                      }
                    />
                  </label>
                  <div className={styles.contactActions}>
                    <label>
                      <input
                        type="radio"
                        name={`${formId}-primary-${contact.kindId}`}
                        checked={contact.isPrimary}
                        disabled={!contact.kindId || saving || offline}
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
                        disabled={saving || offline}
                        onClick={() => removeContact(index)}
                      />
                    </PaperTooltip>
                  </div>
                </div>
              );
            })}
          </section>
          {validation ? <p role="alert">{validation}</p> : null}
          {saveError ? (
            <p className={styles.error} role="alert">
              Не удалось сохранить профиль. Проверьте подключение и попробуйте ещё раз.
            </p>
          ) : null}
        </form>
      </PaperDrawer>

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
                setOpen(false);
              }}
            >
              Отказаться
            </PaperButton>
          </div>
        }
      >
        <p>Введённые изменения профиля будут потеряны.</p>
      </PaperDialog>
    </section>
  );
}
