using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Finance;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence;

/// <summary>Commits selected participant results, corrections, charges and protected receipt together.</summary>
public sealed class CalendarResultsStore(Database database, PersonalDataProtector protection) : ICalendarResultsStore
{
    /// <summary>Commits selected participant results, corrections, charges and protected receipt together.</summary>
    public async Task<Result<SavedCalendarResults, ErrorList>> SaveAsync(SaveCalendarResults command,
        StaffId authorId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        await SchedulingLocks.AcquireAsync(tx, [("meeting", command.MeetingId)], cancellationToken);
        await tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", "calendar-result-command:" + command.CommandId.ToString("N"))
            .ExecuteAsync(cancellationToken);
        var meeting = await tx.Query("""
            SELECT m.starts_at AS "StartsAt", m.duration_minutes::integer AS "DurationMinutes", m.staff_id AS "StaffId",
                m.service_id AS "ServiceId", m.room_id AS "RoomId", s.is_consultation AS "IsConsultation"
            FROM public.calendar_meetings m JOIN public.services s ON s.id=m.service_id WHERE m.id=@id
            """).WithParameter("id", command.MeetingId).GetSingleOrDefaultAsync<MeetingRow>(cancellationToken);
        if (meeting is null) return ErrorList.Single(new ModelError.NotFound());
        var startsAt = Utc(meeting.StartsAt);
        var now = Utc(await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken));
        IReadOnlyList<DateTimeOffset> authorizationDates = [startsAt < now ? startsAt : now];
        var resources = command.Participants.Select(item => ("client", item.ClientId)).ToList();
        resources.Add(("staff", meeting.StaffId));
        if (meeting.RoomId is { } room) resources.Add(("room", room));
        await SchedulingLocks.AcquireAsync(tx, resources, cancellationToken);
        var authorized = await StaffPolicyStore.AuthorizeWriteAsync(tx, authorId,
            StaffPermission.AppointmentResults, authorizationDates, cancellationToken,
            subjectOwner: new StaffId(meeting.StaffId));
        if (authorized.IsFailure) return authorized.Error;
        var role = await tx.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", authorId.Value).GetSingleAsync<string>(cancellationToken);
        if (role == "administrator" && startsAt <= now && (SchoolTime.Date(startsAt).Year != SchoolTime.Date(now).Year
            || SchoolTime.Date(startsAt).Month != SchoolTime.Date(now).Month))
            return ErrorList.Single(new ModelError.Forbidden());

        var fingerprint = Fingerprint(command);
        var receipt = await tx.Query("""
            SELECT meeting_id AS "MeetingId", author_staff_id AS "AuthorId",
                protected_request_fingerprint AS "Fingerprint"
            FROM public.calendar_result_commands WHERE command_id=@id
            """).WithParameter("id", command.CommandId).GetSingleOrDefaultAsync<ReceiptRow>(cancellationToken);
        if (receipt is not null)
        {
            if (receipt.MeetingId != command.MeetingId || receipt.AuthorId != authorId.Value
                || !Matches(command.CommandId, receipt.Fingerprint, fingerprint))
                return ErrorList.Single(new CalendarError.IdempotencyConflict(), "commandId");
            return new SavedCalendarResults(command.MeetingId);
        }
        if (await tx.Query("SELECT deleted_at IS NOT NULL FROM public.calendar_meetings WHERE id=@id")
            .WithParameter("id", command.MeetingId).GetSingleAsync<bool>(cancellationToken))
            return ErrorList.Single(new ModelError.NotFound());
        if (command.Participants.Any(item => item.Status != "cancelled") && await tx.Query("""
            SELECT EXISTS(SELECT 1 FROM public.calendar_meetings m
                JOIN public.calendar_series_skips s ON s.series_id=m.series_id AND s.series_sequence_number=m.series_sequence_number
                WHERE m.id=@id)
            """).WithParameter("id", command.MeetingId).GetSingleAsync<bool>(cancellationToken))
            return ErrorList.Single(new AppointmentError.InvalidState());
        foreach (var participant in command.Participants.OrderBy(item => item.ClientId))
        {
            // Financial commands use the same client row lock; two meetings cannot spend one reserve twice.
            await tx.Query("SELECT id FROM public.clients WHERE id=@id FOR UPDATE")
                .WithParameter("id", participant.ClientId).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        }
        var isConsultation = await tx.Query("SELECT is_consultation FROM public.services WHERE id=@id FOR SHARE")
            .WithParameter("id", meeting.ServiceId).GetSingleAsync<bool>(cancellationToken);
        var rows = await tx.Query("""
            SELECT client_id AS "ClientId", status AS "Status" FROM public.calendar_meeting_participants
            WHERE meeting_id=@id ORDER BY client_id FOR UPDATE
            """).WithParameter("id", command.MeetingId).GetAllAsync<ParticipantRow>(cancellationToken);
        // Locks may wait across a permission change or the Moscow month boundary.
        now = Utc(await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken));
        authorizationDates = [startsAt < now ? startsAt : now];
        authorized = await StaffPolicyStore.AuthorizeWriteAsync(tx, authorId,
            StaffPermission.AppointmentResults, authorizationDates, cancellationToken,
            subjectOwner: new StaffId(meeting.StaffId));
        if (authorized.IsFailure) return authorized.Error;
        now = Utc(await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken));
        if (role == "administrator" && startsAt <= now && (SchoolTime.Date(startsAt).Year != SchoolTime.Date(now).Year
            || SchoolTime.Date(startsAt).Month != SchoolTime.Date(now).Month))
            return ErrorList.Single(new ModelError.Forbidden());
        if (command.Participants.Any(item => !rows.Any(row => row.ClientId == item.ClientId)))
            return ErrorList.Single(new ModelError.NotFound());
        if (command.Participants.Any(item => rows.Single(row => row.ClientId == item.ClientId).Status != item.ExpectedStatus))
            return ErrorList.Single(new AppointmentError.InvalidState());
        if (command.Participants.Any(item => item.ExpectedStatus != "scheduled") &&
            await tx.Query("SELECT EXISTS(SELECT 1 FROM public.clients WHERE id=ANY(@ids) AND is_archived)")
                .WithParameter("ids", command.Participants.Where(item => item.ExpectedStatus != "scheduled")
                    .Select(item => item.ClientId).ToArray()).GetSingleAsync<bool>(cancellationToken))
            return ErrorList.Single(new ModelError.Forbidden());
        if (command.Participants.Any(item => startsAt.AddMinutes(meeting.DurationMinutes) > now
                && item.Status is not ("scheduled" or "cancelled")))
            return ErrorList.Single(new AppointmentError.ResultInFuture());

        await tx.Query("""
            INSERT INTO public.calendar_result_commands(command_id,meeting_id,author_staff_id,
                protected_request_fingerprint,protected_comment,created_at)
            VALUES (@id,@meeting,@author,@fingerprint,@comment,@now)
            """).WithParameter("id", command.CommandId).WithParameter("meeting", command.MeetingId)
            .WithParameter("author", authorId.Value).WithParameter("now", now)
            .WithParameter("fingerprint", protection.Protect(Convert.ToBase64String(fingerprint), Context(command.CommandId, "fingerprint")))
            .WithParameter("comment", command.Comment is null ? null : protection.Protect(command.Comment, Context(command.CommandId, "comment")))
            .ExecuteAsync(cancellationToken);
        await tx.Query("SELECT set_config('melodytrack.calendar.result_command_id',@id,true)")
            .WithParameter("id", command.CommandId.ToString()).ExecuteAsync(cancellationToken);
        foreach (var participant in command.Participants.OrderBy(item => item.ClientId))
        {
            var active = await tx.Query("""
                SELECT id AS "Id",status AS "Status" FROM public.calendar_active_results
                WHERE meeting_id=@meeting AND client_id=@client
                """).WithParameter("meeting", command.MeetingId).WithParameter("client", participant.ClientId)
                .GetSingleOrDefaultAsync<ActiveResultRow>(cancellationToken);
            if ((participant.ExpectedStatus == "scheduled") != (active is null)
                || active is not null && active.Status != participant.ExpectedStatus)
                return ErrorList.Single(new AppointmentError.InvalidState());

            var restoringOccupiedSlot = participant.ExpectedStatus is "burned" or "cancelled"
                && participant.Status is "scheduled" or "completed";
            var conflictResource = restoringOccupiedSlot ? await FindConflictResourceAsync(tx, command.MeetingId,
                    participant.ClientId, meeting.StaffId, meeting.RoomId, startsAt,
                    startsAt.AddMinutes(meeting.DurationMinutes), cancellationToken) : null;
            if (conflictResource is not null)
                return ErrorList.Single(new AvailabilityError.Conflict(conflictResource), conflictResource);

            var replacementId = participant.Status == "scheduled" ? (Guid?)null : Guid.NewGuid();
            if (active is not null)
            {
                await tx.Query("""
                    INSERT INTO public.calendar_result_reversals(result_id,meeting_id,client_id,command_id,
                        author_staff_id,target_status,replacement_result_id,recorded_at)
                    VALUES (@result,@meeting,@client,@command,@author,@target,@replacement,@now)
                    """).WithParameter("result", active.Id).WithParameter("meeting", command.MeetingId)
                    .WithParameter("client", participant.ClientId).WithParameter("command", command.CommandId)
                    .WithParameter("author", authorId.Value).WithParameter("target", participant.Status)
                    .WithParameter("replacement", replacementId).WithParameter("now", now).ExecuteAsync(cancellationToken);
            }

            if (replacementId is { } resultId)
            {
                var settlement = await CalendarSettlementWriter.ApplyAsync(tx, command.MeetingId, participant.ClientId,
                    meeting.ServiceId, startsAt, isConsultation, now, resultId, command.CommandId,
                    participant.Status, cancellationToken);
                if (settlement.IsFailure) return settlement.Error;
            }
            await tx.Query("""
                UPDATE public.calendar_meeting_participants SET status=@status
                WHERE meeting_id=@meeting AND client_id=@client
                """).WithParameter("status", participant.Status).WithParameter("meeting", command.MeetingId)
                .WithParameter("client", participant.ClientId).ExecuteAsync(cancellationToken);
        }
        await tx.CommitAsync(cancellationToken);
        return new SavedCalendarResults(command.MeetingId);
    }

    private static byte[] Fingerprint(SaveCalendarResults command)
    {
        var participants = command.Participants.OrderBy(item => item.ClientId).ToArray();
        // Keeping the old anonymous shape preserves idempotency hashes for commands without a comment.
        var payload = command.Comment is null
            ? JsonSerializer.SerializeToUtf8Bytes(new { command.MeetingId, Participants = participants })
            : JsonSerializer.SerializeToUtf8Bytes(new { command.MeetingId, Participants = participants, command.Comment });
        return SHA256.HashData(payload);
    }

    private static async Task<string?> FindConflictResourceAsync(DatabaseTransaction tx, Guid meetingId,
        Guid clientId, Guid staffId, Guid? roomId, DateTimeOffset startsAt, DateTimeOffset endsAt,
        CancellationToken cancellationToken) => await tx.Query("""
            SELECT CASE
                WHEN EXISTS (
                    SELECT 1 FROM public.calendar_visible_meetings other
                    WHERE other.id<>@meetingId AND other.staff_id=@staffId AND other.starts_at<@endsAt
                        AND other.starts_at+other.duration_minutes*interval '1 minute'>@startsAt
                        AND EXISTS (SELECT 1 FROM public.calendar_meeting_participants participant
                            WHERE participant.meeting_id=other.id AND participant.status IN ('scheduled','completed'))
                ) THEN 'staff'
                WHEN EXISTS (
                    SELECT 1 FROM public.calendar_visible_meetings other
                    JOIN public.calendar_meeting_participants participant ON participant.meeting_id=other.id
                    WHERE other.id<>@meetingId AND participant.client_id=@clientId
                        AND participant.status IN ('scheduled','completed') AND other.starts_at<@endsAt
                        AND other.starts_at+other.duration_minutes*interval '1 minute'>@startsAt
                ) THEN 'client'
                WHEN @roomId::uuid IS NOT NULL AND EXISTS (
                    SELECT 1 FROM public.calendar_visible_meetings other
                    WHERE other.id<>@meetingId AND other.room_id=@roomId AND other.starts_at<@endsAt
                        AND other.starts_at+other.duration_minutes*interval '1 minute'>@startsAt
                        AND EXISTS (SELECT 1 FROM public.calendar_meeting_participants participant
                            WHERE participant.meeting_id=other.id AND participant.status IN ('scheduled','completed'))
                ) THEN 'room'
                ELSE NULL
            END
            """).WithParameter("meetingId", meetingId).WithParameter("clientId", clientId)
            .WithParameter("staffId", staffId).WithParameter("roomId", roomId)
            .WithParameter("startsAt", startsAt).WithParameter("endsAt", endsAt)
            .GetSingleOrDefaultAsync<string>(cancellationToken);

    private bool Matches(Guid id, string encrypted, byte[] fingerprint)
    {
        var value = protection.Unprotect(encrypted, Context(id, "fingerprint"));
        if (value is null) return false;
        try { return CryptographicOperations.FixedTimeEquals(Convert.FromBase64String(value), fingerprint); }
        catch (FormatException) { return false; }
    }

    private static string Context(Guid id, string field) => $"calendar-results/{id:N}/{field}";
    private static DateTimeOffset Utc(DateTime value) => new(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);
    private sealed record MeetingRow(DateTime StartsAt, int DurationMinutes, Guid StaffId, Guid ServiceId,
        Guid? RoomId, bool IsConsultation);
    private sealed record ActiveResultRow(Guid Id, string Status);
    private sealed record ParticipantRow(Guid ClientId, string Status);
    private sealed record ReceiptRow(Guid MeetingId, Guid AuthorId, string Fingerprint);
}
