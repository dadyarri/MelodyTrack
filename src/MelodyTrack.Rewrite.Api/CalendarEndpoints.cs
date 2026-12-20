using System.Text.Json.Serialization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

public sealed record CreateCalendarAppointmentRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] IReadOnlyList<Guid> ClientIds,
    [property: JsonRequired] Guid ServiceId,
    [property: JsonRequired] Guid StaffId,
    Guid? RoomId,
    [property: JsonRequired] DateTimeOffset StartsAt);

public sealed record CalendarAppointmentResponse(Guid Id, DateTimeOffset StartsAt, DateTimeOffset EndsAt,
    Guid StaffId, string StaffName, Guid ServiceId, string ServiceName, Guid? RoomId, string? RoomName,
    IReadOnlyList<CalendarParticipantResponse> Participants)
{
    public bool IsConsultation { get; init; }
    public int[]? SeriesWeeklyHours { get; init; }
    public int[]? SeriesWeeklyStartMinutes { get; init; }
    public bool SeriesEnded { get; init; }
    public DateOnly? SeriesEndsOn { get; init; }
}
public sealed record CalendarVacationResponse(Guid Id, DateTimeOffset StartsAt, DateTimeOffset EndsAt);
public sealed record ChangeCalendarSeriesRequest(Guid CommandId, DateOnly? EndFrom, int? StartHour,
    Guid? StaffId, CalendarSeriesResolution[]? Resolutions, string? PreviewToken, bool DeleteFollowing = false,
    DateOnly? TargetDate = null, DateOnly? ExtendThrough = null, int? StartMinuteOfDay = null);
public sealed record CalendarListResponse(IReadOnlyList<CalendarAppointmentResponse> Appointments,
    IReadOnlyList<CalendarVacationResponse> ClientVacations, CalendarStaffAvailabilityEntry? StaffAvailability)
{
    public int FirstHour { get; init; }
    public int LastHour { get; init; }
}
public sealed record CalendarParticipantResponse(Guid ClientId, string ClientName, string Status);
public sealed record CreatedCalendarAppointmentResponse(Guid Id, DateTimeOffset StartsAt, DateTimeOffset EndsAt,
    int DurationMinutes, Guid StaffId, Guid ServiceId, Guid? RoomId,
    IReadOnlyList<CreatedCalendarParticipantResponse> Participants);
public sealed record CreatedCalendarParticipantResponse(Guid ClientId, string Status);
public sealed record SaveCalendarResultsRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] IReadOnlyList<CalendarParticipantResult> Participants,
    string? Comment = null);
public sealed record EditCalendarAppointmentRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] CalendarPlacement Expected,
    [property: JsonRequired] CalendarPlacement Placement);
public sealed record DeleteCalendarAppointmentRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] CalendarPlacement Expected);
public sealed record SkipCalendarSeriesConflictRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] CalendarPlacement Expected);
public sealed record CreateCalendarSeriesRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] IReadOnlyList<Guid> ClientIds,
    [property: JsonRequired] Guid ServiceId,
    [property: JsonRequired] Guid StaffId,
    Guid? RoomId,
    [property: JsonRequired] DateOnly StartsOn,
    [property: JsonRequired] DateOnly? EndsOn,
    IReadOnlyList<short>? WeeklyHours,
    [property: JsonRequired] IReadOnlyList<int> SkipNumbers,
    IReadOnlyList<CalendarSeriesCreationResolution>? Resolutions = null,
    IReadOnlyList<short>? WeeklyStartMinutes = null);
public sealed record CalendarSeriesConflictResponse(int Number, DateTimeOffset StartsAt, string Message,
    bool CanMove, bool CanReplaceStaff, ScheduleConflictDetail? ScheduleDetail);
public sealed record CalendarSeriesCreationResponse(Guid? SeriesId, IReadOnlyList<CalendarSeriesConflictResponse> Conflicts,
    int CreatedCount);

public static class CalendarEndpoints
{
    public static IEndpointRouteBuilder MapCalendarEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/calendar").RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.ScheduleRead));
        Describe(group.MapGet("", ReadAsync).WithName("GetCalendar"));
        Describe(group.MapGet("/appointments/{id:guid}", ReadOneAsync).WithName("GetCalendarAppointment"));
        Describe(group.MapGet("/options", ReadOptionsAsync).WithName("GetCalendarOptions"));
        Describe(endpoints.MapPost("/api/calendar/appointments", CreateAsync)
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.SchedulePlan))
            .WithName("CreateCalendarAppointment"));
        Describe(endpoints.MapPost("/api/calendar/appointments/{id:guid}/results", SaveResultsAsync)
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.AppointmentResults))
            .WithName("SaveCalendarResults"));
        Describe(endpoints.MapPut("/api/calendar/appointments/{id:guid}", EditAsync)
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.SchedulePlan))
            .WithName("EditCalendarAppointment"));
        Describe(endpoints.MapPost("/api/calendar/appointments/{id:guid}/deletion", DeleteAsync)
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.SchedulePlan))
            .WithName("DeleteCalendarAppointment"));
        Describe(endpoints.MapPost("/api/calendar/series/{id:guid}/conflicts/{sequenceNumber:long}/skip", SkipSeriesConflictAsync)
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.SchedulePlan))
            .WithName("SkipCalendarSeriesConflict"));
        Describe(endpoints.MapPost("/api/calendar/series", CreateSeriesAsync)
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.SchedulePlan))
            .WithName("CreateCalendarSeries"));
        Describe(endpoints.MapPost("/api/calendar/appointments/{id:guid}/series-change", ChangeSeriesAsync)
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.SchedulePlan))
            .WithName("ChangeCalendarSeries"));
        return endpoints;
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden).ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

    private static async Task<Results<Ok<CalendarListResponse>, ProblemHttpResult>> ReadAsync(
        HttpContext context, CurrentStaff current, CalendarService service, DateTimeOffset startsAt,
        DateTimeOffset endsAt, Guid? clientId, Guid? staffId, Guid? serviceId, Guid? roomId,
        CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.ReadAsync(current.Actor,
            new CalendarFilter(startsAt, endsAt, clientId, staffId, serviceId, roomId), cancellationToken);
        return result.ToHttpResult(read => TypedResults.Ok(new CalendarListResponse(
            read.Appointments.Select(MapAppointment).ToArray(),
            read.ClientVacations.Select(item => new CalendarVacationResponse(item.Id, item.StartsAt, item.EndsAt)).ToArray(),
            read.StaffAvailability)
        {
            FirstHour = read.FirstHour,
            LastHour = read.LastHour
        }), MapIssue);
    }

    private static async Task<Results<Ok<CalendarOptionsEntry>, ProblemHttpResult>> ReadOptionsAsync(
        HttpContext context, CurrentStaff current, CalendarService service, Guid? clientId,
        CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadOptionsAsync(current.Actor, clientId, cancellationToken))
            .ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<Ok<CalendarAppointmentResponse>, ProblemHttpResult>> ReadOneAsync(
        HttpContext context, Guid id, CurrentStaff current, CalendarService service,
        CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadOneAsync(id, current.Actor, cancellationToken))
            .ToHttpResult(item => TypedResults.Ok(MapAppointment(item)), MapIssue);
    }

    private static async Task<Results<Created<CreatedCalendarAppointmentResponse>, ProblemHttpResult>> CreateAsync(
        [FromBody] CreateCalendarAppointmentRequest request, CurrentStaff current,
        CalendarService service, CancellationToken cancellationToken)
    {
        var result = await service.CreateAsync(new CreateCalendarAppointment(request.CommandId,
            request.ClientIds, request.ServiceId, request.StaffId, request.RoomId, request.StartsAt),
            current.Actor, cancellationToken);
        return result.ToHttpResult(created => TypedResults.Created((string?)null,
            new CreatedCalendarAppointmentResponse(created.Id, created.StartsAt, created.EndsAt,
                created.DurationMinutes, created.StaffId, created.ServiceId, created.RoomId,
                created.Participants.Select(item => new CreatedCalendarParticipantResponse(item.ClientId,
                    Status(item.Status))).ToArray())), MapIssue);
    }

    private static async Task<Results<Ok<CalendarSeriesChangePreview>, ProblemHttpResult>> ChangeSeriesAsync(Guid id,
        ChangeCalendarSeriesRequest request, CurrentStaff current, CalendarSeriesService service,
        CancellationToken cancellationToken) =>
        (await service.ChangeAsync(new ChangeCalendarSeries(id, request.CommandId, request.EndFrom, request.StartHour,
            request.StaffId, request.Resolutions, request.PreviewToken, request.DeleteFollowing, request.TargetDate,
            request.ExtendThrough, request.StartMinuteOfDay),
            current.Actor, cancellationToken))
        .ToHttpResult(TypedResults.Ok, MapIssue);

    private static string Status(AppointmentStatus status) => status switch
    {
        AppointmentStatus.Scheduled => "scheduled", AppointmentStatus.Completed => "completed",
        AppointmentStatus.Burned => "burned", AppointmentStatus.Cancelled => "cancelled",
        _ => throw new ArgumentOutOfRangeException(nameof(status))
    };

    private static async Task<Results<NoContent, ProblemHttpResult>> EditAsync(Guid id,
        [FromBody] EditCalendarAppointmentRequest request, CurrentStaff current, CalendarEditor editor,
        CancellationToken cancellationToken)
        => (await editor.EditAsync(new EditCalendarAppointment(request.CommandId, id,
            request.Expected, request.Placement), current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> DeleteAsync(Guid id,
        [FromBody] DeleteCalendarAppointmentRequest request, CurrentStaff current, CalendarEditor editor,
        CancellationToken cancellationToken)
        => (await editor.DeleteAsync(new DeleteCalendarAppointment(request.CommandId, id, request.Expected),
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> SkipSeriesConflictAsync(Guid id, long sequenceNumber,
        [FromBody] SkipCalendarSeriesConflictRequest request, CurrentStaff current, CalendarSeriesService service,
        CancellationToken cancellationToken) =>
        (await service.SkipConflictAsync(new SkipCalendarSeriesConflict(request.CommandId, id, sequenceNumber, request.Expected),
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<Ok<CalendarSeriesCreationResponse>, ProblemHttpResult>> CreateSeriesAsync(
        [FromBody] CreateCalendarSeriesRequest request, CurrentStaff current, CalendarSeriesService service,
        CancellationToken cancellationToken)
    {
        var result = await service.CreateAsync(new CreateCalendarSeries(request.CommandId, request.ClientIds, request.ServiceId,
            request.StaffId, request.RoomId, request.StartsOn, request.EndsOn, request.WeeklyHours ?? [], request.SkipNumbers,
            request.Resolutions, request.WeeklyStartMinutes),
            current.Actor, cancellationToken);
        return result.ToHttpResult(created => TypedResults.Ok(new CalendarSeriesCreationResponse(created.SeriesId,
            created.Conflicts.Select(item => new CalendarSeriesConflictResponse(item.Occurrence.Number,
                item.Occurrence.StartsAt, AuditPresentation.SeriesConflictReason(item.ReasonCode),
                item.CanMove, item.CanReplaceStaff, (item.Issue.Error as AvailabilityError.Conflict)?.ScheduleDetail)).ToArray(),
            created.CreatedCount)), MapIssue);
    }

    private static async Task<Results<Ok<SavedCalendarResults>, ProblemHttpResult>> SaveResultsAsync(
        Guid id, [FromBody] SaveCalendarResultsRequest request, CurrentStaff current,
        CalendarResultsService service, CancellationToken cancellationToken)
        => (await service.SaveAsync(new SaveCalendarResults(request.CommandId, id, request.Participants, request.Comment),
            current.Actor, cancellationToken)).ToHttpResult(TypedResults.Ok, MapIssue);

    private static CalendarAppointmentResponse MapAppointment(CalendarAppointmentEntry item) =>
        new(item.Id, item.StartsAt, item.EndsAt, item.StaffId, item.StaffName, item.ServiceId,
            item.ServiceName, item.RoomId, item.RoomName, item.Participants.Select(participant =>
                new CalendarParticipantResponse(participant.ClientId, participant.ClientName,
                    Status(participant.Status))).ToArray())
        {
            IsConsultation = item.IsConsultation,
            SeriesWeeklyHours = item.SeriesWeeklyHours,
            SeriesWeeklyStartMinutes = item.SeriesWeeklyStartMinutes,
            SeriesEnded = item.SeriesEnded,
            SeriesEndsOn = item.SeriesEndsOn
        };

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code, issue.Error switch
    {
        AvailabilityError.ScheduleUnavailable => "У преподавателя нет утверждённого графика на выбранное время.",
        AvailabilityError.Conflict conflict => conflict.Resource switch
        {
            "outsideWorkingHours" => "Время находится вне графика преподавателя.",
            "break" => "В выбранное время у преподавателя перерыв.",
            "staffVacation" => "У преподавателя отпуск в выбранное время.",
            "clientVacation" => "У клиента отпуск в выбранное время.",
            "client" => "У клиента уже есть занятие в выбранное время.",
            "staff" => "У преподавателя уже есть занятие в выбранное время.",
            "room" => "Помещение уже занято в выбранное время.",
            "seriesOverlap" => "Время пересекается с другой встречей этой серии.",
            _ => "Выбранное время недоступно."
        },
        BookingError.ClientArchived => "Архивного клиента нельзя записать на занятие.",
        BookingError.ServiceArchived => "Архивную услугу нельзя назначить новому занятию.",
        BookingError.StaffUnavailable => "Преподаватель недоступен для расписания.",
        BookingError.RoomArchived => "Архивное помещение нельзя назначить новому занятию.",
        AppointmentError.OutsideEditableMonth => "Администратор может создать запись только в текущем календарном дне или будущем.",
        AppointmentError.ResultInFuture => "Изменить статус занятия можно только после его окончания.",
        AppointmentError.InvalidState => "Результат занятия уже изменён. Обновите календарь.",
        AppointmentError.ClearResultFirst => "Перед удалением снимите результат с действующим списанием.",
        ModelError.InvalidState when issue.Field == "startsAt" => "Перед переносом снимите результат занятия, затем отметьте его заново.",
        ModelError.InvalidState when issue.Field == "appointment" => "Занятие изменилось или недоступно для редактирования. Обновите календарь.",
        ModelError.InvalidState when issue.Field == "seriesConflict" => "Конфликт изменился или больше не ожидает решения. Обновите календарь.",
        ModelError.InvalidValue when issue.Field == "weeklyHours" => "В указанном периоде нет ни одного выбранного дня недели.",
        CatalogueError.Required when issue.Field == "comment" => "Укажите причину исправления результата.",
        FinanceError.MissingPrice => "Для услуги не задана цена на начало занятия.",
        FinanceError.AmbiguousCoverage => "Не удалось однозначно определить порядок оплат. Обратитесь к администратору.",
        CalendarError.IdempotencyConflict => "Эта команда уже использована с другими данными. Обновите календарь.",
        _ => "Проверьте данные занятия и права доступа."
    }, issue.Field);
}
