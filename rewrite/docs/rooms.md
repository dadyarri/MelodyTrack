# Справочник помещений

Каталог помещений реализован по D-264, D-275, D-276, D-594, D-595 и D-596.
Правила и предметные границы см. в [спецификации расписания](../../specification/scheduling.md#помещения--d-594d-595)
и [решениях](../../specification/decisions.md).

## HTTP

Все маршруты требуют актуальное разрешение `CataloguesManage` (D-519), проверяемое
на сервере. Ответы на изменение — `204 No Content`; список не кэшируется.

`GET /api/catalogues/rooms` возвращает список `{ id, name, comment, isUsed, isArchived }`.

`POST /api/catalogues/rooms` принимает `{ commandId, id, name, comment }`.

`PUT /api/catalogues/rooms/{id}` принимает полное новое состояние метаданных и
ожидаемое состояние для конкурентного редактирования:
`{ commandId, expectedName, expectedComment, expectedIsArchived, name, comment }`.

`DELETE /api/catalogues/rooms/{id}` принимает
`{ commandId, expectedName, expectedComment, expectedIsArchived }`. Удаляется
только помещение, которое ни разу не использовалось.

`POST /api/catalogues/rooms/{id}/archive` принимает
`{ commandId, expectedName, expectedComment, expectedIsArchived }`; ожидаемое
`expectedIsArchived` должно быть `false`.

`POST /api/catalogues/rooms/{id}/restore` принимает те же ожидаемые поля и новое
`name`/`comment`. Ожидаемое состояние должно быть архивным. Восстановление и
изменение полей выполняются одной транзакцией, поэтому конфликт активного имени
не оставляет частично восстановленную запись.

Повтор `commandId` с теми же автором, операцией, целью и fingerprint безопасно
возвращает исходный успех. Повтор с другим запросом конфликтует. Уникальность
активного имени сравнивает `lower(btrim(name))`; архивные имена не резервируются.

Ошибки дубликата имени возвращаются с кодом `catalogue.duplicate_name` и HTTP 409.
Устаревшее ожидаемое состояние или повтор ключа команды с иным запросом —
`model.invalid_state` / HTTP 409. Отсутствующая запись — 404; ошибки полей — 400.

## Аудит и ограничения текущего среза

Триггер PostgreSQL записывает фактические изменения в `change_audit_entries` в той
же транзакции. Он проверяет transaction-local `melodytrack.audit.*` контекст и
совпадение с receipt `catalogue_commands`; отсутствие или несоответствие контекста
отклоняет запись. Для приложения есть `AuditContext.SetStaffAsync` и явный
`SetSystemAsync` для `init`/`background`. Причина допускает только технические коды
`init_migration`/`scheduled_maintenance`; свободный текст не хранится. Аудит
сохраняет имя до/после, факт изменения комментария и переход архивного состояния,
но никогда не содержит текст комментария. Записи неизменяемы.

Помещение в расписании необязательно (D-264). В этой порции схема занятий и серий
ещё отсутствует, поэтому архивирование не снимает связи и не может восстановить
назначения; интеграция D-275/D-276 должна подключить проверку и аудит ссылок вместе
с появлением этих таблиц. `has_been_used` сохраняет sticky запрет удаления для
исторического использования. Снятие признака и изменение ID запрещены триггером.

## Прослеживаемость и тесты

| Требование | Реализация | Тесты |
| --- | --- | --- |
| D-264: имя и необязательный комментарий; архив | `Room`, `RoomsService`, `RoomsStore`, `rooms` | `RoomTests`, `RoomsStoreTests` |
| D-276: удалить только никогда не использованное | `has_been_used`, проверка store и SQL delete guard | `RoomsStoreTests.Delete_UsedRoomConflicts_AndUsageAndIdentityCannotBeRewritten` |
| D-594: восстановить без возврата назначений | atomic restore; таблиц назначений пока нет | `RoomsStoreTests.ActiveNames_AreTrimmedAndCaseInsensitive_ArchivedNameCanBeReusedAndRestoredWithRename` |
| D-595: уникальность активного имени; архивные не блокируют | unique index `rooms_active_name_unique` по `lower(btrim(name))` | тот же сценарий `RoomsStoreTests` |
| D-596: аудит в транзакции, обязательный локальный контекст, whitelist и безопасный reason | `AuditContext`, `change_audit_entries`, PostgreSQL triggers | `RoomsStoreTests` — контекст, rollback, no-op, replay, system actor и comment marker |
| D-519: эффективное разрешение каталога | `RoomsService.CanManage` использует актуальный `CataloguesManage` | `RoomsServiceTests` — default deny, personal grant, Super baseline |
