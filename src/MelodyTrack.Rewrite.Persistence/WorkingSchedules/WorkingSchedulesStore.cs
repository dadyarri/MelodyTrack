using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;

namespace MelodyTrack.Rewrite.Persistence.WorkingSchedules;

/// <summary>Persists schedule requests, protects decision history, and applies schedules after calendar conflict checks.</summary>
public sealed class WorkingSchedulesStore(Database database, PersonalDataProtector protector,
    NotificationPublisher notifications) : IWorkingSchedulesStore
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>Reads schedules and protected requests visible to the current staff member.</summary>
    public async Task<Result<WorkingScheduleOverview, ErrorList>> ReadOverviewAsync(StaffId actorId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var actor = await tx.Query("""
            SELECT role::text AS "Role", CASE WHEN role='superuser' THEN true ELSE COALESCE(
                (SELECT COALESCE(local.allowed, inherited.allowed, false)
                    AND COALESCE(local.data_scope, inherited.data_scope)::text='available'
                 FROM public.role_permission_policy inherited
                 LEFT JOIN public.staff_permission_override local ON local.staff_id=s.staff_id
                    AND local.permission='working_schedule_approval'
                 WHERE inherited.role=s.role AND inherited.permission='working_schedule_approval'), false) END AS "CanReadAll"
            FROM public.staff_access_state s
            WHERE staff_id=@id AND NOT is_blocked AND NOT is_archived FOR SHARE
            """).WithParameter("id", actorId.Value).GetSingleOrDefaultAsync<IdentityRow>(cancellationToken);
        if (actor is null || !Enum.TryParse<StaffRole>(actor.Role, true, out var role)) return Forbidden().Error;
        var employeesRows = await tx.Query("""
            SELECT s.staff_id AS "StaffId",
                COALESCE(NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), credential.login, '—') AS "Name",
                COALESCE(w.revision, 0) AS "Revision", w.schedule::text AS "ScheduleJson"
            FROM public.staff_access_state s
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            LEFT JOIN public.working_schedules w ON w.staff_id=s.staff_id
            WHERE NOT s.is_blocked AND NOT s.is_archived AND (@all OR s.staff_id=@actor)
            ORDER BY s.last_name, s.first_name, s.staff_id
            """).WithParameter("all", actor.CanReadAll).WithParameter("actor", actorId.Value)
            .GetAllAsync<EmployeeRow>(cancellationToken);
        var requestRows = await tx.Query("""
            SELECT r.id AS "Id", r.staff_id AS "StaffId",
                COALESCE(NULLIF(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), credential.login, '—') AS "AuthorName",
                r.state AS "State", r.schedule::text AS "ScheduleJson", r.comment AS "Comment",
                r.decision_comment AS "DecisionComment", r.revision AS "Revision"
            FROM public.working_schedule_requests r
            JOIN public.staff_access_state s ON s.staff_id=r.staff_id
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            WHERE @all OR r.staff_id=@actor ORDER BY r.created_at DESC, r.id
            """).WithParameter("all", actor.CanReadAll).WithParameter("actor", actorId.Value)
            .GetAllAsync<RequestRow>(cancellationToken);
        var employees = employeesRows.Select(row => new WorkingScheduleEmployee(new StaffId(row.StaffId), row.Name,
            row.Revision, Deserialize(row.ScheduleJson), row.ScheduleJson is null)).ToArray();
        var requests = requestRows.Select(row => new WorkingScheduleRequestEntry(row.Id, new StaffId(row.StaffId),
            row.AuthorName, ParseState(row.State), protector.Unprotect(row.Comment, RequestContext(row.Id, "comment"))!,
            protector.Unprotect(row.DecisionComment, RequestContext(row.Id, "decision")), row.Revision,
            Deserialize(row.ScheduleJson)!)).ToArray();
        return new WorkingScheduleOverview(actorId, false, false, true, false, employees, requests);
    }

    /// <summary>Authorizes and applies one request command with an atomic receipt and history.</summary>
    public async Task<UnitResult<ErrorList>> ExecuteAsync(WorkingScheduleCommand command, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var appliesSchedule = command.Kind is WorkingScheduleCommandKind.ApplyDirect or WorkingScheduleCommandKind.ApproveRequest;
        await SchedulingLocks.AcquireAvailabilityGateAsync(tx, appliesSchedule, cancellationToken);
        if (command.Kind == WorkingScheduleCommandKind.CreateRequest)
            await tx.Query("SELECT staff_id FROM public.staff_access_state WHERE staff_id=@id AND NOT is_blocked AND NOT is_archived FOR UPDATE")
                .WithParameter("id", command.AuthorId.Value).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        var identity = await tx.Query("""
            SELECT role::text AS "Role" FROM public.staff_access_state WHERE staff_id=@id AND NOT is_blocked AND NOT is_archived FOR SHARE
            """).WithParameter("id", command.AuthorId.Value).GetSingleOrDefaultAsync<IdentityRow>(cancellationToken);
        if (identity is null || !Enum.TryParse<StaffRole>(identity.Role, true, out var role)) return Forbidden();
        if (command.Kind == WorkingScheduleCommandKind.CreateRequest && role == StaffRole.Superuser) return Forbidden();

        var targetStaffId = command.Kind == WorkingScheduleCommandKind.ApplyDirect ? new StaffId(command.TargetId) : command.AuthorId;
        var managerOperation = command.Kind is WorkingScheduleCommandKind.ApproveRequest or WorkingScheduleCommandKind.RejectRequest
            or WorkingScheduleCommandKind.ApplyDirect;
        var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, command.AuthorId,
            managerOperation ? StaffPermission.WorkingScheduleApproval : StaffPermission.WorkingSchedulePrepare,
            [DateTimeOffset.UtcNow], cancellationToken,
            requiredDataScope: managerOperation || role == StaffRole.Superuser
                ? PermissionDataScope.Available : null,
            requireCorrectionComment: false, subjectOwner: managerOperation ? null : command.AuthorId);
        if (permission.IsFailure) return Forbidden();

        if (appliesSchedule)
            return await ApplyScheduleAsync(tx, command, targetStaffId, cancellationToken);
        if (command.Kind == WorkingScheduleCommandKind.RejectRequest && string.IsNullOrWhiteSpace(command.DecisionComment))
            return Invalid("decisionComment");

        var receipt = await FindReceiptAsync(tx, command, cancellationToken);
        if (receipt is not null)
        {
            if (!receipt.Value) return Duplicate();
            await tx.CommitAsync(cancellationToken);
            return UnitResult.Success<ErrorList>();
        }

        if (command.Kind == WorkingScheduleCommandKind.CreateRequest)
        {
            var pending = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.working_schedule_requests WHERE staff_id=@id AND state='pending')")
                .WithParameter("id", command.AuthorId.Value).GetSingleAsync<bool>(cancellationToken);
            if (pending) return Conflict();
            var targetExists = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.working_schedule_requests WHERE id=@id)")
                .WithParameter("id", command.TargetId).GetSingleAsync<bool>(cancellationToken);
            if (targetExists) return Conflict();
            var inserted = await AddReceiptAsync(tx, command, cancellationToken);
            if (!inserted) return Duplicate();
            var scheduleJson = Serialize(command.Schedule);
            var protectedComment = protector.Protect(command.Comment, RequestContext(command.TargetId, "comment"));
            var requestInserted = await tx.Query("""
                INSERT INTO public.working_schedule_requests(id, staff_id, schedule, comment)
                VALUES (@id, @staff, CAST(@schedule AS jsonb), @comment) ON CONFLICT DO NOTHING RETURNING id
                """).WithParameter("id", command.TargetId).WithParameter("staff", command.AuthorId.Value)
                .WithParameter("schedule", scheduleJson).WithParameter("comment", protectedComment)
                .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
            if (requestInserted is null) return Conflict();
            await AddHistoryAsync(tx, command, targetStaffId, null, scheduleJson,
                protector.Protect(command.Comment, HistoryContext(command.CommandId, "comment")), null,
                "request_created", cancellationToken, command.TargetId);
            var recipients = await tx.Query("SELECT staff_id FROM public.staff_access_state WHERE role='superuser'")
                .GetAllAsync<Guid>(cancellationToken);
            var now = await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken);
            foreach (var recipient in recipients)
            {
                var published = await notifications.PublishAsync(tx, new NotificationId(Guid.NewGuid()),
                    new Actor.Staff(new StaffId(recipient), StaffRole.Superuser),
                    new NotificationEvent.WorkingScheduleRequestCreated(command.AuthorId, command.TargetId),
                    now, cancellationToken);
                if (published.IsFailure)
                    throw new InvalidOperationException("Unable to publish working schedule request notification.");
            }
        }
        else
        {
            var request = await tx.Query("""
                SELECT id AS "Id", staff_id AS "StaffId", state AS "State", revision AS "Revision",
                    schedule::text AS "ScheduleJson", comment AS "Comment", decision_comment AS "DecisionComment"
                FROM public.working_schedule_requests WHERE id=@id FOR UPDATE
                """).WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<RequestRow>(cancellationToken);
            if (request is null) return NotFound("requestId");
            var replay = await FindReceiptAsync(tx, command, cancellationToken);
            if (replay is not null) return replay.Value ? UnitResult.Success<ErrorList>() : Duplicate();
            if (request.State != "pending") return Conflict();
            if (request.Revision != command.ExpectedRevision) return Conflict();
            if (!managerOperation && request.StaffId != command.AuthorId.Value) return Forbidden();
            var inserted = await AddReceiptAsync(tx, command, cancellationToken);
            if (!inserted) return Duplicate();
            var scheduleJson = command.Schedule is null ? request.ScheduleJson : Serialize(command.Schedule);
            var comment = command.Comment is null ? request.Comment : protector.Protect(command.Comment, RequestContext(request.Id, "comment"));
            var decision = command.DecisionComment is null ? request.DecisionComment
                : protector.Protect(command.DecisionComment, RequestContext(request.Id, "decision"));
            var nextState = command.Kind switch
            {
                WorkingScheduleCommandKind.EditRequest => "pending",
                WorkingScheduleCommandKind.WithdrawRequest => "withdrawn",
                WorkingScheduleCommandKind.RejectRequest => "rejected",
                _ => throw new InvalidOperationException("Unsupported working schedule request operation.")
            };
            await tx.Query("""
                UPDATE public.working_schedule_requests SET schedule=CAST(@schedule AS jsonb), comment=@comment,
                    decision_comment=@decision, state=@state, revision=revision+1, updated_at=clock_timestamp()
                WHERE id=@id
                """).WithParameter("schedule", scheduleJson).WithParameter("comment", comment)
                .WithParameter("decision", decision).WithParameter("state", nextState).WithParameter("id", request.Id)
                .ExecuteAsync(cancellationToken);
            if (command.Comment is not null && command.Comment != protector.Unprotect(request.Comment, RequestContext(request.Id, "comment")))
                await AuditContext.SetChangedFieldsAsync(tx, new Dictionary<string, object> { ["commentChanged"] = true }, cancellationToken);
            await AddHistoryAsync(tx, command, new StaffId(request.StaffId), request.ScheduleJson, scheduleJson,
                command.Comment is null ? null : protector.Protect(command.Comment, HistoryContext(command.CommandId, "comment")),
                command.DecisionComment is null ? null : protector.Protect(command.DecisionComment, HistoryContext(command.CommandId, "decision")),
                nextState == "pending" ? "request_edited" : $"request_{nextState}", cancellationToken,
                request.Id);
        }
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> ApplyScheduleAsync(DatabaseTransaction tx,
        WorkingScheduleCommand command, StaffId targetStaffId, CancellationToken token)
    {
        if (command.Kind == WorkingScheduleCommandKind.ApproveRequest)
        {
            var owner = await tx.Query("SELECT staff_id FROM public.working_schedule_requests WHERE id=@id")
                .WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<Guid?>(token);
            if (owner is null) return NotFound("requestId");
            targetStaffId = new StaffId(owner.Value);
        }
        await SchedulingLocks.AcquireAsync(tx, [("staff", targetStaffId.Value)], token);
        var receipt = await FindReceiptAsync(tx, command, token);
        if (receipt is not null)
        {
            if (!receipt.Value) return Duplicate();
            await tx.CommitAsync(token);
            return UnitResult.Success<ErrorList>();
        }
        var request = command.Kind == WorkingScheduleCommandKind.ApproveRequest
            ? await tx.Query("SELECT id AS \"Id\", staff_id AS \"StaffId\", state AS \"State\", revision AS \"Revision\", schedule::text AS \"ScheduleJson\", comment AS \"Comment\", decision_comment AS \"DecisionComment\" FROM public.working_schedule_requests WHERE id=@id FOR UPDATE")
                .WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<RequestRow>(token)
            : await tx.Query("SELECT staff_id AS \"StaffId\", 'applied' AS \"State\", COALESCE(revision,0) AS \"Revision\" FROM public.working_schedules WHERE staff_id=@id FOR UPDATE")
                .WithParameter("id", targetStaffId.Value).GetSingleOrDefaultAsync<RequestRow>(token);
        if (command.Kind == WorkingScheduleCommandKind.ApproveRequest)
        {
            if (request is null) return NotFound("requestId");
            if (request.State != "pending" || request.Revision != command.ExpectedRevision) return Conflict();
        }
        else
        {
            var targetExists = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.staff_access_state WHERE staff_id=@id AND NOT is_blocked AND NOT is_archived)")
                .WithParameter("id", targetStaffId.Value).GetSingleAsync<bool>(token);
            if (!targetExists) return NotFound("staffId");
            if ((request?.Revision ?? 0) != command.ExpectedRevision) return Conflict();
        }
        var scheduleJson = command.Kind == WorkingScheduleCommandKind.ApproveRequest
            ? request!.ScheduleJson : Serialize(command.Schedule);
        if (scheduleJson is null) return Invalid("schedule");
        WorkingScheduleDefinition? schedule;
        try { schedule = JsonSerializer.Deserialize<WorkingScheduleDefinition>(scheduleJson, Json); }
        catch (JsonException) { return Invalid("schedule"); }
        var validation = WorkingScheduleRules.ValidateDefinition(schedule);
        if (validation.IsFailure) return validation;
        var meetings = await tx.Query("""
            SELECT m.starts_at AS "StartsAt", m.starts_at + m.duration_minutes * interval '1 minute' AS "EndsAt"
            FROM public.calendar_visible_meetings m WHERE m.staff_id=@staff
              AND m.starts_at >= date_trunc('day', clock_timestamp() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow'
              AND EXISTS (SELECT 1 FROM public.calendar_meeting_participants p WHERE p.meeting_id=m.id AND p.status IN ('scheduled','completed'))
            ORDER BY m.starts_at, m.id
            """).WithParameter("staff", targetStaffId.Value).GetAllAsync<MeetingIntervalRow>(token);
        if (meetings.Any(meeting => CalendarAvailabilityRules.CheckSchedule(schedule, meeting.StartsAt, meeting.EndsAt) is not null))
            return UnitResult.Failure(ErrorList.Single(new WorkingScheduleError.ConflictingAppointments()));
        if (!await AddReceiptAsync(tx, command, token)) return Duplicate();
        var before = await tx.Query("SELECT schedule::text FROM public.working_schedules WHERE staff_id=@staff")
            .WithParameter("staff", targetStaffId.Value).GetSingleOrDefaultAsync<string>(token);
        await tx.Query("""
            INSERT INTO public.working_schedules(staff_id,schedule,revision) VALUES (@staff,CAST(@schedule AS jsonb),1)
            ON CONFLICT (staff_id) DO UPDATE SET schedule=EXCLUDED.schedule,revision=working_schedules.revision+1,updated_at=clock_timestamp()
            """).WithParameter("staff", targetStaffId.Value).WithParameter("schedule", scheduleJson).ExecuteAsync(token);
        if (command.Kind == WorkingScheduleCommandKind.ApproveRequest)
        {
            var decision = command.DecisionComment is null ? request!.DecisionComment
                : protector.Protect(command.DecisionComment, RequestContext(request!.Id, "decision"));
            await tx.Query("UPDATE public.working_schedule_requests SET state='approved',decision_comment=@decision,revision=revision+1,updated_at=clock_timestamp() WHERE id=@id")
                .WithParameter("decision", decision).WithParameter("id", command.TargetId).ExecuteAsync(token);
        }
        await AddAppliedHistoryAsync(tx, command, targetStaffId, before, scheduleJson, token);
        var recipientRole = await tx.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", targetStaffId.Value).GetSingleOrDefaultAsync<string>(token);
        if (recipientRole is not null)
        {
            var now = await tx.Query("SELECT clock_timestamp() AT TIME ZONE 'UTC'").GetSingleAsync<DateTime>(token);
            var published = await notifications.PublishAsync(tx, new NotificationId(Guid.NewGuid()),
                new Actor.Staff(targetStaffId, Enum.Parse<StaffRole>(ToPascal(recipientRole))),
                new NotificationEvent.WorkingScheduleChanged(targetStaffId, command.CommandId),
                new DateTimeOffset(DateTime.SpecifyKind(now, DateTimeKind.Utc)), token);
            if (published.IsFailure) return UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));
        }
        if (before is null || !JsonElement.DeepEquals(JsonSerializer.Deserialize<JsonElement>(before),
                JsonSerializer.Deserialize<JsonElement>(scheduleJson)))
            await CalendarSeriesStore.RestoreAfterAvailabilityChangeAsync(tx, targetStaffId.Value, null, token);
        await tx.CommitAsync(token);
        return UnitResult.Success<ErrorList>();
    }

    private static async Task<bool?> FindReceiptAsync(DatabaseTransaction tx, WorkingScheduleCommand command,
        CancellationToken token)
    {
        var receipt = await tx.Query("SELECT author_staff_id AS \"AuthorId\", operation AS \"Operation\", target_id AS \"TargetId\", fingerprint AS \"Fingerprint\" FROM public.working_schedule_commands WHERE command_id=@id")
            .WithParameter("id", command.CommandId).GetSingleOrDefaultAsync<ReceiptRow>(token);
        if (receipt is null) return null;
        return receipt.AuthorId == command.AuthorId.Value && receipt.Operation == OperationCode(command.Kind)
            && receipt.TargetId == command.TargetId && CryptographicOperations.FixedTimeEquals(receipt.Fingerprint, command.Fingerprint());
    }

    private static async Task<bool> AddReceiptAsync(DatabaseTransaction tx, WorkingScheduleCommand command,
        CancellationToken token)
    {
        var inserted = await tx.Query("""
            INSERT INTO public.working_schedule_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@id,@author,@operation,@target,@fingerprint) ON CONFLICT DO NOTHING RETURNING command_id
            """).WithParameter("id", command.CommandId).WithParameter("author", command.AuthorId.Value)
            .WithParameter("operation", OperationCode(command.Kind)).WithParameter("target", command.TargetId)
            .WithParameter("fingerprint", command.Fingerprint()).GetSingleOrDefaultAsync<Guid?>(token);
        return inserted is not null;
    }

    private static string OperationCode(WorkingScheduleCommandKind kind) => kind switch
    {
        WorkingScheduleCommandKind.CreateRequest => "working-schedule-request.create",
        WorkingScheduleCommandKind.EditRequest => "working-schedule-request.edit",
        WorkingScheduleCommandKind.WithdrawRequest => "working-schedule-request.withdraw",
        WorkingScheduleCommandKind.RejectRequest => "working-schedule-request.reject",
        WorkingScheduleCommandKind.ApproveRequest => "working-schedule-request.approve",
        WorkingScheduleCommandKind.ApplyDirect => "working-schedule.apply-direct",
        _ => throw new ArgumentOutOfRangeException(nameof(kind))
    };

    private static async Task AddHistoryAsync(DatabaseTransaction tx, WorkingScheduleCommand command, StaffId staffId,
        string? before, string? after, string? comment, string? decisionComment, string action,
        CancellationToken token, Guid? requestId = null) =>
        await tx.Query("""
            INSERT INTO public.working_schedule_history(command_id, actor_staff_id, staff_id, request_id, action,
                before_schedule, after_schedule, comment, decision_comment)
            VALUES (@command,@actor,@staff,@request,@action,CAST(@before AS jsonb),CAST(@after AS jsonb),@comment,@decision)
            """).WithParameter("command", command.CommandId).WithParameter("actor", command.AuthorId.Value)
            .WithParameter("staff", staffId.Value).WithParameter("request", requestId).WithParameter("action", action)
            .WithParameter("before", before).WithParameter("after", after).WithParameter("comment", comment)
            .WithParameter("decision", decisionComment).ExecuteAsync(token);

    private Task AddAppliedHistoryAsync(DatabaseTransaction tx, WorkingScheduleCommand command, StaffId staffId,
        string? before, string after, CancellationToken token) => tx.Query("""
            INSERT INTO public.working_schedule_history(command_id,actor_staff_id,staff_id,request_id,action,
                before_schedule,after_schedule,decision_comment)
            VALUES (@command,@actor,@staff,@request,@action,CAST(@before AS jsonb),CAST(@after AS jsonb),@decision)
            """).WithParameter("command", command.CommandId).WithParameter("actor", command.AuthorId.Value)
        .WithParameter("staff", staffId.Value)
        .WithParameter("request", command.Kind == WorkingScheduleCommandKind.ApproveRequest ? command.TargetId : null)
        .WithParameter("action", command.Kind == WorkingScheduleCommandKind.ApproveRequest ? "request_approved" : "schedule_applied")
        .WithParameter("before", before).WithParameter("after", after)
        .WithParameter("decision", command.DecisionComment is null ? null
            : protector.Protect(command.DecisionComment, HistoryContext(command.CommandId, "decision"))).ExecuteAsync(token);

    private static string Serialize(WorkingScheduleDefinition? schedule) => JsonSerializer.Serialize(schedule, Json);
    private static WorkingScheduleDefinition? Deserialize(string? value) => value is null ? null : JsonSerializer.Deserialize<WorkingScheduleDefinition>(value, Json);
    private static WorkingScheduleRequestState ParseState(string state) => state switch
    {
        "pending" => WorkingScheduleRequestState.Pending,
        "approved" => WorkingScheduleRequestState.Approved,
        "rejected" => WorkingScheduleRequestState.Rejected,
        "withdrawn" => WorkingScheduleRequestState.Withdrawn,
        _ => throw new InvalidOperationException("Invalid persisted working schedule request state.")
    };
    private static string RequestContext(Guid id, string field) => $"working-schedule-request:{id:D}:{field}";
    private static string HistoryContext(Guid commandId, string field) => $"working-schedule-history:{commandId:D}:{field}";
    private static string ToPascal(string role) => string.Concat(role.Split('_').Select(part => char.ToUpperInvariant(part[0]) + part[1..]));
    private static UnitResult<ErrorList> Forbidden() => UnitResult.Failure(ErrorList.Single(new ModelError.Forbidden()));
    private static UnitResult<ErrorList> NotFound(string field) => UnitResult.Failure(ErrorList.Single(new ModelError.NotFound(), field));
    private static UnitResult<ErrorList> Invalid(string field) => UnitResult.Failure(ErrorList.Single(new ModelError.InvalidValue(), field));
    private static UnitResult<ErrorList> Duplicate() => UnitResult.Failure(ErrorList.Single(new ModelError.Duplicate()));
    private static UnitResult<ErrorList> Conflict() => UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));

    private sealed class IdentityRow { public string Role { get; set; } = ""; public bool CanReadAll { get; set; } }
    private sealed class EmployeeRow { public Guid StaffId { get; set; } public string Name { get; set; } = ""; public long Revision { get; set; } public string? ScheduleJson { get; set; } }
    private sealed class RequestRow { public Guid Id { get; set; } public Guid StaffId { get; set; } public string AuthorName { get; set; } = ""; public string State { get; set; } = ""; public long Revision { get; set; } public string? ScheduleJson { get; set; } public string? Comment { get; set; } public string? DecisionComment { get; set; } }
    private sealed class ReceiptRow { public Guid AuthorId { get; set; } public string Operation { get; set; } = ""; public Guid TargetId { get; set; } public byte[] Fingerprint { get; set; } = []; }
    private sealed class MeetingIntervalRow
    {
        public DateTimeOffset StartsAt { get; set; }
        public DateTimeOffset EndsAt { get; set; }
    }
}
