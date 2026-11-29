# Текущее состояние

Ветка `feature/offline-startup`. Порция платежей и бокового меню завершена;
пользователь запросил создание коммитов. Следующее продуктовое действие не задано.

Реализованы создание платежей из `/payments` и карточки клиента через общий API,
редактирование/удаление по D-580, зашифрованные офлайн-кэш, очередь, проекции и
черновики. Фильтры и действия приведены к общим компонентам; период по умолчанию —
текущий месяц по Москве. Общие PaperCombobox и DateRangeInput поддерживают поиск,
очистку и выбор диапазона. В свёрнутом боковом меню раскрываются вложенные элементы,
кастомные подсказки отображаются справа только при свёрнутом меню.
Контракт и ограничения: [платежи](../payments.md), спецификация finances/access/D-580.

Проверки завершены без пропусков:
- Frontend:434/434, Biome, TypeScript и production build, exit0 —
  `.artifacts/agent-checks/20261129T144828-d18b9a8e/report.json`.
- Браузеры в Docker:78/78, Chromium/WebKit/mobile WebKit, exit0 —
  `.artifacts/agent-checks/20261129T144945-45946246/report.json`.
- Init:451/451, exit0 —
  `.artifacts/agent-checks/20261129T145951-08ef6f0e/report.json`.
- Domain:570/570, exit0 —
  `.artifacts/agent-checks/20261129T150131-0daf8d88/report.json`.
- API:222/222, exit0 —
  `.artifacts/agent-checks/20261129T150137-9eb7b53b/report.json`.
- Итоговая сборка solution:0 warnings/errors, exit0 —
  `.artifacts/agent-checks/20261129T150124-34b930d2/report.json`.

Init прошёл до последних правок PaymentOperations.Edit и тестового StaffApiHost;
после них повторены полные Domain/API и сборка. Исправлены ручные схемы Init-тестов
(зависимости0003/0008/0036/0037), обработка прежних prepaid-ссылок при исправлении
платежа и DI тестового API-хоста. Реальные базы и импорт не запускались.

Независимые ограничения: баланс пока без списаний/возвратов; сверка импорта —
[импорт платежей](../payment-import.md); baseline — [миграции](../data-migration.md).
Пользовательские изменения `../Directory.Build.props` и Init
`Properties/launchSettings.json` сохраняются вне коммитов этой порции.
Старый stash `17827d2ee9476b316fdb7c044fea50aa135c9e60` не применять.
Push не запрошен.
