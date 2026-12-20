using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Finance;
using MelodyTrack.Rewrite.Persistence.Notifications;

namespace MelodyTrack.Rewrite.Persistence;

public sealed partial class CalendarSeriesStore
{
    /// <inheritdoc />
    public async Task<Result<CalendarSeriesChangePreview, ErrorList>> ChangeAsync(ChangeCalendarSeries command,
        StaffId author, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var operation = command.DeleteFollowing ? "calendar.series.delete_following"
            : command.EndFrom.HasValue ? "calendar.series.end"
            : command.ExtendThrough.HasValue ? "calendar.series.extend" : "calendar.series.edit";
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(command));
        var seriesId = await tx.Query("SELECT series_id FROM public.calendar_meetings WHERE id=@id AND (deleted_at IS NULL OR @allowDeleted)")
            .WithParameter("id", command.MeetingId).WithParameter("allowDeleted", command.DeleteFollowing)
            .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (seriesId is not { } series) return ChangeError(new ModelError.NotFound());

        await SchedulingLocks.AcquireAsync(tx, [("command", command.CommandId), ("series", series)], cancellationToken);
        var meetingIds = await tx.Query("SELECT id FROM public.calendar_meetings WHERE series_id=@series")
            .WithParameter("series", series).GetAllAsync<Guid>(cancellationToken);
        await SchedulingLocks.AcquireAsync(tx, meetingIds.Select(id => ("meeting", id)), cancellationToken);
        var plan = await tx.Query("""
            SELECT starts_on::timestamp AS "StartsOn", terminated_from::timestamp AS "TerminatedFrom",
                ends_on::timestamp AS "EndsOn", next_sequence_number AS "NextNumber", room_id AS "RoomId",
                weekly_hours::integer[] AS "Hours",
                coalesce(original_weekly_hours,weekly_hours)::integer[] AS "OriginalHours",
                staff_id AS "StaffId", client_id AS "ClientId",
                second_client_id AS "SecondClientId", service_id AS "ServiceId", duration_minutes::integer AS "Duration"
            FROM public.calendar_series WHERE id=@series FOR UPDATE
            """).WithParameter("series", series).GetSingleAsync<ChangePlan>(cancellationToken);
        var role = await ReadWriterRoleAsync(tx, author, cancellationToken);
        if (role is null) return ChangeError(new ModelError.Forbidden());

        var meetings = await tx.Query("""
            SELECT m.id AS "Id", m.series_sequence_number AS "Number", m.starts_at AS "StartsAt",
                m.staff_id AS "StaffId", m.room_id AS "RoomId", m.series_overrides AS "Overrides",
                ARRAY(SELECT p.client_id FROM public.calendar_meeting_participants p
                    WHERE p.meeting_id=m.id AND p.status='scheduled' ORDER BY p.client_id) AS "Scheduled",
                NOT EXISTS (SELECT 1 FROM public.calendar_meeting_participants p
                    WHERE p.meeting_id=m.id AND p.status<>'scheduled') AS "AllScheduled",
                EXISTS (SELECT 1 FROM public.calendar_meeting_participants p
                    WHERE p.meeting_id=m.id AND p.status IN ('scheduled','completed')) AS "HasOccupancy",
                EXISTS (SELECT 1 FROM public.calendar_series_skips s
                    WHERE s.series_id=m.series_id AND s.series_sequence_number=m.series_sequence_number) AS "ExplicitSkip",
                m.deleted_at IS NOT NULL AS "Deleted"
            FROM public.calendar_meetings m
            WHERE m.series_id=@series AND (m.deleted_at IS NULL OR (@allowDeleted AND m.id=@anchor))
            ORDER BY m.series_sequence_number
            """).WithParameter("series", series).WithParameter("allowDeleted", command.DeleteFollowing)
            .WithParameter("anchor", command.MeetingId).GetAllAsync<ChangeMeeting>(cancellationToken);
        var anchor = meetings.FirstOrDefault(item => item.Id == command.MeetingId);
        if (anchor is null) return ChangeError(new ModelError.NotFound());
        var clock = await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken);
        var now = new DateTimeOffset(DateTime.SpecifyKind(clock, DateTimeKind.Utc));
        var access = await AuthorizeChange(tx, author, role, anchor.StaffId, anchor.StartsAt, now, cancellationToken);
        if (access.IsFailure) return access.Error;
        if (command.PreviewToken is not null && await ReadReceiptAsync(tx, command.CommandId, cancellationToken) is { } receipt)
            return receipt.Target == series && Matches(receipt, operation, author, fingerprint)
                ? new CalendarSeriesChangePreview(command.PreviewToken, true, [])
                : ChangeError(new CalendarError.IdempotencyConflict());
        if (anchor.Deleted) return ChangeError(new ModelError.NotFound());
        if (plan.TerminatedFrom is not null && !command.DeleteFollowing) return ChangeError(new ModelError.InvalidState());

        var weekdays = await tx.Query("""
            SELECT original_weekday AS "OriginalWeekday", from_sequence_number AS "FromNumber",
                target_weekday AS "TargetWeekday"
            FROM public.calendar_series_weekday_changes WHERE series_id=@series
            ORDER BY from_sequence_number DESC, original_weekday
            """).WithParameter("series", series).GetAllAsync<WeekdayChange>(cancellationToken);
        var sourceWeekday = Weekday(OriginalDate(plan, anchor.Number));
        var currentWeekday = PlannedWeekday(weekdays, sourceWeekday, long.MaxValue);
        var targetWeekday = command.TargetDate is { } targetDate ? Weekday(targetDate) : currentWeekday;
        if (command.TargetDate.HasValue && targetWeekday != currentWeekday && plan.Hours[targetWeekday] >= 0)
            return ErrorList.Single(new ModelError.InvalidValue(), "targetDate");

        var clients = plan.SecondClientId is { } second ? new[] { plan.ClientId, second } : [plan.ClientId];
        var resolutions = (command.Resolutions ?? []).ToDictionary(item => item.MeetingId);
        var resources = clients.Select(id => ("client", id))
            .Concat(meetings.Select(item => ("staff", item.StaffId)))
            .Concat(meetings.Where(item => item.RoomId.HasValue).Select(item => ("room", item.RoomId!.Value)))
            .Concat(resolutions.Values.Where(item => item.StaffId.HasValue).Select(item => ("staff", item.StaffId!.Value)))
            .Append(("staff", command.StaffId ?? plan.StaffId));
        if (command.ExtendThrough.HasValue)
            resources = resources.Append(("service", plan.ServiceId))
                .Concat(plan.RoomId is { } room ? [("room", room)] : []);
        await SchedulingLocks.AcquireAsync(tx, resources, cancellationToken);
        if (command.ExtendThrough is { } through)
            return await ExtendSeriesAsync(tx, series, plan, weekdays, command, through,
                clients, author, role, now, fingerprint, operation, cancellationToken);

        var changes = command.DeleteFollowing
            ? meetings.Where(item => item.Number >= anchor.Number)
                .Select(item => new ChangeItem(item, null, item.StaffId, item.Overrides, "delete")).ToArray()
            : command.EndFrom is { } endFrom
                ? PlanEnd(meetings, endFrom)
                : PlanEdit(meetings, anchor, plan, command, resolutions, weekdays);
        if (changes is null) return ChangeError(new ModelError.InvalidValue());
        var editing = !command.EndFrom.HasValue && !command.DeleteFollowing;
        if (editing)
            MergeMatchingMoves(changes, anchor.Id);

        foreach (var change in changes)
        {
            access = change.Writes
                ? await AuthorizeChange(tx, author, role, change.Meeting.StaffId, change.Meeting.StartsAt, now, cancellationToken)
                : await StaffPolicyStore.AuthorizeWriteAsync(tx, author, StaffPermission.ScheduleRead,
                    [change.Meeting.StartsAt < now ? change.Meeting.StartsAt : now], cancellationToken,
                    subjectOwner: new StaffId(change.Meeting.StaffId));
            if (access.IsFailure) return access.Error;
            if (!change.Writes) continue;
            if (change.StartsAt is not { } start) continue;
            access = await AuthorizeChange(tx, author, role, change.StaffId, start, now, cancellationToken);
            if (access.IsFailure) return access.Error;
        }

        var previewRows = await PreviewChanges(tx, changes, meetings, clients, plan.Duration, cancellationToken);
        if (editing)
        {
            var skips = await tx.Query("""
                SELECT starts_at FROM public.calendar_series_skips
                WHERE series_id=@series AND series_sequence_number>=@number
                  AND NOT EXISTS (SELECT 1 FROM public.calendar_meetings m
                    WHERE m.series_id=@series AND m.series_sequence_number=calendar_series_skips.series_sequence_number
                      AND m.deleted_at IS NULL)
                ORDER BY series_sequence_number
                """).WithParameter("series", series).WithParameter("number", anchor.Number)
                .GetAllAsync<DateTimeOffset>(cancellationToken);
            previewRows.AddRange(skips.Select(start => new CalendarSeriesChangeRow(Guid.Empty, start,
                null, plan.StaffId, false, "skipped", null)));
        }
        var token = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            new { Request = command with { PreviewToken = null }, Plan = plan, Weekdays = weekdays, Rows = previewRows, Changes = changes })));
        if (command.PreviewToken != token || previewRows.Any(item => item.Conflict is not null))
            return new CalendarSeriesChangePreview(token, false, previewRows);

        if (!await InsertReceiptAsync(tx, command.CommandId, operation, series, author, fingerprint, cancellationToken))
            return ChangeError(new CalendarError.IdempotencyConflict());
        await AuditContext.SetStaffAsync(tx, author, command.CommandId, operation, cancellationToken);
        if (command.DeleteFollowing)
        {
            var boundary = OriginalDate(plan, anchor.Number);
            await tx.Query("""
                UPDATE public.calendar_series
                SET terminated_from=LEAST(terminated_from,@boundary), next_date=NULL WHERE id=@series
                """).WithParameter("boundary", boundary.ToDateTime(TimeOnly.MinValue), DbType.Date)
                .WithParameter("series", series).ExecuteAsync(cancellationToken);
            foreach (var change in changes)
                await SoftDeleteSeriesMeeting(tx, change.Meeting, author, now, cancellationToken);
        }
        else if (command.EndFrom is { } end)
        {
            await tx.Query("UPDATE public.calendar_series SET terminated_from=@end, next_date=NULL WHERE id=@series")
                .WithParameter("end", end.ToDateTime(TimeOnly.MinValue), DbType.Date)
                .WithParameter("series", series).ExecuteAsync(cancellationToken);
            foreach (var change in changes.Where(item => item.Writes))
            {
                var cancelled = await CancelSeriesMeeting(tx, change.Meeting, plan.ServiceId, author, now, cancellationToken);
                if (cancelled.IsFailure) return cancelled.Error;
            }
        }
        else
        {
            var hours = (int[])plan.Hours.Clone();
            if (command.EffectiveStartMinute is { } hour)
            {
                hours[currentWeekday] = -1;
                hours[targetWeekday] = hour;
            }
            await tx.Query("""
                UPDATE public.calendar_series
                SET original_weekly_hours=CASE WHEN @changeDay THEN coalesce(original_weekly_hours,weekly_hours)
                                               ELSE original_weekly_hours END,
                    weekly_hours=@hours::smallint[], staff_id=@staff WHERE id=@series
                """)
                .WithParameter("changeDay", command.TargetDate.HasValue)
                .WithParameter("hours", hours).WithParameter("staff", command.StaffId ?? plan.StaffId)
                .WithParameter("series", series).ExecuteAsync(cancellationToken);
            if (command.TargetDate.HasValue)
                await tx.Query("""
                    DELETE FROM public.calendar_series_weekday_changes
                    WHERE series_id=@series AND original_weekday=@source AND from_sequence_number>=@number;
                    INSERT INTO public.calendar_series_weekday_changes
                        (series_id,original_weekday,from_sequence_number,target_weekday)
                    VALUES (@series,@source,@number,@target)
                    """).WithParameter("series", series).WithParameter("source", sourceWeekday)
                    .WithParameter("number", anchor.Number).WithParameter("target", targetWeekday)
                    .ExecuteAsync(cancellationToken);
            foreach (var change in changes.Where(item => item.Writes))
            {
                var edited = change.Effect switch
                {
                    "skip" => await SkipChangedSlot(tx, series, change, plan.ServiceId, author, now, cancellationToken),
                    "merge" => await SoftDeleteSeriesMeeting(tx, change.Meeting, author, now, cancellationToken),
                    _ => await EditSeriesMeeting(tx, change, author, cancellationToken)
                };
                if (edited.IsFailure) return edited.Error;
            }
            var notified = await PublishSeriesEditNotifications(tx, series, command.CommandId,
                changes, now, cancellationToken);
            if (notified.IsFailure) return notified.Error;
        }
        await tx.CommitAsync(cancellationToken);
        return new CalendarSeriesChangePreview(token, true, previewRows);
    }

    private static ChangeItem[] PlanEnd(IEnumerable<ChangeMeeting> meetings, DateOnly from) =>
        meetings.Where(meeting => SchoolTime.Date(meeting.StartsAt) >= from || meeting.Overrides.Contains("start_time"))
            .Select(meeting => new ChangeItem(meeting, null, meeting.StaffId, meeting.Overrides,
                SchoolTime.Date(meeting.StartsAt) >= from && meeting.Scheduled.Length > 0 ? "cancel" : "keep"))
            .ToArray();

    private static ChangeItem[]? PlanEdit(IEnumerable<ChangeMeeting> meetings, ChangeMeeting anchor,
        ChangePlan plan, ChangeCalendarSeries command, Dictionary<Guid, CalendarSeriesResolution> resolutions,
        IReadOnlyList<WeekdayChange> weekdays)
    {
        if (!anchor.AllScheduled) return null;
        var weekday = Weekday(OriginalDate(plan, anchor.Number));
        var changes = new List<ChangeItem>();
        var eligible = meetings.Where(item => item.Number >= anchor.Number).ToArray();
        foreach (var meeting in eligible)
        {
            var overrides = meeting.Overrides.ToHashSet(StringComparer.Ordinal);
            if (!meeting.AllScheduled)
            {
                changes.Add(new ChangeItem(meeting, null, meeting.StaffId, meeting.Overrides,
                    meeting.ExplicitSkip ? "skipped" : "keep"));
                continue;
            }
            var originalDate = OriginalDate(plan, meeting.Number);
            var selected = meeting.Id == anchor.Id;
            var originalWeekday = Weekday(originalDate);
            var changesTime = command.EffectiveStartMinute.HasValue && originalWeekday == weekday;
            var plannedWeekday = changesTime && command.TargetDate is { } target
                ? Weekday(target) : PlannedWeekday(weekdays, originalWeekday, meeting.Number);
            var baselineHour = changesTime ? command.EffectiveStartMinute!.Value
                : plan.Hours[PlannedWeekday(weekdays, originalWeekday, long.MaxValue)];
            var plannedDay = originalDate.DayNumber + plannedWeekday - originalWeekday;
            if (plannedDay < DateOnly.MinValue.DayNumber || plannedDay > DateOnly.MaxValue.DayNumber) return null;
            var baseline = SchoolTime.AtMinute(DateOnly.FromDayNumber(plannedDay), baselineHour);
            if (baseline.IsFailure || baseline.Value > DateTimeOffset.MaxValue.AddMinutes(-775)) return null;
            var baselineStaff = command.StaffId ?? plan.StaffId;
            var start = changesTime && (selected || !overrides.Contains("start_time")) ? baseline.Value : meeting.StartsAt;
            if (selected && command.TargetDate is { } selectedDate)
            {
                var selectedStart = SchoolTime.AtMinute(selectedDate, baselineHour);
                if (selectedStart.IsFailure) return null;
                start = selectedStart.Value;
            }
            var staff = command.StaffId.HasValue && (selected || !overrides.Contains("staff")) ? baselineStaff : meeting.StaffId;
            if (resolutions.Remove(meeting.Id, out var resolution))
            {
                if (resolution.Skip)
                {
                    if (start != baseline.Value || !OverlapsPreservedMove(meetings, meeting.Id, start, staff, plan.Duration))
                        return null;
                    changes.Add(new ChangeItem(meeting, start, staff, meeting.Overrides, "skip"));
                    continue;
                }
                start = resolution.StartsAt!.Value;
                staff = resolution.StaffId!.Value;
            }
            if (start > DateTimeOffset.MaxValue.AddMinutes(-775)) return null;
            if (changesTime || (resolution is not null && start != meeting.StartsAt))
                MarkOverride(overrides, "start_time", start != baseline.Value);
            if (command.StaffId.HasValue || (resolution is not null && staff != meeting.StaffId))
                MarkOverride(overrides, "staff", staff != baselineStaff);
            var fields = overrides.Order(StringComparer.Ordinal).ToArray();
            var writes = start != meeting.StartsAt || staff != meeting.StaffId || !fields.SequenceEqual(meeting.Overrides.Order(StringComparer.Ordinal));
            changes.Add(new ChangeItem(meeting, start, staff, fields, writes ? "edit" : "keep"));
        }
        return resolutions.Count == 0 ? changes.ToArray() : null;
    }

    private static void MergeMatchingMoves(ChangeItem[] changes, Guid anchorId)
    {
        foreach (var planned in changes.Where(item => item.Effect == "edit" && !item.Overrides.Contains("start_time")).ToArray())
        {
            var match = Array.FindIndex(changes, item => item.Meeting.Id != anchorId && item.Effect is "keep" or "edit"
                && item.Overrides.Contains("start_time") && item.Meeting.StartsAt == planned.StartsAt
                && item.StartsAt == planned.StartsAt
                && item.StaffId == planned.StaffId);
            if (match >= 0) changes[match] = changes[match] with { Effect = "merge", StartsAt = null };
        }
    }

    private static void MarkOverride(HashSet<string> fields, string field, bool differs)
    {
        if (differs) fields.Add(field);
        else fields.Remove(field);
    }

    private static DateOnly OriginalDate(ChangePlan plan, long number)
    {
        var date = DateOnly.FromDateTime(plan.StartsOn);
        var perWeek = plan.OriginalHours.Count(hour => hour >= 0);
        var fullWeeks = (number - 1) / perWeek;
        date = date.AddDays(checked((int)(fullWeeks * 7)));
        var offset = (number - 1) % perWeek;
        while (plan.OriginalHours[Weekday(date)] < 0 || offset-- > 0) date = date.AddDays(1);
        return date;
    }

    private static int Weekday(DateOnly date) => ((int)date.DayOfWeek + 6) % 7;

    private static int PlannedWeekday(IReadOnlyList<WeekdayChange> weekdays, int original, long number) =>
        weekdays.FirstOrDefault(change => change.OriginalWeekday == original && change.FromNumber <= number)
            ?.TargetWeekday ?? original;

    private static bool OverlapsPreservedMove(IEnumerable<ChangeMeeting> meetings, Guid id, DateTimeOffset start, Guid staff, int duration) =>
        meetings.Any(other => other.Id != id && other.HasOccupancy && other.Overrides.Contains("start_time")
            && other.StartsAt < start.AddMinutes(duration) && other.StartsAt.AddMinutes(duration) > start
            && !(other.AllScheduled && other.StartsAt == start && other.StaffId == staff));

    private static async Task<List<CalendarSeriesChangeRow>> PreviewChanges(DatabaseTransaction tx,
        IReadOnlyList<ChangeItem> changes, IReadOnlyList<ChangeMeeting> meetings,
        Guid[] clients, int duration, CancellationToken cancellationToken)
    {
        var moving = changes.Where(item => item.Effect == "edit").ToArray();
        var excluded = changes.Where(item => item.Effect is "edit" or "merge" or "skip")
            .Select(item => item.Meeting.Id).ToArray();
        var rows = new List<CalendarSeriesChangeRow>(changes.Count);
        foreach (var item in changes)
        {
            SeriesSlotConflict? conflict = null;
            if (item.Effect == "edit" && item.StartsAt is { } start)
            {
                var end = start.AddMinutes(duration);
                var activeStaff = await tx.Query("""
                    SELECT EXISTS(SELECT 1 FROM public.staff_access_state WHERE staff_id=@staff
                        AND participates_in_scheduling AND NOT is_blocked AND NOT is_archived)
                    """).WithParameter("staff", item.StaffId).GetSingleAsync<bool>(cancellationToken);
                var overlaps = moving.Any(other => other.Meeting.Id != item.Meeting.Id
                    && other.StartsAt < end && other.StartsAt!.Value.AddMinutes(duration) > start);
                conflict = await CheckSeriesSlotAsync(tx, clients, item.StaffId, item.Meeting.RoomId, start, end, overlaps,
                    activeStaff ? null : new DomainIssue(new BookingError.StaffUnavailable(), "staffId"),
                    excluded, cancellationToken);
            }
            var reason = conflict is null ? null : CalendarSeriesConflict.GetReasonCode(conflict.Issue.Error);
            if (item.Effect == "delete" && await CalendarStore.HasActiveChargeAsync(tx, item.Meeting.Id, cancellationToken))
                reason = "clearResultFirst";
            rows.Add(new CalendarSeriesChangeRow(item.Meeting.Id, item.Meeting.StartsAt, item.StartsAt,
                item.StaffId, item.Meeting.Overrides.Contains("start_time"), item.Effect, reason,
                reason == "client" && item.StartsAt is { } proposed && !item.Overrides.Contains("start_time")
                    && OverlapsPreservedMove(meetings, item.Meeting.Id, proposed, item.StaffId, duration),
                conflict?.CanMove == true, conflict?.CanReplaceStaff == true,
                (conflict?.Issue.Error as AvailabilityError.Conflict)?.ScheduleDetail));
        }
        return rows;
    }

    private static Task<UnitResult<ErrorList>> AuthorizeChange(DatabaseTransaction tx, StaffId author,
        string role, Guid staff, DateTimeOffset start, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var day = SchoolTime.Date(start);
        var today = SchoolTime.Date(now);
        if (role == "administrator" && start < now && (day.Year != today.Year || day.Month != today.Month))
            return Task.FromResult(UnitResult.Failure(ErrorList.Single(new ModelError.Forbidden())));
        return StaffPolicyStore.AuthorizeWriteAsync(tx, author, StaffPermission.SchedulePlan,
            [start < now ? start : now], cancellationToken, requireCorrectionComment: false, subjectOwner: new StaffId(staff));
    }

    private static async Task<UnitResult<ErrorList>> EditSeriesMeeting(DatabaseTransaction tx, ChangeItem item,
        StaffId author, CancellationToken cancellationToken)
    {
        var meeting = item.Meeting;
        var command = Guid.NewGuid();
        await tx.Query("""
            INSERT INTO public.calendar_commands(operation,command_id,meeting_id,author_staff_id,request_fingerprint)
            VALUES ('appointment.edit',@command,@meeting,@author,@fingerprint);
            SELECT set_config('melodytrack.calendar.edit_command_id',@context,true),
                set_config('melodytrack.calendar.author_id',@actor,true);
            UPDATE public.calendar_meetings SET starts_at=@start, staff_id=@staff, series_overrides=@overrides WHERE id=@meeting;
            """).WithParameter("command", command).WithParameter("meeting", meeting.Id)
            .WithParameter("author", author.Value).WithParameter("context", command.ToString("D"))
            .WithParameter("actor", author.Value.ToString("D")).WithParameter("start", item.StartsAt!.Value)
            .WithParameter("staff", item.StaffId).WithParameter("overrides", item.Overrides)
            .WithParameter("fingerprint", SHA256.HashData(command.ToByteArray())).ExecuteAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static async Task<UnitResult<ErrorList>> PublishSeriesEditNotifications(DatabaseTransaction tx,
        Guid series, Guid command, IReadOnlyList<ChangeItem> changes, DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var summaries = new Dictionary<Guid, SeriesEditSummary>();
        SeriesEditSummary ForStaff(Guid staff)
        {
            if (!summaries.TryGetValue(staff, out var summary))
                summaries.Add(staff, summary = new SeriesEditSummary());
            return summary;
        }

        foreach (var change in changes)
        {
            if (!change.Writes || change.Effect == "merge") continue;
            var previousStaff = change.Meeting.StaffId;
            if (change.Effect == "skip")
                ForStaff(previousStaff).Cancelled++;
            else if (previousStaff != change.StaffId)
            {
                ForStaff(previousStaff).Transferred++;
                ForStaff(change.StaffId).Assigned++;
            }
            else if (change.StartsAt is { } start && change.Meeting.StartsAt != start)
                ForStaff(change.StaffId).AddMove(change.Meeting.StartsAt, start);
        }

        var publisher = new NotificationPublisher();
        foreach (var (staff, summary) in summaries)
        {
            var published = await publisher.PublishAsync(tx, new NotificationId(Guid.NewGuid()),
                new Actor.Staff(new StaffId(staff), StaffRole.Teacher),
                new NotificationEvent.CalendarSeriesChanged(series, command, summary.Moved,
                    summary.Transferred, summary.Assigned, summary.Cancelled,
                    summary.PreviousStart, summary.CurrentStart), now, cancellationToken);
            if (published.IsFailure) return published.Error;
        }
        return UnitResult.Success<ErrorList>();
    }

    private sealed class SeriesEditSummary
    {
        public int Moved { get; private set; }
        public int Transferred { get; set; }
        public int Assigned { get; set; }
        public int Cancelled { get; set; }
        public DateTimeOffset? PreviousStart { get; private set; }
        public DateTimeOffset? CurrentStart { get; private set; }

        public void AddMove(DateTimeOffset previous, DateTimeOffset current)
        {
            Moved++;
            if (Moved == 1 && WeeklySlot(previous) != WeeklySlot(current))
            {
                PreviousStart = previous;
                CurrentStart = current;
            }
            else if (PreviousStart is { } firstPrevious && CurrentStart is { } firstCurrent &&
                (WeeklySlot(firstPrevious) != WeeklySlot(previous) || WeeklySlot(firstCurrent) != WeeklySlot(current)))
            {
                PreviousStart = null;
                CurrentStart = null;
            }
        }

        private static (DayOfWeek Day, TimeSpan Time) WeeklySlot(DateTimeOffset start)
        {
            var local = SchoolTime.ToLocal(start);
            return (local.DayOfWeek, local.TimeOfDay);
        }
    }

    private async Task<UnitResult<ErrorList>> CancelSeriesMeeting(DatabaseTransaction tx, ChangeMeeting meeting,
        Guid serviceId, StaffId author, DateTimeOffset now, CancellationToken cancellationToken, bool notify = true)
    {
        var command = Guid.NewGuid();
        var protector = protection ?? throw new InvalidOperationException("Calendar results require data protection.");
        var encrypted = protector.Protect(Convert.ToBase64String(SHA256.HashData(command.ToByteArray())),
            $"calendar-results/{command:N}/fingerprint");
        await tx.Query("""
            INSERT INTO public.calendar_result_commands(command_id,meeting_id,author_staff_id,protected_request_fingerprint,created_at)
            VALUES (@command,@meeting,@author,@encrypted,@now);
            SELECT set_config('melodytrack.calendar.result_command_id',@context,true);
            """).WithParameter("command", command).WithParameter("meeting", meeting.Id)
            .WithParameter("author", author.Value).WithParameter("encrypted", encrypted)
            .WithParameter("now", now).WithParameter("context", command.ToString("D")).ExecuteAsync(cancellationToken);
        var consultation = await tx.Query("SELECT is_consultation FROM public.services WHERE id=@service")
            .WithParameter("service", serviceId).GetSingleAsync<bool>(cancellationToken);
        foreach (var client in meeting.Scheduled)
        {
            var result = await CalendarSettlementWriter.ApplyAsync(tx, meeting.Id, client, serviceId,
                meeting.StartsAt, consultation, now, Guid.NewGuid(), command, "cancelled", cancellationToken);
            if (result.IsFailure) return result.Error;
            await tx.Query("""
                UPDATE public.calendar_meeting_participants SET status='cancelled'
                WHERE meeting_id=@meeting AND client_id=@client
                """).WithParameter("meeting", meeting.Id).WithParameter("client", client).ExecuteAsync(cancellationToken);
        }
        if (!notify) return UnitResult.Success<ErrorList>();
        var published = await new NotificationPublisher().PublishAsync(tx, new NotificationId(Guid.NewGuid()),
            new Actor.Staff(new StaffId(meeting.StaffId), StaffRole.Teacher),
            new NotificationEvent.AppointmentCancelled(new AppointmentId(meeting.Id)), now, cancellationToken);
        return published.IsSuccess ? UnitResult.Success<ErrorList>() : UnitResult.Failure(published.Error);
    }

    private async Task<UnitResult<ErrorList>> SkipChangedSlot(DatabaseTransaction tx, Guid series, ChangeItem item,
        Guid service, StaffId author, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var cancelled = await CancelSeriesMeeting(tx, item.Meeting, service, author, now, cancellationToken, notify: false);
        if (cancelled.IsFailure) return cancelled;
        await tx.Query("""
            INSERT INTO public.calendar_series_skips(series_id,series_sequence_number,starts_at,author_staff_id)
            VALUES (@series,@number,@start,@author)
            """).WithParameter("series", series).WithParameter("number", item.Meeting.Number)
            .WithParameter("start", item.StartsAt!.Value).WithParameter("author", author.Value)
            .ExecuteAsync(cancellationToken);
        return cancelled;
    }

    private static async Task<UnitResult<ErrorList>> SoftDeleteSeriesMeeting(DatabaseTransaction tx, ChangeMeeting meeting,
        StaffId author, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var command = Guid.NewGuid();
        await tx.Query("""
            INSERT INTO public.calendar_commands(operation,meeting_id,command_id,author_staff_id)
            VALUES ('appointment.delete',@meeting,@command,@author);
            SELECT set_config('melodytrack.calendar.delete_command_id',@context,true),
                set_config('melodytrack.calendar.author_id',@actor,true);
            UPDATE public.calendar_meetings SET deleted_at=@now WHERE id=@meeting;
            """).WithParameter("meeting", meeting.Id).WithParameter("command", command)
            .WithParameter("author", author.Value).WithParameter("context", command.ToString("D"))
            .WithParameter("actor", author.Value.ToString("D")).WithParameter("now", now)
            .ExecuteAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static ErrorList ChangeError(DomainError error) => ErrorList.Single(error, "series");

    private sealed class ChangePlan
    {
        public DateTime StartsOn { get; set; }
        public DateTime? TerminatedFrom { get; set; }
        public DateTime? EndsOn { get; set; }
        public DateTime? NextDate { get; set; }
        public long NextNumber { get; set; }
        public Guid? RoomId { get; set; }
        public int[] Hours { get; set; } = [];
        public int[] OriginalHours { get; set; } = [];
        public Guid StaffId { get; set; }
        public Guid ClientId { get; set; }
        public Guid? SecondClientId { get; set; }
        public Guid ServiceId { get; set; }
        public int Duration { get; set; }
    }
    private sealed record WeekdayChange(int OriginalWeekday, long FromNumber, int TargetWeekday);
    private sealed class ChangeMeeting
    {
        public Guid Id { get; set; }
        public long Number { get; set; }
        public DateTimeOffset StartsAt { get; set; }
        public Guid StaffId { get; set; }
        public Guid? RoomId { get; set; }
        public string[] Overrides { get; set; } = [];
        public Guid[] Scheduled { get; set; } = [];
        public bool AllScheduled { get; set; }
        public bool HasOccupancy { get; set; }
        public bool ExplicitSkip { get; set; }
        public bool Deleted { get; set; }
    }
    private sealed record ChangeItem(ChangeMeeting Meeting, DateTimeOffset? StartsAt, Guid StaffId, string[] Overrides, string Effect)
    {
        public bool Writes => Effect is "edit" or "cancel" or "skip" or "merge" or "delete";
    }
}
