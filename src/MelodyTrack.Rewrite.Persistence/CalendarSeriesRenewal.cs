using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.RecurringWork;

namespace MelodyTrack.Rewrite.Persistence;

/// <summary>Advances the rolling window of active open-ended calendar series.</summary>
public sealed class CalendarSeriesRenewal(TimeProvider? clock = null) : IRecurringWorkHandler
{
    /// <inheritdoc />
    public async Task<RecurringWorkBatch> ProcessBatchAsync(DatabaseTransaction transaction, string? cursor,
        int batchSize, CancellationToken cancellationToken)
    {
        var now = (clock ?? TimeProvider.System).GetUtcNow();
        var series = await transaction.Query("""
            SELECT s.id FROM public.calendar_series s
            WHERE (@after IS NULL OR s.id > @after)
              AND ((s.ends_on IS NULL AND s.target_count IS NULL AND s.terminated_from IS NULL)
                OR EXISTS (SELECT 1 FROM public.calendar_series_conflicts c WHERE c.series_id=s.id
                    AND c.resolution='pending' AND c.desired_start<=@now))
            ORDER BY s.id LIMIT @size
            """).WithParameter("after", cursor is null ? (Guid?)null : Guid.Parse(cursor), DbType.Guid)
            .WithParameter("now", now).WithParameter("size", batchSize).GetAllAsync<Guid>(cancellationToken);
        foreach (var id in series)
            await CalendarSeriesStore.RenewAsync(transaction, id, clock ?? TimeProvider.System, cancellationToken);
        return series.Count == batchSize ? new RecurringWorkBatch(series[^1].ToString("D"), true) : new RecurringWorkBatch(null, false);
    }
}

public sealed partial class CalendarSeriesStore
{
    internal static async Task RenewAsync(DatabaseTransaction tx, Guid series, TimeProvider clock,
        CancellationToken cancellationToken, bool extendWindow = true)
    {
        await SchedulingLocks.AcquireAsync(tx, [("series", series)], cancellationToken);
        if (extendWindow)
        {
            await AuditContext.SetSystemAsync(tx, "background", Guid.NewGuid(), "calendar.series.renew",
                "scheduled_maintenance", cancellationToken);
            var expirationTime = clock.GetUtcNow();
            await tx.Query("""
                UPDATE public.calendar_series_conflicts SET resolution='expired', resolved_at=@now
                WHERE series_id=@series AND resolution='pending' AND desired_start<=@now
                """).WithParameter("series", series).WithParameter("now", expirationTime).ExecuteAsync(cancellationToken);
        }

        var plan = await tx.Query("""
            SELECT starts_on::timestamp AS "StartsOn", next_date::timestamp AS "NextDate",
                next_sequence_number AS "NextNumber", room_id AS "RoomId", weekly_hours::integer[] AS "Hours",
                coalesce(original_weekly_hours,weekly_hours)::integer[] AS "OriginalHours",
                staff_id AS "StaffId", client_id AS "ClientId", second_client_id AS "SecondClientId",
                service_id AS "ServiceId", duration_minutes::integer AS "Duration"
            FROM public.calendar_series
            WHERE id=@series AND ends_on IS NULL AND target_count IS NULL AND terminated_from IS NULL
            """).WithParameter("series", series).GetSingleOrDefaultAsync<ChangePlan>(cancellationToken);
        if (plan is null) return;

        var clients = plan.SecondClientId is { } second ? new[] { plan.ClientId, second } : [plan.ClientId];
        await SchedulingLocks.AcquireAsync(tx, clients.Select(id => ("client", id))
            .Append(("staff", plan.StaffId)).Append(("service", plan.ServiceId))
            .Concat(plan.RoomId is { } room ? [("room", room)] : []), cancellationToken);
        var now = clock.GetUtcNow();
        var weekdays = await tx.Query("""
            SELECT original_weekday AS "OriginalWeekday", from_sequence_number AS "FromNumber",
                target_weekday AS "TargetWeekday" FROM public.calendar_series_weekday_changes
            WHERE series_id=@series ORDER BY from_sequence_number DESC, original_weekday
            """).WithParameter("series", series).GetAllAsync<WeekdayChange>(cancellationToken);
        var deferred = await tx.Query("""
            SELECT a.series_sequence_number FROM public.calendar_series_availability_skips a
            WHERE a.series_id=@series AND a.restored_at IS NULL AND a.starts_at>@now
              AND NOT EXISTS (SELECT 1 FROM public.calendar_meetings m
                WHERE m.series_id=a.series_id AND m.series_sequence_number=a.series_sequence_number)
              AND NOT EXISTS (SELECT 1 FROM public.calendar_series_skips s
                WHERE s.series_id=a.series_id AND s.series_sequence_number=a.series_sequence_number)
              AND NOT EXISTS (SELECT 1 FROM public.calendar_series_conflicts c
                WHERE c.series_id=a.series_id AND c.series_sequence_number=a.series_sequence_number)
            """).WithParameter("series", series).WithParameter("now", now).GetAllAsync<long>(cancellationToken);

        var slots = new List<RenewalSlot>();
        foreach (var number in deferred)
        {
            var start = RenewedStart(plan, weekdays, OriginalDate(plan, number), number);
            if (start > now) slots.Add(new RenewalSlot(number, start, true));
        }

        if (extendWindow)
            await ExtendWindowAsync(tx, series, plan, weekdays, now, slots, cancellationToken);

        if (slots.Count == 0) return;
        var booking = new CreateCalendarAppointment(Guid.NewGuid(), clients, plan.ServiceId, plan.StaffId, plan.RoomId, now);
        var duration = await CalendarStore.ReadBookingDurationAsync(tx, booking, cancellationToken);
        var bookingIssue = duration.IsFailure ? duration.Error.Issues[0] : null;
        foreach (var slot in slots.OrderBy(slot => slot.Start).ThenBy(slot => slot.Number))
        {
            if (slot.Start > clock.GetUtcNow())
                await RenewSlotAsync(tx, series, plan.Duration, booking, bookingIssue, slot, cancellationToken);
        }
    }

    private static async Task ExtendWindowAsync(DatabaseTransaction tx, Guid series, ChangePlan plan,
        IReadOnlyList<WeekdayChange> weekdays, DateTimeOffset now, List<RenewalSlot> slots,
        CancellationToken cancellationToken)
    {
        var today = SchoolTime.Date(now);
        var through = today.AddMonths(12);
        var origin = DateOnly.FromDateTime(plan.StartsOn);
        var nextDate = plan.NextDate is { } date ? DateOnly.FromDateTime(date) : origin;
        var from = new[] { today, nextDate, origin }.Max();
        if (from > through) return;

        var known = (await tx.Query("""
            SELECT series_sequence_number FROM public.calendar_meetings WHERE series_id=@series
            UNION ALL SELECT series_sequence_number FROM public.calendar_series_skips WHERE series_id=@series
            UNION ALL SELECT series_sequence_number FROM public.calendar_series_conflicts WHERE series_id=@series
            UNION ALL SELECT series_sequence_number FROM public.calendar_series_availability_skips WHERE series_id=@series
            """).WithParameter("series", series).GetAllAsync<long>(cancellationToken)).ToHashSet();

        var earliestDay = Math.Max(origin.DayNumber, from.DayNumber - 6);
        var weeks = (earliestDay - origin.DayNumber) / 7;
        var sequence = (long)weeks * plan.OriginalHours.Count(hour => hour >= 0) + 1;
        var nextNumber = plan.NextNumber;
        for (var day = origin.DayNumber + weeks * 7; day <= through.DayNumber + 6; day++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var original = DateOnly.FromDayNumber(day);
            if (plan.OriginalHours[Weekday(original)] < 0) continue;
            var number = sequence++;
            if (known.Contains(number)) continue;
            var start = RenewedStart(plan, weekdays, original, number);
            var localDate = SchoolTime.Date(start);
            if (start <= now || localDate < from || localDate > through) continue;
            slots.Add(new RenewalSlot(number, start, false));
            nextNumber = Math.Max(nextNumber, number + 1);
        }

        await tx.Query("""
            UPDATE public.calendar_series SET next_date=@date,next_sequence_number=@number WHERE id=@series
            """).WithParameter("series", series).WithParameter("date", through.AddDays(1).ToDateTime(TimeOnly.MinValue), DbType.Date)
            .WithParameter("number", nextNumber).ExecuteAsync(cancellationToken);
    }

    private static DateTimeOffset RenewedStart(ChangePlan plan, IReadOnlyList<WeekdayChange> weekdays,
        DateOnly original, long number)
    {
        var weekday = Weekday(original);
        var day = original.AddDays(PlannedWeekday(weekdays, weekday, number) - weekday);
        var hour = plan.Hours[PlannedWeekday(weekdays, weekday, long.MaxValue)];
        return SchoolTime.At(day, new TimeOnly(hour, 0)).Value;
    }

    private static async Task RenewSlotAsync(DatabaseTransaction tx, Guid series, int duration,
        CreateCalendarAppointment booking, DomainIssue? bookingIssue, RenewalSlot slot, CancellationToken cancellationToken)
    {
        var end = slot.Start.AddMinutes(duration);
        var staffIssue = (await CalendarStore.CheckAvailabilityAsync(tx, [], booking.StaffId, null,
            slot.Start, end, Guid.Empty, cancellationToken))?.Issues[0];
        var clientVacation = await tx.Query("""
            SELECT EXISTS (SELECT 1 FROM public.vacations WHERE subject_type='client' AND client_id=ANY(@clients)
                AND NOT is_deleted AND starts_at<@end AND ends_at>@start)
            """).WithParameter("clients", booking.ClientIds.ToArray()).WithParameter("end", end)
            .WithParameter("start", slot.Start).GetSingleAsync<bool>(cancellationToken);
        var skipReason = clientVacation ? "clientVacation" : staffIssue?.Error is AvailabilityError.Conflict
            { Resource: "staffVacation" or "outsideWorkingHours" or "break" } unavailable ? unavailable.Resource : null;
        if (skipReason is not null)
        {
            await tx.Query("""
                INSERT INTO public.calendar_series_availability_skips(series_id,series_sequence_number,starts_at,reason_code)
                VALUES (@series,@number,@start,@reason)
                ON CONFLICT (series_id,series_sequence_number) DO NOTHING
                """).WithParameter("series", series).WithParameter("number", slot.Number)
                .WithParameter("start", slot.Start).WithParameter("reason", skipReason).ExecuteAsync(cancellationToken);
            return;
        }

        var issue = bookingIssue ?? staffIssue
            ?? (await CalendarStore.CheckClientAvailabilityAsync(tx, booking.ClientIds, slot.Start, end, [Guid.Empty],
                cancellationToken))?.Issues[0]
            ?? (await CalendarStore.CheckRoomAvailabilityAsync(tx, booking.RoomId, slot.Start, end, [Guid.Empty],
                cancellationToken))?.Issues[0];
        if (issue is not null)
        {
            if (!slot.Deferred)
                await tx.Query("""
                    INSERT INTO public.calendar_series_conflicts(series_id,series_sequence_number,desired_start,
                        desired_staff_id,desired_room_id,reason_code)
                    VALUES (@series,@number,@start,@staff,@room,@reason)
                    """).WithParameter("series", series).WithParameter("number", slot.Number)
                    .WithParameter("start", slot.Start).WithParameter("staff", booking.StaffId)
                    .WithParameter("room", booking.RoomId, DbType.Guid)
                    .WithParameter("reason", CalendarSeriesConflict.GetReasonCode(issue.Error)).ExecuteAsync(cancellationToken);
            return;
        }

        var command = booking with { CommandId = Guid.NewGuid(), StartsAt = slot.Start };
        await tx.Query("SET CONSTRAINTS public.audit_calendar_meeting_create DEFERRED").ExecuteAsync(cancellationToken);
        var saved = await CalendarStore.InsertMeetingAsync(tx, command, null, duration,
            SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(command)), cancellationToken, series, slot.Number);
        if (saved.IsFailure) throw new InvalidOperationException("Could not create a renewed series occurrence.");
        await tx.Query("SET CONSTRAINTS public.audit_calendar_meeting_create IMMEDIATE").ExecuteAsync(cancellationToken);
        if (slot.Deferred)
            await tx.Query("""
                UPDATE public.calendar_series_availability_skips SET restored_at=clock_timestamp()
                WHERE series_id=@series AND series_sequence_number=@number
                """).WithParameter("series", series).WithParameter("number", slot.Number).ExecuteAsync(cancellationToken);
    }

    private sealed record RenewalSlot(long Number, DateTimeOffset Start, bool Deferred);
}
