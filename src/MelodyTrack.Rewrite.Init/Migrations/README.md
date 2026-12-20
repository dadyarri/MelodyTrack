# Миграции SQL и C#

`0086_AllowCalendarStartMinutes.sql` разрешает начало занятия с точностью
до минуты и переводит оба недельных плана из московских часов в минуты
от полуночи. Прежние отметки времени и порядковые номера встреч сохраняются.

`0073_CreateRecurringWork.sql` adds the Quartz 3.19.1 scheduler tables
(`public.qrtz_*`) and `public.recurring_work_positions`. Apply this step before
starting the API version that hosts Quartz. These tables start empty.

`0074_CreateCalendarSeries.sql` adds the series plan and cursor, optional
series membership on calendar meetings, explicit skips and detected conflicts.
Facts are keyed by series and original sequence number. The migration adds
no series membership to existing meetings and imports no historical records.

`0075_AuditCalendarSeries.sql` adds transactional journal entries for series
plan edits, explicit skips and conflict resolutions.

`0076_RemoveBackgroundSessionRefreshFromAudit.sql` removes legacy staff
session refresh entries from the common journal and stops forwarding new
background refreshes. Explicit resumptions use a separate operation.

`0077_AddCalendarSeriesCommandReceipts.sql` enables durable replay for
calendar series commands.

`0078_RecordCalendarSeriesSkipReasons.sql` stores the conflict reason code
on new skips confirmed during series creation. Historical reasons stay unset.

`0079_RetainCancelledSeriesSkipHistory.sql` lets an explicit skip retain its
previously materialized, cancelled meeting.
Apply before deploying the API version with series editing from the calendar.

`0080_TrackCalendarSeriesWeekdayChanges.sql` preserves original sequence
numbering when a recurring weekday changes. Apply before deploying weekday edits.

`0081_AuditCalendarSeriesEndDate.sql` records changes to a dated series' final day.
`0082_AddCalendarSeriesNotifications.sql` adds a staff inbox summary for a confirmed series edit.
`0083_AddNotificationRetention.sql` records publication fingerprints and indexes staff inbox cleanup candidates.
Apply before deploying manual series extension.

`0048_AddBalanceTransferPermission.sql` adds the `balance_transfer` permission;
`0049_CreateBalanceTransfers.sql` grants it to administrators, creates an
immutable transfer history with protected comments and idempotency fingerprints.

`0050_CreateRoomsAndAudit.sql` creates the room catalogue, active-name uniqueness,
sticky usage protection and the first shared change-audit foundation. Audit triggers
require transaction-local staff or explicit Init/background context and a matching
command receipt. The shared journal stores only structured fields; room comments are
represented by a change marker and never copied. Reasons are limited to technical
codes, not free text. D-275 assignment removal and historical-use tracking are
connected to the calendar tables by `0057_CreateCalendarMeetings.sql`.

`0051_CreateNotifications.sql` adds typed, recipient-scoped notifications for staff
and clients, with per-recipient read state and deterministic inbox indexes. It stores
event identifiers and relevant schedule times, not display text or copied personal
data. Producers must write through the source operation's transaction.

`0057_CreateCalendarMeetings.sql` creates shared meetings with one or two independent
client participants, immutable creation receipts and trigger-backed audit entries.
The same step enables working-schedule application history; schedule and vacation
writers coordinate with booking through shared transaction advisory locks.

`0058_FixCalendarParticipantValidation.sql` fixes deferred participant validation
for the different meeting and participant trigger record shapes. It preserves
the one-or-two-participant constraint and existing data.

`0059_AddWorkingScheduleRequestNotifications.sql` adds `workingScheduleRequestCreated`
to the notification event constraints. Existing notifications are preserved;
new schedule requests publish to superuser inboxes in the source transaction.
Historical requests are not backfilled.

`0060_CreateCalendarResults.sql` adds immutable first participant results,
funding allocations, protected command receipts and trigger-backed audit entries.
Participant status changes require matching results; one command can mark both
participants atomically. Incoming balance transfers gain a destination tariff
snapshot. Existing amounts and result-free meetings are preserved.

`0061_UpdateCalendarResults.sql` allows cancellation with zero charge and new
result commands without comments, and validates imported payment tariffs through
their historical price when the payment has no tariff snapshot. Existing protected
comments, receipts, results, funding allocations (including `covers_debt`) and audit
entries are preserved. The applied bytes of `0060` remain unchanged.

`0062_AddCalendarResultCorrections.sql` adds append-only result reversals and
an active-result view. Corrections retain the original funding facts and audit,
restore their reserve and record a retraction audit event. Participant state must
match its active result; a replacement must belong to the same correction command.

`0063_SnapshotBalanceTransferSources.sql` records immutable FIFO source allocations
for outgoing balance transfers. Existing transfers snapshot their current
distribution, retaining an explicit unattributed remainder when current funds
cannot cover the historical amount. Available balances and tariffs are preserved;
result corrections do not redistribute these transfers.

`0064_RecordCalendarEdits.sql` adds immutable receipts with before/after placement
for single-client calendar edits. The placement trigger requires a matching receipt;
room archival continues to use its existing audit path.

`0065_RecordCalendarDeletions.sql` adds immutable deletion receipts and a view
that excludes deleted meetings from scheduling while keeping their rows and
references for history.

`0066_ConsolidateCalendarEditAndDeletionHistory.sql` moves edit and deletion
receipts into `calendar_commands`, scoped by operation to preserve existing
command IDs. It copies historical changes and their authors and timestamps into
`change_audit_entries`, backfills `calendar_meetings.deleted_at`, and removes
the two old tables in the same transaction. New edits and deletions write to
the shared audit from a meeting trigger. Stop the old API before upgrading
and start the updated API after the migration commits.

`0067_UnifyCalendarAuditAndCommandReceipts.sql` moves the calendar meeting and
result journals into `change_audit_entries`. It also merges catalogue, calendar,
vacation and working-schedule receipts into `command_receipts`. Command views
preserve the SQL used by each module; the receipt key preserves each original
uniqueness scope. Read views preserve the existing calendar projections,
including the placement used to replay creation. Stop the old API before this
upgrade and start the updated API after it commits.

`0068_NormalizeCommandReceiptOperations.sql` exposes canonical operation codes
for existing and new receipts in `command_receipts.operation`. The original
code is kept in `replay_operation` and remains writable through the family
views under their existing column name. Catalogue and calendar codes already
use the canonical format. Vacation aliases and working-schedule enum names
with known mappings are normalized. Other codes pass through unchanged.

`0069_KeepSingleCommandReceiptOperation.sql` stores the canonical code in the
single writable `command_receipts.operation` column. It preserves receipt keys,
fingerprints, timestamps and unmapped codes. Stop the old API before upgrading
and start the updated API after the migration commits. Working-schedule
receipts use canonical codes with the same command fingerprint. Vacation replay
also checks the fingerprint with the known legacy code for that command.

`0070_KeyCommandReceiptsByCommandId.sql` replaces the scoped key with a
primary key on `command_id`. It aborts if duplicate command IDs exist and
leaves receipt rows intact. The history foreign keys reference the receipt
family and command ID to preserve their existing family restrictions.

`0071_RemoveMarketingCampaigns.sql` removes the campaign table and its enum
types after taking an exclusive lock and checking that the table is empty.
If any campaign exists, the migration fails and leaves its data intact.

`0072_ExtendChangeAuditCoverage.sql` adds shared audit triggers for new
finance, client, catalogue, staff, access, vacation and schedule changes.
Existing audit history stays in the source tables.

Предметные миграции должны обеспечивать обновление с предыдущей версии с сохранением данных и истории; обратная совместимость схемы не требуется. Создание новой пустой схемы не заменяет перенос. Требования и состояние локальной неизменяемой фикстуры описаны в [плане переноса](../../../docs/data-migration.md). Миграции никогда не выполняются на исходной локальной `melodytrack`: для тестов используются отдельные копии.

Файлы лежат непосредственно в этом каталоге: `0001_CreateClients.sql`, например следующий шаг может называться `0002_UpdateClients.cs`. Имя содержит четыре цифры от `0001`, подчёркивание, PascalCase латинскими буквами и цифрами, `.sql` или `.cs`. Номера общие и уникальные; пропуски допустимы. Новые миграции добавляются после последней применённой.

`0043_AllowFiveMinuteServiceDurations.sql` расширяет длительности услуг до
5–120 минут с шагом 5 по D-306. Существующие значения и история сохраняются;
длительность созданных занятий и серий не меняется.

`0044_ArchiveClientSources.sql` добавляет архив источников клиентов по D-584,
команды archive/restore и запрет нового назначения архивного источника.
Существующие ссылки клиентов сохраняются и допускаются при редактировании карточки.

`0045_EnableServiceArchive.sql` разрешает команду архивации услуг по D-572.
История и связанные данные сохраняются; проверки зависимостей D-104/D-527
будут подключены после появления достоверных данных в rewrite.

`0046_RemoveServiceDurationUpperLimit.sql` снимает верхнее ограничение
длительности услуги, сохраняя минимум 5 минут и шаг 5. Столбец расширяется
с `smallint` до `integer`; существующие значения и история сохраняются.

`0047_SeparateStaffLandingVisibility.sql` добавляет независимый флаг
`staff_access_state.is_listed_on_landing`. Он выключен у всех существующих
и новых сотрудников; участие в расписании и история сохраняются.

`0001_CreateClients.sql` создаёт источники, виды контактов, клиентов и их контакты с ограничениями целостности. `0002_CreateImportMappings.sql` создаёт служебные соответствия ID и исходных контактных полей. Обе миграции применяются и проверяются тестами на PostgreSQL 17. Поля `protected_*` записываются импортёром после защиты. Восстановление моделей, транзакционные требования и граница готовности описаны в [хранении клиентов](../../../docs/client-storage.md).

Обычный Init применяет только схему. Явный `--Import:Enabled true` дополнительно читает `OldDatabase` в read-only режиме и переносит все реализованные блоки в отдельную цель: источники, клиенты и контакты, затем категории расходов и услуги с историей цен. Каждый блок имеет отдельную транзакцию и snapshot; ручные проблемы не останавливают независимые блоки, итоговый код — 2. Техническая ошибка останавливает импорт. Для клиентского блока нужны исходные и целевые ключи. Повторяемость, пообъектная сверка и результат проверки локального источника описаны в [импорте клиентов](../../../docs/client-import.md).

`0014_UnifyClientWorkState.sql` переводит прежние закрытые лиды в единый архив: сохраняется логическое ИЛИ `is_lead_closed` и `is_archived`, затем отдельный столбец закрытия удаляется. Установленный шагом `0012` триггер отзывает доступ при новом переходе в архив. Миграция сохраняет карточки, контакты и соответствия ID; финансовые операции не создаются. Повторный импорт использует новую схему.

`0015_EnableClientNameSimilarity.sql` устанавливает расширение PostgreSQL `fuzzystrmatch` в `public`. Существующие данные и история не преобразуются. Расширение должно быть доступно на PostgreSQL-сервере; выполняющий Init пользователь должен иметь право `CREATE` на базе. Ошибка установки откатывает шаг и прекращает Init. Основание возможностей и ограничения — [официальная документация fuzzystrmatch](https://www.postgresql.org/docs/current/fuzzystrmatch.html#FUZZYSTRMATCH-LEVENSHTEIN).

`0017_AddClientNameFragmentSearch.sql` устанавливает функцию `public.client_name_fragment_matches(text,text)`, а `0018_RespectClientNameWordBoundaries.sql` обновляет её с учётом границ слов. Актуальный контракт поиска — в [каталоге клиентов](../../../docs/client-directory.md#список-и-поиск). Динамическое программирование разрешает свободные префикс и суффикс имени, но не вставку, удаление или замену пробелов. Unicode-символы сравниваются без ограничения расширения в 255 символов. Память пропорциональна сумме длин ФИО и запроса, худшее время — их произведению. Точное вхождение и невозможная длина проверяются до цикла. Шаги не меняют данные карточек или историю; выпущенные миграции не редактируются. Поиск контактов сохраняет отдельное сравнение расшифрованного значения.

`0001_CreateClients.sql` также создаёт нативный тип `public.contact_format` (`phone`, `email`, `link`). Отображение C# enum на PostgreSQL регистрируется в Persistence после создания схемы; Init на пустой базе работает без такого отображения. Столбец даты рождения клиента называется `birthdate`.

`0016_CreateClientCardCommands.sql` добавляет ключи повторных команд создания, изменения и восстановления клиента. Отпечаток запроса хранится защищённым; записи ссылаются на автора и карточку. Схема не выполняет импорт и не изменяет существующие карточки.

`0019_TrackContactKindUse.sql` сохраняет признак исторического использования вида контакта и устанавливает его для существующих контактов. Триггер отмечает последующее использование в той же транзакции, что и запись контакта. Шаг также создаёт журнал повторов операций управления каталогами: он хранит автора, операцию, целевой ID и SHA-256 запроса, но не исходные поля каталога.

`0020_TrackExpenseCategoryUse.sql` расширяет допустимые операции журнала повторов для управления категориями расходов. Триггер блокирует категорию на время записи истории расхода и отклоняет ссылки на уже отсутствующую категорию; это сохраняет защиту удаления использованных категорий при конкурентном исправлении расхода.

`0021_EnableExpenseCategoryImport.sql` разрешает соответствия ID для `ExpenseCategories` и добавляет сохранённый признак использования категории. Импорт заполняет его по старым расходам до их отдельного переноса; существующие ссылки целевой базы учитываются при backfill. Проверка удаления учитывает этот признак вместе с расходами и историей. Сам шаг не подключается к старой базе; импорт включается явно через единый `--Import:Enabled true`.

`0042_ArchiveExpenseCategories.sql` добавляет архивное состояние категорий расходов и операции archive/restore в журнале команд. Новое назначение архивной категории отклоняется триггером; существующая ссылка допускается при изменении расхода, пока категория не меняется. Архивирование не затрагивает расходы и историю.

`0022_CreateStaffProfiles.sql` добавляет необязательные имя и фамилию
сотрудника, контакты с общим справочником видов и журнал изменений профиля
без значений персональных полей. Значения контактов и комментарии защищаются
приложением в отдельном контексте сотрудника. Ограничения обеспечивают одного
основного контакта каждого представленного вида; использование вида сохраняется
для запрета удаления и изменения формата. Шаг не меняет логины и средства входа,
не подключается к старой базе и не переносит сотрудников.

`0024_AddContactKindIcons.sql` добавляет выбранную иконку виду контакта. Для
существующих видов значение выводится из формата: телефон получает `phone`,
почта — `mail`, ссылка — `link`. Ограничение базы фиксирует допустимые ключи
иконок; связанные записи и их ID не меняются.

`0025_AddContactKindConversions.sql` добавляет независимое от иконки готовое
правило преобразования. Существующие виды получают правило своего базового
формата; известные соответствия импортных полей Telegram/Vk получают их
социальное правило. Шаг один раз создаёт восемь стандартных видов, сохраняя
идентификаторы, иконки и архивность однозначно найденных записей; неоднозначные
совпадения не объединяются. Соответствия импортных полей создаются только
при импорте, чтобы не блокировать удаление неиспользованных стандартных видов.
Повторный обычный Init не восстанавливает виды, удалённые после
миграции.

`0023_CreateServicesCatalogue.sql` создаёт услуги, историю цен и исходный журнал
повторов команд услуг. Применённый шаг сохраняется без изменений.
`0026_AddServiceCatalogueCommands.sql` расширяет общий журнал каталожных команд
и переносит в него прежние receipts с сохранением ID, автора, отпечатка и времени,
затем удаляет пустую исходную таблицу. Услуги и цены не пересоздаются.
Повтор старой команды распознаётся по исходному формату отпечатка.
Цена хранится с точностью до копеек; новые цены консультации должны быть нулевыми.
При включении признака по D-571 прежняя и заранее назначенная история сохраняется.
Шаг не переносит услуги из старой базы.
Контракт и границы реализации — в [справочнике услуг](../../../docs/services.md).

`0027_EnableServiceImport.sql` расширяет карту ID для услуг и исходных цен,
добавляет хранение исходных описаний и соответствия вложенных цен. Шаг не
подключается к старой базе. Сам [импорт услуг](../../../docs/service-import.md)
выполняется только в едином явном режиме; исходная история восстанавливается
без команд назначения новых цен и финансовых эффектов.

`0028_EnableServiceRestore.sql` расширяет допустимые операции общего журнала
для восстановления услуг. Услуги, цены и прежние receipts не изменяются;
архивирование временно заблокировано по D-572 до подключения зависимостей.

`0029_CreatePayments.sql` создаёт хранение обычных платежей с условиями цены,
автором и защищённым receipt повторной команды. Этот шаг не переносит старые платежи;
границы доступного создания и полноты истории — в [контракте платежей](../../../docs/payments.md).

`0030_EnablePaymentImport.sql` создаёт отдельное хранение исторических платежей
без вымышленных количества и цены и расширяет mapping старых ID.
Правила переноса и сохранённые ограничения — в [контракте импорта платежей](../../../docs/payment-import.md).

`0031_EnableStaffParticipation.sql` добавляет `staff_access_state.participates_in_scheduling`, выключенный для существующих строк и по умолчанию для новых сотрудников. Поле отдельно от блокировки и архива и не преобразует историю расписания.

`0032_TrackConsultationImportResolution.sql` сохраняет дату нулевой цены,
добавленной резолвером консультации при импорте, и её ссылочную целостность.
Исходные цены не меняются; повторный импорт сверяет единственную добавленную запись.

`0033_UnifyPayments.sql` переводит импорт на общую таблицу `payments` по D-575:
неизвестные количество и цена допускаются только парой, отпечаток команды
для импорта необязателен; услуга остаётся обязательной. Под общей блокировкой
импорта удаляются `imported_payments` с данными и соответствия `Payments`,
чтобы следующий явный импорт записал платежи заново. Обычные платежи,
другие соответствия и выпущенные шаги сохраняются.

`0034_UnifyContactKindImportMappings.sql` переносит четыре соответствия
исходных контактных полей в `import_id_map` и удаляет `import_contact_kinds`.
Ключ `ContactKinds` использует 16 нулевых байт исходного ID и имя поля в `part`.
ID общих видов, их настройки и ссылки контактов не изменяются;
производный FK в общей карте сохраняет защиту от удаления связанного вида.

`0035_ClearOrphanPaymentImportMappings.sql` восстанавливает возможность
повторного переноса по D-575: под общей блокировкой удаляет только соответствия
`Payments`, у которых отсутствует строка в общей `payments`. Существующие
платежи, их соответствия и карты других таблиц сохраняются. Шаг не читает
источник и не создаёт платежи; их перенос выполняется явным импортом.

`0036_AddPaymentDeletePermission.sql` расширяет enum прав отдельным
`payment_delete`. Следующий шаг `0037_AddPaymentRevisionsAndReceipts.sql`
использует новое значение после commit предыдущего шага: запрещает выдачу
удаления через политику роли, добавляет версию и логическое удаление платежа,
неизменяемые receipts создания/исправления/удаления и безопасный финансовый аудит.
Для существующих команд создания сохраняется исходный результат; импортированные
платежи без команды не получают вымышленного receipt. Данные платежей и связи
сохраняются. Чтение исключает логически удалённые записи.
Контракт и границы — [платежи D-580](../../../docs/payments.md).

`0038_AddMaxContactKind.sql` добавляет предсозданный вид MAX по D-582 со
ссылочным форматом, общей иконкой ссылки и открытием готового URL.
Существующий вид с именем MAX (без учёта регистра и внешних пробелов), включая
архивный, сохраняется без изменения настроек и создания дубликата.
Контакты и импортные соответствия не меняются.

`0039_AddMessageContactIcon.sql` добавляет иконку `message` (`IconMessageCircle`)
и назначает её предсозданному MAX из шага 0038, если его имя и иконка ссылки
не изменены. Настройки остальных видов контактов сохраняются.

`0040_AddMaxContactConversion.sql` добавляет преобразование MAX для ссылочных
контактов: `@name` → `https://max.ru/name`. Предсозданный MAX получает правило
`max`, если его имя, формат и исходное правило ссылки не изменены.

`0041_AddMaxContactIcon.sql` добавляет отдельную иконку `max` с официальным
монохромным SVG-знаком из брендбука MAX. Предсозданному виду MAX назначается
новая иконка вместо `message`, если имя и прежняя иконка сохранены.
Обычная иконка сообщения остаётся доступна для остальных видов.

## Генерация

Перед компиляцией `build/Migrations.targets` вызывает C#-задачу MSBuild из `build/MigrationGeneration.cs` через RoslynCodeTaskFactory. Задача проверяет имена, UTF-8, непустое содержимое и номера, вычисляет SHA-256 исходных байтов и создаёт `obj/<configuration>/<framework>/GeneratedMigrations.cs` с единым упорядоченным массивом.

SQL включается в код как строковый литерал с обёрткой `SqlMigration.RunAsync`; C# представлен прямыми ссылками на обработчики. Файлы C# включаются стандартными правилами SDK, отдельный список исходников и порядок компиляции не нужны. Реестр объявлен в `Compile` и виден в IDE как `Generated/GeneratedMigrations.cs`. Генерация включается через `EnableMigrationGeneration=true`, каталог и namespace задаются свойствами `MigrationDirectory` и `MigrationNamespace`.

Сгенерированный файл не коммитится. Добавление и удаление миграций учитывается при каждой сборке; неизменившийся результат не перезаписывается. Ошибки источников останавливают сборку. Init использует готовый массив, не ищет файлы во время запуска, не использует рефлексию и не исполняет скрипты. После первой сборки чистого checkout IDE получает сгенерированный файл.

Исходники SQL/C# и README копируются в выходной каталог и публикацию для просмотра. Исполняемый код и checksum берутся из сборки: редактирование скопированного файла не меняет поведение Init, требуется пересборка.

`0052_CreateVacations.sql` создаёт хранение отпусков, заявок, неизменяемых
receipt команд и истории решений. `0053_AddVacationNotifications.sql`
добавляет события изменений отпусков и заявок в существующие личные
уведомления, сохраняя прежние записи. Эти шаги не импортируют реальные данные.
Контракт и ограничения интеграции расписания — [отпуска](../../../docs/vacations.md).

`0054_CreateWorkingSchedules.sql` adds persistent schedule definitions, one-pending-request-per-staff uniqueness, immutable command receipts and append-only request history. It grants `working_schedule_prepare` by default to administrators and teachers while preserving personal overrides. `0057_CreateCalendarMeetings.sql` enables application after checking stored future meetings; series checks remain outside this storage slice.

`0055_AddWorkingScheduleNotifications.sql` adds the typed `workingScheduleChanged` staff notification event for successful schedule application. The event is written transactionally with an applied schedule.

`0056_ExtendBalanceTransfers.sql` enables custom monetary amounts and transfers
between clients. Existing transfers keep their source client as the target client;
the migration temporarily removes the immutable trigger only for this backfill,
then restores it. The transfer journal remains append-only after migration.

`0063_SnapshotBalanceTransferSources.sql` records the FIFO payment/transfer sources
and source tariffs consumed by outgoing transfers. Existing transfers are assigned
using the available FIFO lots at upgrade time; any amount without a source remains
explicitly unattributed, preserving the current balance clamp without inventing a
funding lot. New transfer receipts must persist a complete source snapshot in the
same transaction. Snapshot rows are append-only and validated against their transfer.

## C#-миграции

Для файла `0002_UpdateClients.cs` используется обработчик с именем из файла:

```csharp
using MelodyTrack.Rewrite.Init;

namespace MelodyTrack.Rewrite.Init.Migrations;

internal static class UpdateClients
{
    internal static async Task RunAsync(MigrationContext context)
    {
        context.CancellationToken.ThrowIfCancellationRequested();
        await SqlMigration.RunAsync("UPDATE ...", context);
    }
}
```

`0042_ArchiveExpenseCategories.sql` добавляет архивное состояние категорий расходов и операции archive/restore в журнале команд. Новое назначение архивной категории отклоняется триггером; существующая ссылка допускается при изменении расхода, пока категория не меняется. Архивирование не затрагивает расходы и историю.

Контекст содержит `Connection`, `Transaction`, `CancellationToken` и `Logger`. Обработчик возвращает `Task`; ручная регистрация не нужна. Можно обращаться к внешним функциям и типизированным моделям. Анализ и запрет зависимостей не выполняются по принятому решению D-394.

Checksum покрывает только исходные байты файла миграции, включая BOM и окончания строк. Изменение внешней функции или библиотеки может поменять поведение C#-миграции без изменения checksum — этот риск сохраняется. Выпущенные миграции не изменяются и не переименовываются; исправление оформляется новым шагом.

## Выполнение

Init использует сессионную advisory-блокировку PostgreSQL на выделенном соединении без pooling и multiplexing. Ключ блокировки сохраняется между версиями Init. Конкурирующий Init завершается с кодом 1. Закрытие соединения освобождает блокировку при успехе, ошибке и отмене.

До блокировки и создания истории runner отклоняет базу с `public.__EFMigrationsHistory`: выбран перенос в отдельную целевую БД, запуск нового Init на старой установке не поддерживается. Под блокировкой создаётся `public.schema_migrations`. История хранит номер, имя, checksum и время применения (`timestamptz`). Удаление, переименование или изменение применённой миграции, а также добавление миграции задним числом считаются ошибкой.

Для каждого ожидающего шага runner открывает транзакцию, вызывает `RunAsync`, записывает историю и делает commit. Ошибка прекращает обработку и откатывает незавершённый шаг; предыдущие успешные миграции сохраняются. После обрыва связи при commit следующий запуск определяет результат по истории, атомарной с изменениями миграции.

Подключением и транзакцией владеет runner. Обработчики не закрывают их и не выполняют собственные BEGIN/COMMIT/ROLLBACK. Нетранзакционные операции PostgreSQL пока не поддерживаются. Отмена передаётся явно; внешние эффекты не откатываются транзакцией БД.

При ошибке в лог попадают имя миграции и SQLSTATE PostgreSQL либо тип исключения. SQL, значения данных и полный объект исключения не логируются; исходное исключение сохраняется для отладчика. Отмена обрабатывается отдельно с кодом 130.
