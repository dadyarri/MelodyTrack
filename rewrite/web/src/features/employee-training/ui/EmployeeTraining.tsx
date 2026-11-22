import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useErrorNotification } from "@/shared/ui/notifications";
import { PaperButton, PaperDialog } from "@/shared/ui/paper";
import { createProgress, type TrainingProgress } from "../model/progress";
import { loadTrainingProgress, saveTrainingProgress } from "../model/storage";
import styles from "./employee-training.module.css";

interface TourStep {
  title: string;
  text: string;
  selector: string;
  page?: "clients";
}

const shellSteps: TourStep[] = [
  {
    title: "Рабочие разделы",
    text: "Здесь находятся доступные рабочие разделы. На телефоне меню открывается кнопкой с тремя полосками.",
    selector: "#desktop-app-navigation, button[aria-label='Открыть меню']",
  },
  {
    title: "Профиль сотрудника",
    text: "Меню профиля открывает настройки внешнего вида и завершение сеанса. Запустить этот гайд повторно можно из этого же меню.",
    selector: "button[aria-label^='Меню пользователя']",
  },
  {
    title: "Рабочая область",
    text: "Содержание меняется при переходе между разделами. Внутри доступных страниц кнопка помощи открывает текстовую инструкцию.",
    selector: "#main-content h1",
  },
];

const clientSteps: TourStep[] = [
  {
    title: "Поиск клиентов",
    text: "Введите части фамилии, имени или отчества в любом порядке. Поиск сначала показывает точные совпадения. Если их нет, постепенно увеличивает допуск опечаток и останавливается на ближайших результатах. Контакты в поиске не участвуют.",
    selector: '[data-guide-target="client-directory"] input[type="search"]',
    page: "clients",
  },
  {
    title: "Фильтры списка",
    text: "Фильтры сужают список по выбранным условиям. Их можно сочетать, а сброс возвращает полный список.",
    selector: '[data-guide-target="client-filters"]',
    page: "clients",
  },
  {
    title: "Сортировка таблицы",
    text: "Кнопка со стрелкой в заголовке столбца включает сортировку по возрастанию. Повторное нажатие меняет направление, третье убирает столбец из сортировки. Можно выбрать несколько столбцов: номер у стрелки показывает их приоритет. Отключённая стрелка означает, что сортировка пока недоступна.",
    selector: '[data-guide-target="client-directory"] thead button:not(:disabled)',
    page: "clients",
  },
  {
    title: "ФИО",
    text: "Фамилия, имя и отчество клиента. Нажмите имя или строку, чтобы открыть карточку с профилем и контактами.",
    selector: '[data-guide-target="client-directory"] th[data-column="name"]',
    page: "clients",
  },
  {
    title: "Статус",
    text: "Метка «Архив» обозначает архивную карточку. У клиентов в работе ячейка пустая. Этапы отношений с клиентом здесь пока не отображаются.",
    selector: '[data-guide-target="client-directory"] th[data-column="status"]',
    page: "clients",
  },
  {
    title: "Последняя запись",
    text: "Здесь будет последнее занятие, которое посетил клиент, включая консультации. Пока история занятий не подключена, вместо даты показан прочерк.",
    selector: '[data-guide-target="client-directory"] th[data-column="lastAttended"]',
    page: "clients",
  },
  {
    title: "Следующая запись",
    text: "Поле ближайшей предстоящей записи клиента. Сейчас данные расписания ещё не подключены, поэтому показан прочерк.",
    selector: '[data-guide-target="client-directory"] th[data-column="nextAppointment"]',
    page: "clients",
  },
  {
    title: "Баланс",
    text: "Поле баланса клиента. Пока платежи не подключены, показан прочерк: он означает отсутствие данных, а не нулевой баланс.",
    selector: '[data-guide-target="client-directory"] th[data-column="balance"]',
    page: "clients",
  },
  {
    title: "Добавление клиента",
    text: "Эта кнопка начинает создание карточки. Гайд показывает назначение элемента и не выполняет операции с данными.",
    selector: '[data-guide-target="client-create"]',
    page: "clients",
  },
  {
    title: "Открытие карточки",
    text: "Кнопка с карточкой открывает профиль и контакты клиента. То же действие доступно по нажатию на ФИО или строку таблицы.",
    selector:
      '[data-guide-target="client-directory"] tbody > tr[data-row-id]:first-child button[title="Открыть карточку"]',
    page: "clients",
  },
  {
    title: "Изменение карточки",
    text: "Карандаш открывает форму редактирования профиля и контактов. Кнопка доступна сотрудникам с правом изменения клиентов.",
    selector:
      '[data-guide-target="client-directory"] tbody > tr[data-row-id]:first-child button[title="Изменить карточку"]',
    page: "clients",
  },
  {
    title: "Звонок клиенту",
    text: "Телефон открывает приложение для звонка на основной номер клиента. Кнопка появляется при наличии телефонного контакта.",
    selector: '[data-guide-target="client-directory"] tbody > tr[data-row-id] a[title="Позвонить"]',
    page: "clients",
  },
  {
    title: "Письмо клиенту",
    text: "Конверт открывает почтовое приложение с основным адресом клиента. Кнопка появляется при наличии электронной почты.",
    selector:
      '[data-guide-target="client-directory"] tbody > tr[data-row-id] a[title="Написать письмо"]',
    page: "clients",
  },
  {
    title: "Помощь по странице",
    text: "Кнопка с вопросительным знаком открывает текстовую инструкцию по списку клиентов. К ней можно вернуться в любой момент.",
    selector: '[data-guide-target="client-directory"] button[aria-label="Помощь"]',
    page: "clients",
  },
  {
    title: "Обновление списка",
    text: "Кнопка с круговой стрелкой повторно загружает список с выбранными поиском, фильтрами и сортировкой.",
    selector: '[data-guide-target="client-directory"] button[aria-label="Обновить"]',
    page: "clients",
  },
];

interface TrainingContextValue {
  progress: TrainingProgress | null;
  ready: boolean;
  active: boolean;
  storageAvailable: boolean;
  openGuide: () => void;
  openClientGuide: () => void;
}

const TrainingContext = createContext<TrainingContextValue | null>(null);

export function useEmployeeTraining(): TrainingContextValue {
  const value = useContext(TrainingContext);
  if (!value) throw new Error("EmployeeTrainingProvider is required.");
  return value;
}

/** Only mount for an authenticated staff identity; never for a client identity. */
export function EmployeeTrainingProvider({
  staffId,
  canUseClientDirectory = false,
  children,
}: {
  staffId: string;
  canUseClientDirectory?: boolean;
  children: ReactNode;
}) {
  return (
    <AccountTraining key={staffId} staffId={staffId} canUseClientDirectory={canUseClientDirectory}>
      {children}
    </AccountTraining>
  );
}

function AccountTraining({
  staffId,
  canUseClientDirectory,
  children,
}: {
  staffId: string;
  canUseClientDirectory: boolean;
  children: ReactNode;
}) {
  const [progress, setProgress] = useState<TrainingProgress | null>(null);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [storageError, setStorageError] = useState<"load" | "save" | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [autoPending, setAutoPending] = useState(false);
  const [resolvedClientSteps, setResolvedClientSteps] = useState<TourStep[] | null>(null);
  const [articleOpen, setArticleOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null);
  const [guidePosition, setGuidePosition] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);
  const current = useRef<TrainingProgress | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const canPersist = useRef(true);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const navigate = useNavigate();
  const location = useLocation();
  const visibleGuide = guideOpen && progress !== null;
  const steps = canUseClientDirectory
    ? [...shellSteps, ...(resolvedClientSteps ?? clientSteps)]
    : shellSteps;
  const step = steps[stepIndex];

  useErrorNotification(
    storageError
      ? storageError === "load"
        ? "Не удалось загрузить сохранённый прогресс гайда."
        : "Не удалось сохранить прогресс гайда."
      : null,
    { title: "Ошибка локального хранилища" },
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    loadTrainingProgress(staffId, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        current.current = loaded;
        setProgress(loaded);
        if (!loaded.guide.completed && !loaded.guide.deferred) {
          setStepIndex(loaded.guide.step);
          setAutoPending(true);
        }
        setStorageError(null);
        setStorageAvailable(true);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        canPersist.current = false;
        setStorageAvailable(false);
        setStorageError("load");
        const fallback = createProgress(staffId);
        current.current = fallback;
        setProgress(fallback);
        setAutoPending(true);
      });
    return () => controller.abort();
  }, [staffId]);

  useEffect(() => {
    if (!autoPending) return;
    const tryStart = () => {
      if (document.querySelector("[role='dialog']")) return;
      setGuideOpen(true);
      setAutoPending(false);
    };
    tryStart();
    const observer = new MutationObserver(tryStart);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    return () => observer.disconnect();
  }, [autoPending]);

  function update(change: (previous: TrainingProgress) => TrainingProgress) {
    const previous = current.current;
    const controller = lifetime.current;
    if (!previous || !controller || controller.signal.aborted) return;
    const next = change(previous);
    current.current = next;
    setProgress(next);
    if (!canPersist.current) return;
    writes.current = writes.current
      .then(async () => {
        if (controller.signal.aborted) return;
        await saveTrainingProgress(next, controller.signal);
        if (!controller.signal.aborted) {
          setStorageAvailable(true);
          setStorageError(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setStorageAvailable(false);
          setStorageError("save");
        }
      });
  }

  useEffect(() => {
    if (!visibleGuide || !step?.page) return;
    if (location.pathname !== "/clients") navigate("/clients");
  }, [visibleGuide, step, location.pathname, navigate]);

  useEffect(() => {
    if (!visibleGuide || !canUseClientDirectory || location.pathname !== "/clients") {
      setResolvedClientSteps(null);
      return;
    }
    const resolveSteps = () => {
      const directory = document.querySelector<HTMLElement>(
        '[data-guide-target="client-directory"]',
      );
      if (!directory || directory.querySelector('[aria-busy="true"]')) return;
      const isVisible = (selector: string) =>
        [...directory.querySelectorAll<HTMLElement>(selector)].some((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            getComputedStyle(element).visibility !== "hidden" &&
            !element.matches(":disabled, [aria-disabled='true']")
          );
        });
      const nextSteps = clientSteps.filter((candidate) => isVisible(candidate.selector));
      setResolvedClientSteps((previous) =>
        previous?.length === nextSteps.length &&
        previous.every((candidate, index) => candidate === nextSteps[index])
          ? previous
          : nextSteps,
      );
    };
    resolveSteps();
    const observer = new MutationObserver(resolveSteps);
    observer.observe(document.getElementById("main-content") ?? document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    return () => observer.disconnect();
  }, [visibleGuide, canUseClientDirectory, location.pathname]);

  useEffect(() => {
    if (visibleGuide && stepIndex >= steps.length) {
      setStepIndex(Math.max(0, steps.length - 1));
    }
  }, [visibleGuide, stepIndex, steps.length]);

  useEffect(() => {
    if (!visibleGuide || !step) {
      setTargetRect(null);
      return;
    }
    let frame = 0;
    const updateTarget = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const target = [...document.querySelectorAll<HTMLElement>(step.selector)].find(
          (element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.visibility !== "hidden" &&
              !element.matches(":disabled, [aria-disabled='true']")
            );
          },
        );
        if (!target) {
          setTargetRect(null);
          setGuidePosition(null);
          return;
        }
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
        const rect = target.getBoundingClientRect();
        setTargetRect(rect);
        const gap = 16;
        const width = Math.min(520, window.innerWidth - 32);
        const height = Math.min(360, window.innerHeight * 0.55);
        const fitsRight = rect.right + gap + width <= window.innerWidth - 16;
        const fitsLeft = rect.left - gap - width >= 16;
        const left = fitsRight
          ? rect.right + gap
          : fitsLeft
            ? rect.left - gap - width
            : Math.max(16, Math.min(window.innerWidth - width - 16, rect.left));
        const top =
          fitsRight || fitsLeft
            ? Math.max(16, Math.min(window.innerHeight - height - 16, rect.top))
            : rect.bottom + gap + height <= window.innerHeight - 16
              ? rect.bottom + gap
              : Math.max(16, rect.top - height - gap);
        setGuidePosition({ left, top, maxHeight: height });
      });
    };
    updateTarget();
    const observer = new MutationObserver(updateTarget);
    observer.observe(document.getElementById("main-content") ?? document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    window.addEventListener("resize", updateTarget);
    window.addEventListener("scroll", updateTarget, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", updateTarget);
      window.removeEventListener("scroll", updateTarget, true);
    };
  }, [visibleGuide, step]);

  function openGuide() {
    setStepIndex(0);
    setGuideOpen(true);
  }

  function resumeGuide() {
    setStepIndex(Math.min(progress?.guide.step ?? 0, steps.length - 1));
    setGuideOpen(true);
  }

  function deferGuide() {
    if (progress && !progress.guide.completed) {
      update((record) => ({
        ...record,
        guide: { ...record.guide, deferred: true, step: stepIndex },
      }));
    }
    setGuideOpen(false);
  }

  function finishGuide() {
    if (progress) {
      update((record) => ({
        ...record,
        guide: { ...record.guide, completed: true },
      }));
    }
    setGuideOpen(false);
  }

  const value: TrainingContextValue = {
    progress,
    ready: progress !== null && !autoPending,
    active: visibleGuide,
    storageAvailable,
    openGuide,
    openClientGuide: () => setArticleOpen(true),
  };

  return (
    <TrainingContext.Provider value={value}>
      {progress ? (
        <div inert={visibleGuide}>{children}</div>
      ) : (
        <div className={styles.loading} role="status" aria-live="polite">
          <span className={styles.spinner} aria-hidden="true" />
          <span>Загрузка…</span>
        </div>
      )}
      {visibleGuide && step && (
        <>
          {targetRect && (
            <div
              className={styles.spotlight}
              aria-hidden="true"
              style={{
                left: `${targetRect.left - 4}px`,
                top: `${targetRect.top - 4}px`,
                width: `${targetRect.width + 8}px`,
                height: `${targetRect.height + 8}px`,
              }}
            />
          )}
          <PaperDialog
            className={styles.guideDialog}
            transparentBackdrop
            popupStyle={{
              inset: "auto",
              left: guidePosition?.left ?? 16,
              top: guidePosition?.top ?? 16,
              right: "auto",
              bottom: "auto",
              transform: "none",
              maxHeight: guidePosition?.maxHeight ?? "min(55dvh, 360px)",
            }}
            title={step.title}
            open
            onClose={deferGuide}
            footer={
              <>
                <PaperButton onClick={deferGuide}>Отложить</PaperButton>
                <PaperButton
                  variant="primary"
                  onClick={() => {
                    if (stepIndex + 1 < steps.length) {
                      const nextStep = stepIndex + 1;
                      setStepIndex(nextStep);
                      update((record) => ({
                        ...record,
                        guide: { ...record.guide, step: nextStep },
                      }));
                    } else finishGuide();
                  }}
                >
                  {stepIndex + 1 < steps.length ? "Далее" : "Завершить"}
                </PaperButton>
              </>
            }
          >
            <p>{step.text}</p>
            {!targetRect && (
              <p className={styles.targetNote}>Элемент появится, когда страница загрузится.</p>
            )}
            <p className={styles.stepCount}>
              Шаг {stepIndex + 1} из {steps.length}
            </p>
          </PaperDialog>
        </>
      )}
      {progress && !visibleGuide && progress.guide.deferred && !progress.guide.completed && (
        <div className={styles.resume}>
          <PaperButton variant="primary" onClick={resumeGuide}>
            Продолжить гайд
          </PaperButton>
        </div>
      )}
      <PaperDialog
        title="Список клиентов · инструкция"
        open={articleOpen}
        onClose={() => setArticleOpen(false)}
        footer={<PaperButton onClick={() => setArticleOpen(false)}>Закрыть</PaperButton>}
      >
        <div className={styles.article}>
          <section>
            <h3>Поиск и фильтры</h3>
            <p>
              Введите части фамилии, имени или отчества в любом порядке. Лишние пробелы и регистр не
              влияют на поиск, «е» и «ё» равнозначны. Если точных совпадений нет, поиск допускает
              сначала одну опечатку, затем увеличивает допуск до первого непустого результата в
              пределах четверти длины введённых слов. В словах короче четырёх букв опечатки не
              допускаются. Телефоны, почта и другие контакты в поиске не участвуют. Фильтры статуса
              и источника можно сочетать. После изменения условий список начинается с первой
              страницы.
            </p>
          </section>
          <section>
            <h3>Сортировка</h3>
            <p>
              Нажмите кнопку со стрелкой в заголовке столбца. Повторное нажатие меняет направление,
              третье убирает столбец из сортировки. Можно выбрать несколько столбцов: номер у
              стрелки обозначает приоритет. Смена сортировки возвращает список на первую страницу.
            </p>
          </section>
          <section>
            <h3>Поля таблицы</h3>
            <p>
              ФИО открывает карточку клиента. В статусе метка «Архив» обозначает архивную карточку;
              у клиентов в работе ячейка пустая. Последняя запись предназначена для последнего
              посещённого занятия, следующая — для ближайшей предстоящей записи. Баланс предназначен
              для суммы на счету клиента. Пока занятия и платежи не подключены, эти три поля
              содержат прочерки. Прочерк не означает нулевой баланс.
            </p>
          </section>
          <section>
            <h3>Кнопки действий</h3>
            <p>
              В строке клиента кнопка карточки открывает профиль, карандаш — редактирование при
              наличии права изменения, телефон — звонок на основной номер, конверт — письмо на
              основной адрес. Контактные кнопки появляются при наличии соответствующего контакта.
              Кнопка добавления над таблицей открывает новую карточку, круговая стрелка обновляет
              список с текущими условиями, вопросительный знак открывает эту инструкцию.
            </p>
          </section>
          <section>
            <h3>Карточка клиента</h3>
            <p>
              Нажмите имя, чтобы открыть панель с профилем и контактами. Сотрудник с эффективным
              правом записи может создать или изменить имя, фамилию, дату рождения, источник и
              контакты. Имя, фамилия и источник обязательны; список контактов может быть пустым. Для
              каждого используемого вида контакта укажите один основной. При удалении основного
              контакта выберите замену. Совпадение телефона или почты покажет предупреждение, но не
              блокирует сохранение.
            </p>
          </section>
          <section>
            <h3>Состояние и заметки</h3>
            <p>
              «В работе» и «Архив» описывают состояние работы клиента. Фильтр только меняет список,
              он не архивирует карточку и не восстанавливает её. Архивирование пока недоступно до
              переноса проверок зависимостей расписания и финансов. Восстановление архивной карточки
              не возвращает отозванный доступ.
            </p>
            <p>
              Заметки и их историю видят сотрудники с соответствующим эффективным правом. Если при
              сохранении обнаружен конфликт с более новой серверной версией, сначала загрузите её и
              повторите изменение.
            </p>
          </section>
        </div>
      </PaperDialog>
    </TrainingContext.Provider>
  );
}
