import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { LoadingState } from "@/shared/ui/loading";
import { useErrorNotification } from "@/shared/ui/notifications";
import { PaperButton, PaperDialog } from "@/shared/ui/paper";
import { createProgress, type TrainingProgress } from "../model/progress";
import { loadTrainingProgress, saveTrainingProgress } from "../model/storage";
import styles from "./employee-training.module.css";

interface TourStep {
  title: string;
  text: string;
  selector: string;
  page?:
    | "clients"
    | "payments"
    | "vacations"
    | "working-schedules"
    | "calendar"
    | "client-sources"
    | "contact-kinds"
    | "expense-categories"
    | "rooms"
    | "services"
    | "settings"
    | "users";
}

const shellSteps: TourStep[] = [
  {
    title: "Рабочие разделы",
    text: "Здесь находятся доступные рабочие разделы. На телефоне меню открывается кнопкой с тремя полосками.",
    selector: "#desktop-app-navigation, button[aria-label='Открыть меню']",
  },
  {
    title: "Профиль сотрудника",
    text: "Меню профиля открывает настройки личных данных, безопасности, внешнего вида и завершение сеанса. Запустить этот гайд повторно можно из этого же меню.",
    selector: "button[aria-label^='Меню пользователя']",
  },
  {
    title: "Центр уведомлений",
    text: "Кнопка в верхней панели открывает личные уведомления. Счётчик показывает непрочитанные события. Без сети открывается сохранённый список, а доступные действия показаны в карточках.",
    selector: '[data-guide-target="staff-notifications"]',
  },
  {
    title: "Рабочая область",
    text: "Содержание меняется при переходе между разделами. Внутри доступных страниц кнопка помощи открывает текстовую инструкцию.",
    selector: "#main-content h1",
  },
];

const calendarWeekStep: TourStep = {
  title: "Календарь занятий",
  text: "Календарь показывает неделю. Суперпользователь и администратор могут включать фильтры; преподаватель видит только собственные занятия.",
  selector: '[data-guide-target="calendar-week"]',
  page: "calendar",
};
const calendarHelpStep: TourStep = {
  title: "Справка по календарю",
  text: "Помощь открывает инструкцию по просмотру расписания, созданию занятия и очереди сохранённых команд.",
  selector: '[data-guide-target="calendar-help"]',
  page: "calendar",
};

const settingsSteps: TourStep[] = [
  {
    title: "Личные настройки",
    text: "На вкладке «Профиль» каждый сотрудник может изменить собственные имя, фамилию и контакты. Рядом со значением контакта показана иконка его типа; основной контакт отмечен бейджем. Роль и логин в этой форме не меняются.",
    selector: '[data-guide-target="settings-profile-tab"]',
    page: "settings",
  },
  {
    title: "Средства входа",
    text: "Откройте вкладку «Безопасность», чтобы добавить первый пароль, настроить аутентификатор, ключи доступа или завершить активные сеансы. Старый пароль нужен только для смены существующего. Создание ключа требует HTTPS или localhost. На вкладке «Предпочтения» находятся тема и повторный запуск гайда.",
    selector: '[data-guide-target="settings-security-tab"]',
    page: "settings",
  },
  {
    title: "Справка по настройкам",
    text: "Кнопка помощи объясняет личные данные, средства входа и завершение сеансов. Чтение справки не завершает этот гайд.",
    selector: '[data-guide-target="settings-help"]',
    page: "settings",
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
    text: "Последнее посещённое занятие клиента, включая консультации, в пределах вашего доступа к расписанию. Нажмите дату, чтобы открыть занятие. Кнопка в заголовке сортирует список по этой дате.",
    selector: '[data-guide-target="client-directory"] th[data-column="lastAttended"]',
    page: "clients",
  },
  {
    title: "Следующая запись",
    text: "Ближайшая будущая запланированная запись в пределах вашего доступа к расписанию. Дата открывает занятие; кнопка в заголовке меняет сортировку. При отсутствии записи показан прочерк.",
    selector: '[data-guide-target="client-directory"] th[data-column="nextAppointment"]',
    page: "clients",
  },
  {
    title: "Баланс",
    text: "Поле показывает общий актуальный баланс: зелёный бейдж означает положительный остаток, красный — отрицательный, нейтральный — нулевой. Наведите указатель или сфокусируйте бейдж, чтобы увидеть суммы по услугам. Если баланс недоступен, подсказка объясняет причину.",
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
    text: "Кнопка с карточкой открывает профиль, контакты и доступные вам платежи клиента. То же действие доступно по нажатию на ФИО или строку таблицы.",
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
  {
    title: "Финансовая история клиента",
    text: "Здесь показаны три последних платежа с услугой, известными условиями и датой по Москве. Полный список доступен на странице платежей.",
    selector: '[data-guide-target="client-payments"]',
    page: "clients",
  },
  {
    title: "Перенос баланса между услугами",
    text: "Нажмите «Перенести баланс», чтобы открыть дочернее окно. Выберите услугу с положительным остатком, клиента-получателя и целевую услугу. Перенос можно рассчитать по количеству занятий по текущей обычной цене или указать сумму вручную. Администратор добавляет комментарий, суперпользователь — по желанию. Без сети команда сохранится на устройстве и будет отмечена ожидающей до подтверждения сервера.",
    selector: '[data-guide-target="client-balance-transfers"]',
    page: "clients",
  },
  {
    title: "Внесение платежа",
    text: "Нажмите «Внести платёж», чтобы открыть дочернее окно. Выберите услугу, количество занятий и дату в форме. Цена и итог рассчитываются по тарифу на эту дату. Сейчас доступна обычная оплата без скидки и без долга по выбранной услуге. Архивного клиента сначала восстановите.",
    selector: '[data-guide-target="payment-create"]',
    page: "clients",
  },
];

const paymentSteps: TourStep[] = [
  {
    title: "Внесение платежа",
    text: "Нажмите «Внести платёж», выберите клиента, услугу, количество и дату. Без сети изменение сохраняется на устройстве и отправляется после восстановления связи.",
    selector: '[data-guide-target="payment-create"]',
    page: "payments",
  },
  {
    title: "Поиск платежей",
    text: "Найдите платежи по фамилии, имени или отчеству клиента.",
    selector: '[data-guide-target="payments-page"] input[type="search"]',
    page: "payments",
  },
  {
    title: "Фильтры истории",
    text: "По умолчанию выбран текущий месяц по Москве. Уточните услугу и даты или сбросьте фильтры. Начальная и конечная даты включаются.",
    selector: '[data-guide-target="payments-filters"]',
    page: "payments",
  },
  {
    title: "История платежей",
    text: "Здесь отображаются дата по Москве, клиент, услуга, сумма и комментарий платежа. История включает архивных клиентов.",
    selector: '[data-guide-target="payments-list"]',
    page: "payments",
  },
  {
    title: "Исправление платежа",
    text: "Откройте редактор платежа. При смене услуги, количества или даты сумма пересчитывается по тарифу на выбранную дату.",
    selector: '[data-guide-target="payment-edit"]',
    page: "payments",
  },
  {
    title: "Удаление платежа",
    text: "Удаление доступно по отдельному праву и требует подтверждения. Операция записывается в аудит.",
    selector: '[data-guide-target="payment-delete"]',
    page: "payments",
  },
  {
    title: "Помощь и обновление",
    text: "Откройте текстовую инструкцию или запросите историю повторно.",
    selector: '[data-guide-target="payments-page"] button[aria-label="Обновить"]',
    page: "payments",
  },
];

const vacationSteps: TourStep[] = [
  {
    title: "Создание отпуска или заявки",
    text: "Создание находится на выбранной вкладке. Форма открывается справа; укажите точный период и обязательный комментарий, затем проверьте предпросмотр.",
    selector: '[data-guide-target="vacations-create"]',
    page: "vacations",
  },
  {
    title: "Список отпусков",
    text: "Заявки, отпуска сотрудников и отпуска клиентов находятся на отдельных вкладках. Нажмите строку, чтобы открыть сведения и комментарий в боковой панели.",
    selector: '[data-guide-target="vacations-list"]',
    page: "vacations",
  },
  {
    title: "Помощь по отпускам",
    text: "Инструкция описывает создание, согласование и влияние отпуска на расписание.",
    selector: '[data-guide-target="vacations-help"]',
    page: "vacations",
  },
];

const vacationRequestSteps: TourStep[] = [
  {
    title: "Заявки на отпуск",
    text: "Пока заявка ожидает решения, сотрудник может исправить или отозвать её. Отклонённую заявку нужно создать заново.",
    selector: '[data-guide-target="vacation-requests"]',
    page: "vacations",
  },
];

const workingScheduleSteps: TourStep[] = [
  {
    title: "Мой график",
    text: "Здесь настраиваются часы по дням недели, выходные и отдельные даты. Заявку можно изменить или отозвать, пока она ожидает решения.",
    selector: '[data-guide-target="working-schedules-own"]',
    page: "working-schedules",
  },
  {
    title: "Заявки на график",
    text: "Здесь показаны ваши заявки. Суперпользователь открывает график и заявки каждого сотрудника кнопкой календаря в справочнике пользователей. Проверка конфликтов занятий пока недоступна, поэтому согласование и прямое применение выключены.",
    selector: '[data-guide-target="working-schedules-requests"]',
    page: "working-schedules",
  },
  {
    title: "Помощь по графикам",
    text: "Инструкция объясняет интервалы, выходные, исключения дат и перерывы.",
    selector: '[data-guide-target="working-schedules-help"]',
    page: "working-schedules",
  },
];

const expenseCategorySteps: TourStep[] = [
  {
    title: "Категории расходов",
    text: "Категория помогает группировать расходы. Список можно искать по названию, сортировать и просматривать по страницам.",
    selector: '[data-guide-target="catalogue-page"] h1',
    page: "expense-categories",
  },
  {
    title: "Добавить категорию",
    text: "Открывает боковую форму с названием категории. Незавершённый ввод сохраняется в черновике.",
    selector: '[data-guide-target="catalogue-create"]',
    page: "expense-categories",
  },
  {
    title: "Изменить категорию",
    text: "Карандаш открывает редактирование названия. Сохранённое изменение попадает в очередь и отправляется при подключении.",
    selector: '[data-guide-action="edit"]',
    page: "expense-categories",
  },
  {
    title: "Удалить категорию",
    text: "Удалить можно только категорию, которая никогда не использовалась в расходах. Для удаления нужно подтверждение.",
    selector: '[data-guide-action="delete"]',
    page: "expense-categories",
  },
  {
    title: "Обновить категории",
    text: "Загружает актуальный список. При отсутствии связи доступны ранее загруженные данные.",
    selector: '[data-guide-target="catalogue-refresh"]',
    page: "expense-categories",
  },
  {
    title: "Помощь по категориям",
    text: "Открывает инструкцию по действиям, черновикам и очереди изменений.",
    selector: '[data-guide-target="catalogue-help"]',
    page: "expense-categories",
  },
];

const roomSteps: TourStep[] = [
  {
    title: "Помещения",
    text: "Справочник показывает активные помещения. В списке можно искать, сортировать и открывать архив.",
    selector: '[data-guide-target="catalogue-page"] h1',
    page: "rooms",
  },
  {
    title: "Добавить помещение",
    text: "У помещения есть название и необязательный комментарий. Незавершённая форма хранится в черновике.",
    selector: '[data-guide-target="catalogue-create"]',
    page: "rooms",
  },
  {
    title: "Архивировать помещение",
    text: "Архивирование снимает помещение с будущих занятий и действующих серий. Эти занятия остаются без помещения.",
    selector: '[data-guide-action="archive"]',
    page: "rooms",
  },
  {
    title: "Восстановить помещение",
    text: "Восстановление не возвращает снятые назначения. При совпадении активного названия его можно изменить в этой же форме.",
    selector: '[data-guide-action="restore"]',
    page: "rooms",
  },
  {
    title: "Помощь по помещениям",
    text: "Открывает инструкцию по архиву, восстановлению и работе без сети.",
    selector: '[data-guide-target="catalogue-help"]',
    page: "rooms",
  },
];

const usersSteps: TourStep[] = [
  {
    title: "Пользователи",
    text: "Здесь показаны зарегистрированные сотрудники. Список можно искать, сортировать и просматривать по страницам.",
    selector: '[data-guide-target="users-page"] h1',
    page: "users",
  },
  {
    title: "Поиск сотрудников",
    text: "Введите часть имени, фамилии или логина, чтобы найти сотрудника.",
    selector: '[data-guide-target="users-table"] input[type="search"]',
    page: "users",
  },
  {
    title: "Роль и доступ",
    text: "В таблице показаны роль и состояние доступа. Изменения применяются сразу.",
    selector: '[data-guide-target="users-table"] [data-column="role"]',
    page: "users",
  },
  {
    title: "Действия сотрудника",
    text: "Здесь можно изменить роль или заблокировать и восстановить доступ.",
    selector: '[data-guide-target="users-table"] [data-column="actions"]',
    page: "users",
  },
  {
    title: "Приглашение",
    text: "Приглашение задаёт роль. Сотрудник сам выберет логин при регистрации по полученной ссылке.",
    selector: '[data-guide-target="users-invite"]',
    page: "users",
  },
  {
    title: "Помощь и обновление",
    text: "Кнопка помощи открывает инструкцию, а круговая стрелка загружает свежий список.",
    selector: '[data-guide-target="users-help"]',
    page: "users",
  },
];

const serviceSteps: TourStep[] = [
  {
    title: "Справочник услуг",
    text: "Услуга задаёт название и длительность для новых занятий и серий. Уже созданные занятия и серии сохраняют свои параметры.",
    selector: '[data-guide-target="services-page"] h1',
    page: "services",
  },
  {
    title: "Название услуги",
    text: "Обычное название обязательно. Публичное название необязательно: если его не задать, используется обычное.",
    selector: '[data-guide-target="services-table"] [data-column="name"]',
    page: "services",
  },
  {
    title: "Длительность",
    text: "Барабанами часов и минут можно выбрать от 5 минут до 12 ч 55 мин с шагом 5 минут. Для новой услуги по умолчанию установлено 60 минут.",
    selector: '[data-guide-target="services-table"] [data-column="duration"]',
    page: "services",
  },
  {
    title: "Консультация",
    text: "Консультация отмечается отдельным флагом и бесплатна. Включить флаг можно при текущей нулевой цене; прежние цены сохраняются. Нулевая цена сама по себе не делает услугу консультацией.",
    selector: '[data-guide-target="services-create"]',
    page: "services",
  },
  {
    title: "Изменить услугу",
    text: "Изменение названия, публичного названия или длительности влияет на новые занятия и серии. Ранее созданные сохраняют прежние параметры.",
    selector: '[data-guide-action="edit"]',
    page: "services",
  },
  {
    title: "Назначить цену",
    text: "Новая цена действует с текущего момента или с будущей даты. Начало действия в прошлом запрещено; сохранённые записи истории цен не переписываются.",
    selector: '[data-guide-action="price"]',
    page: "services",
  },
  {
    title: "История цен",
    text: "Откройте историю, чтобы увидеть цены услуги и даты начала их действия. У клиента может сохраняться оплаченный остаток по прежней цене.",
    selector: '[data-guide-action="history"]',
    page: "services",
  },
  {
    title: "Архив услуг",
    text: "Архивируйте услугу кнопкой в строке с подтверждением. Выберите архивные или все услуги, чтобы восстановить запись. История и цены сохраняются.",
    selector: '[data-guide-target="services-table"] [aria-label="Состояние услуг"]',
    page: "services",
  },
  {
    title: "Работа без сети",
    text: "Доступен ранее загруженный список. Черновики сохраняются на устройстве, а подтверждённые изменения отправляются из очереди после подключения. При конфликте проверьте актуальные данные и разберите спорную команду.",
    selector: '[data-guide-target="services-table"]',
    page: "services",
  },
  {
    title: "Обновить услуги",
    text: "Повторно загружает актуальный список с сервера.",
    selector: '[data-guide-target="services-refresh"]',
    page: "services",
  },
  {
    title: "Помощь по услугам",
    text: "Открывает инструкцию по параметрам услуг, ценам, черновикам и очереди изменений.",
    selector: '[data-guide-target="services-help"]',
    page: "services",
  },
];

const catalogueTitles = {
  "client-sources": "Источники клиентов",
  "contact-kinds": "Виды контактов",
  "expense-categories": "Категории расходов",
  rooms: "Помещения",
  services: "Услуги",
  users: "Пользователи",
};

const catalogueSteps: TourStep[] = [
  {
    title: "Источники клиентов",
    text: "В источниках хранится канал, через который клиент пришёл в компанию. Ссылка на уже используемый источник сохраняется за карточками.",
    selector: '[data-guide-target="catalogue-page"] h1',
    page: "client-sources",
  },
  {
    title: "Название источника",
    text: "Название показывается в карточке клиента при выборе источника.",
    selector: '[data-guide-target="catalogue-table"] [data-column="name"]',
    page: "client-sources",
  },
  {
    title: "Действия с источником",
    text: "В строке можно изменить название или удалить источник, если он ещё не связан с клиентами.",
    selector: '[data-guide-target="catalogue-table"] [data-column="actions"]',
    page: "client-sources",
  },
  {
    title: "Добавить источник",
    text: "Открывает форму создания источника клиента.",
    selector: '[data-guide-target="catalogue-create"]',
    page: "client-sources",
  },
  {
    title: "Изменить источник",
    text: "Карандаш открывает форму изменения названия источника.",
    selector: '[data-guide-action="edit"]',
    page: "client-sources",
  },
  {
    title: "Удалить источник",
    text: "Удаление доступно только пока источник не связан с клиентами.",
    selector: '[data-guide-action="delete"]',
    page: "client-sources",
  },
  {
    title: "Обновить источники",
    text: "Повторно загружает актуальный список с сервера.",
    selector: '[data-guide-target="catalogue-refresh"]',
    page: "client-sources",
  },
  {
    title: "Помощь по источникам",
    text: "Открывает текстовую инструкцию по полям и действиям на странице.",
    selector: '[data-guide-target="catalogue-help"]',
    page: "client-sources",
  },
  {
    title: "Виды контактов",
    text: "Здесь задаются названия и форматы контактов, которые можно добавить в карточку клиента.",
    selector: '[data-guide-target="catalogue-page"] h1',
    page: "contact-kinds",
  },
  {
    title: "Название вида контакта",
    text: "Название описывает тип значения: например, личный телефон или рабочая почта.",
    selector: '[data-guide-target="catalogue-table"] [data-column="name"]',
    page: "contact-kinds",
  },
  {
    title: "Формат значения",
    text: "Формат определяет допустимое значение: телефон, электронная почта или ссылка. После использования формат зафиксирован.",
    selector: '[data-guide-target="catalogue-table"] [data-column="format"]',
    page: "contact-kinds",
  },
  {
    title: "Состояние вида контакта",
    text: "Архивный вид нельзя выбрать для нового контакта, но он остаётся в существующих карточках.",
    selector: '[data-guide-target="catalogue-table"] [data-column="state"]',
    page: "contact-kinds",
  },
  {
    title: "Действия с видом контакта",
    text: "Здесь можно изменить название, архивировать или восстановить вид. Удаление доступно только для неиспользованных записей.",
    selector: '[data-guide-target="catalogue-table"] [data-column="actions"]',
    page: "contact-kinds",
  },
  {
    title: "Добавить вид контакта",
    text: "Открывает форму создания вида и выбора формата значения.",
    selector: '[data-guide-target="catalogue-create"]',
    page: "contact-kinds",
  },
  {
    title: "Изменить вид контакта",
    text: "Карандаш открывает форму изменения. Для использованной записи доступно только изменение названия.",
    selector: '[data-guide-action="edit"]',
    page: "contact-kinds",
  },
  {
    title: "Архивировать вид контакта",
    text: "Убирает вид из выбора при создании новых контактов, сохраняя существующие контакты.",
    selector: '[data-guide-action="archive"]',
    page: "contact-kinds",
  },
  {
    title: "Восстановить вид контакта",
    text: "Возвращает архивный вид в список доступных при создании контакта.",
    selector: '[data-guide-action="restore"]',
    page: "contact-kinds",
  },
  {
    title: "Удалить вид контакта",
    text: "Удаление доступно только до первого использования вида.",
    selector: '[data-guide-action="delete"]',
    page: "contact-kinds",
  },
  {
    title: "Обновить виды контактов",
    text: "Повторно загружает актуальный список с сервера.",
    selector: '[data-guide-target="catalogue-refresh"]',
    page: "contact-kinds",
  },
  {
    title: "Помощь по видам контактов",
    text: "Открывает текстовую инструкцию по полям и действиям на странице.",
    selector: '[data-guide-target="catalogue-help"]',
    page: "contact-kinds",
  },
  ...expenseCategorySteps,
  ...serviceSteps,
  ...usersSteps,
];
const allCatalogueSteps = [...catalogueSteps, ...roomSteps];

interface TrainingContextValue {
  progress: TrainingProgress | null;
  ready: boolean;
  active: boolean;
  storageAvailable: boolean;
  openGuide: () => void;
  openClientGuide: () => void;
  openPaymentGuide: () => void;
  openVacationGuide: () => void;
  openWorkingScheduleGuide: () => void;
  openCalendarGuide: () => void;
  openCatalogueGuide: (
    page:
      | "client-sources"
      | "contact-kinds"
      | "expense-categories"
      | "rooms"
      | "services"
      | "users",
  ) => void;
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
  canUsePayments = false,
  canManageCatalogues = false,
  canUseVacations = false,
  canUseVacationRequests = false,
  canUseWorkingSchedules = false,
  canUseCalendar = false,
  canPlanCalendar = false,
  children,
}: {
  staffId: string;
  canUseClientDirectory?: boolean;
  canUsePayments?: boolean;
  canManageCatalogues?: boolean;
  canUseVacations?: boolean;
  canUseVacationRequests?: boolean;
  canUseWorkingSchedules?: boolean;
  canUseCalendar?: boolean;
  canPlanCalendar?: boolean;
  children: ReactNode;
}) {
  return (
    <AccountTraining
      key={staffId}
      staffId={staffId}
      canUseClientDirectory={canUseClientDirectory}
      canUsePayments={canUsePayments}
      canManageCatalogues={canManageCatalogues}
      canUseVacations={canUseVacations}
      canUseVacationRequests={canUseVacationRequests}
      canUseWorkingSchedules={canUseWorkingSchedules}
      canUseCalendar={canUseCalendar}
      canPlanCalendar={canPlanCalendar}
    >
      {children}
    </AccountTraining>
  );
}

function AccountTraining({
  staffId,
  canUseClientDirectory,
  canUsePayments,
  canManageCatalogues,
  canUseVacations,
  canUseVacationRequests,
  canUseWorkingSchedules,
  canUseCalendar,
  canPlanCalendar,
  children,
}: {
  staffId: string;
  canUseClientDirectory: boolean;
  canUsePayments: boolean;
  canManageCatalogues: boolean;
  canUseVacations: boolean;
  canUseVacationRequests: boolean;
  canUseWorkingSchedules: boolean;
  canUseCalendar: boolean;
  canPlanCalendar: boolean;
  children: ReactNode;
}) {
  const [progress, setProgress] = useState<TrainingProgress | null>(null);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [storageError, setStorageError] = useState<"load" | "save" | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [autoPending, setAutoPending] = useState(false);
  const [resolvedClientSteps, setResolvedClientSteps] = useState<TourStep[] | null>(null);
  const [resolvedPaymentSteps, setResolvedPaymentSteps] = useState<TourStep[] | null>(null);
  const [resolvedCatalogueSteps, setResolvedCatalogueSteps] = useState<TourStep[] | null>(null);
  const [articleOpen, setArticleOpen] = useState(false);
  const [articlePage, setArticlePage] = useState<
    "clients" | "payments" | "vacations" | "working-schedules" | "calendar" | "catalogues"
  >("clients");
  const [catalogueArticlePage, setCatalogueArticlePage] = useState<
    "client-sources" | "contact-kinds" | "expense-categories" | "rooms" | "services" | "users"
  >("client-sources");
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
  const steps = [
    ...shellSteps,
    ...(canUseClientDirectory ? (resolvedClientSteps ?? clientSteps) : []),
    ...(canUsePayments ? (resolvedPaymentSteps ?? paymentSteps) : []),
    ...(canUseVacations ? vacationSteps : []),
    ...(canUseVacationRequests ? vacationRequestSteps : []),
    ...(canUseWorkingSchedules ? workingScheduleSteps : []),
    ...(canUseCalendar
      ? [
          calendarWeekStep,
          ...(canPlanCalendar
            ? [
                {
                  title: "Новое разовое занятие",
                  text: "Создайте занятие на одного или двух клиентов. Выберите услугу, преподавателя и начало по московскому времени; длительность подставляется из услуги.",
                  selector: '[data-guide-target="calendar-create"]',
                  page: "calendar" as const,
                },
              ]
            : []),
          calendarHelpStep,
        ]
      : []),
    ...(canManageCatalogues ? (resolvedCatalogueSteps ?? allCatalogueSteps) : []),
    ...settingsSteps,
  ];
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
    const path =
      step.page === "clients"
        ? "/clients"
        : step.page === "calendar"
          ? "/calendar"
          : step.page === "payments"
            ? "/payments"
            : step.page === "vacations"
              ? "/vacations"
              : step.page === "working-schedules"
                ? "/settings?tab=schedule"
                : step.page === "settings"
                  ? "/settings"
                  : `/catalogues/${step.page}`;
    const [pathname, query] = path.split("?");
    if (location.pathname !== pathname || (query && location.search !== `?${query}`))
      navigate(path);
  }, [visibleGuide, step, location.pathname, location.search, navigate]);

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
        [...document.querySelectorAll<HTMLElement>(selector)].some((element) => {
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
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    return () => observer.disconnect();
  }, [visibleGuide, canUseClientDirectory, location.pathname]);

  useEffect(() => {
    if (!visibleGuide || !canUsePayments || location.pathname !== "/payments") {
      setResolvedPaymentSteps(null);
      return;
    }
    const resolve = () => {
      const next = paymentSteps.filter((candidate) =>
        [...document.querySelectorAll<HTMLElement>(candidate.selector)].some((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden"
          );
        }),
      );
      setResolvedPaymentSteps((previous) =>
        previous?.length === next.length &&
        previous.every((candidate, index) => candidate === next[index])
          ? previous
          : next,
      );
    };
    resolve();
    const observer = new MutationObserver(resolve);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    return () => observer.disconnect();
  }, [visibleGuide, canUsePayments, location.pathname]);

  useEffect(() => {
    const page = location.pathname.endsWith("/rooms")
      ? "rooms"
      : location.pathname.endsWith("/expense-categories")
        ? "expense-categories"
        : location.pathname.endsWith("/services")
          ? "services"
          : location.pathname.endsWith("/contact-kinds")
            ? "contact-kinds"
            : location.pathname.endsWith("/users")
              ? "users"
              : "client-sources";
    if (!visibleGuide || !canManageCatalogues || !location.pathname.startsWith("/catalogues/")) {
      setResolvedCatalogueSteps(null);
      return;
    }
    const resolveSteps = () => {
      const candidates = allCatalogueSteps.filter((candidate) => candidate.page === page);
      const nextSteps = candidates.filter((candidate) =>
        [...document.querySelectorAll<HTMLElement>(candidate.selector)].some((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== "hidden" &&
            !element.matches(":disabled, [aria-disabled='true']")
          );
        }),
      );
      setResolvedCatalogueSteps((previous) => {
        const otherPage =
          previous?.filter((candidate) => candidate.page !== page) ??
          allCatalogueSteps.filter((candidate) => candidate.page !== page);
        const resolved = new Set([...otherPage, ...nextSteps]);
        const merged = allCatalogueSteps.filter((candidate) => resolved.has(candidate));
        if (
          previous?.length === merged.length &&
          previous.every((candidate, index) => candidate === merged[index])
        ) {
          return previous;
        }
        return merged;
      });
    };
    resolveSteps();
    const observer = new MutationObserver(resolveSteps);
    observer.observe(document.getElementById("main-content") ?? document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    return () => observer.disconnect();
  }, [visibleGuide, canManageCatalogues, location.pathname]);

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
    openClientGuide: () => {
      setArticlePage("clients");
      setArticleOpen(true);
    },
    openPaymentGuide: () => {
      setArticlePage("payments");
      setArticleOpen(true);
    },
    openVacationGuide: () => {
      setArticlePage("vacations");
      setArticleOpen(true);
    },
    openWorkingScheduleGuide: () => {
      setArticlePage("working-schedules");
      setArticleOpen(true);
    },
    openCalendarGuide: () => {
      setArticlePage("calendar");
      setArticleOpen(true);
    },
    openCatalogueGuide: (page) => {
      setArticlePage("catalogues");
      setCatalogueArticlePage(page);
      setArticleOpen(true);
    },
  };

  return (
    <TrainingContext.Provider value={value}>
      {progress ? (
        <div inert={visibleGuide}>{children}</div>
      ) : (
        <div className={styles.loading}>
          <LoadingState />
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
        title={
          articlePage === "clients"
            ? "Список клиентов · инструкция"
            : articlePage === "payments"
              ? "Платежи · инструкция"
              : articlePage === "vacations"
                ? "Отпуска · инструкция"
                : articlePage === "working-schedules"
                  ? "Графики сотрудников · инструкция"
                  : articlePage === "calendar"
                    ? "Календарь · инструкция"
                    : `${catalogueTitles[catalogueArticlePage]} · инструкция`
        }
        open={articleOpen}
        onClose={() => setArticleOpen(false)}
        footer={<PaperButton onClick={() => setArticleOpen(false)}>Закрыть</PaperButton>}
      >
        {articlePage === "vacations" ? (
          <div className={styles.article}>
            <section>
              <h3>Вкладки и сведения</h3>
              <p>
                Заявки, отпуска сотрудников и отпуска клиентов разделены по вкладкам. Поиск,
                сортировка и страницы работают на сервере. Нажмите строку для просмотра комментария
                и действий в боковой панели. Отпуска клиентов отображаются сразу. Найти человека
                можно по ФИО, а отпуска отфильтровать по статусу «Предстоит», «Идет» или «Завершен»,
                вычисленному по датам. Создание и редактирование также открываются справа.
              </p>
            </section>
            <section>
              <h3>Период и комментарий</h3>
              <p>
                Указывайте точные дату и время начала и окончания по московскому времени
                (Europe/Moscow). Для заявки сотрудника и отпуска клиента обязателен комментарий.
                Перед отправкой проверьте даты и текст.
              </p>
            </section>
            <section>
              <h3>Заявки сотрудника</h3>
              <p>
                Пока заявка ожидает решения, её можно исправить или отозвать. Суперпользователь
                принимает или отклоняет заявку и сохраняет историю решения; при согласовании он
                может скорректировать даты и добавить комментарий. Отклонённую заявку нельзя
                отправить повторно — создайте новую.
              </p>
            </section>
            <section>
              <h3>Отпуска клиента</h3>
              <p>
                Сотрудник с соответствующим правом создаёт отпуск клиента с обязательным
                комментарием. Суперпользователь может создать, изменить или удалить отпуск напрямую.
                Если согласованная заявка меняет существующий отпуск, запись сохраняет свой
                идентификатор.
              </p>
            </section>
            <section>
              <h3>Расписание и согласование</h3>
              <p>
                Перед согласованием система должна проверить занятия, попадающие в период отпуска.
                Если расписание ещё недоступно для предпросмотра, согласование остаётся выключенным.
                Найденные занятия нужно отменить, перенести или изменить преподавателя до решения.
                После этого занятия автоматически не восстанавливаются.
              </p>
            </section>
          </div>
        ) : articlePage === "calendar" ? (
          <div className={styles.article}>
            <section>
              <h3>Неделя и фильтры</h3>
              <p>
                Переключайте недели кнопками рядом с датой. Суперпользователь и администратор могут
                отфильтровать занятия по клиенту, преподавателю, услуге или помещению. При выборе
                клиента календарь отмечает его отпуск; он не блокирует преподавателя для других
                клиентов. Пересекающиеся занятия преподавателя раскрываются нажатием или клавишей
                Enter.
              </p>
            </section>
            <section>
              <h3>Создать разовое занятие</h3>
              <p>
                Выберите одного или двух клиентов, услугу, преподавателя, при необходимости
                помещение и начало по московскому времени. Длительность берётся из выбранной услуги.
                Сервер проверяет доступность и ограничения перед сохранением.
              </p>
            </section>
            <section>
              <h3>Ожидающие команды</h3>
              <p>
                Без сети форма сохраняет команду в защищённой очереди устройства. После подключения
                она отправляется автоматически. При конфликте обновите календарь и повторите команду
                после проверки; состояние очереди не означает, что сервер уже принял занятие.
              </p>
            </section>
          </div>
        ) : articlePage === "working-schedules" ? (
          <div className={styles.article}>
            <section>
              <h3>Дни и интервалы</h3>
              <p>
                Для каждого дня недели укажите один или несколько интервалов либо отметьте
                «Выходной». Начало интервала должно быть раньше окончания в пределах одного дня.
                Часы и перерывы настраиваются в строке своего дня. Ниже, в «Разовых изменениях»,
                можно добавить дату с другими часами, выходным или разовым перерывом.
              </p>
            </section>
            <section>
              <h3>Перерывы и комментарий</h3>
              <p>
                Перерыв можно назначить на день недели или конкретную дату. Для новой или изменяемой
                заявки нужен комментарий. Пока заявка ожидает решения, её можно изменить или
                отозвать.
              </p>
            </section>
            <section>
              <h3>Согласование</h3>
              <p>
                Свой график откройте на вкладке «График» в профиле. Графики и заявки сотрудников
                доступны суперу по кнопке календаря в справочнике пользователей. Заявки
                рассматривает суперпользователь. Пока проверка конфликтов занятий не подключена,
                кнопки одобрения и прямого применения недоступны. Отклонение сопровождается
                обязательной причиной.
              </p>
            </section>
          </div>
        ) : articlePage === "payments" ? (
          <div className={styles.article}>
            <section>
              <h3>Внести платёж</h3>
              <p>
                Нажмите «Внести платёж», найдите и выберите клиента в одном поле. Укажите услугу,
                количество занятий, дату и описание. Сумма рассчитывается по тарифу услуги на дату
                платежа. Внести платёж также можно из карточки клиента.
              </p>
            </section>
            <section>
              <h3>Поиск и фильтры</h3>
              <p>
                Поиск работает по ФИО клиента. Услугу и период оплаты по Москве можно указать
                вместе; начальная и конечная даты включаются. По умолчанию выбран текущий
                календарный месяц. Сброс фильтров очищает период и выбранную услугу.
              </p>
            </section>
            <section>
              <h3>Список</h3>
              <p>
                Список включает платежи клиентов, в том числе архивных. Дата отображается по Москве.
                В строке показаны клиент, услуга, сумма и комментарий. Сортировку по дате, сумме,
                клиенту и услуге можно менять в заголовках, список постраничный.
              </p>
            </section>
            <section>
              <h3>Исправление и удаление</h3>
              <p>
                Редактор позволяет изменить клиента, услугу, количество занятий, дату и описание.
                При изменении услуги, количества или даты сумма пересчитывается по тарифу на
                выбранную дату; изменение только клиента или описания сохраняет исходную сумму.
                Администратор исправляет сегодняшние платежи с обязательным комментарием.
              </p>
              <p>
                Удаление доступно суперпользователю и сотрудникам с персональным разрешением.
                Проверьте платёж в подтверждении перед удалением. Исправления и удаления сохраняются
                в аудите; использованность платежа их не блокирует. Если платёж изменился
                параллельно, обновите его и проверьте данные заново.
              </p>
            </section>
            <section>
              <h3>Актуальность</h3>
              <p>
                Для просмотра нужны права финансового чтения без ограничения области данных и
                периода. Без сети доступны загруженные данные и сохранённые черновики. Создание,
                исправление и удаление сохраняются в очереди на устройстве и отправляются после
                восстановления связи. До подтверждения сервера изменение отмечено как ожидающее
                синхронизации. Отклонённую команду можно повторить или отменить в списке
                синхронизации.
              </p>
            </section>
          </div>
        ) : articlePage === "clients" ? (
          <div className={styles.article}>
            <section>
              <h3>Поиск и фильтры</h3>
              <p>
                Введите части фамилии, имени или отчества в любом порядке. Лишние пробелы и регистр
                не влияют на поиск, «е» и «ё» равнозначны. Если точных совпадений нет, поиск
                допускает сначала одну опечатку, затем увеличивает допуск до первого непустого
                результата в пределах четверти длины введённых слов. В словах короче четырёх букв
                опечатки не допускаются. Телефоны, почта и другие контакты в поиске не участвуют.
                Фильтры статуса и источника можно сочетать. После изменения условий список
                начинается с первой страницы.
              </p>
            </section>
            <section>
              <h3>Сортировка</h3>
              <p>
                Нажмите кнопку со стрелкой в заголовке столбца. Повторное нажатие меняет
                направление, третье убирает столбец из сортировки. Можно выбрать несколько столбцов:
                номер у стрелки обозначает приоритет. Смена сортировки возвращает список на первую
                страницу.
              </p>
            </section>
            <section>
              <h3>Поля таблицы</h3>
              <p>
                ФИО открывает карточку клиента. В статусе метка «Архив» обозначает архивную
                карточку; у клиентов в работе ячейка пустая. Последняя запись предназначена для
                последнего посещённого занятия, следующая — для ближайшей будущей запланированной
                записи. Даты учитывают ваш доступ к расписанию и открывают соответствующее занятие в
                календаре. Баланс показывает общий остаток, а подсказка — суммы по услугам. Если
                баланс недоступен, подсказка объясняет причину. Нейтральный бейдж показывает ровно
                нулевой баланс.
              </p>
            </section>
            <section>
              <h3>Кнопки действий</h3>
              <p>
                В строке клиента кнопка карточки открывает профиль, карандаш — редактирование при
                наличии права изменения, календарь — расписание с фильтром по этому клиенту при
                наличии права чтения расписания. Контакты для связи находятся в карточке клиента.
                Кнопка добавления над таблицей открывает новую карточку, круговая стрелка обновляет
                список с текущими условиями, вопросительный знак открывает эту инструкцию.
              </p>
            </section>
            <section>
              <h3>Карточка клиента</h3>
              <p>
                Нажмите имя, чтобы открыть панель с профилем и контактами. Сотрудник с эффективным
                правом записи может создать или изменить имя, фамилию, дату рождения, источник и
                контакты. Имя, фамилия и источник обязательны; список контактов может быть пустым.
                Для каждого используемого вида контакта укажите один основной. При удалении
                основного контакта выберите замену. Совпадение телефона или почты покажет
                предупреждение, но не блокирует сохранение.
              </p>
            </section>
            <section>
              <h3>Финансовая история</h3>
              <p>
                Три последних платежа в карточке доступны по отдельному праву просмотра финансов.
                Список показывает услугу, количество занятий, цену, сумму, дату по Москве и
                комментарий. Неполная финансовая история отмечается отдельно. Известные платежи не
                означают, что рассчитаны баланс или долг клиента.
              </p>
              <p>
                По праву внесения платежей доступна кнопка «Внести платёж». Она открывает дочернее
                окно карточки. Выберите услугу, целое положительное количество занятий и дату
                оплаты. Сервер подтверждает цену на выбранную дату и рассчитывает сумму с копейками.
                Администратор вносит оплату только за сегодняшний день по Москве. При изменении цены
                обновите её и проверьте платёж перед повторной отправкой.
              </p>
              <p>
                Сейчас доступна обычная оплата без скидки и без существующего долга по выбранной
                услуге. Архивного клиента сначала восстановите. Без сети платёж сохраняется в
                очереди устройства и отправляется автоматически после восстановления связи. Черновик
                формы можно продолжить после возвращения в карточку.
              </p>
            </section>
            <section>
              <h3>Состояние и заметки</h3>
              <p>
                «В работе» и «Архив» описывают состояние работы клиента. Фильтр только меняет
                список, он не архивирует карточку и не восстанавливает её. Архивирование пока
                недоступно до переноса проверок зависимостей расписания и финансов. Восстановление
                архивной карточки не возвращает отозванный доступ.
              </p>
              <p>
                Заметки и их историю видят сотрудники с соответствующим эффективным правом. Если при
                сохранении обнаружен конфликт с более новой серверной версией, сначала загрузите её
                и повторите изменение.
              </p>
            </section>
          </div>
        ) : (
          <div className={styles.article}>
            {catalogueArticlePage === "users" ? (
              <>
                <section>
                  <h3>Список сотрудников</h3>
                  <p>
                    В списке отображаются зарегистрированные сотрудники и их логины. Поиск работает
                    по имени, фамилии и логину; заголовки таблицы меняют сортировку, а внизу можно
                    выбрать страницу и её размер. Приглашённый сотрудник появится после регистрации.
                    Фильтр состояния показывает всех, активных или заблокированных сотрудников.
                  </p>
                </section>
                <section>
                  <h3>Приглашения и роли</h3>
                  <p>
                    Приглашение задаёт роль, а логин сотрудник выбирает сам при регистрации. Ссылка
                    действует 24 часа; передайте её сотруднику через доверенный канал. Роль можно
                    изменить в любое время, изменение применяется сразу.
                  </p>
                </section>
                <section>
                  <h3>Блокировка доступа</h3>
                  <p>
                    Блокировка немедленно прекращает доступ сотрудника. Она не отменяет будущие
                    занятия и не снимает назначения курсов: проверьте их и разберите замены
                    отдельно. Разблокировка снова разрешает вход. Архивирование преподавателя
                    требует сначала заменить его в будущих занятиях и незавершённых курсах.
                  </p>
                </section>
              </>
            ) : catalogueArticlePage === "expense-categories" ? (
              <>
                <section>
                  <h3>Категории расходов</h3>
                  <p>
                    Поиск находит категории по названию. Нажатие на заголовок меняет сортировку;
                    внизу списка можно выбрать страницу и количество записей. «Добавить категорию»
                    открывает форму создания, карандаш — изменение названия. Удаление требует
                    подтверждения и доступно только для категории, которая никогда не
                    использовалась. Изменение или удаление расхода не снимает этот запрет. Категорию
                    можно архивировать и восстановить. Фильтр состояния открывает архив; архивная
                    категория сохраняется в прежних расходах и недоступна для нового выбора.
                  </p>
                </section>
                <section>
                  <h3>Черновики и работа без сети</h3>
                  <p>
                    Незавершённый ввод сохраняется в черновике. «Сохранить» добавляет изменение в
                    очередь; при подключении и открытом приложении оно отправляется автоматически.
                    Без связи доступен ранее загруженный список. При конфликте откажитесь от спорной
                    команды и зависимых изменений, затем отредактируйте актуальную запись.
                    Отклонённую команду можно повторить в исходном виде.
                  </p>
                </section>
              </>
            ) : catalogueArticlePage === "rooms" ? (
              <>
                <section>
                  <h3>Помещения</h3>
                  <p>
                    У помещения есть название и необязательный комментарий. Активные названия должны
                    отличаться без учёта регистра и пробелов по краям; архивное помещение можно
                    заменить новым с таким же названием.
                  </p>
                </section>
                <section>
                  <h3>Архив и восстановление</h3>
                  <p>
                    Архивирование снимает помещение с будущих занятий и действующих серий. Занятия
                    остаются запланированными без помещения, прошедшая история сохраняется.
                    Восстановление не возвращает снятые назначения. Если название уже занято,
                    измените его прямо в форме восстановления. Удалить можно только помещение,
                    которое никогда не назначалось занятию.
                  </p>
                </section>
                <section>
                  <h3>Черновики и работа без сети</h3>
                  <p>
                    Незавершённая форма сохраняется в черновике. Изменения попадают в очередь и
                    отправляются при подключении и открытом приложении. Без сети доступен ранее
                    загруженный список; при конфликте проверьте актуальную запись перед новым
                    изменением.
                  </p>
                </section>
              </>
            ) : catalogueArticlePage === "services" ? (
              <>
                <section>
                  <h3>Услуги и занятия</h3>
                  <p>
                    Услуга задаёт обычное название и длительность для новых занятий и серий. Можно
                    выбрать барабанами часов и минут от 5 минут до 12 ч 55 мин с шагом 5 минут; при
                    создании выбрано 60 минут. Публичное название необязательно: если оно пустое,
                    используется обычное название. Уже созданные занятия и серии сохраняют прежнюю
                    длительность.
                  </p>
                </section>
                <section>
                  <h3>Консультации</h3>
                  <p>
                    Консультация задаётся отдельным флагом и бесплатна. Включить флаг можно при
                    текущей нулевой цене; прежние цены сохраняются. Снять флаг можно независимо от
                    цены. Нулевая цена сама по себе не превращает услугу в консультацию.
                  </p>
                </section>
                <section>
                  <h3>Цены</h3>
                  <p>
                    Новую цену можно назначить с текущего момента или с будущей даты. Дата начала в
                    прошлом запрещена. История цен сохраняется; уже заданные цены не редактируются.
                    После повышения у клиента может оставаться оплаченный резерв занятий по прежней
                    цене до его исчерпания.
                  </p>
                </section>
                <section>
                  <h3>Архив</h3>
                  <p>
                    Фильтр состояния показывает активные, архивные или все услуги. Кнопки в строке
                    архивируют и восстанавливают услугу; подтверждение открывается под кнопкой. Цены
                    и история сохраняются; отменённые занятия и завершённые серии не возобновляются.
                  </p>
                </section>
                <section>
                  <h3>Черновики и работа без сети</h3>
                  <p>
                    Незавершённый ввод сохраняется в черновике. Сохранённое изменение попадает в
                    очередь и отправляется после подключения при открытом приложении. Без сети
                    доступен ранее загруженный список. При конфликте проверьте актуальные данные и
                    разберите спорную команду перед повторным изменением.
                  </p>
                </section>
              </>
            ) : catalogueArticlePage === "client-sources" ? (
              <>
                <section>
                  <h3>Источники клиентов</h3>
                  <p>
                    Источник обязателен в новой карточке клиента. Список показывает название и
                    действия. Поиск находит записи по названию; кнопки в заголовках меняют
                    сортировку, внизу можно выбрать страницу и количество записей. Используемый
                    источник нельзя удалить.
                  </p>
                </section>
                <section>
                  <h3>Действия</h3>
                  <p>
                    «Добавить» создаёт источник, карандаш меняет его название. Удалить можно только
                    источник без связанных клиентов. Источник можно архивировать и восстановить,
                    включая использованный. Фильтр состояния показывает активные, архивные или все
                    источники. Архивный источник остаётся в прежних карточках и недоступен для новых
                    назначений. Круговая стрелка загружает актуальный список, вопросительный знак
                    открывает эту инструкцию.
                  </p>
                  <p>
                    Незавершённая форма сохраняется как черновик. «Сохранить» добавляет изменение в
                    очередь: без сети оно остаётся на устройстве и отправится после подключения при
                    открытом приложении. Ранее загруженный список доступен без сети. Конфликты
                    показаны под списком: откажитесь от спорной команды и зависимых изменений, затем
                    отредактируйте актуальную запись заново. Отклонённую команду можно повторить в
                    исходном виде.
                  </p>
                </section>
              </>
            ) : (
              <>
                <section>
                  <h3>Виды контактов</h3>
                  <p>
                    Список показывает название вида, формат значения, состояние и действия. Поиск
                    находит записи по названию; кнопки в заголовках меняют сортировку, внизу можно
                    выбрать страницу и количество записей. Формат бывает телефоном, электронной
                    почтой или ссылкой. После первого использования формат нельзя менять, а сам вид
                    нельзя удалить. Фильтр состояния показывает активные виды, архив или все записи.
                  </p>
                </section>
                <section>
                  <h3>Действия</h3>
                  <p>
                    «Добавить» создаёт вид контакта, карандаш меняет название. Архивирование
                    скрывает вид из выбора при создании новых контактов, сохраняя существующие.
                    Восстановление возвращает его в выбор. Удалить можно только неиспользованный
                    вид. Круговая стрелка загружает актуальный список, вопросительный знак открывает
                    эту инструкцию.
                  </p>
                  <p>
                    Незавершённая форма сохраняется как черновик. После «Сохранить» изменения,
                    включая архивирование и восстановление, попадают в очередь и отправляются
                    автоматически при подключении и открытом приложении. Без сети используется ранее
                    загруженный список. При конфликте откажитесь от спорной команды и зависимых
                    изменений, затем начните редактирование актуальных данных. Отклонённую команду
                    можно повторить в исходном виде.
                  </p>
                </section>
              </>
            )}
          </div>
        )}
      </PaperDialog>
    </TrainingContext.Provider>
  );
}
