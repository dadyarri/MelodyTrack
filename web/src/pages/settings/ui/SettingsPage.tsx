import { Tabs } from "@base-ui/react/tabs";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { PersonalProfileSettings } from "@/features/edit-own-profile";
import { useEmployeeTraining } from "@/features/employee-training";
import { SecuritySettings } from "@/features/manage-security";
import type { Appearance } from "@/shared/lib/appearance";
import { Icon } from "@/shared/ui/Icon";
import { PaperButton, PaperDialog, PaperTooltip } from "@/shared/ui/paper";
import layout from "@/shared/ui/record-layout/record-layout.module.css";
import { WorkingSchedulePanel } from "@/widgets/working-schedules";
import styles from "./settings.module.css";

export function SettingsPage({
  appearance,
  onToggleAppearance,
}: {
  appearance: Appearance;
  onToggleAppearance: () => void;
}) {
  const training = useEmployeeTraining();
  const [helpOpen, setHelpOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const tab =
    requestedTab === "security" || requestedTab === "preferences" || requestedTab === "schedule"
      ? requestedTab
      : "profile";

  return (
    <div className={layout.page} data-guide-target="settings-page">
      <header className={layout.heading}>
        <h1>Настройки</h1>
        <PaperTooltip title="Помощь">
          <PaperButton
            iconOnly
            data-guide-target="settings-help"
            aria-label="Помощь"
            icon={<Icon name="help" />}
            onClick={() => setHelpOpen(true)}
          />
        </PaperTooltip>
      </header>

      <Tabs.Root
        value={tab}
        onValueChange={(value) => {
          const next = new URLSearchParams(searchParams);
          next.set("tab", String(value));
          setSearchParams(next, { replace: true });
        }}
        className={styles.tabs}
      >
        <Tabs.List className={styles.tabList} aria-label="Разделы настроек">
          <Tabs.Tab value="profile" className={styles.tab} data-guide-target="settings-profile-tab">
            Профиль
          </Tabs.Tab>
          <Tabs.Tab
            value="schedule"
            className={styles.tab}
            data-guide-target="settings-schedule-tab"
          >
            График
          </Tabs.Tab>
          <Tabs.Tab
            value="security"
            className={styles.tab}
            data-guide-target="settings-security-tab"
          >
            Безопасность
          </Tabs.Tab>
          <Tabs.Tab value="preferences" className={styles.tab}>
            Предпочтения
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="profile" className={styles.panel} keepMounted>
          <PersonalProfileSettings />
        </Tabs.Panel>
        <Tabs.Panel value="schedule" className={styles.panel}>
          <WorkingSchedulePanel />
        </Tabs.Panel>
        <Tabs.Panel value="security" className={styles.panel} keepMounted>
          <SecuritySettings />
        </Tabs.Panel>
        <Tabs.Panel value="preferences" className={styles.panel} keepMounted>
          <section className={styles.section} aria-labelledby="settings-preferences-title">
            <div className={styles.sectionHeading}>
              <div>
                <h2 id="settings-preferences-title">Предпочтения</h2>
                <p>Настройте вид приложения и откройте справку.</p>
              </div>
            </div>
            <div className={styles.preferenceActions}>
              <PaperButton
                icon={<Icon name={appearance === "light" ? "moon" : "sun"} />}
                onClick={onToggleAppearance}
              >
                {appearance === "light" ? "Включить тёмную тему" : "Включить светлую тему"}
              </PaperButton>
              <PaperButton icon={<Icon name="book" />} onClick={training.openGuide}>
                Гайд по приложению
              </PaperButton>
            </div>
          </section>
        </Tabs.Panel>
      </Tabs.Root>

      <PaperDialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="Настройки: краткая справка"
        footer={<PaperButton onClick={() => setHelpOpen(false)}>Закрыть</PaperButton>}
      >
        <div className={styles.helpContent}>
          <section>
            <h2>Профиль</h2>
            <p>
              На вкладке «Профиль» можно обновить свои личные данные и контакты. Средства входа и
              сеансы находятся на вкладке «Безопасность», тема и общий гайд — в «Предпочтениях».
              Собственные рабочие часы и заявки доступны на вкладке «График».
            </p>
          </section>
          <section>
            <h2>Пароль</h2>
            <p>
              Задайте пароль или замените существующий. При первой настройке старый пароль не нужен.
            </p>
          </section>
          <section>
            <h2>Аутентификатор и второй фактор</h2>
            <p>
              Отсканируйте QR-код приложением-аутентификатором или вручную введите секрет, затем
              подтвердите настройку одноразовым кодом. Секрет и коды остаются только в памяти
              страницы.
            </p>
          </section>
          <section>
            <h2>Ключи доступа</h2>
            <p>
              Сначала подготовьте регистрацию, затем сразу нажмите «Создать ключ доступа» и
              подтвердите действие системным хранилищем. Для passkey нужен защищённый контекст:
              HTTPS или localhost. Перед удалением последнего пригодного ключа добавьте другой
              способ входа.
            </p>
          </section>
          <section>
            <h2>Сеансы</h2>
            <p>
              Завершите отдельный сеанс или выйдите везде. Завершение текущего сеанса закроет доступ
              на этом устройстве.
            </p>
          </section>
        </div>
      </PaperDialog>
    </div>
  );
}
