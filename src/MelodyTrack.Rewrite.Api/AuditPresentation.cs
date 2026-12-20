using System.Globalization;
using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Api;

internal static class AuditPresentation
{
    private static readonly CultureInfo Russian = CultureInfo.GetCultureInfo("ru-RU");

    internal static IReadOnlyList<AuditModuleOption> Modules { get; } =
    [
        new("room", "Помещения"), new("appointment", "Расписание"), new("payment", "Платежи"),
        new("expense", "Расходы"), new("balance_transfer", "Переносы баланса"), new("client", "Клиенты"),
        new("vacation", "Отпуска"), new("working_schedule", "Рабочие графики"), new("catalogue", "Справочники"),
        new("staff", "Сотрудники"), new("policy", "Права доступа"), new("access", "Управление доступом"),
    ];

    internal static IReadOnlyList<AuditActionOption> Actions { get; } =
    [
        new("room.create", "Создание помещения", "room"),
        new("room.update", "Изменение помещения", "room"),
        new("room.delete", "Удаление помещения", "room"),
        new("room.archive", "Архивация помещения", "room"),
        new("room.restore", "Восстановление помещения", "room"),
        new("appointment.create", "Создание занятия", "appointment"),
        new("appointment.edit", "Изменение занятия", "appointment"),
        new("appointment.delete", "Удаление занятия", "appointment"),
        new("appointment.room_detach", "Снятие назначения помещения", "appointment"),
        new("appointment.result_set", "Запись результата занятия", "appointment"),
        new("appointment.result_retracted", "Отмена результата занятия", "appointment"),
        new("appointment.series_plan_edited", "Изменение плана серии", "appointment"),
        new("appointment.series_skipped", "Явный пропуск занятия серии", "appointment"),
        new("appointment.series_conflict_resolved", "Решение по конфликту серии", "appointment"),
        new("payment.created", "Создание платежа", "payment"),
        new("payment.corrected", "Исправление платежа", "payment"),
        new("payment.deleted", "Удаление платежа", "payment"),
        new("expense.created", "Создание расхода", "expense"),
        new("expense.corrected", "Исправление расхода", "expense"),
        new("expense.deleted", "Удаление расхода", "expense"),
        new("balance_transfer.created", "Перенос баланса", "balance_transfer"),
        new("client.create", "Создание карточки клиента", "client"),
        new("client.update", "Изменение карточки клиента", "client"),
        new("client.restore", "Восстановление карточки клиента", "client"),
        new("client.notes_changed", "Изменение заметок клиента", "client"),
        new("staff.profile_changed", "Изменение профиля сотрудника", "staff"),
        new("policy.changed", "Изменение разрешения", "policy"),
        new("vacation.staff-vacation-created", "Создание отпуска сотрудника", "vacation"),
        new("vacation.client-vacation-created", "Создание отпуска клиента", "vacation"),
        new("vacation.vacation-changed", "Изменение отпуска", "vacation"),
        new("vacation.vacation-deleted", "Удаление отпуска", "vacation"),
        new("vacation.request-created", "Подача заявки на отпуск", "vacation"),
        new("vacation.deletion-request-created", "Подача заявки на удаление отпуска", "vacation"),
        new("vacation.change-request-created", "Подача заявки на изменение отпуска", "vacation"),
        new("vacation.request-edited", "Изменение заявки на отпуск", "vacation"),
        new("vacation.request-withdrawn", "Отзыв заявки на отпуск", "vacation"),
        new("vacation.request-rejected", "Отклонение заявки на отпуск", "vacation"),
        new("vacation.request-approved-new-vacation", "Одобрение заявки на отпуск", "vacation"),
        new("vacation.request-approved-vacation-deletion", "Одобрение удаления отпуска", "vacation"),
        new("vacation.request-approved-vacation-change", "Одобрение изменения отпуска", "vacation"),
        new("working_schedule.request_created", "Подача заявки на рабочий график", "working_schedule"),
        new("working_schedule.request_edited", "Изменение заявки на рабочий график", "working_schedule"),
        new("working_schedule.request_withdrawn", "Отзыв заявки на рабочий график", "working_schedule"),
        new("working_schedule.request_rejected", "Отклонение заявки на рабочий график", "working_schedule"),
        new("working_schedule.request_approved", "Одобрение заявки на рабочий график", "working_schedule"),
        new("working_schedule.schedule_applied", "Применение рабочего графика", "working_schedule"),
        new("access.client_replace", "Замена ссылки доступа клиента", "access"),
        new("access.client_revoke", "Отзыв доступа клиента", "access"),
        new("access.staff_InvitationCreated", "Создание приглашения сотрудника", "access"),
        new("access.staff_RecoveryStarted", "Запуск восстановления доступа", "access"),
        new("access.staff_CredentialsRegistered", "Регистрация учётных данных", "access"),
        new("access.staff_PasswordChanged", "Смена пароля", "access"),
        new("access.staff_AuthenticatorEnabled", "Подключение приложения-аутентификатора", "access"),
        new("access.staff_AuthenticatorDisabled", "Отключение приложения-аутентификатора", "access"),
        new("access.staff_PasskeyAdded", "Добавление ключа доступа", "access"),
        new("access.staff_PasskeyRemoved", "Удаление ключа доступа", "access"),
        new("access.staff_SecondFactorChanged", "Изменение второго фактора", "access"),
        new("access.staff_SessionStarted", "Начало сессии сотрудника", "access"),
        new("access.staff_SessionResumed", "Возобновление сессии сотрудника", "access"),
        new("access.staff_SessionsRevoked", "Отзыв сессий сотрудника", "access"),
        new("access.staff_AccountAccessChanged", "Изменение доступа сотрудника", "access"),
        new("client-source.create", "Создание источника клиентов", "catalogue"),
        new("client-source.rename", "Переименование источника клиентов", "catalogue"),
        new("client-source.archive", "Архивация источника клиентов", "catalogue"),
        new("client-source.restore", "Восстановление источника клиентов", "catalogue"),
        new("client-source.delete", "Удаление источника клиентов", "catalogue"),
        new("contact-kind.create", "Создание вида контакта", "catalogue"),
        new("contact-kind.update", "Изменение вида контакта", "catalogue"),
        new("contact-kind.archive", "Архивация вида контакта", "catalogue"),
        new("contact-kind.restore", "Восстановление вида контакта", "catalogue"),
        new("contact-kind.delete", "Удаление вида контакта", "catalogue"),
        new("expense-category.create", "Создание категории расходов", "catalogue"),
        new("expense-category.rename", "Переименование категории расходов", "catalogue"),
        new("expense-category.archive", "Архивация категории расходов", "catalogue"),
        new("expense-category.restore", "Восстановление категории расходов", "catalogue"),
        new("expense-category.delete", "Удаление категории расходов", "catalogue"),
        new("service.create", "Создание услуги", "catalogue"),
        new("service.metadata", "Изменение услуги", "catalogue"),
        new("service.price", "Установка тарифа", "catalogue"),
        new("service.archive", "Архивация услуги", "catalogue"),
        new("service.restore", "Восстановление услуги", "catalogue"),
    ];

    private static readonly Dictionary<string, string> Fields = new()
    {
        ["name"] = "Название помещения",
        ["isArchived"] = "Статус помещения",
        ["startsAt"] = "Начало занятия",
        ["weeklyHours"] = "Недельный план (МСК)",
        ["endsOn"] = "Дата окончания серии",
        ["seriesSequenceNumber"] = "Порядковый номер в серии",
        ["conflictResolution"] = "Состояние конфликта",
        ["deletedAt"] = "Время удаления",
        ["durationMinutes"] = "Длительность",
        ["staffId"] = "Преподаватель",
        ["roomId"] = "Помещение",
        ["serviceId"] = "Услуга",
        ["clientIds"] = "Количество участников",
        ["status"] = "Статус участника",
        ["amount"] = "Сумма списания",
        ["debtAmount"] = "Сумма долга",
        ["paymentAmount"] = "Сумма платежа",
        ["paymentUnitPrice"] = "Цена занятия",
        ["paymentQuantity"] = "Количество занятий",
        ["paidAt"] = "Дата платежа",
        ["expenseAmount"] = "Сумма расхода",
        ["expenseDate"] = "Дата расхода",
        ["categoryId"] = "Категория расхода",
        ["sourceId"] = "Источник клиента",
        ["clientArchived"] = "Статус карточки",
        ["sourceServiceId"] = "Исходная услуга",
        ["targetServiceId"] = "Целевая услуга",
        ["transferAmount"] = "Сумма переноса",
        ["betweenClients"] = "Перенос между клиентами",
        ["vacationStart"] = "Начало отпуска",
        ["vacationEnd"] = "Окончание отпуска",
        ["catalogueName"] = "Название",
        ["catalogueArchived"] = "Статус",
        ["publicName"] = "Публичное название",
        ["isConsultation"] = "Консультация",
        ["contactFormat"] = "Формат контакта",
        ["contactIcon"] = "Значок контакта",
        ["conversion"] = "Обработка контакта",
        ["effectiveFrom"] = "Тариф действует с",
        ["staffRole"] = "Роль сотрудника",
        ["targetRole"] = "Роль",
        ["participatesInScheduling"] = "Участие в расписании",
        ["isListedOnLanding"] = "Показ на сайте",
        ["permission"] = "Разрешение",
        ["allowed"] = "Доступ",
        ["dataScope"] = "Область данных",
        ["timeScope"] = "Период доступа",
    };

    private static readonly Dictionary<string, string> ChangeFlags = new()
    {
        ["clientChanged"] = "Клиент",
        ["cardChanged"] = "Данные карточки",
        ["contactsChanged"] = "Контакты",
        ["notesChanged"] = "Заметки",
        ["nameChanged"] = "Имя сотрудника",
        ["descriptionChanged"] = "Описание расхода",
        ["scheduleChanged"] = "Рабочий график",
    };

    internal static AuditEntryResponse Describe(AuditReadEntry entry)
    {
        var details = new List<AuditDetail>();
        using var document = JsonDocument.Parse(entry.Changes);
        using var assignments = JsonDocument.Parse(entry.AssignmentNames ?? "{}");
        if (entry.ParticipantName is not null)
            details.Add(new("Участник", null, null, entry.ParticipantName));
        if (entry.TargetStaffName is not null)
            details.Add(new("Сотрудник", null, null, entry.TargetStaffName));
        if (entry.Action is "appointment.delete")
            details.Add(new("Запись в расписании", "В расписании", "Удалена", null));
        foreach (var field in document.RootElement.EnumerateObject())
        {
            if (field.Value.ValueKind == JsonValueKind.True && ChangeFlags.TryGetValue(field.Name, out var changed))
                details.Add(new(changed, null, null, "Есть изменение"));
            if (field is { Name: "commentChanged", Value.ValueKind: JsonValueKind.True })
                details.Add(new("Комментарий", null, null, entry.Action switch
                {
                    "room.create" or "appointment.series_skipped" => "Добавлен",
                    "room.delete" => "Удалён вместе с помещением",
                    _ => "Изменён",
                }));
            if (!Fields.TryGetValue(field.Name, out var label) || field.Value.ValueKind != JsonValueKind.Object)
                continue;
            if (entry.Action == "appointment.edit"
                && field.Value.TryGetProperty("before", out var original)
                && field.Value.TryGetProperty("after", out var updated)
                && JsonElement.DeepEquals(original, updated))
                continue;
            if (field.Name is "roomId" or "staffId" or "serviceId" or "sourceServiceId" or "targetServiceId"
                or "categoryId" or "sourceId")
            {
                var previous = ReadAssignment(field, "before", assignments.RootElement);
                var current = ReadAssignment(field, "after", assignments.RootElement);
                if (previous is not null || current is not null) details.Add(new(label, previous, current, null));
                continue;
            }
            var before = ReadValue(field, "before");
            var after = ReadValue(field, "after");
            if (before is not null || after is not null) details.Add(new(label, before, after, null));
        }
        if (entry.SeriesSkipReasonCode is { } skipReason)
            details.Add(new("Причина пропуска", null, null, SeriesConflictReason(skipReason)));

        if (entry.Reason is "init_migration")
            details.Add(new("Причина", null, null, "Миграция данных"));
        if (entry.Reason is "scheduled_maintenance")
            details.Add(new("Причина", null, null, "Плановое обслуживание"));

        var authorLabel = entry.AuthorName ?? (entry.SystemActor switch
        {
            "init" => "Инициализация",
            "background" => "Фоновая задача",
            _ => "—",
        });
        return new(entry.Id.ToString(CultureInfo.InvariantCulture),
            Modules.FirstOrDefault(module => module.Code == entry.Module)?.Label ?? "Другой модуль",
            Actions.FirstOrDefault(action => action.Code == entry.Action)?.Label ?? "Изменение данных",
            entry.RecordedAt, authorLabel, details);
    }

    internal static string SeriesConflictReason(string code) => code switch
    {
        "scheduleUnavailable" => "Нет графика преподавателя",
        "outsideWorkingHours" => "Вне рабочего времени",
        "break" => "Перерыв преподавателя",
        "staffVacation" => "Отпуск преподавателя",
        "clientVacation" => "Отпуск клиента",
        "client" => "Клиент занят",
        "staff" => "Преподаватель занят",
        "staffUnavailable" => "Преподаватель недоступен для записи",
        "room" => "Помещение занято",
        "seriesOverlap" => "Пересечение занятий серии",
        "pastDate" => "Прошедшая дата",
        _ => "Время недоступно",
    };

    private static string? ReadAssignment(JsonProperty field, string direction, JsonElement names)
    {
        if (!field.Value.TryGetProperty(direction, out var value)) return null;
        if (value.ValueKind == JsonValueKind.Null) return "Не назначено";
        if (names.TryGetProperty(field.Name + "." + direction, out var name) && name.ValueKind == JsonValueKind.String)
            return name.GetString();
        return "Назначение есть, название недоступно";
    }

    private static string? ReadValue(JsonProperty field, string direction)
    {
        if (!field.Value.TryGetProperty(direction, out var value)) return null;
        return (field.Name, value.ValueKind) switch
        {
            ("allowed" or "dataScope" or "timeScope", JsonValueKind.Null) => "Наследуется",
            (_, JsonValueKind.Null) => "Не указано",
            ("isArchived" or "catalogueArchived" or "clientArchived", JsonValueKind.True) => "В архиве",
            ("isArchived" or "catalogueArchived" or "clientArchived", JsonValueKind.False) => "Действует",
            ("startsAt" or "paidAt" or "vacationStart" or "vacationEnd" or "effectiveFrom", JsonValueKind.String)
                when value.TryGetDateTimeOffset(out var start) =>
                SchoolTime.ToLocal(start).ToString("dd.MM.yyyy HH:mm", Russian),
            ("deletedAt", JsonValueKind.String) when value.TryGetDateTimeOffset(out var instant) =>
                SchoolTime.ToLocal(instant).ToString("dd.MM.yyyy HH:mm:ss 'МСК'", Russian),
            ("durationMinutes", JsonValueKind.Number) when value.TryGetInt32(out var minutes) => $"{minutes} мин",
            ("expenseDate", JsonValueKind.String) when DateOnly.TryParseExact(value.GetString(), "yyyy-MM-dd",
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) => date.ToString("dd.MM.yyyy", Russian),
            ("amount" or "debtAmount" or "paymentAmount" or "paymentUnitPrice" or "transferAmount" or "expenseAmount", JsonValueKind.Number)
                when value.TryGetDecimal(out var amount) =>
                amount.ToString("N2", Russian) + " ₽",
            ("paymentQuantity", JsonValueKind.Number) when value.TryGetInt32(out var quantity) =>
                quantity.ToString(Russian),
            ("seriesSequenceNumber", JsonValueKind.Number) when value.TryGetInt64(out var sequenceNumber) =>
                sequenceNumber.ToString(Russian),
            ("weeklyHours", JsonValueKind.Array) => FormatWeeklyHours(value),
            ("weeklyHours", JsonValueKind.Object) when value.TryGetProperty("minutes", out var minutes)
                && minutes.ValueKind == JsonValueKind.Array => FormatWeeklyHours(minutes, minutePrecision: true),
            ("conflictResolution", JsonValueKind.String) => value.GetString() switch
            {
                "pending" => "Ожидает решения",
                "created" => "Занятие создано",
                "skipped" => "Занятие пропущено",
                "expired" => "Дата истекла",
                _ => null,
            },
            ("status", JsonValueKind.String) => value.GetString() switch
            {
                "scheduled" => "Запланировано",
                "completed" => "Завершено",
                "burned" => "Сгорело",
                "cancelled" => "Отменено",
                _ => "Другой статус",
            },
            ("name" or "catalogueName" or "publicName" or "permission" or "contactIcon" or "conversion", JsonValueKind.String) => value.GetString(),
            ("staffRole" or "targetRole", JsonValueKind.String) => value.GetString() switch
            {
                "superuser" => "Суперпользователь",
                "administrator" => "Администратор",
                "teacher" => "Преподаватель",
                _ => null,
            },
            ("contactFormat", JsonValueKind.String) => value.GetString() switch
            {
                "phone" => "Телефон",
                "email" => "Электронная почта",
                "link" => "Ссылка",
                _ => null,
            },
            ("dataScope" or "timeScope", JsonValueKind.String) => value.GetString() switch
            {
                "own" => "Свои",
                "available" => "Доступные",
                "today" => "Сегодня",
                "current_month" => "Текущий месяц",
                "any" => "Любой период",
                _ => null,
            },
            ("allowed", JsonValueKind.True) => "Разрешён",
            ("allowed", JsonValueKind.False) => "Запрещён",
            ("betweenClients" or "isConsultation" or "participatesInScheduling" or "isListedOnLanding", JsonValueKind.True) => "Да",
            ("betweenClients" or "isConsultation" or "participatesInScheduling" or "isListedOnLanding", JsonValueKind.False) => "Нет",
            ("clientIds", JsonValueKind.Array) => value.GetArrayLength().ToString(Russian),
            _ => null,
        };
    }

    private static string? FormatWeeklyHours(JsonElement value, bool minutePrecision = false)
    {
        string[] days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
        if (value.GetArrayLength() != days.Length) return null;

        var slots = new List<string>();
        for (var day = 0; day < days.Length; day++)
        {
            var item = value[day];
            if (item.ValueKind != JsonValueKind.Number || !item.TryGetInt32(out var slot)
                || slot < -1 || slot > (minutePrecision ? 1439 : 23))
                return null;
            if (slot < 0) continue;
            var minute = minutePrecision ? slot : slot * 60;
            slots.Add($"{days[day]} {minute / 60:00}:{minute % 60:00}");
        }

        return string.Join(", ", slots);
    }
}
