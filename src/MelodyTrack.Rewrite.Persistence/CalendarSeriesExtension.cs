using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;

namespace MelodyTrack.Rewrite.Persistence;

public sealed partial class CalendarSeriesStore
{
    private static async Task<Result<CalendarSeriesChangePreview, ErrorList>> ExtendSeriesAsync(
        DatabaseTransaction tx, Guid series, ChangePlan plan, IReadOnlyList<WeekdayChange> weekdays,
        ChangeCalendarSeries command, DateOnly through, Guid[] clients, StaffId author, string role,
        DateTimeOffset now, byte[] fingerprint, string operation, CancellationToken cancellationToken)
    {
        if (plan.EndsOn is not { } ending || through <= DateOnly.FromDateTime(ending))
            return ErrorList.Single(new ModelError.InvalidValue(), "extendThrough");

        var previousEnd = DateOnly.FromDateTime(ending);
        var origin = DateOnly.FromDateTime(plan.StartsOn);
        // The new weekday can be on either side of the original weekday in the same week.
        var first = DateOnly.FromDayNumber(Math.Max(origin.DayNumber, previousEnd.DayNumber - 5));
        var last = Math.Min(DateOnly.MaxValue.DayNumber, through.DayNumber + 6);
        var knownNumbers = (await tx.Query("""
            SELECT series_sequence_number FROM public.calendar_meetings WHERE series_id=@series
            UNION SELECT series_sequence_number FROM public.calendar_series_skips WHERE series_id=@series
            UNION SELECT series_sequence_number FROM public.calendar_series_conflicts WHERE series_id=@series
            """).WithParameter("series", series).GetAllAsync<long>(cancellationToken)).ToHashSet();
        var resolutions = (command.Resolutions ?? []).ToDictionary(item => item.MeetingId);
        var planned = new List<ExtensionPlacement>();
        var number = (first.DayNumber - origin.DayNumber) / 7 * plan.OriginalHours.Count(hour => hour >= 0) + 1L;
        var alignedOrigin = first.AddDays(-((first.DayNumber - origin.DayNumber) % 7));
        for (var day = alignedOrigin.DayNumber; day <= last; day++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var original = DateOnly.FromDayNumber(day);
            var originalWeekday = Weekday(original);
            if (plan.OriginalHours[originalWeekday] < 0) continue;
            var sequence = number++;
            if (knownNumbers.Contains(sequence)) continue;
            var scheduledWeekday = PlannedWeekday(weekdays, originalWeekday, sequence);
            var scheduledDay = day + scheduledWeekday - originalWeekday;
            if (scheduledDay <= previousEnd.DayNumber || scheduledDay > through.DayNumber) continue;
            var hour = plan.Hours[PlannedWeekday(weekdays, originalWeekday, long.MaxValue)];
            var start = SchoolTime.At(DateOnly.FromDayNumber(scheduledDay), new TimeOnly(hour, 0));
            if (start.IsFailure || start.Value > DateTimeOffset.MaxValue.AddMinutes(-plan.Duration))
                return ChangeError(new ModelError.InvalidValue());

            // Preview rows identify proposed dates before a meeting exists.
            var key = new Guid(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { series, sequence })).AsSpan(0, 16));
            resolutions.Remove(key, out var resolution);
            if (resolution?.StartsAt > DateTimeOffset.MaxValue.AddMinutes(-plan.Duration))
                return ChangeError(new ModelError.InvalidValue());
            planned.Add(new ExtensionPlacement(key, sequence, start.Value, resolution?.StartsAt ?? start.Value,
                resolution?.StaffId ?? plan.StaffId, resolution?.Skip == true));
        }
        if (resolutions.Count != 0) return ChangeError(new ModelError.InvalidValue());

        var rows = new List<CalendarSeriesChangeRow>(planned.Count);
        var staffIssues = new Dictionary<Guid, DomainIssue?>();
        var conflicts = new Dictionary<long, string>();
        var accepted = new SortedSet<long>();
        var durationTicks = TimeSpan.FromMinutes(plan.Duration).Ticks;
        foreach (var slot in planned.OrderBy(item => item.Nominal))
        {
            var access = await AuthorizeChange(tx, author, role, slot.Staff, slot.Start, now, cancellationToken);
            if (access.IsFailure) return access.Error;
            var end = slot.Start.AddMinutes(plan.Duration);
            if (!staffIssues.ContainsKey(slot.Staff))
            {
                var booking = new CreateCalendarAppointment(command.CommandId, clients, plan.ServiceId,
                    slot.Staff, plan.RoomId, slot.Start);
                var bookingCheck = await CalendarStore.ReadBookingDurationAsync(tx, booking, cancellationToken);
                staffIssues.Add(slot.Staff, bookingCheck.IsFailure ? bookingCheck.Error.Issues[0] : null);
            }
            var overlaps = accepted.GetViewBetween(slot.Start.UtcTicks - durationTicks + 1, end.UtcTicks - 1).Any();
            var conflict = CalendarStore.IsCreationDateAllowed(role, slot.Start, now)
                ? await CheckSeriesSlotAsync(tx, clients, slot.Staff, plan.RoomId, slot.Start, end, overlaps,
                    staffIssues[slot.Staff], [Guid.Empty], cancellationToken)
                : new SeriesSlotConflict(new DomainIssue(new AppointmentError.OutsideEditableMonth(), "startsAt"),
                    CanMove: true, CanReplaceStaff: false);
            if (slot.Skip && conflict is null) return ErrorList.Single(new ModelError.InvalidState(), "seriesConflict");
            if (conflict is not null) conflicts.Add(slot.Number, CalendarSeriesConflict.GetReasonCode(conflict.Issue.Error));
            if (conflict is null) accepted.Add(slot.Start.UtcTicks);
            rows.Add(new CalendarSeriesChangeRow(slot.Key, slot.Nominal, slot.Start, slot.Staff,
                false, slot.Skip ? "skip" : "create", slot.Skip || conflict is null ? null : conflicts[slot.Number],
                conflict is not null && !slot.Skip, conflict?.CanMove == true, conflict?.CanReplaceStaff == true,
                (conflict?.Issue.Error as AvailabilityError.Conflict)?.ScheduleDetail));
        }

        var token = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            new { Request = command with { PreviewToken = null }, Plan = plan, Weekdays = weekdays, Rows = rows, Placements = planned })));
        if (command.PreviewToken != token || rows.Any(row => row.Conflict is not null))
            return new CalendarSeriesChangePreview(token, false, rows);

        if (!await InsertReceiptAsync(tx, command.CommandId, operation, series, author, fingerprint, cancellationToken))
            return ChangeError(new CalendarError.IdempotencyConflict());
        await AuditContext.SetStaffAsync(tx, author, command.CommandId, operation, cancellationToken);
        var next = planned.Count == 0 ? plan.NextNumber : Math.Max(plan.NextNumber, planned.Max(slot => slot.Number) + 1);
        await tx.Query("""
            UPDATE public.calendar_series SET ends_on=@through, next_sequence_number=@next WHERE id=@series
            """).WithParameter("through", through.ToDateTime(TimeOnly.MinValue), DbType.Date)
            .WithParameter("next", next).WithParameter("series", series).ExecuteAsync(cancellationToken);
        foreach (var slot in planned)
        {
            if (slot.Skip)
            {
                await tx.Query("""
                    INSERT INTO public.calendar_series_skips(series_id,series_sequence_number,starts_at,author_staff_id,reason_code)
                    VALUES (@series,@number,@start,@author,@reason)
                    """).WithParameter("series", series).WithParameter("number", slot.Number)
                    .WithParameter("start", slot.Nominal).WithParameter("author", author.Value)
                    .WithParameter("reason", conflicts[slot.Number]).ExecuteAsync(cancellationToken);
                continue;
            }

            var meeting = new CreateCalendarAppointment(Guid.NewGuid(), clients, plan.ServiceId,
                slot.Staff, plan.RoomId, slot.Start);
            var overrides = new List<string>();
            if (slot.Start != slot.Nominal) overrides.Add("start_time");
            if (slot.Staff != plan.StaffId) overrides.Add("staff");
            await tx.Query("SET CONSTRAINTS public.audit_calendar_meeting_create DEFERRED").ExecuteAsync(cancellationToken);
            var saved = await CalendarStore.InsertMeetingAsync(tx, meeting, author, plan.Duration,
                SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(meeting)), cancellationToken,
                series, slot.Number, overrides.ToArray());
            if (saved.IsFailure) return saved.Error;
            await tx.Query("SET CONSTRAINTS public.audit_calendar_meeting_create IMMEDIATE").ExecuteAsync(cancellationToken);
        }
        await tx.CommitAsync(cancellationToken);
        return new CalendarSeriesChangePreview(token, true, rows);
    }

    private sealed record ExtensionPlacement(Guid Key, long Number, DateTimeOffset Nominal, DateTimeOffset Start, Guid Staff, bool Skip);
}
