using System.Security.Cryptography;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Application.Operations;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence.Vacations;

/// <summary>Persists vacation lifecycle commands, append-only history and notifications atomically.</summary>
public sealed partial class VacationsStore(Database database, PersonalDataProtector protector,
    NotificationPublisher notifications) : IVacationsStore, IVacationDirectoryStore
{
    /// <summary>Reads vacations visible to the current staff member.</summary>
    public async Task<Result<IReadOnlyList<VacationEntry>, ErrorList>> ReadVacationsAsync(StaffId actorId, Guid? clientId,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var actor = await ResolveActorAsync(tx, actorId, cancellationToken);
        if (actor.IsFailure) return actor.Error;

        IReadOnlyList<VacationRow> rows;
        if (clientId is { } client)
        {
            var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, actorId,
                StaffPermission.ClientAbsences, [DateTimeOffset.UtcNow], cancellationToken);
            if (permission.IsFailure) return permission.Error;
            if (client == Guid.Empty) return Invalid("clientId").Error;
            rows = await tx.Query("""
                SELECT id AS "Id", subject_type AS "SubjectType", client_id AS "ClientId", staff_id AS "StaffId",
                    starts_at AS "StartsAt", ends_at AS "EndsAt", comment AS "Comment", is_deleted AS "IsDeleted", revision AS "Revision"
                FROM public.vacations WHERE subject_type='client' AND client_id=@id
                ORDER BY starts_at, id
                """).WithParameter("id", client).GetAllAsync<VacationRow>(cancellationToken);
        }
        else
        {
            rows = await tx.Query("""
                SELECT id AS "Id", subject_type AS "SubjectType", client_id AS "ClientId", staff_id AS "StaffId",
                    starts_at AS "StartsAt", ends_at AS "EndsAt", comment AS "Comment", is_deleted AS "IsDeleted", revision AS "Revision"
                FROM public.vacations
                WHERE subject_type='staff' AND (@super OR staff_id=@actor)
                ORDER BY starts_at, id
                """).WithParameter("super", actor.Value.Role == StaffRole.Superuser).WithParameter("actor", actorId.Value)
                .GetAllAsync<VacationRow>(cancellationToken);
        }
        return Result.Success<IReadOnlyList<VacationEntry>, ErrorList>(rows.Select(MapVacation).ToArray());
    }

    /// <summary>Reads own requests, or all requests for a superuser.</summary>
    public async Task<Result<IReadOnlyList<VacationRequestEntry>, ErrorList>> ReadRequestsAsync(StaffId actorId,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var actor = await ResolveActorAsync(tx, actorId, cancellationToken);
        if (actor.IsFailure) return actor.Error;
        var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, actorId,
            StaffPermission.OwnAbsenceRequests, [DateTimeOffset.UtcNow], cancellationToken, subjectOwner: actorId);
        if (permission.IsFailure && actor.Value.Role != StaffRole.Superuser) return permission.Error;
        var rows = await tx.Query("""
            SELECT r.id AS "Id", r.staff_id AS "StaffId", r.target_vacation_id AS "TargetVacationId",
                r.starts_at AS "StartsAt", r.ends_at AS "EndsAt", r.comment AS "Comment", r.decision_comment AS "DecisionComment",
                r.state AS "State", r.deletes_target AS "IsDeletion", r.result_vacation_id AS "ResultVacationId", r.revision AS "Revision",
                COALESCE(NULLIF(btrim(s.first_name), ''),
                    CASE WHEN NULLIF(btrim(s.last_name), '') IS NULL THEN credential.login END, '') AS "FirstName",
                COALESCE(s.last_name, '') AS "LastName"
            FROM public.vacation_requests r JOIN public.staff_access_state s ON s.staff_id=r.staff_id
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            WHERE @super OR r.staff_id=@actor ORDER BY r.created_at DESC, r.id
            """).WithParameter("super", actor.Value.Role == StaffRole.Superuser).WithParameter("actor", actorId.Value)
            .GetAllAsync<RequestRow>(cancellationToken);
        return Result.Success<IReadOnlyList<VacationRequestEntry>, ErrorList>(rows.Select(MapRequest).ToArray());
    }

    /// <summary>Reads authorized vacation history and decrypts its comments.</summary>
    public Task<Result<IReadOnlyList<VacationHistoryEntry>, ErrorList>> ReadVacationHistoryAsync(StaffId actorId,
        VacationId vacationId, CancellationToken cancellationToken) =>
        ReadHistoryAsync(actorId, vacationId.Value, true, cancellationToken);

    /// <summary>Reads authorized request history and decrypts its comments.</summary>
    public Task<Result<IReadOnlyList<VacationHistoryEntry>, ErrorList>> ReadRequestHistoryAsync(StaffId actorId,
        VacationRequestId requestId, CancellationToken cancellationToken) =>
        ReadHistoryAsync(actorId, requestId.Value, false, cancellationToken);

    /// <summary>Applies a command, history and notifications in one transaction.</summary>
    public async Task<UnitResult<ErrorList>> ExecuteAsync(VacationCommand command,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!ValidCommand(command)) return Invalid("command");
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        await SchedulingLocks.AcquireAvailabilityGateAsync(tx, command.Kind is
            VacationCommandKinds.ChangeVacation or VacationCommandKinds.DeleteVacation
            or VacationCommandKinds.ApproveVacationChange or VacationCommandKinds.ApproveVacationDeletion,
            cancellationToken);
        var author = await ResolveActorAsync(tx, command.AuthorId, cancellationToken);
        if (author.IsFailure) return Forbidden();

        var permission = PermissionFor(command.Kind);
        if (command.Kind is VacationCommandKinds.ChangeVacation or VacationCommandKinds.DeleteVacation)
        {
            var targetType = await tx.Query("SELECT subject_type FROM public.vacations WHERE id=@id")
                .WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<string>(cancellationToken);
            if (targetType is null) return NotFound("vacationId");
            permission = targetType == "client" ? StaffPermission.ClientAbsences : StaffPermission.StaffAbsenceApproval;
        }
        var permissionAt = command.StartsAt ?? DateTimeOffset.UtcNow;
        var authorization = await StaffPolicyStore.AuthorizeWriteAsync(tx, command.AuthorId, permission,
            [permissionAt], cancellationToken,
            subjectOwner: permission == StaffPermission.OwnAbsenceRequests ? command.AuthorId : null);
        if (authorization.IsFailure) return authorization;
        if (command.Kind == VacationCommandKinds.CreateStaffVacation && author.Value.Role != StaffRole.Superuser) return Forbidden();
        if ((command.Kind is VacationCommandKinds.RejectRequest or VacationCommandKinds.ApproveNewVacation
            or VacationCommandKinds.ApproveVacationChange or VacationCommandKinds.ApproveVacationDeletion)
            && author.Value.Role != StaffRole.Superuser) return Forbidden();

        var fingerprint = command.Fingerprint();
        var inserted = await tx.Query("""
            INSERT INTO public.vacation_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@id,@author,@operation,@target,@fingerprint)
            ON CONFLICT DO NOTHING RETURNING command_id
            """).WithParameter("id", command.CommandId).WithParameter("author", command.AuthorId.Value)
            .WithParameter("operation", command.Kind).WithParameter("target", command.TargetId)
            .WithParameter("fingerprint", fingerprint).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (inserted is null)
        {
            var prior = await tx.Query("""
                SELECT author_staff_id AS "AuthorId", operation AS "Operation", target_id AS "TargetId", fingerprint AS "Fingerprint"
                FROM public.vacation_commands WHERE command_id=@id
                """).WithParameter("id", command.CommandId).GetSingleOrDefaultAsync<ReceiptRow>(cancellationToken);
            if (prior is null || prior.AuthorId != command.AuthorId.Value || prior.Operation != command.Kind
                || prior.TargetId != command.TargetId || !MatchesFingerprint(command, fingerprint, prior.Fingerprint))
                return Invalid("commandId");
            await tx.CommitAsync(cancellationToken);
            return UnitResult.Success<ErrorList>();
        }

        var result = command.Kind switch
        {
            VacationCommandKinds.CreateClientVacation => await CreateVacationAsync(tx, command, false, cancellationToken),
            VacationCommandKinds.CreateStaffVacation => await CreateVacationAsync(tx, command, true, cancellationToken),
            VacationCommandKinds.ChangeVacation => await ChangeVacationAsync(tx, command, author.Value.Role, cancellationToken),
            VacationCommandKinds.DeleteVacation => await DeleteVacationAsync(tx, command, author.Value.Role, cancellationToken),
            VacationCommandKinds.CreateRequest => await CreateRequestAsync(tx, command, cancellationToken),
            VacationCommandKinds.EditRequest => await EditRequestAsync(tx, command, author.Value.Role, cancellationToken),
            VacationCommandKinds.WithdrawRequest => await DecideRequestAsync(tx, command, "withdrawn", author.Value.Role, cancellationToken),
            VacationCommandKinds.RejectRequest => await DecideRequestAsync(tx, command, "rejected", author.Value.Role, cancellationToken),
            VacationCommandKinds.ApproveNewVacation => await ApproveNewAsync(tx, command, cancellationToken),
            VacationCommandKinds.ApproveVacationChange => await ApproveChangeAsync(tx, command, false, cancellationToken),
            VacationCommandKinds.ApproveVacationDeletion => await ApproveChangeAsync(tx, command, true, cancellationToken),
            _ => Invalid("kind")
        };
        if (result.IsFailure) return result;
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> CreateVacationAsync(DatabaseTransaction tx,
        VacationCommand command, bool staff, CancellationToken cancellationToken)
    {
        if (staff ? command.ClientId is not null : command.StaffSubjectId is not null) return Invalid("subject");
        var period = Period(command);
        if (period.IsFailure) return period.Error;
        VacationSubject subject;
        if (staff)
        {
            var staffId = command.StaffSubjectId ?? command.AuthorId.Value;
            if (!await ExistsAsync(tx, "public.staff_access_state", "staff_id", staffId, cancellationToken)) return NotFound("staffId");
            subject = new VacationSubject.Staff(new StaffId(staffId));
        }
        else
        {
            if (command.ClientId is not { } clientId || clientId == Guid.Empty) return Invalid("clientId");
            if (!await ExistsAsync(tx, "public.clients", "id", clientId, cancellationToken)) return NotFound("clientId");
            subject = new VacationSubject.Client(new ClientId(clientId));
        }
        var vacation = VacationRules.Create(new VacationId(command.TargetId), subject, period.Value, null, command.Comment);
        if (vacation.IsFailure) return vacation.Error;
        await LockSubjectAsync(tx, subject, cancellationToken);
        if (await HasOverlapAsync(tx, subject, period.Value, null, cancellationToken)) return Conflict();
        if (await HasCalendarConflictAsync(tx, subject, period.Value, cancellationToken))
            return Error(new AbsenceError.ConflictingAppointments());
        await LockEntityAsync(tx, "vacation", command.TargetId, cancellationToken);
        if (await ExistsAsync(tx, "public.vacations", "id", command.TargetId, cancellationToken)) return Conflict();
        var protectedComment = protector.Protect(vacation.Value.Comment, VacationContext(command.TargetId, "comment"));
        await tx.Query("""
            INSERT INTO public.vacations(id,subject_type,client_id,staff_id,starts_at,ends_at,comment)
            VALUES (@id,@type,@client,@staff,@start,@end,@comment)
            """).WithParameter("id", command.TargetId).WithParameter("type", staff ? "staff" : "client")
            .WithParameter("client", staff ? null : command.ClientId)
            .WithParameter("staff", staff ? command.StaffSubjectId ?? command.AuthorId.Value : null)
            .WithParameter("start", period.Value.StartsAt).WithParameter("end", period.Value.EndsAt)
            .WithParameter("comment", protectedComment).ExecuteAsync(cancellationToken);
        await AddHistoryAsync(tx, command, command.TargetId, null, staff ? "staff-vacation-created" : "client-vacation-created",
            null, period.Value, command.Comment, null, cancellationToken);
        if (staff && subject is VacationSubject.Staff targetStaff)
            await NotifyVacationAsync(tx, targetStaff.Id, command.TargetId, command.CommandId, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> ChangeVacationAsync(DatabaseTransaction tx,
        VacationCommand command, StaffRole authorRole, CancellationToken cancellationToken)
    {
        var current = await ReadVacationAsync(tx, command.TargetId, true, cancellationToken);
        if (current is null) return NotFound("vacationId");
        var currentRevision = await ReadRevisionAsync(tx, "vacations", command.TargetId, cancellationToken);
        if (currentRevision != command.ExpectedRevision) return Conflict();
        if (current.IsDeleted) return Error(new VacationError.VacationDeleted());
        if (current.Subject is VacationSubject.Staff subjectStaff && authorRole != StaffRole.Superuser)
            return Error(subjectStaff.Id == command.AuthorId ? new ModelError.DecisionRequired() : new ModelError.Forbidden());
        var period = Period(command);
        if (period.IsFailure) return period.Error;
        await LockSubjectAsync(tx, current.Subject, cancellationToken);
        if (await HasOverlapAsync(tx, current.Subject, period.Value, current.Id.Value, cancellationToken)) return Conflict();
        if (await HasCalendarConflictAsync(tx, current.Subject, period.Value, cancellationToken))
            return Error(new AbsenceError.ConflictingAppointments());
        var restoredCurrent = VacationRules.Restore(current.Id, current.Subject, current.Period, null, current.Comment);
        if (restoredCurrent.IsFailure) return restoredCurrent.Error;
        var changed = VacationRules.ChangePeriod(restoredCurrent.Value, period.Value);
        if (changed.IsFailure) return changed.Error;
        var comment = command.Comment is null ? current.Comment
            : string.IsNullOrWhiteSpace(command.Comment) ? null : command.Comment.Trim();
        var updated = await tx.Query("""
            UPDATE public.vacations SET starts_at=@start,ends_at=@end,comment=@comment,revision=revision+1,
                updated_at=clock_timestamp() WHERE id=@id AND revision=@revision RETURNING id
            """).WithParameter("start", period.Value.StartsAt).WithParameter("end", period.Value.EndsAt)
            .WithParameter("comment", comment is null ? null : protector.Protect(comment, VacationContext(command.TargetId, "comment")))
            .WithParameter("id", command.TargetId).WithParameter("revision", currentRevision)
            .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (updated is null) return Conflict();
        if (comment != current.Comment)
            await AuditContext.SetChangedFieldsAsync(tx, new Dictionary<string, object> { ["commentChanged"] = true }, cancellationToken);
        await AddHistoryAsync(tx, command, command.TargetId, null, "vacation-changed", current.Period,
            period.Value, command.Comment, null, cancellationToken);
        if (current.Subject is VacationSubject.Staff targetStaff)
            await NotifyVacationAsync(tx, targetStaff.Id, command.TargetId, command.CommandId, cancellationToken);
        if (period.Value.StartsAt > current.Period.StartsAt || period.Value.EndsAt < current.Period.EndsAt)
            await CalendarSeriesStore.RestoreAfterVacationChangeAsync(tx, current.Subject, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> DeleteVacationAsync(DatabaseTransaction tx,
        VacationCommand command, StaffRole authorRole, CancellationToken cancellationToken)
    {
        var current = await ReadVacationAsync(tx, command.TargetId, true, cancellationToken);
        if (current is null) return NotFound("vacationId");
        var currentRevision = await ReadRevisionAsync(tx, "vacations", command.TargetId, cancellationToken);
        if (currentRevision != command.ExpectedRevision) return Conflict();
        if (current.IsDeleted) return Error(new VacationError.VacationDeleted());
        if (current.Subject is VacationSubject.Staff subjectStaff && authorRole != StaffRole.Superuser)
            return Error(subjectStaff.Id == command.AuthorId ? new ModelError.DecisionRequired() : new ModelError.Forbidden());
        await LockSubjectAsync(tx, current.Subject, cancellationToken);
        var deleted = await tx.Query("""
            UPDATE public.vacations SET is_deleted=true,revision=revision+1,updated_at=clock_timestamp()
            WHERE id=@id AND revision=@revision RETURNING id
            """).WithParameter("id", command.TargetId).WithParameter("revision", currentRevision)
            .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (deleted is null) return Conflict();
        await AddHistoryAsync(tx, command, command.TargetId, null, "vacation-deleted", current.Period,
            null, command.Comment, null, cancellationToken);
        if (current.Subject is VacationSubject.Staff targetStaff)
            await NotifyVacationAsync(tx, targetStaff.Id, command.TargetId, command.CommandId, cancellationToken);
        await CalendarSeriesStore.RestoreAfterVacationChangeAsync(tx, current.Subject, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static bool MatchesFingerprint(VacationCommand command, byte[] fingerprint, byte[] stored)
    {
        if (CryptographicOperations.FixedTimeEquals(stored, fingerprint)) return true;

        var legacyKind = command.Kind switch
        {
            VacationCommandKinds.CreateStaffVacation => "staff-vacation-created",
            VacationCommandKinds.CreateClientVacation => "client-vacation-created",
            VacationCommandKinds.CreateRequest => RequestCreatedAction(command),
            _ => null
        };
        return legacyKind is not null
            && CryptographicOperations.FixedTimeEquals(stored, (command with { Kind = legacyKind }).Fingerprint());
    }

    private static string RequestCreatedAction(VacationCommand command) =>
        command.TargetVacationId is null ? "request-created"
        : command.IsDeletion ? "deletion-request-created" : "change-request-created";

    private async Task<UnitResult<ErrorList>> CreateRequestAsync(DatabaseTransaction tx,
        VacationCommand command, CancellationToken cancellationToken)
    {
        VacationRequest request;
        TimeInterval requestPeriod;
        Vacation? targetVacation = null;
        if (command.TargetVacationId is { } targetId)
        {
            targetVacation = await ReadVacationAsync(tx, targetId, true, cancellationToken);
            if (targetVacation is null) return NotFound("targetVacationId");
            if (targetVacation.IsDeleted || targetVacation.Subject is not VacationSubject.Staff staffSubject
                || staffSubject.Id != command.AuthorId) return Forbidden();
            if (command.IsDeletion && (command.StartsAt is not null || command.EndsAt is not null))
                return Invalid("period");
            var period = command.IsDeletion
                ? Result.Success<TimeInterval, ErrorList>(targetVacation.Period) : Period(command);
            if (period.IsFailure) return period.Error;
            requestPeriod = period.Value;
            var restored = VacationRequestRules.Restore(new VacationRequestId(command.TargetId), targetVacation.Subject,
                requestPeriod, targetVacation.Id, command.IsDeletion, command.Comment, null,
                new VacationRequestStatus.Pending());
            if (restored.IsFailure) return restored.Error;
            request = restored.Value;
        }
        else
        {
            if (command.IsDeletion) return Invalid("targetVacationId");
            var period = Period(command);
            if (period.IsFailure) return period.Error;
            var created = VacationRequestRules.Create(new VacationRequestId(command.TargetId),
                new VacationSubject.Staff(command.AuthorId), period.Value, command.Comment);
            if (created.IsFailure) return created.Error;
            request = created.Value;
            requestPeriod = period.Value;
        }
        var subject = new VacationSubject.Staff(command.AuthorId);
        await LockSubjectAsync(tx, subject, cancellationToken);
        if (await HasOverlapAsync(tx, subject, requestPeriod, targetVacation?.Id.Value, cancellationToken)) return Conflict();
        await LockEntityAsync(tx, "request", command.TargetId, cancellationToken);
        if (await ExistsAsync(tx, "public.vacation_requests", "id", command.TargetId, cancellationToken)) return Conflict();
        await InsertRequestAsync(tx, request, cancellationToken);
        await AddHistoryAsync(tx, command, targetVacation?.Id.Value, command.TargetId,
            RequestCreatedAction(command),
            null, requestPeriod, request.Comment, null, cancellationToken);
        await NotifyRequestAsync(tx, request.Id, request.Subject, command.CommandId, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> EditRequestAsync(DatabaseTransaction tx,
        VacationCommand command, StaffRole authorRole, CancellationToken cancellationToken)
    {
        var current = await ReadRequestAsync(tx, command.TargetId, cancellationToken);
        if (current is null) return NotFound("requestId");
        var currentRevision = await ReadRevisionAsync(tx, "vacation_requests", command.TargetId, cancellationToken);
        if (currentRevision != command.ExpectedRevision) return Conflict();
        if (current.Subject is not VacationSubject.Staff author || author.Id != command.AuthorId) return Forbidden();
        var request = VacationRequestRules.Restore(current.Id, current.Subject, current.Period, current.Target,
            current.DeletesTarget, current.Comment, current.ResponseComment, current.Status);
        if (request.IsFailure) return request.Error;
        var period = Period(command);
        if (period.IsFailure) return period.Error;
        var changed = VacationRequestOperations.Edit(request.Value, period.Value, command.Comment,
            new Actor.Staff(command.AuthorId, authorRole));
        if (changed.IsFailure) return changed.Error;
        await LockSubjectAsync(tx, current.Subject, cancellationToken);
        if (await HasOverlapAsync(tx, current.Subject, period.Value, current.Target?.Value, cancellationToken)) return Conflict();
        var updated = await UpdateRequestAsync(tx, command, changed.Value, currentRevision, cancellationToken);
        if (updated.IsFailure) return updated;
        if (changed.Value.Comment != current.Comment)
            await AuditContext.SetChangedFieldsAsync(tx, new Dictionary<string, object> { ["commentChanged"] = true }, cancellationToken);
        await AddHistoryAsync(tx, command, current.Target?.Value, command.TargetId, "request-edited",
            current.Period, period.Value, command.Comment, null, cancellationToken);
        await NotifyRequestAsync(tx, current.Id, current.Subject, command.CommandId, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> DecideRequestAsync(DatabaseTransaction tx,
        VacationCommand command, string state, StaffRole authorRole, CancellationToken cancellationToken)
    {
        var current = await ReadRequestAsync(tx, command.TargetId, cancellationToken);
        if (current is null) return NotFound("requestId");
        var currentRevision = await ReadRevisionAsync(tx, "vacation_requests", command.TargetId, cancellationToken);
        if (currentRevision != command.ExpectedRevision) return Conflict();
        var request = VacationRequestRules.Restore(current.Id, current.Subject, current.Period, current.Target,
            current.DeletesTarget, current.Comment, current.ResponseComment, current.Status);
        if (request.IsFailure) return request.Error;
        Result<VacationRequest, ErrorList> decision;
        if (state == "withdrawn")
        {
            decision = VacationRequestOperations.Withdraw(request.Value, new Actor.Staff(command.AuthorId, authorRole));
            if (current.Subject is not VacationSubject.Staff owner || owner.Id != command.AuthorId) return Forbidden();
        }
        else decision = VacationRequestOperations.Reject(request.Value, command.DecisionComment,
            new Actor.Staff(command.AuthorId, authorRole));
        if (decision.IsFailure) return decision.Error;
        var saved = await SaveRequestDecisionAsync(tx, command, decision.Value, currentRevision, state, cancellationToken);
        if (saved.IsFailure) return saved;
        await AddHistoryAsync(tx, command, current.Target?.Value, command.TargetId,
            state == "withdrawn" ? "request-withdrawn" : "request-rejected", current.Period,
            current.Period, current.Comment, command.DecisionComment, cancellationToken);
        await NotifyRequestAsync(tx, current.Id, current.Subject, command.CommandId, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> ApproveNewAsync(DatabaseTransaction tx,
        VacationCommand command, CancellationToken cancellationToken)
    {
        if (command.VacationId is not { } vacationId || vacationId == Guid.Empty) return Invalid("vacationId");
        var current = await ReadRequestAsync(tx, command.TargetId, cancellationToken);
        if (current is null) return NotFound("requestId");
        var currentRevision = await ReadRevisionAsync(tx, "vacation_requests", command.TargetId, cancellationToken);
        if (currentRevision != command.ExpectedRevision) return Conflict();
        if (current.Target is not null || current.DeletesTarget) return Error(new VacationError.WrongVacation());
        var period = command.StartsAt is null && command.EndsAt is null ? Result.Success<TimeInterval, ErrorList>(current.Period) : Period(command);
        if (period.IsFailure) return period.Error;
        if (current.Subject is not VacationSubject.Staff owner) return Error(new ModelError.InvalidState());
        if (owner.Id == command.AuthorId) return Forbidden();
        if (current.Status is not VacationRequestStatus.Pending) return Error(new VacationError.RequestAlreadyDecided());
        var request = VacationRequestRules.Restore(current.Id, current.Subject, current.Period, null, false,
            current.Comment, current.ResponseComment, current.Status);
        if (request.IsFailure) return request.Error;
        var created = VacationRules.Create(new VacationId(vacationId), current.Subject, period.Value, current.Id, current.Comment);
        if (created.IsFailure) return created.Error;
        await LockSubjectAsync(tx, current.Subject, cancellationToken);
        if (await HasOverlapAsync(tx, current.Subject, period.Value, null, cancellationToken)) return Conflict();
        if (await HasCalendarConflictAsync(tx, current.Subject, period.Value, cancellationToken))
            return Error(new AbsenceError.ConflictingAppointments());
        await LockEntityAsync(tx, "vacation", vacationId, cancellationToken);
        if (await ExistsAsync(tx, "public.vacations", "id", vacationId, cancellationToken)) return Conflict();
        await InsertApprovedVacationAsync(tx, command, created.Value, cancellationToken);
        var savedRequest = await SaveApprovedRequestAsync(tx, command, current, new VacationId(vacationId), cancellationToken);
        if (savedRequest.IsFailure) return savedRequest;
        await AddHistoryAsync(tx, command, vacationId, command.TargetId, "request-approved-new-vacation",
            null, period.Value, current.Comment, command.DecisionComment, cancellationToken);
        await NotifyRequestAsync(tx, current.Id, current.Subject, command.CommandId, cancellationToken);
        await NotifyVacationAsync(tx, owner.Id, vacationId, command.CommandId, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> ApproveChangeAsync(DatabaseTransaction tx,
        VacationCommand command, bool deletion, CancellationToken cancellationToken)
    {
        var current = await ReadRequestAsync(tx, command.TargetId, cancellationToken);
        if (current is null) return NotFound("requestId");
        var currentRevision = await ReadRevisionAsync(tx, "vacation_requests", command.TargetId, cancellationToken);
        if (currentRevision != command.ExpectedRevision) return Conflict();
        if (current.Target is not { } targetId || current.DeletesTarget != deletion) return Error(new VacationError.WrongVacation());
        if (command.TargetVacationId is { } requestedTarget && requestedTarget != targetId.Value)
            return Error(new VacationError.WrongVacation());
        var target = await ReadVacationAsync(tx, targetId.Value, true, cancellationToken);
        if (target is null) return NotFound("targetVacationId");
        var targetRevision = await ReadRevisionAsync(tx, "vacations", targetId.Value, cancellationToken);
        if (target.IsDeleted) return Error(new VacationError.VacationDeleted());
        var period = deletion ? Result.Success<TimeInterval, ErrorList>(target.Period)
            : command.StartsAt is null && command.EndsAt is null ? Result.Success<TimeInterval, ErrorList>(current.Period) : Period(command);
        if (period.IsFailure) return period.Error;
        var request = VacationRequestRules.Restore(current.Id, current.Subject, current.Period, current.Target,
            current.DeletesTarget, current.Comment, current.ResponseComment, current.Status);
        if (request.IsFailure) return request.Error;
        if (current.Status is not VacationRequestStatus.Pending) return Error(new VacationError.RequestAlreadyDecided());
        if (current.Subject is not VacationSubject.Staff owner || owner.Id == command.AuthorId) return Forbidden();
        if (request.Value.DeletesTarget != deletion || request.Value.Target != target.Id
            || request.Value.Subject != target.Subject) return Error(new VacationError.WrongVacation());
        if (deletion && (command.StartsAt is not null || command.EndsAt is not null)) return Invalid("period");
        var changed = deletion
            ? Result.Success<Vacation, ErrorList>(target.Remove())
            : VacationRules.ChangePeriod(target, period.Value);
        if (changed.IsFailure) return changed.Error;
        var changedVacation = changed.Value;
        await LockSubjectAsync(tx, target.Subject, cancellationToken);
        if (!deletion)
        {
            if (await HasOverlapAsync(tx, target.Subject, period.Value, target.Id.Value, cancellationToken)) return Conflict();
            if (await HasCalendarConflictAsync(tx, target.Subject, period.Value, cancellationToken))
                return Error(new AbsenceError.ConflictingAppointments());
        }
        var updatedTarget = await tx.Query("""
            UPDATE public.vacations SET starts_at=@start,ends_at=@end,is_deleted=@deleted,revision=revision+1,
                updated_at=clock_timestamp() WHERE id=@id AND revision=@revision RETURNING id
            """).WithParameter("start", changedVacation.Period.StartsAt).WithParameter("end", changedVacation.Period.EndsAt)
            .WithParameter("deleted", changedVacation.IsDeleted).WithParameter("id", target.Id.Value)
            .WithParameter("revision", targetRevision).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (updatedTarget is null) return Conflict();
        var savedRequest = await SaveApprovedRequestAsync(tx, command, current, target.Id, cancellationToken);
        if (savedRequest.IsFailure) return savedRequest;
        await AddHistoryAsync(tx, command, target.Id.Value, command.TargetId,
            deletion ? "request-approved-vacation-deletion" : "request-approved-vacation-change",
            target.Period, changedVacation.IsDeleted ? null : changedVacation.Period,
            current.Comment, command.DecisionComment, cancellationToken);
        await NotifyRequestAsync(tx, current.Id, current.Subject, command.CommandId, cancellationToken);
        if (target.Subject is VacationSubject.Staff vacationOwner)
            await NotifyVacationAsync(tx, vacationOwner.Id, target.Id.Value, command.CommandId, cancellationToken);
        if (deletion || period.Value.StartsAt > target.Period.StartsAt || period.Value.EndsAt < target.Period.EndsAt)
            await CalendarSeriesStore.RestoreAfterVacationChangeAsync(tx, target.Subject, cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private async Task<Result<IReadOnlyList<VacationHistoryEntry>, ErrorList>> ReadHistoryAsync(StaffId actorId, Guid id,
        bool vacation, CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var actor = await ResolveActorAsync(tx, actorId, cancellationToken);
        if (actor.IsFailure) return actor.Error;
        var owner = vacation
            ? await tx.Query("SELECT subject_type AS \"SubjectType\",staff_id AS \"StaffId\" FROM public.vacations WHERE id=@id")
                .WithParameter("id", id).GetSingleOrDefaultAsync<HistoryOwnerRow>(cancellationToken)
            : await tx.Query("SELECT 'staff' AS \"SubjectType\",staff_id AS \"StaffId\" FROM public.vacation_requests WHERE id=@id")
                .WithParameter("id", id).GetSingleOrDefaultAsync<HistoryOwnerRow>(cancellationToken);
        if (owner is null) return ErrorList.Single(new ModelError.NotFound());
        if (actor.Value.Role != StaffRole.Superuser)
        {
            if (owner.SubjectType == "client")
            {
                var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, actorId,
                    StaffPermission.ClientAbsences, [DateTimeOffset.UtcNow], cancellationToken);
                if (permission.IsFailure) return permission.Error;
            }
            else
            {
                if (owner.StaffId != actorId.Value) return ErrorList.Single(new ModelError.NotFound());
                var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, actorId,
                    StaffPermission.OwnAbsenceRequests, [DateTimeOffset.UtcNow], cancellationToken, subjectOwner: actorId);
                if (permission.IsFailure) return permission.Error;
            }
        }
        var ownerColumn = vacation ? "vacation_id" : "request_id";
        var rows = await tx.Query($"""
            SELECT h.sequence AS "Sequence", h.command_id AS "CommandId", h.actor_staff_id AS "ActorId",
                COALESCE(NULLIF(btrim(concat_ws(' ', s.last_name, s.first_name)), ''), credential.login) AS "ActorName",
                h.vacation_id AS "VacationId", h.request_id AS "RequestId", h.action AS "Action", h.occurred_at AS "At", h.before_starts_at AS "BeforeStartsAt",
                h.before_ends_at AS "BeforeEndsAt", h.after_starts_at AS "AfterStartsAt", h.after_ends_at AS "AfterEndsAt",
                h.comment AS "Comment", h.decision_comment AS "DecisionComment"
            FROM public.vacation_history h
            LEFT JOIN public.staff_access_state s ON s.staff_id=h.actor_staff_id
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
                AND (@super OR s.staff_id=@actor)
            WHERE h.{ownerColumn}=@id ORDER BY h.sequence
            """).WithParameter("id", id).WithParameter("super", actor.Value.Role == StaffRole.Superuser)
            .WithParameter("actor", actorId.Value).GetAllAsync<HistoryRow>(cancellationToken);
        return Result.Success<IReadOnlyList<VacationHistoryEntry>, ErrorList>(rows.Select(row => MapHistory(row, id, vacation)).ToArray());
    }

    private async Task<Result<Actor.Staff, ErrorList>> ResolveActorAsync(DatabaseTransaction tx, StaffId staffId,
        CancellationToken cancellationToken)
    {
        var row = await tx.Query("""
            SELECT role::text AS "Role", is_blocked AS "Blocked", is_archived AS "Archived"
            FROM public.staff_access_state WHERE staff_id=@id FOR SHARE
            """).WithParameter("id", staffId.Value).GetSingleOrDefaultAsync<ActorRow>(cancellationToken);
        if (row is null || row.Blocked || row.Archived || !Enum.TryParse<StaffRole>(ToPascal(row.Role), out var role))
            return ErrorList.Single(new ModelError.Forbidden());
        return new Actor.Staff(staffId, role);
    }

    private async Task<Vacation?> ReadVacationAsync(DatabaseTransaction tx, Guid id, bool lockRow,
        CancellationToken cancellationToken)
    {
        var suffix = lockRow ? " FOR UPDATE" : "";
        var row = await tx.Query($"""
            SELECT id AS "Id",subject_type AS "SubjectType",client_id AS "ClientId",staff_id AS "StaffId",
                starts_at AS "StartsAt",ends_at AS "EndsAt",comment AS "Comment",is_deleted AS "IsDeleted",revision AS "Revision",
                request_id AS "RequestId"
            FROM public.vacations WHERE id=@id{suffix}
            """).WithParameter("id", id).GetSingleOrDefaultAsync<VacationRow>(cancellationToken);
        return row is null ? null : RestoreVacation(row);
    }

    private async Task<VacationRequest?> ReadRequestAsync(DatabaseTransaction tx, Guid id,
        CancellationToken cancellationToken)
    {
        var row = await tx.Query("""
            SELECT id AS "Id",staff_id AS "StaffId",target_vacation_id AS "TargetVacationId",starts_at AS "StartsAt",
                ends_at AS "EndsAt",comment AS "Comment",decision_comment AS "DecisionComment",state AS "State",
                deletes_target AS "IsDeletion",result_vacation_id AS "ResultVacationId",revision AS "Revision"
            FROM public.vacation_requests WHERE id=@id FOR UPDATE
            """).WithParameter("id", id).GetSingleOrDefaultAsync<RequestRow>(cancellationToken);
        return row is null ? null : RestoreRequest(row);
    }

    private async Task InsertRequestAsync(DatabaseTransaction tx, VacationRequest request,
        CancellationToken cancellationToken)
    {
        await tx.Query("""
            INSERT INTO public.vacation_requests(id,staff_id,target_vacation_id,starts_at,ends_at,comment,deletes_target)
            VALUES (@id,@staff,@target,@start,@end,@comment,@deletion)
            """).WithParameter("id", request.Id.Value).WithParameter("staff", ((VacationSubject.Staff)request.Subject).Id.Value)
            .WithParameter("target", request.Target?.Value).WithParameter("start", request.Period.StartsAt)
            .WithParameter("end", request.Period.EndsAt).WithParameter("comment", protector.Protect(request.Comment, RequestContext(request.Id.Value, "comment")))
            .WithParameter("deletion", request.DeletesTarget).ExecuteAsync(cancellationToken);
    }

    private async Task<UnitResult<ErrorList>> UpdateRequestAsync(DatabaseTransaction tx, VacationCommand command, VacationRequest request,
        long revision, CancellationToken cancellationToken)
    {
        var updated = await tx.Query("""
            UPDATE public.vacation_requests SET starts_at=@start,ends_at=@end,comment=@comment,revision=revision+1,
                updated_at=clock_timestamp() WHERE id=@id AND revision=@revision RETURNING id
            """).WithParameter("start", request.Period.StartsAt).WithParameter("end", request.Period.EndsAt)
            .WithParameter("comment", protector.Protect(request.Comment, RequestContext(request.Id.Value, "comment")))
            .WithParameter("id", command.TargetId).WithParameter("revision", revision)
            .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        return updated is null ? Conflict() : UnitResult.Success<ErrorList>();
    }

    private async Task<UnitResult<ErrorList>> SaveRequestDecisionAsync(DatabaseTransaction tx, VacationCommand command,
        VacationRequest request, long revision, string state, CancellationToken cancellationToken)
    {
        var updated = await tx.Query("""
            UPDATE public.vacation_requests SET state=@state,decision_comment=@comment,revision=revision+1,
                updated_at=clock_timestamp() WHERE id=@id AND revision=@revision RETURNING id
            """).WithParameter("state", state).WithParameter("comment", request.ResponseComment is null ? null
                : protector.Protect(request.ResponseComment, RequestContext(request.Id.Value, "decision")))
            .WithParameter("id", command.TargetId).WithParameter("revision", revision)
            .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        return updated is null ? Conflict() : UnitResult.Success<ErrorList>();
    }

    private async Task InsertApprovedVacationAsync(DatabaseTransaction tx, VacationCommand command, Vacation vacation,
        CancellationToken cancellationToken)
    {
        var staff = (VacationSubject.Staff)vacation.Subject;
        await tx.Query("""
            INSERT INTO public.vacations(id,subject_type,staff_id,starts_at,ends_at,comment,request_id)
            VALUES (@id,'staff',@staff,@start,@end,@comment,@request)
            """).WithParameter("id", vacation.Id.Value).WithParameter("staff", staff.Id.Value)
            .WithParameter("start", vacation.Period.StartsAt).WithParameter("end", vacation.Period.EndsAt)
            .WithParameter("comment", protector.Protect(vacation.Comment, VacationContext(vacation.Id.Value, "comment")))
            .WithParameter("request", vacation.RequestId?.Value).ExecuteAsync(cancellationToken);
    }

    private async Task<UnitResult<ErrorList>> SaveApprovedRequestAsync(DatabaseTransaction tx, VacationCommand command,
        VacationRequest current, VacationId resultVacationId, CancellationToken cancellationToken)
    {
        var updated = await tx.Query("""
            UPDATE public.vacation_requests SET state='approved',result_vacation_id=@vacation,
                decision_comment=@comment,revision=revision+1,updated_at=clock_timestamp()
            WHERE id=@id AND revision=@revision RETURNING id
            """).WithParameter("vacation", resultVacationId.Value).WithParameter("comment", command.DecisionComment is null ? null
                : protector.Protect(command.DecisionComment, RequestContext(current.Id.Value, "decision")))
            .WithParameter("id", current.Id.Value).WithParameter("revision", command.ExpectedRevision)
            .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        return updated is null ? Conflict() : UnitResult.Success<ErrorList>();
    }

    private async Task AddHistoryAsync(DatabaseTransaction tx, VacationCommand command, Guid? vacationId,
        Guid? requestId, string action, TimeInterval? before, TimeInterval? after, string? comment,
        string? decisionComment, CancellationToken cancellationToken)
    {
        if (vacationId is not null && requestId is not null)
        {
            await AddHistoryAsync(tx, command, vacationId, null, action, before, after, comment,
                decisionComment, cancellationToken);
            await AddHistoryAsync(tx, command, null, requestId, action, before, after, comment,
                decisionComment, cancellationToken);
            return;
        }
        var context = $"vacation-history:{command.CommandId:D}:{vacationId?.ToString("D") ?? requestId?.ToString("D")}";
        await tx.Query("""
            INSERT INTO public.vacation_history(command_id,actor_staff_id,vacation_id,request_id,action,
                before_starts_at,before_ends_at,after_starts_at,after_ends_at,comment,decision_comment)
            VALUES (@command,@actor,@vacation,@request,@action,@beforeStart,@beforeEnd,@afterStart,@afterEnd,@comment,@decision)
            """).WithParameter("command", command.CommandId).WithParameter("actor", command.AuthorId.Value)
            .WithParameter("vacation", vacationId).WithParameter("request", requestId).WithParameter("action", action)
            .WithParameter("beforeStart", before?.StartsAt).WithParameter("beforeEnd", before?.EndsAt)
            .WithParameter("afterStart", after?.StartsAt).WithParameter("afterEnd", after?.EndsAt)
            .WithParameter("comment", protector.Protect(comment, context + ":comment"))
            .WithParameter("decision", protector.Protect(decisionComment, context + ":decision"))
            .ExecuteAsync(cancellationToken);
    }

    private async Task NotifyRequestAsync(DatabaseTransaction tx, VacationRequestId requestId,
        VacationSubject subject, Guid commandId, CancellationToken cancellationToken)
    {
        var now = await NowAsync(tx, cancellationToken);
        var recipients = await tx.Query("""
            SELECT staff_id AS "Id",role::text AS "Role" FROM public.staff_access_state
                WHERE role='superuser'
            UNION SELECT staff_id AS "Id",role::text AS "Role" FROM public.staff_access_state WHERE staff_id=@author
            """).WithParameter("author", ((VacationSubject.Staff)subject).Id.Value)
            .GetAllAsync<StaffRecipient>(cancellationToken);
        foreach (var recipient in recipients)
        {
            var sent = await notifications.PublishAsync(tx, new NotificationId(Guid.NewGuid()),
                new Actor.Staff(new StaffId(recipient.Id), Enum.Parse<StaffRole>(ToPascal(recipient.Role))),
                new NotificationEvent.VacationRequestChanged(requestId, commandId), now, cancellationToken);
            if (sent.IsFailure) throw new InvalidOperationException("Unable to publish vacation request notification.");
        }
    }

    private async Task NotifyVacationAsync(DatabaseTransaction tx, StaffId recipient, Guid vacationId,
        Guid commandId, CancellationToken cancellationToken)
    {
        var now = await NowAsync(tx, cancellationToken);
        var roleName = await tx.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", recipient.Value).GetSingleOrDefaultAsync<string>(cancellationToken);
        if (roleName is null) throw new InvalidOperationException("Vacation notification recipient is unavailable.");
        var sent = await notifications.PublishAsync(tx, new NotificationId(Guid.NewGuid()),
            new Actor.Staff(recipient, Enum.Parse<StaffRole>(ToPascal(roleName))),
            new NotificationEvent.VacationChanged(new VacationId(vacationId), commandId),
            now, cancellationToken);
        if (sent.IsFailure) throw new InvalidOperationException("Unable to publish vacation notification.");
    }

    private static async Task<DateTimeOffset> NowAsync(DatabaseTransaction tx, CancellationToken cancellationToken)
    {
        var now = await tx.Query("SELECT clock_timestamp() AT TIME ZONE 'UTC'").GetSingleAsync<DateTime>(cancellationToken);
        return new DateTimeOffset(DateTime.SpecifyKind(now, DateTimeKind.Utc));
    }

    private static async Task LockSubjectAsync(DatabaseTransaction tx, VacationSubject subject,
        CancellationToken cancellationToken)
    {
        var resource = subject switch
        {
            VacationSubject.Client client => ("client", client.Id.Value),
            VacationSubject.Staff staff => ("staff", staff.Id.Value),
            _ => throw new ArgumentOutOfRangeException(nameof(subject))
        };
        await SchedulingLocks.AcquireAsync(tx, [resource], cancellationToken);
    }

    private static async Task LockEntityAsync(DatabaseTransaction tx, string entity, Guid id,
        CancellationToken cancellationToken)
    {
        var key = $"{entity}:{id:D}";
        await tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 0))")
            .WithParameter("key", key).ExecuteAsync(cancellationToken);
    }

    private static async Task<bool> HasOverlapAsync(DatabaseTransaction tx, VacationSubject subject,
        TimeInterval period, Guid? excludedId, CancellationToken cancellationToken)
    {
        var (kind, subjectId) = subject switch
        {
            VacationSubject.Client client => ("client", client.Id.Value),
            VacationSubject.Staff staff => ("staff", staff.Id.Value),
            _ => throw new ArgumentOutOfRangeException(nameof(subject))
        };
        return await tx.Query("""
            SELECT EXISTS(SELECT 1 FROM public.vacations WHERE subject_type=@kind
                AND (CASE WHEN @kind='client' THEN client_id ELSE staff_id END)=@subject
                AND NOT is_deleted AND id IS DISTINCT FROM @exclude
                AND starts_at < @end AND @start < ends_at)
            """).WithParameter("kind", kind).WithParameter("subject", subjectId)
            .WithParameter("exclude", excludedId).WithParameter("start", period.StartsAt).WithParameter("end", period.EndsAt)
            .GetSingleAsync<bool>(cancellationToken);
    }

    private static async Task<bool> HasCalendarConflictAsync(DatabaseTransaction tx, VacationSubject subject,
        TimeInterval period, CancellationToken cancellationToken)
    {
        var (kind, subjectId) = subject switch
        {
            VacationSubject.Client client => ("client", client.Id.Value),
            VacationSubject.Staff staff => ("staff", staff.Id.Value),
            _ => throw new ArgumentOutOfRangeException(nameof(subject))
        };
        return await tx.Query("""
            SELECT EXISTS(SELECT 1 FROM public.calendar_visible_meetings m
              JOIN public.calendar_meeting_participants p ON p.meeting_id=m.id
              WHERE m.starts_at < @end AND m.starts_at + m.duration_minutes * interval '1 minute' > @start
                AND p.status IN ('scheduled','completed')
                AND CASE WHEN @kind='staff' THEN m.staff_id=@subject ELSE p.client_id=@subject END)
            """).WithParameter("kind", kind).WithParameter("subject", subjectId)
            .WithParameter("start", period.StartsAt).WithParameter("end", period.EndsAt)
            .GetSingleAsync<bool>(cancellationToken);
    }

    private static async Task<bool> ExistsAsync(DatabaseTransaction tx, string table, string column,
        Guid id, CancellationToken cancellationToken) =>
        await tx.Query($"SELECT EXISTS(SELECT 1 FROM {table} WHERE {column}=@id)")
            .WithParameter("id", id).GetSingleAsync<bool>(cancellationToken);

    private static async Task<long> ReadRevisionAsync(DatabaseTransaction tx, string table, Guid id,
        CancellationToken cancellationToken) =>
        await tx.Query($"SELECT revision FROM public.{table} WHERE id=@id")
            .WithParameter("id", id).GetSingleAsync<long>(cancellationToken);

    private VacationEntry MapVacation(VacationRow row)
    {
        var vacation = RestoreVacation(row);
        return new VacationEntry(vacation.Id, vacation.Subject, vacation.Period, vacation.Comment,
            row.Revision, vacation.IsDeleted);
    }

    private Vacation RestoreVacation(VacationRow row)
    {
        var period = TimeInterval.Create(row.StartsAt, row.EndsAt).Value;
        VacationSubject subject = row.SubjectType == "client"
            ? new VacationSubject.Client(new ClientId(row.ClientId!.Value))
            : new VacationSubject.Staff(new StaffId(row.StaffId!.Value));
        var comment = protector.Unprotect(row.Comment, VacationContext(row.Id, "comment"));
        var restored = VacationRules.Restore(new VacationId(row.Id), subject, period,
            row.RequestId is { } requestId ? new VacationRequestId(requestId) : null, comment).Value;
        return row.IsDeleted ? restored.Remove() : restored;
    }

    private VacationRequestEntry MapRequest(RequestRow row)
    {
        var request = RestoreRequest(row);
        return new VacationRequestEntry(request.Id, ((VacationSubject.Staff)request.Subject).Id,
            request.Status switch
            {
                VacationRequestStatus.Pending => VacationRequestState.Pending,
                VacationRequestStatus.Approved => VacationRequestState.Approved,
                VacationRequestStatus.Rejected => VacationRequestState.Rejected,
                VacationRequestStatus.Withdrawn => VacationRequestState.Withdrawn,
                _ => throw new InvalidOperationException("Unknown vacation request status.")
            }, request.Period, request.Target, request.DeletesTarget, request.Comment!, request.ResponseComment,
            request.Status is VacationRequestStatus.Approved approved ? approved.VacationId : null, row.Revision)
        {
            Name = Name(row.LastName, row.FirstName)
        };
    }

    private VacationRequest RestoreRequest(RequestRow row)
    {
        VacationRequestStatus state = row.State switch
        {
            "pending" => new VacationRequestStatus.Pending(),
            "approved" when row.ResultVacationId is { } id => new VacationRequestStatus.Approved(new VacationId(id)),
            "rejected" => new VacationRequestStatus.Rejected(),
            "withdrawn" => new VacationRequestStatus.Withdrawn(),
            _ => throw new InvalidOperationException("Invalid persisted vacation request status.")
        };
        var period = TimeInterval.Create(row.StartsAt, row.EndsAt).Value;
        var requestId = new VacationRequestId(row.Id);
        var comment = protector.Unprotect(row.Comment, RequestContext(row.Id, "comment"));
        var decisionComment = protector.Unprotect(row.DecisionComment, RequestContext(row.Id, "decision"));
        return VacationRequestRules.Restore(requestId, new VacationSubject.Staff(new StaffId(row.StaffId)), period,
            row.TargetVacationId is { } target ? new VacationId(target) : null, row.IsDeletion, comment,
            decisionComment, state).Value;
    }

    private VacationHistoryEntry MapHistory(HistoryRow row, Guid id, bool isVacation)
    {
        var ownerId = isVacation ? row.VacationId ?? id : row.RequestId ?? id;
        var context = $"vacation-history:{row.CommandId:D}:{ownerId:D}";
        TimeInterval? before = row.BeforeStartsAt is { } beforeStart && row.BeforeEndsAt is { } beforeEnd
            ? TimeInterval.Create(beforeStart, beforeEnd).Value : null;
        TimeInterval? after = row.AfterStartsAt is { } afterStart && row.AfterEndsAt is { } afterEnd
            ? TimeInterval.Create(afterStart, afterEnd).Value : null;
        return new VacationHistoryEntry(row.Sequence, row.CommandId, new StaffId(row.ActorId), row.Action,
            row.At, before, after, protector.Unprotect(row.Comment, context + ":comment"),
            protector.Unprotect(row.DecisionComment, context + ":decision")) { ActorName = row.ActorName };
    }

    private static Result<TimeInterval, ErrorList> Period(VacationCommand command) =>
        command.StartsAt is { } start && command.EndsAt is { } end
            ? TimeInterval.Create(start, end) : ErrorList.Single(new ModelError.InvalidValue(), "period");

    private static UnitResult<ErrorList> Invalid(string field) => UnitResult.Failure(ErrorList.Single(new ModelError.InvalidValue(), field));
    private static UnitResult<ErrorList> Forbidden() => UnitResult.Failure(ErrorList.Single(new ModelError.Forbidden()));
    private static UnitResult<ErrorList> NotFound(string field) => UnitResult.Failure(ErrorList.Single(new ModelError.NotFound(), field));
    private static UnitResult<ErrorList> Conflict() => UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));
    private static UnitResult<ErrorList> Error(DomainError error) => UnitResult.Failure(ErrorList.Single(error));
    private static string VacationContext(Guid id, string field) => $"vacation:{id:D}:{field}";
    private static string RequestContext(Guid id, string field) => $"vacation-request:{id:D}:{field}";

    private static bool ValidCommand(VacationCommand command) => command is not null
        && command.CommandId != Guid.Empty && command.TargetId != Guid.Empty && command.AuthorId.Value != Guid.Empty
        && command.ExpectedRevision >= 0 && VacationCommandKinds.All.Contains(command.Kind);

    private static StaffPermission PermissionFor(string kind) => kind switch
    {
        VacationCommandKinds.CreateClientVacation => StaffPermission.ClientAbsences,
        VacationCommandKinds.CreateStaffVacation or VacationCommandKinds.ChangeVacation or VacationCommandKinds.DeleteVacation
            => StaffPermission.StaffAbsenceApproval,
        VacationCommandKinds.CreateRequest or VacationCommandKinds.EditRequest or VacationCommandKinds.WithdrawRequest
            => StaffPermission.OwnAbsenceRequests,
        _ => StaffPermission.StaffAbsenceApproval
    };

    private static string ToPascal(string role) => string.Concat(role.Split('_').Select(part => char.ToUpperInvariant(part[0]) + part[1..]));

    private sealed class ActorRow { public string Role { get; init; } = ""; public bool Blocked { get; init; } public bool Archived { get; init; } }
    private sealed class StaffRecipient { public Guid Id { get; init; } public string Role { get; init; } = ""; }
    private sealed class HistoryOwnerRow { public string SubjectType { get; init; } = ""; public Guid? StaffId { get; init; } }
    private sealed class ReceiptRow { public Guid AuthorId { get; init; } public string Operation { get; init; } = ""; public Guid TargetId { get; init; } public byte[] Fingerprint { get; init; } = []; }
    private sealed class VacationRow
    {
        public string FirstName { get; init; } = "";
        public string LastName { get; init; } = "";
        public string? MiddleName { get; init; }
        public Guid Id { get; init; } public string SubjectType { get; init; } = ""; public Guid? ClientId { get; init; }
        public Guid? StaffId { get; init; } public DateTimeOffset StartsAt { get; init; } public DateTimeOffset EndsAt { get; init; }
        public string? Comment { get; init; } public bool IsDeleted { get; init; } public long Revision { get; init; }
        public Guid? RequestId { get; init; }
    }
    private sealed class RequestRow
    {
        public string FirstName { get; init; } = "";
        public string LastName { get; init; } = "";
        public Guid Id { get; init; } public Guid StaffId { get; init; } public Guid? TargetVacationId { get; init; }
        public DateTimeOffset StartsAt { get; init; } public DateTimeOffset EndsAt { get; init; } public string Comment { get; init; } = "";
        public string? DecisionComment { get; init; } public string State { get; init; } = ""; public bool IsDeletion { get; init; }
        public Guid? ResultVacationId { get; init; } public long Revision { get; init; }
    }
    private sealed class HistoryRow
    {
        public string? ActorName { get; init; }
        public long Sequence { get; init; } public Guid CommandId { get; init; } public Guid ActorId { get; init; }
        public Guid? VacationId { get; init; } public Guid? RequestId { get; init; } public string Action { get; init; } = "";
        public DateTimeOffset At { get; init; } public DateTimeOffset? BeforeStartsAt { get; init; }
        public DateTimeOffset? BeforeEndsAt { get; init; } public DateTimeOffset? AfterStartsAt { get; init; }
        public DateTimeOffset? AfterEndsAt { get; init; } public string? Comment { get; init; } public string? DecisionComment { get; init; }
    }
}
