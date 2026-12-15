import { QRCodeSVG } from "qrcode.react";
import { type ComponentProps, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useStaffSession } from "@/entities/session";
import type { applicationApi } from "@/shared/api";
import { createPasskeyRegistration, supportsPasskeys } from "@/shared/lib/passkeys";
import { Icon, type IconName } from "@/shared/ui/Icon";
import { useErrorNotification } from "@/shared/ui/notifications";
import {
  PaperButton,
  PaperConfirm,
  PaperInput,
  PaperPasswordInput,
  PaperTooltip,
} from "@/shared/ui/paper";
import type { SecurityProfile, SecuritySession } from "../api/securityApi";
import {
  beginAuthenticator,
  beginPasskey,
  changePassword,
  completePasskey,
  confirmAuthenticator,
  disableAuthenticator,
  getSecurity,
  removePasskey,
  revokeSession,
  setSecondFactor,
} from "../api/securityApi";
import styles from "./security-settings.module.css";

type SecurityApi = ReturnType<typeof applicationApi>;

function SecurityAction({
  label,
  iconName,
  ...props
}: ComponentProps<typeof PaperButton> & {
  label: string;
  iconName: IconName;
}) {
  return (
    <PaperTooltip title={label} disabled={Boolean(props.disabled || props.loading)}>
      <PaperButton iconOnly {...props} aria-label={label} icon={<Icon name={iconName} />} />
    </PaperTooltip>
  );
}

const dateTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Дата не указана" : date.toLocaleString();
};

const sessionLabel = (session: SecuritySession) =>
  session.isCurrent ? "Это устройство" : "Другой сеанс";

export function SecuritySettings() {
  const { staff, status, request, mutate, endRevokedSession } = useStaffSession();
  const staffId = staff?.staffId;
  const [profile, setProfile] = useState<SecurityProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordsVisible, setPasswordsVisible] = useState(false);
  const [savedPassword, setSavedPassword] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ challenge: string; secret: string } | null>(null);
  const [authenticatorCode, setAuthenticatorCode] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [passkeyOptions, setPasskeyOptions] = useState<{
    challenge: string;
    optionsJson: string;
  } | null>(null);
  const activeRequests = useRef(new Set<AbortController>());

  const newController = useCallback(() => {
    const controller = new AbortController();
    activeRequests.current.add(controller);
    return controller;
  }, []);

  const loadProfile = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const next = await request((api, requestSignal) => getSecurity(api, requestSignal), signal);
        if (!signal.aborted) setProfile(next);
      } catch (cause) {
        if (!signal.aborted)
          setError(
            cause instanceof Error ? cause.message : "Не удалось загрузить настройки безопасности.",
          );
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [request],
  );

  useEffect(() => {
    setProfile(null);
    setSetup(null);
    setPasskeyOptions(null);
    setOldPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPasswordsVisible(false);
    setSavedPassword(null);
    setAuthenticatorCode("");
    setDisableCode("");
    setBusy(false);
    if (status !== "authenticated" || !staffId) {
      setLoading(false);
      return;
    }
    const controller = newController();
    void loadProfile(controller.signal).finally(() => activeRequests.current.delete(controller));
    return () => {
      for (const activeController of activeRequests.current) activeController.abort();
      activeRequests.current.clear();
    };
  }, [loadProfile, newController, staffId, status]);

  useEffect(
    () => () => {
      for (const controller of activeRequests.current) controller.abort();
      activeRequests.current.clear();
    },
    [],
  );

  useErrorNotification(error, { title: "Не удалось обновить настройки безопасности" });

  const runMutation = useCallback(
    async (action: (api: SecurityApi, signal: AbortSignal) => Promise<void>, success: string) => {
      if (status !== "authenticated" || busy) return false;
      setBusy(true);
      setError(null);
      const controller = newController();
      try {
        await mutate((api, signal) => action(api, signal), controller.signal);
        if (controller.signal.aborted) return false;
        toast.success(success);
        return true;
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Не удалось выполнить изменение.");
        return false;
      } finally {
        activeRequests.current.delete(controller);
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [busy, mutate, newController, status],
  );

  const refresh = useCallback(async () => {
    if (status !== "authenticated") return;
    const controller = newController();
    try {
      await loadProfile(controller.signal);
    } finally {
      activeRequests.current.delete(controller);
    }
  }, [loadProfile, newController, status]);

  const savePassword = async () => {
    if (newPassword !== confirmPassword) {
      setError("Новые пароли не совпадают.");
      return;
    }
    if (newPassword.length < 8) {
      setError("Пароль должен содержать не менее 8 символов.");
      return;
    }
    const submittedPassword = newPassword;
    const changed = await runMutation(
      (api, signal) =>
        changePassword(
          api,
          { ...(profile?.hasPassword ? { oldPassword } : {}), newPassword },
          signal,
        ),
      "Пароль сохранён.",
    );
    if (changed) {
      setSavedPassword(submittedPassword);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordsVisible(false);
      await refresh();
    }
  };

  const startAuthenticator = async () => {
    if (status !== "authenticated" || busy) return;
    const controller = newController();
    setBusy(true);
    setError(null);
    try {
      const result = await mutate(
        (api, signal) => beginAuthenticator(api, signal),
        controller.signal,
      );
      if (!controller.signal.aborted) setSetup(result);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "Не удалось начать настройку аутентификатора.",
        );
    } finally {
      activeRequests.current.delete(controller);
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const confirmSetup = async () => {
    if (!setup) return;
    const pending = setup;
    setSetup(null);
    setAuthenticatorCode("");
    const changed = await runMutation(
      (api, signal) =>
        confirmAuthenticator(
          api,
          { challenge: pending.challenge, code: authenticatorCode },
          signal,
        ),
      "Аутентификатор подключён.",
    );
    if (changed) {
      await refresh();
    }
  };

  const disableTotp = async () => {
    const changed = await runMutation(
      (api, signal) => disableAuthenticator(api, disableCode, signal),
      "Аутентификатор отключён.",
    );
    if (changed) {
      setDisableCode("");
      await refresh();
    }
  };

  const preparePasskey = async () => {
    if (status !== "authenticated" || busy) return;
    const controller = newController();
    setBusy(true);
    setError(null);
    try {
      const result = await mutate((api, signal) => beginPasskey(api, signal), controller.signal);
      if (!controller.signal.aborted) setPasskeyOptions(result);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Не удалось подготовить ключ доступа.");
    } finally {
      activeRequests.current.delete(controller);
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const createPasskey = () => {
    if (!passkeyOptions || status !== "authenticated" || busy) return;
    const prepared = passkeyOptions;
    const controller = newController();
    setBusy(true);
    setError(null);
    // Call WebAuthn synchronously inside this click handler for Safari's user-gesture requirement.
    const registration = createPasskeyRegistration(passkeyOptions.optionsJson, controller.signal);
    void registration
      .then(async (response) => {
        if (controller.signal.aborted) return;
        try {
          // The one-time challenge is discarded once completion is sent, even on an ambiguous failure.
          setPasskeyOptions(null);
          await mutate(
            (api, signal) =>
              completePasskey(api, { challenge: prepared.challenge, response }, signal),
            controller.signal,
          );
          if (controller.signal.aborted) return;
          toast.success("Ключ доступа добавлен.");
          await loadProfile(controller.signal);
        } catch (cause) {
          if (!controller.signal.aborted)
            setError(cause instanceof Error ? cause.message : "Не удалось сохранить ключ доступа.");
        } finally {
          activeRequests.current.delete(controller);
          if (!controller.signal.aborted) setBusy(false);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Не удалось создать ключ доступа.");
        activeRequests.current.delete(controller);
        if (!controller.signal.aborted) setBusy(false);
      });
  };

  const removeCredential = async (credentialId: string, close: () => void) => {
    const changed = await runMutation(
      (api, signal) => removePasskey(api, credentialId, signal),
      "Ключ доступа удалён.",
    );
    if (changed) {
      close();
      await refresh();
    }
  };

  const revoke = async (sessionId: string | null, close: () => void) => {
    const changed = await runMutation(
      (api, signal) => revokeSession(api, sessionId, signal),
      "Сеанс завершён.",
    );
    if (!changed) return;
    close();
    if (
      sessionId === null ||
      profile?.sessions.some((session) => session.id === sessionId && session.isCurrent)
    ) {
      endRevokedSession();
      return;
    }
    await refresh();
  };

  const updateSecondFactor = async (enabled: boolean) => {
    const changed = await runMutation(
      (api, signal) => setSecondFactor(api, enabled, signal),
      "Настройка второго фактора сохранена.",
    );
    if (changed) await refresh();
  };

  const teacher = staff?.role === "teacher";
  const canDisableAuthenticator = Boolean(
    profile && (teacher || (profile.hasPassword && profile.passkeys.length > 0)),
  );
  const canEnableSecondFactor = Boolean(
    profile &&
      (profile.authenticatorEnabled || (profile.hasPassword && profile.passkeys.length > 0)),
  );
  const canRemovePasskey = () => {
    if (!profile) return false;
    if (profile.passkeys.length > 1) return true;
    return (
      profile.hasPassword &&
      (profile.authenticatorEnabled || (teacher && !profile.secondFactorEnabled))
    );
  };
  const passkeysSupported = supportsPasskeys();
  const activeSessions = profile?.sessions.filter((session) => !session.revoked) ?? [];

  if (status === "offline")
    return (
      <section className={styles.section} aria-labelledby="security-title">
        <h2 id="security-title">Безопасность</h2>
        <p role="status">Настройки безопасности доступны после подключения к сети.</p>
      </section>
    );

  return (
    <section className={styles.section} aria-labelledby="security-title">
      <div className={styles.heading}>
        <div>
          <h2 id="security-title">Безопасность</h2>
          <p>Пароль, подтверждение входа, ключи доступа и активные сеансы.</p>
        </div>
      </div>

      {loading && !profile ? (
        <p role="status">Загружаем настройки безопасности…</p>
      ) : profile ? (
        <div className={styles.content} aria-busy={loading}>
          <section className={styles.card} aria-labelledby="password-title">
            <h3 id="password-title">Пароль</h3>
            {savedPassword !== null ? (
              <div className={styles.form}>
                <p role="status">
                  Пароль изменён. Сохраните его в менеджере паролей перед закрытием.
                </p>
                <label htmlFor="security-saved-password">
                  Сохранённый пароль
                  <PaperPasswordInput
                    id="security-saved-password"
                    value={savedPassword}
                    readOnly
                    autoComplete="off"
                    toggleLabel="сохранённый пароль"
                  />
                </label>
                <SecurityAction
                  label="Готово, скрыть сохранённый пароль"
                  iconName="check"
                  onClick={() => setSavedPassword(null)}
                />
              </div>
            ) : (
              <>
                <p>
                  {profile.hasPassword
                    ? "Пароль настроен. Для замены подтвердите текущий пароль."
                    : "Пароль ещё не добавлен."}
                </p>
                <form
                  id="change-password-form"
                  className={styles.form}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void savePassword();
                  }}
                >
                  <label htmlFor="password-username">
                    Логин
                    <PaperInput
                      id="password-username"
                      name="username"
                      autoComplete="username"
                      value={staff?.login ?? ""}
                      readOnly
                    />
                  </label>
                  {profile.hasPassword && (
                    <label htmlFor="current-password">
                      Текущий пароль
                      <PaperPasswordInput
                        id="current-password"
                        name="current-password"
                        autoComplete="current-password"
                        disabled={busy}
                        required
                        value={oldPassword}
                        onChange={(event) => setOldPassword(event.target.value)}
                      />
                    </label>
                  )}
                  <label htmlFor="new-password">
                    Новый пароль
                    <PaperPasswordInput
                      id="new-password"
                      name="new-password"
                      autoComplete="new-password"
                      toggleLabel="новый пароль и повтор"
                      visible={passwordsVisible}
                      onVisibilityChange={setPasswordsVisible}
                      disabled={busy}
                      required
                      minLength={8}
                      maxLength={1024}
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                    />
                  </label>
                  <label htmlFor="confirm-new-password">
                    Повторите новый пароль
                    <PaperPasswordInput
                      id="confirm-new-password"
                      name="confirm-new-password"
                      autoComplete="new-password"
                      toggleLabel="новый пароль и повтор"
                      visible={passwordsVisible}
                      onVisibilityChange={setPasswordsVisible}
                      disabled={busy}
                      required
                      minLength={8}
                      maxLength={1024}
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                    />
                  </label>
                  <SecurityAction
                    type="submit"
                    label={profile.hasPassword ? "Изменить пароль" : "Добавить пароль"}
                    iconName="check"
                    variant="primary"
                    loading={busy}
                    disabled={
                      !newPassword || !confirmPassword || (profile.hasPassword && !oldPassword)
                    }
                  />
                </form>
              </>
            )}
          </section>

          <section className={styles.card} aria-labelledby="factor-title">
            <h3 id="factor-title">Второй фактор</h3>
            <p>
              {profile.authenticatorEnabled
                ? "Аутентификатор подключён."
                : teacher
                  ? "Для преподавателя второй фактор можно включить по желанию."
                  : "Для вашей роли второй фактор обязателен."}
            </p>
            {teacher && (
              <label className={styles.toggle}>
                <input
                  type="checkbox"
                  checked={profile.secondFactorEnabled}
                  disabled={busy || !canEnableSecondFactor || profile.authenticatorEnabled}
                  onChange={(event) => void updateSecondFactor(event.target.checked)}
                />
                <span>Требовать второй фактор при входе</span>
              </label>
            )}
            {profile.authenticatorEnabled ? (
              <div className={styles.form}>
                <label htmlFor="security-disable-authenticator-code">
                  Код из приложения-аутентификатора
                  <PaperInput
                    id="security-disable-authenticator-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={disableCode}
                    onChange={(event) => setDisableCode(event.target.value)}
                  />
                </label>
                <SecurityAction
                  label="Отключить аутентификатор"
                  iconName="trash"
                  variant="danger"
                  onClick={() => void disableTotp()}
                  loading={busy}
                  disabled={!disableCode || !canDisableAuthenticator}
                />
                {!canDisableAuthenticator && (
                  <p className={styles.hint}>
                    Сначала добавьте пароль и ключ доступа, чтобы сохранить обязательную защиту.
                  </p>
                )}
              </div>
            ) : setup ? (
              <div className={styles.setup}>
                <p>
                  Добавьте этот код в приложение-аутентификатор и подтвердите подключение кодом из
                  приложения.
                </p>
                <div className={styles.qr}>
                  <QRCodeSVG
                    value={`otpauth://totp/MelodyTrack:${encodeURIComponent(staff?.login ?? "staff")}?secret=${encodeURIComponent(setup.secret)}&issuer=MelodyTrack`}
                    size={176}
                  />
                </div>
                <p className={styles.secretLabel}>
                  Если QR-код не сканируется, введите секрет вручную:
                </p>
                <code className={styles.secret}>{setup.secret}</code>
                <label htmlFor="security-confirm-authenticator-code">
                  Код подтверждения
                  <PaperInput
                    id="security-confirm-authenticator-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={authenticatorCode}
                    onChange={(event) => setAuthenticatorCode(event.target.value)}
                  />
                </label>
                <div className={styles.actions}>
                  <SecurityAction
                    label="Подтвердить подключение"
                    iconName="check"
                    variant="primary"
                    onClick={() => void confirmSetup()}
                    loading={busy}
                    disabled={!authenticatorCode}
                  />
                  <SecurityAction
                    label="Отменить подключение"
                    iconName="close"
                    onClick={() => {
                      setSetup(null);
                      setAuthenticatorCode("");
                    }}
                  />
                </div>
              </div>
            ) : (
              <SecurityAction
                label="Подключить аутентификатор"
                iconName="plus"
                onClick={() => void startAuthenticator()}
                loading={busy}
              />
            )}
          </section>

          <section className={styles.card} aria-labelledby="passkeys-title">
            <div className={styles.heading}>
              <div>
                <h3 id="passkeys-title">Ключи доступа</h3>
              </div>
              {!passkeyOptions && (
                <SecurityAction
                  label="Добавить ключ"
                  iconName="plus"
                  onClick={() => void preparePasskey()}
                  loading={busy}
                  disabled={!passkeysSupported}
                />
              )}
            </div>
            {!passkeysSupported && (
              <p className={styles.hint}>
                Для создания ключа нужен защищённый контекст браузера (HTTPS или localhost).
              </p>
            )}
            {passkeyOptions && (
              <div className={styles.actions}>
                <SecurityAction
                  label="Создать ключ доступа"
                  iconName="lock"
                  variant="primary"
                  onClick={createPasskey}
                  loading={busy}
                />
                <SecurityAction
                  label="Отменить создание ключа"
                  iconName="close"
                  onClick={() => setPasskeyOptions(null)}
                  disabled={busy}
                />
              </div>
            )}
            {profile.passkeys.length ? (
              <ul className={styles.list}>
                {profile.passkeys.map((credentialId, index) => (
                  <li key={credentialId} className={styles.listItem}>
                    <span>Ключ доступа {index + 1}</span>
                    <PaperConfirm
                      trigger={
                        <PaperButton
                          iconOnly
                          aria-label={`Удалить ключ доступа ${index + 1}`}
                          icon={<Icon name="trash" />}
                          variant="danger"
                          disabled={!canRemovePasskey()}
                        />
                      }
                      title="Удалить ключ доступа?"
                      confirmLabel="Удалить ключ"
                      loading={busy}
                      disabled={!canRemovePasskey()}
                      tooltip={
                        canRemovePasskey()
                          ? "Удалить ключ доступа"
                          : "Добавьте и настройте другое средство входа или подтверждения."
                      }
                      onConfirm={(close) => void removeCredential(credentialId, close)}
                    >
                      Если ключ нужен для входа или обязательного второго фактора, сначала добавьте
                      другой способ подтверждения.
                    </PaperConfirm>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Ключи доступа пока не добавлены.</p>
            )}
          </section>

          <section className={styles.card} aria-labelledby="sessions-title">
            <div className={styles.heading}>
              <div>
                <h3 id="sessions-title">Сеансы</h3>
              </div>
              <PaperConfirm
                trigger={
                  <PaperButton
                    icon={<Icon name="logout" />}
                    variant="danger"
                    disabled={activeSessions.length === 0}
                  >
                    Выйти везде
                  </PaperButton>
                }
                title="Завершить все сеансы?"
                confirmLabel="Выйти везде"
                loading={busy}
                onConfirm={(close) => void revoke(null, close)}
              >
                Все сеансы будут завершены, включая этот. Для продолжения потребуется войти снова.
              </PaperConfirm>
            </div>
            {activeSessions.length ? (
              <ul className={styles.sessions}>
                {activeSessions.map((session) => (
                  <li key={session.id} className={styles.session}>
                    <div>
                      <strong>{sessionLabel(session)}</strong>
                      <span>Создан: {dateTime(session.createdAt)}</span>
                      <span>Действует до: {dateTime(session.refreshExpiresAt)}</span>
                    </div>
                    <PaperConfirm
                      trigger={
                        <PaperButton
                          iconOnly
                          aria-label={`Завершить сеанс: ${sessionLabel(session)}`}
                          icon={<Icon name="logout" />}
                          variant="danger"
                        />
                      }
                      tooltip="Завершить сеанс"
                      title={
                        session.isCurrent ? "Завершить текущий сеанс?" : "Завершить этот сеанс?"
                      }
                      confirmLabel="Завершить"
                      loading={busy}
                      onConfirm={(close) => void revoke(session.id, close)}
                    >
                      {session.isCurrent
                        ? "Вы выйдете из аккаунта на этом устройстве."
                        : "На этом устройстве доступ к аккаунту будет прекращён."}
                    </PaperConfirm>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Активных сеансов нет.</p>
            )}
          </section>
        </div>
      ) : (
        <p>
          Не удалось загрузить настройки.{" "}
          <SecurityAction
            label="Повторить загрузку настроек безопасности"
            iconName="refresh"
            onClick={() => void refresh()}
          />
        </p>
      )}
    </section>
  );
}
