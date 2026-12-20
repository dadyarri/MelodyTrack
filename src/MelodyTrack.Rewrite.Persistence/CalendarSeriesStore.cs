using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence;

/// <summary>Persists authorized decisions on individual series conflicts.</summary>
public sealed partial class CalendarSeriesStore(Database database, PersonalDataProtector? protection = null) : ICalendarSeriesStore
{
    private const string CreateOperation = "calendar.series.create";
    private const string SkipOperation = "calendar.series.skip_conflict";

    /// <inheritdoc />
    public async Task<Result<CalendarSeriesCreation, ErrorList>> CreateAsync(CreateCalendarSeries command, StaffId author,
        IReadOnlyList<CalendarSeriesOccurrence> occurrences, CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var resolutions = (command.Resolutions ?? []).ToDictionary(item => item.Number);
        var resources = command.ClientIds.Select(id => ("client", id))
            .Append(("staff", command.StaffId)).Append(("service", command.ServiceId))
            .Append(("command", command.CommandId))
            .Concat(resolutions.Values.Where(item => item.StaffId.HasValue)
                .Select(item => ("staff", item.StaffId!.Value)))
            .Concat(command.RoomId is { } room ? [("room", room)] : []);
        await SchedulingLocks.AcquireAsync(tx, resources, cancellationToken);
        var authorRole = await ReadWriterRoleAsync(tx, author, cancellationToken);
        if (authorRole is null) return ErrorList.Single(new ModelError.Forbidden());
        var access = await StaffPolicyStore.AuthorizeWriteAsync(tx, author, StaffPermission.SchedulePlan,
            occurrences.Select(slot => slot.StartsAt).ToArray(), cancellationToken, subjectOwner: new StaffId(command.StaffId));
        if (access.IsFailure) return access.Error;
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(command));
        var createdCount = occurrences.Count - command.SkipNumbers.Count;
        var receipt = await ReadReceiptAsync(tx, command.CommandId, cancellationToken);
        if (receipt is not null)
        {
            if (!Matches(receipt, CreateOperation, author, fingerprint))
                return ErrorList.Single(new CalendarError.IdempotencyConflict());
            if (command.EndsOn is null)
                createdCount = await tx.Query("""
                    SELECT count(*)::int FROM public.calendar_meetings
                    WHERE series_id=@series AND created_by_staff_id IS NOT NULL
                    """).WithParameter("series", receipt.Target).GetSingleAsync<int>(cancellationToken);
            return new CalendarSeriesCreation(receipt.Target, [], createdCount);
        }

        var currentAt = await tx.Query("SELECT clock_timestamp() AT TIME ZONE 'UTC'").GetSingleAsync<DateTime>(cancellationToken);
        var now = new DateTimeOffset(DateTime.SpecifyKind(currentAt, DateTimeKind.Utc));
        var booking = new CreateCalendarAppointment(command.CommandId, command.ClientIds, command.ServiceId,
            command.StaffId, command.RoomId, occurrences[0].StartsAt);
        var duration = await CalendarStore.ReadBookingDurationAsync(tx, booking, cancellationToken);
        if (duration.IsFailure) return duration.Error;

        var conflicts = new List<CalendarSeriesConflict>();
        var skipped = command.SkipNumbers.ToHashSet();
        var placements = new Dictionary<int, (DateTimeOffset Start, Guid Staff)>();
        var acceptedStarts = new SortedSet<long>();
        var durationTicks = TimeSpan.FromMinutes(duration.Value).Ticks;
        var unavailableStaff = new Dictionary<Guid, DomainIssue?>();
        Guid[] excluded = [Guid.Empty];
        foreach (var nominal in occurrences)
        {
            var canAdjust = CalendarStore.IsCreationDateAllowed(authorRole, nominal.StartsAt, now);
            var resolution = canAdjust ? resolutions.GetValueOrDefault(nominal.Number) : null;
            var slot = nominal with { StartsAt = resolution?.StartsAt ?? nominal.StartsAt };
            var staff = resolution?.StaffId ?? command.StaffId;
            if (resolution is not null)
            {
                access = await StaffPolicyStore.AuthorizeWriteAsync(tx, author, StaffPermission.SchedulePlan,
                    [slot.StartsAt], cancellationToken, subjectOwner: new StaffId(staff));
                if (access.IsFailure) return access.Error;
            }
            if (staff != command.StaffId && !unavailableStaff.ContainsKey(staff))
            {
                var replacement = await CalendarStore.ReadBookingDurationAsync(tx, booking with { StaffId = staff }, cancellationToken);
                unavailableStaff.Add(staff, replacement.IsFailure ? replacement.Error.Issues[0] : null);
            }
            var end = slot.StartsAt.AddMinutes(duration.Value);
            var overlaps = acceptedStarts.GetViewBetween(slot.StartsAt.UtcTicks - durationTicks + 1, end.UtcTicks - 1).Any();
            var conflict = canAdjust && CalendarStore.IsCreationDateAllowed(authorRole, slot.StartsAt, now)
                ? await CheckSeriesSlotAsync(tx, command.ClientIds, staff, command.RoomId, slot.StartsAt, end,
                    overlaps, unavailableStaff.GetValueOrDefault(staff), excluded, cancellationToken)
                : new SeriesSlotConflict(new DomainIssue(new AppointmentError.OutsideEditableMonth(), "startsAt"),
                    CanReplaceStaff: false,
                    CanMove: canAdjust && unavailableStaff.GetValueOrDefault(staff) is null);
            if (conflict is not null)
                conflicts.Add(new CalendarSeriesConflict(slot, conflict.Issue, conflict.CanMove, conflict.CanReplaceStaff));
            if (skipped.Contains(slot.Number))
            {
                if (conflict is null) return ErrorList.Single(new ModelError.InvalidState(), "seriesConflict");
            }
            else if (conflict is null)
            {
                acceptedStarts.Add(slot.StartsAt.UtcTicks);
                placements.Add(slot.Number, (slot.StartsAt, staff));
            }
        }
        if (conflicts.Any(conflict => !skipped.Contains(conflict.Occurrence.Number)))
            return new CalendarSeriesCreation(null, conflicts, 0);

        var series = Guid.NewGuid();
        if (!await InsertReceiptAsync(tx, command.CommandId, CreateOperation, series, author, fingerprint, cancellationToken))
            return ErrorList.Single(new CalendarError.IdempotencyConflict());
        await tx.Query("""
            INSERT INTO public.calendar_series(id,client_id,second_client_id,service_id,duration_minutes,staff_id,
                room_id,starts_on,ends_on,next_date,next_sequence_number,weekly_hours)
            VALUES (@series,@client,@second,@service,@duration,@staff,@room,@starts,@ends,@nextDate,@next,@hours)
            """).WithParameter("series", series).WithParameter("client", command.ClientIds[0])
            .WithParameter("second", command.ClientIds.Count == 2 ? command.ClientIds[1] : (Guid?)null, System.Data.DbType.Guid)
            .WithParameter("service", command.ServiceId).WithParameter("duration", duration.Value)
            .WithParameter("staff", command.StaffId).WithParameter("room", command.RoomId, System.Data.DbType.Guid)
            .WithParameter("starts", command.StartsOn.ToDateTime(TimeOnly.MinValue), System.Data.DbType.Date)
            .WithParameter("ends", command.EndsOn?.ToDateTime(TimeOnly.MinValue), System.Data.DbType.Date)
            .WithParameter("nextDate", command.EndsOn is null
                ? SchoolTime.Date(occurrences[^1].StartsAt).AddDays(1).ToDateTime(TimeOnly.MinValue)
                : (DateTime?)null, System.Data.DbType.Date)
            .WithParameter("next", (long)occurrences.Count + 1)
            .WithParameter("hours", Enumerable.Range(0, 7).Select(command.StartMinute).ToArray())
            .ExecuteAsync(cancellationToken);

        await AuditContext.SetStaffAsync(tx, author, command.CommandId, CreateOperation, cancellationToken);
        var skippedConflicts = conflicts.ToDictionary(conflict => conflict.Occurrence.Number);
        foreach (var slot in occurrences)
        {
            if (skipped.Contains(slot.Number))
            {
                var conflict = skippedConflicts[slot.Number];
                await tx.Query("""
                    INSERT INTO public.calendar_series_skips(series_id,series_sequence_number,starts_at,author_staff_id,reason_code)
                    VALUES (@series,@number,@start,@author,@reason)
                    """).WithParameter("series", series).WithParameter("number", slot.Number)
                    .WithParameter("start", conflict.Occurrence.StartsAt).WithParameter("author", author.Value)
                    .WithParameter("reason", conflict.ReasonCode).ExecuteAsync(cancellationToken);
                continue;
            }

            var placement = placements[slot.Number];
            var meetingCommand = booking with { CommandId = Guid.NewGuid(), StartsAt = placement.Start, StaffId = placement.Staff };
            var overrides = new List<string>();
            if (placement.Start != slot.StartsAt) overrides.Add("start_time");
            if (placement.Staff != command.StaffId) overrides.Add("staff");
            await tx.Query("SET CONSTRAINTS public.audit_calendar_meeting_create DEFERRED").ExecuteAsync(cancellationToken);
            var meeting = await CalendarStore.InsertMeetingAsync(tx, meetingCommand, author, duration.Value,
                SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(meetingCommand)), cancellationToken, series, slot.Number,
                overrides.ToArray());
            if (meeting.IsFailure) return meeting.Error;
            await tx.Query("SET CONSTRAINTS public.audit_calendar_meeting_create IMMEDIATE").ExecuteAsync(cancellationToken);
        }
        await tx.CommitAsync(cancellationToken);
        return new CalendarSeriesCreation(series, [], createdCount);
    }

    private sealed record SeriesSlotConflict(DomainIssue Issue, bool CanMove, bool CanReplaceStaff);

    private static async Task<SeriesSlotConflict?> CheckSeriesSlotAsync(DatabaseTransaction tx,
        IReadOnlyList<Guid> clients, Guid staff, Guid? room, DateTimeOffset start, DateTimeOffset end,
        bool overlaps, DomainIssue? staffIssue, Guid[] excluded, CancellationToken cancellationToken)
    {
        var sharedIssue = (await CalendarStore.CheckClientAvailabilityAsync(tx, clients, start, end, excluded,
            cancellationToken))?.Issues[0]
            ?? (await CalendarStore.CheckRoomAvailabilityAsync(tx, room, start, end, excluded, cancellationToken))?.Issues[0];
        if (sharedIssue is null && overlaps)
            sharedIssue = new DomainIssue(new AvailabilityError.Conflict("seriesOverlap"), "startsAt");
        staffIssue ??= (await CalendarStore.CheckAvailabilityAsync(tx, [], staff, null, start, end,
            Guid.Empty, cancellationToken, excluded))?.Issues[0];
        var issue = sharedIssue ?? staffIssue;
        return issue is null ? null : new SeriesSlotConflict(issue,
            CanMove: staffIssue?.Error is not (BookingError.StaffUnavailable or AvailabilityError.ScheduleUnavailable),
            CanReplaceStaff: sharedIssue is null && staffIssue?.Error is (BookingError.StaffUnavailable
                or AvailabilityError.ScheduleUnavailable
                or AvailabilityError.Conflict { Resource: "staff" or "staffVacation" or "outsideWorkingHours" or "break" }));
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> SkipConflictAsync(SkipCalendarSeriesConflict command, StaffId author,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        await SchedulingLocks.AcquireAsync(tx, [("command", command.CommandId), ("series", command.SeriesId)], cancellationToken);
        if (await ReadWriterRoleAsync(tx, author, cancellationToken) is null) return Failure(new ModelError.Forbidden());

        var conflict = await tx.Query("""
            SELECT desired_start AS "StartsAt", desired_staff_id AS "StaffId", desired_room_id AS "RoomId",
                resolution AS "Resolution"
            FROM public.calendar_series_conflicts WHERE series_id=@series AND series_sequence_number=@number
            FOR UPDATE
            """).WithParameter("series", command.SeriesId).WithParameter("number", command.SequenceNumber)
            .GetSingleOrDefaultAsync<ConflictRow>(cancellationToken);
        if (conflict is null) return Failure(new ModelError.NotFound());
        var startsAt = new DateTimeOffset(DateTime.SpecifyKind(conflict.StartsAt, DateTimeKind.Utc));
        var access = await StaffPolicyStore.AuthorizeWriteAsync(tx, author, StaffPermission.SchedulePlan, [startsAt],
            cancellationToken, subjectOwner: new StaffId(conflict.StaffId));
        if (access.IsFailure) return access;

        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(command));
        var receipt = await ReadReceiptAsync(tx, command.CommandId, cancellationToken);
        if (receipt is not null)
            return Matches(receipt, SkipOperation, author, fingerprint)
                ? UnitResult.Success<ErrorList>() : Failure(new CalendarError.IdempotencyConflict());

        if (conflict.Resolution != "pending" || command.Expected != new CalendarPlacement(startsAt, conflict.StaffId, conflict.RoomId))
            return Failure(new ModelError.InvalidState());
        var now = await tx.Query("SELECT clock_timestamp() AT TIME ZONE 'UTC'").GetSingleAsync<DateTime>(cancellationToken);
        if (conflict.StartsAt <= now) return Failure(new ModelError.InvalidState());

        if (!await InsertReceiptAsync(tx, command.CommandId, SkipOperation, command.SeriesId, author, fingerprint, cancellationToken))
            return Failure(new CalendarError.IdempotencyConflict());

        await AuditContext.SetStaffAsync(tx, author, command.CommandId, SkipOperation, cancellationToken);
        await tx.Query("""
            INSERT INTO public.calendar_series_skips(series_id,series_sequence_number,starts_at,author_staff_id)
            SELECT series_id,series_sequence_number,desired_start,@author
            FROM public.calendar_series_conflicts WHERE series_id=@series AND series_sequence_number=@number;

            UPDATE public.calendar_series_conflicts
            SET resolution='skipped', resolved_at=clock_timestamp(), resolved_by_staff_id=@author
            WHERE series_id=@series AND series_sequence_number=@number;
            """).WithParameter("series", command.SeriesId).WithParameter("number", command.SequenceNumber)
            .WithParameter("author", author.Value).ExecuteAsync(cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static UnitResult<ErrorList> Failure(DomainError error) =>
        UnitResult.Failure(ErrorList.Single(error, "seriesConflict"));

    private static Task<string?> ReadWriterRoleAsync(DatabaseTransaction tx, StaffId author, CancellationToken cancellationToken) =>
        tx.Query("""
            SELECT role::text FROM public.staff_access_state
            WHERE staff_id=@author AND role IN ('administrator','superuser') AND NOT is_blocked AND NOT is_archived
            FOR SHARE
            """).WithParameter("author", author.Value).GetSingleOrDefaultAsync<string>(cancellationToken);

    private static Task<ReceiptRow?> ReadReceiptAsync(DatabaseTransaction tx, Guid commandId, CancellationToken cancellationToken) =>
        tx.Query("""
            SELECT family AS "Family", operation AS "Operation", target_id AS "Target", author_staff_id AS "Author",
                request_fingerprint AS "Fingerprint"
            FROM public.command_receipts WHERE command_id=@command
            """).WithParameter("command", commandId).GetSingleOrDefaultAsync<ReceiptRow>(cancellationToken);

    private static bool Matches(ReceiptRow receipt, string operation, StaffId author, byte[] fingerprint) =>
        receipt.Family == "calendar_series" && receipt.Operation == operation && receipt.Author == author.Value
        && receipt.Fingerprint is not null && CryptographicOperations.FixedTimeEquals(receipt.Fingerprint, fingerprint);

    private static Task<bool> InsertReceiptAsync(DatabaseTransaction tx, Guid commandId, string operation, Guid series,
        StaffId author, byte[] fingerprint, CancellationToken cancellationToken) =>
        tx.Query("""
            INSERT INTO public.command_receipts(family,operation,command_id,target_id,author_staff_id,request_fingerprint)
            VALUES ('calendar_series',@operation,@command,@series,@author,@fingerprint)
            ON CONFLICT (command_id) DO NOTHING RETURNING true
            """).WithParameter("series", series).WithParameter("author", author.Value)
            .WithParameter("operation", operation).WithParameter("command", commandId)
            .WithParameter("fingerprint", fingerprint).GetSingleOrDefaultAsync<bool>(cancellationToken);

    private sealed record ConflictRow(DateTime StartsAt, Guid StaffId, Guid? RoomId, string Resolution);
    private sealed record ReceiptRow(string Family, string Operation, Guid Target, Guid? Author, byte[]? Fingerprint);
}
