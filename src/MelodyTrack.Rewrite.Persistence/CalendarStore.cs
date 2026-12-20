using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Notifications;

namespace MelodyTrack.Rewrite.Persistence;

/// <summary>Persists shared meetings and independent participant results.</summary>
public sealed class CalendarStore(Database database) : ICalendarStore, ICalendarEditor
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>Reads complete meetings and selected-client vacations within the authorized range.</summary>
    public async Task<CalendarReadEntry> ReadAsync(CalendarFilter filter, StaffId actorId,
        bool allStaff, CancellationToken cancellationToken)
    {
        var rows = await database.Query("""
            SELECT m.id AS "Id", m.starts_at AS "StartsAt", m.duration_minutes AS "DurationMinutes",
                m.staff_id AS "StaffId", coalesce(nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), credential.login, 'Преподаватель') AS "StaffName",
                m.service_id AS "ServiceId", service.name AS "ServiceName", service.is_consultation AS "IsConsultation", m.room_id AS "RoomId", room.name AS "RoomName",
                participant.client_id AS "ClientId", btrim(concat_ws(' ', client.first_name, client.last_name)) AS "ClientName",
                participant.status AS "Status", series.weekly_hours::integer[] AS "SeriesWeeklyHours",
                series.terminated_from IS NOT NULL AS "SeriesEnded", series.ends_on::timestamp AS "SeriesEndsOn"
            FROM public.calendar_meetings m
            LEFT JOIN public.calendar_series series ON series.id=m.series_id
            JOIN public.calendar_meeting_participants participant ON participant.meeting_id=m.id
            JOIN public.clients client ON client.id=participant.client_id
            JOIN public.staff_access_state s ON s.staff_id=m.staff_id
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            JOIN public.services service ON service.id=m.service_id
            LEFT JOIN public.rooms room ON room.id=m.room_id
            WHERE m.deleted_at IS NULL
              AND m.starts_at < @ends AND m.starts_at + m.duration_minutes * interval '1 minute' > @starts
              AND (@all_staff OR m.staff_id=@actor)
              AND (@staff IS NULL OR m.staff_id=@staff)
              AND (@service IS NULL OR m.service_id=@service)
              AND (@room IS NULL OR m.room_id=@room)
              AND (@client IS NULL OR EXISTS (SELECT 1 FROM public.calendar_meeting_participants filtered
                  WHERE filtered.meeting_id=m.id AND filtered.client_id=@client))
            ORDER BY m.starts_at, m.staff_id, m.id, participant.client_id
            """).WithParameter("starts", filter.StartsAt).WithParameter("ends", filter.EndsAt)
            .WithParameter("all_staff", allStaff).WithParameter("actor", actorId.Value)
            .WithParameter("staff", filter.StaffId, DbType.Guid).WithParameter("service", filter.ServiceId, DbType.Guid)
            .WithParameter("room", filter.RoomId, DbType.Guid).WithParameter("client", filter.ClientId, DbType.Guid)
            .GetAllAsync<MeetingRow>(cancellationToken);
        var appointments = rows.GroupBy(row => row.Id).Select(group =>
        {
            var meeting = group.First();
            return new CalendarAppointmentEntry(meeting.Id, meeting.StartsAt,
                meeting.StartsAt.AddMinutes(meeting.DurationMinutes), meeting.StaffId, meeting.StaffName,
                meeting.ServiceId, meeting.ServiceName, meeting.RoomId, meeting.RoomName,
                group.Select(row => new CalendarParticipantEntry(row.ClientId, row.ClientName,
                    ParseStatus(row.Status))).ToArray())
            {
                IsConsultation = meeting.IsConsultation,
                SeriesWeeklyHours = WholeHourPlan(meeting.SeriesWeeklyHours),
                SeriesWeeklyStartMinutes = meeting.SeriesWeeklyHours,
                SeriesEnded = meeting.SeriesEnded,
                SeriesEndsOn = meeting.SeriesEndsOn is { } endsOn ? DateOnly.FromDateTime(endsOn) : null
            };
        }).ToArray();
        IReadOnlyList<VacationRow> clientVacations = [];
        if (filter.ClientId is { } clientId)
            clientVacations = await database.Query("""
                SELECT id AS "Id", starts_at AS "StartsAt", ends_at AS "EndsAt"
                FROM public.vacations
                WHERE subject_type='client' AND client_id=@client AND NOT is_deleted
                  AND starts_at < @ends AND ends_at > @starts
                  AND (@all_staff OR EXISTS (SELECT 1 FROM public.calendar_visible_meetings m
                    JOIN public.calendar_meeting_participants p ON p.meeting_id=m.id
                    WHERE m.staff_id=@actor AND p.client_id=@client
                      AND m.starts_at < @ends AND m.starts_at + m.duration_minutes * interval '1 minute' > @starts))
                ORDER BY starts_at, id
                """).WithParameter("client", clientId).WithParameter("starts", filter.StartsAt)
                .WithParameter("ends", filter.EndsAt).WithParameter("all_staff", allStaff)
                .WithParameter("actor", actorId.Value).GetAllAsync<VacationRow>(cancellationToken);
        CalendarStaffAvailabilityEntry? availability = null;
        if (filter.StaffId is { } selectedStaff && (allStaff || selectedStaff == actorId.Value))
        {
            var scheduleJson = await database.Query("SELECT schedule::text FROM public.working_schedules WHERE staff_id=@staff")
                .WithParameter("staff", selectedStaff).GetSingleOrDefaultAsync<string>(cancellationToken);
            var schedule = scheduleJson is null ? null : JsonSerializer.Deserialize<WorkingScheduleDefinition>(scheduleJson, Json);
            var vacations = await database.Query("""
                SELECT id AS "Id", greatest(starts_at,@starts) AS "StartsAt", least(ends_at,@ends) AS "EndsAt"
                FROM public.vacations WHERE subject_type='staff' AND staff_id=@staff AND NOT is_deleted
                    AND starts_at < @ends AND ends_at > @starts ORDER BY starts_at,id
                """).WithParameter("staff", selectedStaff).WithParameter("starts", filter.StartsAt)
                .WithParameter("ends", filter.EndsAt).GetAllAsync<VacationRow>(cancellationToken);
            var (hours, breaks) = CalendarAvailabilityRules.ScheduleIntervals(schedule,
                TimeInterval.Create(filter.StartsAt, filter.EndsAt).Value,
                vacations.Select(item => TimeInterval.Create(item.StartsAt, item.EndsAt).Value).ToArray());
            availability = new CalendarStaffAvailabilityEntry(selectedStaff,
                WorkingScheduleRules.ValidateDefinition(schedule).IsSuccess,
                hours.Select(item => new CalendarWorkingIntervalEntry(item.StartsAt, item.EndsAt)).ToArray(),
                breaks.Select(item => new CalendarWorkingIntervalEntry(item.StartsAt, item.EndsAt)).ToArray(),
                vacations.Select(item => new CalendarVacationEntry(item.Id, item.StartsAt, item.EndsAt)).ToArray());
        }
        var (firstHour, lastHour) = await ReadHourRangeAsync(filter, actorId, allStaff, cancellationToken);
        return new CalendarReadEntry(appointments, clientVacations
            .Select(item => new CalendarVacationEntry(item.Id, item.StartsAt, item.EndsAt)).ToArray(), availability)
        {
            FirstHour = firstHour,
            LastHour = lastHour
        };
    }

    private async Task<(int FirstHour, int LastHour)> ReadHourRangeAsync(CalendarFilter filter,
        StaffId actorId, bool allStaff, CancellationToken cancellationToken)
    {
        // UI filters select cards, but must not alter the week's time scale.
        var meetings = await database.Query("""
            SELECT greatest(starts_at,@starts) AS "StartsAt",
                least(starts_at + duration_minutes * interval '1 minute',@ends) AS "EndsAt"
            FROM public.calendar_visible_meetings
            WHERE starts_at < @ends AND starts_at + duration_minutes * interval '1 minute' > @starts
                AND (@all_staff OR staff_id=@actor)
            """).WithParameter("starts", filter.StartsAt).WithParameter("ends", filter.EndsAt)
            .WithParameter("all_staff", allStaff).WithParameter("actor", actorId.Value)
            .GetAllAsync<RangeIntervalRow>(cancellationToken);
        var schedules = await database.Query("""
            SELECT w.staff_id AS "StaffId", w.schedule::text AS "Schedule"
            FROM public.working_schedules w
            JOIN public.staff_access_state s ON s.staff_id=w.staff_id
            WHERE s.participates_in_scheduling AND NOT s.is_blocked AND NOT s.is_archived
                AND (@all_staff OR s.staff_id=@actor)
            """).WithParameter("all_staff", allStaff).WithParameter("actor", actorId.Value)
            .GetAllAsync<RangeScheduleRow>(cancellationToken);
        var vacations = await database.Query("""
            SELECT v.staff_id AS "StaffId", greatest(v.starts_at,@starts) AS "StartsAt",
                least(v.ends_at,@ends) AS "EndsAt"
            FROM public.vacations v
            JOIN public.working_schedules w ON w.staff_id=v.staff_id
            JOIN public.staff_access_state s ON s.staff_id=v.staff_id
            WHERE v.subject_type='staff' AND NOT v.is_deleted
                AND v.starts_at < @ends AND v.ends_at > @starts
                AND s.participates_in_scheduling AND NOT s.is_blocked AND NOT s.is_archived
                AND (@all_staff OR s.staff_id=@actor)
            """).WithParameter("starts", filter.StartsAt).WithParameter("ends", filter.EndsAt)
            .WithParameter("all_staff", allStaff).WithParameter("actor", actorId.Value)
            .GetAllAsync<RangeIntervalRow>(cancellationToken);
        var vacationsByStaff = vacations.ToLookup(item => item.StaffId);
        var range = TimeInterval.Create(filter.StartsAt, filter.EndsAt).Value;
        var firstHour = 10;
        var lastHour = 21;
        foreach (var meeting in meetings) Include(meeting.StartsAt, meeting.EndsAt);
        foreach (var item in schedules)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var schedule = JsonSerializer.Deserialize<WorkingScheduleDefinition>(item.Schedule, Json);
            var staffVacations = vacationsByStaff[item.StaffId]
                .Select(vacation => TimeInterval.Create(vacation.StartsAt, vacation.EndsAt).Value).ToArray();
            var (hours, breaks) = CalendarAvailabilityRules.ScheduleIntervals(schedule, range, staffVacations);
            foreach (var interval in hours.Concat(breaks))
                Include(interval.StartsAt, interval.EndsAt);
        }
        return (firstHour, lastHour);

        void Include(DateTimeOffset startsAt, DateTimeOffset endsAt)
        {
            var lastDate = SchoolTime.Date(endsAt.AddTicks(-1));
            for (var date = SchoolTime.Date(startsAt); date <= lastDate; date = date.AddDays(1))
            {
                cancellationToken.ThrowIfCancellationRequested();
                var dayStart = SchoolTime.At(date, TimeOnly.MinValue).Value;
                var dayEnd = SchoolTime.At(date.AddDays(1), TimeOnly.MinValue).Value;
                var start = startsAt > dayStart ? startsAt : dayStart;
                var end = endsAt < dayEnd ? endsAt : dayEnd;
                firstHour = Math.Min(firstHour, (int)Math.Floor((start - dayStart).TotalHours));
                lastHour = Math.Max(lastHour, (int)Math.Ceiling((end - dayStart).TotalHours));
            }
        }
    }

    /// <summary>Reads a meeting within the actor's authorized data scope.</summary>
    public async Task<CalendarAppointmentEntry?> ReadOneAsync(Guid id, StaffId actorId, bool allStaff,
        CancellationToken cancellationToken)
    {
        var rows = await database.Query("""
            SELECT m.id AS "Id", m.starts_at AS "StartsAt", m.duration_minutes AS "DurationMinutes",
                m.staff_id AS "StaffId", coalesce(nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), credential.login, 'Преподаватель') AS "StaffName",
                m.service_id AS "ServiceId", service.name AS "ServiceName", service.is_consultation AS "IsConsultation", m.room_id AS "RoomId", room.name AS "RoomName",
                p.client_id AS "ClientId", btrim(concat_ws(' ', c.first_name, c.last_name)) AS "ClientName",
                p.status AS "Status", series.weekly_hours::integer[] AS "SeriesWeeklyHours",
                series.terminated_from IS NOT NULL AS "SeriesEnded", series.ends_on::timestamp AS "SeriesEndsOn"
            FROM public.calendar_meetings m
            LEFT JOIN public.calendar_series series ON series.id=m.series_id
            JOIN public.calendar_meeting_participants p ON p.meeting_id=m.id
            JOIN public.clients c ON c.id=p.client_id
            JOIN public.staff_access_state s ON s.staff_id=m.staff_id
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            JOIN public.services service ON service.id=m.service_id
            LEFT JOIN public.rooms room ON room.id=m.room_id
            WHERE m.id=@id AND m.deleted_at IS NULL AND (@all_staff OR m.staff_id=@actor)
            ORDER BY p.client_id
            """).WithParameter("id", id).WithParameter("all_staff", allStaff).WithParameter("actor", actorId.Value)
            .GetAllAsync<MeetingRow>(cancellationToken);
        if (rows.Count == 0) return null;
        var first = rows[0];
        return new CalendarAppointmentEntry(first.Id, first.StartsAt,
            first.StartsAt.AddMinutes(first.DurationMinutes), first.StaffId, first.StaffName,
            first.ServiceId, first.ServiceName, first.RoomId, first.RoomName,
            rows.Select(row => new CalendarParticipantEntry(row.ClientId, row.ClientName, ParseStatus(row.Status))).ToArray())
        {
            IsConsultation = first.IsConsultation,
            SeriesWeeklyHours = WholeHourPlan(first.SeriesWeeklyHours),
            SeriesWeeklyStartMinutes = first.SeriesWeeklyHours,
            SeriesEnded = first.SeriesEnded,
            SeriesEndsOn = first.SeriesEndsOn is { } endsOn ? DateOnly.FromDateTime(endsOn) : null
        };
    }

    /// <summary>Reads planning choices and calendar filter suggestions within their respective scopes.</summary>
    public async Task<CalendarOptionsEntry> ReadOptionsAsync(StaffId actorId, bool canPlan, bool allStaffPlan,
        bool allStaffRead, bool allowFilters, Guid? clientId, DateTimeOffset? historyStartsAt,
        DateTimeOffset? historyEndsAt, CancellationToken cancellationToken)
    {
        IReadOnlyList<CalendarOptionRow> clients = [];
        IReadOnlyList<CalendarOptionRow> services = [];
        IReadOnlyList<CalendarOptionRow> staff = [];
        IReadOnlyList<CalendarOptionRow> rooms = [];
        if (canPlan)
        {
            clients = await database.Query("SELECT id AS \"Id\", btrim(concat_ws(' ', first_name,last_name)) AS \"Name\" FROM public.clients WHERE NOT is_archived ORDER BY last_name,first_name,id")
                .GetAllAsync<CalendarOptionRow>(cancellationToken);
            services = await database.Query("SELECT id AS \"Id\", name AS \"Name\", duration_minutes AS \"DurationMinutes\" FROM public.services WHERE NOT is_archived ORDER BY name,id")
                .GetAllAsync<CalendarOptionRow>(cancellationToken);
            rooms = await database.Query("SELECT id AS \"Id\", name AS \"Name\" FROM public.rooms WHERE NOT is_archived ORDER BY name,id")
                .GetAllAsync<CalendarOptionRow>(cancellationToken);
            staff = allStaffPlan
                ? await database.Query("SELECT s.staff_id AS \"Id\", coalesce(nullif(btrim(concat_ws(' ', s.first_name,s.last_name)), ''), credential.login, 'Преподаватель') AS \"Name\" FROM public.staff_access_state s LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id WHERE participates_in_scheduling AND NOT is_blocked AND NOT is_archived ORDER BY last_name,first_name,s.staff_id")
                    .GetAllAsync<CalendarOptionRow>(cancellationToken)
                : await database.Query("SELECT s.staff_id AS \"Id\", coalesce(nullif(btrim(concat_ws(' ', s.first_name,s.last_name)), ''), credential.login, 'Преподаватель') AS \"Name\" FROM public.staff_access_state s LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id WHERE s.staff_id=@staff AND participates_in_scheduling AND NOT is_blocked AND NOT is_archived")
                    .WithParameter("staff", actorId.Value).GetAllAsync<CalendarOptionRow>(cancellationToken);
        }

        IReadOnlyList<CalendarOptionRow> filterClients = [];
        IReadOnlyList<CalendarOptionRow> filterServices = [];
        IReadOnlyList<CalendarOptionRow> filterStaff = [];
        IReadOnlyList<CalendarOptionRow> filterRooms = [];
        if (allowFilters)
        {
            filterClients = allStaffRead
                ? await database.Query("SELECT id AS \"Id\", btrim(concat_ws(' ', first_name,last_name)) AS \"Name\" FROM public.clients WHERE NOT is_archived ORDER BY last_name,first_name,id")
                    .GetAllAsync<CalendarOptionRow>(cancellationToken)
                : await database.Query("""
                    SELECT DISTINCT c.id AS "Id", btrim(concat_ws(' ', c.first_name,c.last_name)) AS "Name"
                    FROM public.calendar_visible_meetings m JOIN public.calendar_meeting_participants p ON p.meeting_id=m.id
                    JOIN public.clients c ON c.id=p.client_id WHERE m.staff_id=@staff AND NOT c.is_archived
                      AND (@from IS NULL OR m.starts_at >= @from) AND (@to IS NULL OR m.starts_at < @to)
                    ORDER BY "Name", "Id"
                    """).WithParameter("staff", actorId.Value).WithParameter("from", historyStartsAt, DbType.DateTimeOffset)
                    .WithParameter("to", historyEndsAt, DbType.DateTimeOffset).GetAllAsync<CalendarOptionRow>(cancellationToken);
            filterServices = allStaffRead
                ? await database.Query("SELECT id AS \"Id\", name AS \"Name\", duration_minutes AS \"DurationMinutes\" FROM public.services WHERE NOT is_archived ORDER BY name,id")
                    .GetAllAsync<CalendarOptionRow>(cancellationToken)
                : await database.Query("""
                    SELECT DISTINCT s.id AS "Id", s.name AS "Name", s.duration_minutes AS "DurationMinutes"
                    FROM public.calendar_visible_meetings m JOIN public.services s ON s.id=m.service_id
                    WHERE m.staff_id=@staff AND NOT s.is_archived
                      AND (@from IS NULL OR m.starts_at >= @from) AND (@to IS NULL OR m.starts_at < @to)
                    ORDER BY s.name,s.id
                    """).WithParameter("staff", actorId.Value).WithParameter("from", historyStartsAt, DbType.DateTimeOffset)
                    .WithParameter("to", historyEndsAt, DbType.DateTimeOffset).GetAllAsync<CalendarOptionRow>(cancellationToken);
            filterStaff = allStaffRead
                ? await database.Query("SELECT s.staff_id AS \"Id\", coalesce(nullif(btrim(concat_ws(' ', s.first_name,s.last_name)), ''), credential.login, 'Преподаватель') AS \"Name\" FROM public.staff_access_state s LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id WHERE participates_in_scheduling AND NOT is_blocked AND NOT is_archived ORDER BY last_name,first_name,s.staff_id")
                    .GetAllAsync<CalendarOptionRow>(cancellationToken)
                : await database.Query("SELECT s.staff_id AS \"Id\", coalesce(nullif(btrim(concat_ws(' ', s.first_name,s.last_name)), ''), credential.login, 'Преподаватель') AS \"Name\" FROM public.staff_access_state s LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id WHERE s.staff_id=@staff AND NOT is_blocked AND NOT is_archived")
                    .WithParameter("staff", actorId.Value).GetAllAsync<CalendarOptionRow>(cancellationToken);
            filterRooms = allStaffRead
                ? await database.Query("SELECT id AS \"Id\", name AS \"Name\" FROM public.rooms WHERE NOT is_archived ORDER BY name,id")
                    .GetAllAsync<CalendarOptionRow>(cancellationToken)
                : await database.Query("""
                    SELECT DISTINCT r.id AS "Id", r.name AS "Name"
                    FROM public.calendar_visible_meetings m JOIN public.rooms r ON r.id=m.room_id
                    WHERE m.staff_id=@staff AND NOT r.is_archived
                      AND (@from IS NULL OR m.starts_at >= @from) AND (@to IS NULL OR m.starts_at < @to)
                    ORDER BY r.name,r.id
                    """).WithParameter("staff", actorId.Value).WithParameter("from", historyStartsAt, DbType.DateTimeOffset)
                    .WithParameter("to", historyEndsAt, DbType.DateTimeOffset).GetAllAsync<CalendarOptionRow>(cancellationToken);
        }

        IReadOnlyList<CalendarOptionRow> recent = [];
        if (clientId is { } selectedClient)
            recent = await database.Query("""
                SELECT m.staff_id AS "Id", coalesce(nullif(btrim(concat_ws(' ', s.first_name,s.last_name)), ''), credential.login, 'Преподаватель') AS "Name"
                FROM public.calendar_visible_meetings m JOIN public.calendar_meeting_participants p ON p.meeting_id=m.id
                JOIN public.staff_access_state s ON s.staff_id=m.staff_id
                LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
                WHERE p.client_id=@client AND p.status IN ('completed','scheduled')
                  AND (p.status='completed' OR m.starts_at >= clock_timestamp())
                  AND (@from IS NULL OR m.starts_at >= @from) AND (@to IS NULL OR m.starts_at < @to)
                  AND (@all_read OR EXISTS (SELECT 1 FROM public.calendar_visible_meetings allowed_m
                    JOIN public.calendar_meeting_participants allowed_p ON allowed_p.meeting_id=allowed_m.id
                    WHERE allowed_m.staff_id=@staff AND allowed_p.client_id=@client
                      AND (@from IS NULL OR allowed_m.starts_at >= @from)
                      AND (@to IS NULL OR allowed_m.starts_at < @to)))
                  AND (@all_read OR m.staff_id=@staff)
                  AND NOT s.is_blocked AND NOT s.is_archived
                GROUP BY m.staff_id, s.first_name, s.last_name, credential.login
                ORDER BY max(m.starts_at) DESC, m.staff_id LIMIT 5
                """).WithParameter("client", selectedClient).WithParameter("all_read", allStaffRead)
                .WithParameter("staff", actorId.Value).WithParameter("from", historyStartsAt, DbType.DateTimeOffset)
                .WithParameter("to", historyEndsAt, DbType.DateTimeOffset).GetAllAsync<CalendarOptionRow>(cancellationToken);
        return new(clients.Select(Map).ToArray(), services.Select(Map).ToArray(), staff.Select(Map).ToArray(),
            rooms.Select(Map).ToArray(), recent.Select(Map).ToArray(), filterClients.Select(Map).ToArray(),
            filterServices.Select(Map).ToArray(), filterStaff.Select(Map).ToArray(), filterRooms.Select(Map).ToArray());
    }

    /// <summary>Authorizes, validates, and atomically creates or replays a meeting command.</summary>
    public async Task<Result<CreatedCalendarAppointment, ErrorList>> CreateAsync(CreateCalendarAppointment command,
        StaffId authorId, CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var resources = command.ClientIds.Select(id => ("client", id))
            .Append(("staff", command.StaffId)).Append(("service", command.ServiceId))
            .Append(("command", command.CommandId))
            .Concat(command.RoomId.HasValue ? [("room", command.RoomId.Value)] : []);
        await SchedulingLocks.AcquireAsync(tx, resources, cancellationToken);
        var authorization = await StaffPolicyStore.AuthorizeWriteAsync(tx, authorId, StaffPermission.SchedulePlan,
            [command.StartsAt], cancellationToken, requireCorrectionComment: false,
            subjectOwner: new StaffId(command.StaffId));
        if (authorization.IsFailure) return authorization.Error;
        var authorRole = await tx.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", authorId.Value).GetSingleOrDefaultAsync<string>(cancellationToken);
        var currentAt = await tx.Query("SELECT clock_timestamp() AT TIME ZONE 'UTC'")
            .GetSingleAsync<DateTime>(cancellationToken);
        var now = new DateTimeOffset(DateTime.SpecifyKind(currentAt, DateTimeKind.Utc));
        if (!IsCreationDateAllowed(authorRole, command.StartsAt, now))
            return Error(new AppointmentError.OutsideEditableMonth());
        var canonical = command with { ClientIds = command.ClientIds.Order().ToArray() };
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(canonical, Json));
        var receipt = await tx.Query("""
            SELECT author_staff_id AS "AuthorId", meeting_id AS "MeetingId", request_fingerprint AS "Fingerprint"
            FROM public.calendar_commands WHERE operation='appointment.create' AND command_id=@id
            """)
            .WithParameter("id", command.CommandId).GetSingleOrDefaultAsync<ReceiptRow>(cancellationToken);
        if (receipt is not null)
        {
            if (receipt.AuthorId != authorId.Value || !CryptographicOperations.FixedTimeEquals(receipt.Fingerprint, fingerprint))
                return Error(new CalendarError.IdempotencyConflict());
            var replay = await ReadCreatedAsync(tx, receipt.MeetingId, cancellationToken);
            return replay is null ? Error(new ModelError.InvalidState()) : replay;
        }

        var durationResult = await ReadBookingDurationAsync(tx, command, cancellationToken);
        if (durationResult.IsFailure) return durationResult.Error;
        var duration = durationResult.Value;
        var endsAt = command.StartsAt.AddMinutes(duration);
        var conflict = await CheckAvailabilityAsync(tx, command.ClientIds, command.StaffId, command.RoomId,
            command.StartsAt, endsAt, Guid.Empty, cancellationToken);
        if (conflict is not null) return conflict;

        var created = await InsertMeetingAsync(tx, canonical, authorId, duration, fingerprint, cancellationToken);
        if (created.IsFailure) return created.Error;
        await tx.CommitAsync(cancellationToken);
        return created;
    }

    internal static bool IsCreationDateAllowed(string? authorRole, DateTimeOffset startsAt, DateTimeOffset now) =>
        authorRole != "administrator" || SchoolTime.Date(startsAt) >= SchoolTime.Date(now);

    internal static async Task<Result<int, ErrorList>> ReadBookingDurationAsync(DatabaseTransaction tx,
        CreateCalendarAppointment command, CancellationToken cancellationToken)
    {
        var staff = await tx.Query("SELECT role::text AS \"Role\", participates_in_scheduling AS \"Participates\", is_blocked AS \"Blocked\", is_archived AS \"Archived\" FROM public.staff_access_state WHERE staff_id=@id FOR SHARE")
            .WithParameter("id", command.StaffId).GetSingleOrDefaultAsync<ActiveRow>(cancellationToken);
        if (staff is null || !staff.Participates || staff.Blocked || staff.Archived) return ErrorList.Single(new BookingError.StaffUnavailable(), "staffId");
        var service = await tx.Query("SELECT duration_minutes AS \"DurationMinutes\", is_archived AS \"Archived\" FROM public.services WHERE id=@id FOR SHARE")
            .WithParameter("id", command.ServiceId).GetSingleOrDefaultAsync<ServiceRow>(cancellationToken);
        if (service is null) return ErrorList.Single(new ModelError.NotFound(), "serviceId");
        if (service.Archived) return ErrorList.Single(new BookingError.ServiceArchived(), "serviceId");
        if (command.RoomId is { } roomId)
        {
            var room = await tx.Query("SELECT is_archived AS \"Archived\" FROM public.rooms WHERE id=@id FOR SHARE")
                .WithParameter("id", roomId).GetSingleOrDefaultAsync<ActiveRow>(cancellationToken);
            if (room is null) return ErrorList.Single(new ModelError.NotFound(), "roomId");
            if (room.Archived) return ErrorList.Single(new BookingError.RoomArchived(), "roomId");
        }

        var clients = await tx.Query("SELECT id AS \"Id\", is_archived AS \"Archived\" FROM public.clients WHERE id=ANY(@ids) FOR SHARE")
            .WithParameter("ids", command.ClientIds.ToArray()).GetAllAsync<ClientRow>(cancellationToken);
        if (clients.Count != command.ClientIds.Count) return ErrorList.Single(new ModelError.NotFound(), "clientIds");
        if (clients.Any(client => client.Archived)) return ErrorList.Single(new BookingError.ClientArchived(), "clientIds");

        return service.DurationMinutes;
    }

    internal static async Task<Result<CreatedCalendarAppointment, ErrorList>> InsertMeetingAsync(DatabaseTransaction tx,
        CreateCalendarAppointment command, StaffId? authorId, int duration, byte[] fingerprint,
        CancellationToken cancellationToken, Guid? seriesId = null, long? sequenceNumber = null,
        string[]? seriesOverrides = null)
    {
        var validatedDuration = LessonDuration.Create(duration);
        if (validatedDuration.IsFailure) return Error(new ModelError.InvalidState(), "serviceId");
        var meetingId = Guid.NewGuid();
        var meetingResult = CalendarMeetingRules.Create(meetingId, command.StartsAt, validatedDuration.Value,
            new StaffId(command.StaffId), new ServiceId(command.ServiceId), command.RoomId.HasValue
                ? new RoomId(command.RoomId.Value) : null,
            command.ClientIds.Select(id => new CalendarParticipant(new ClientId(id), AppointmentStatus.Scheduled)).ToArray());
        if (meetingResult.IsFailure) return meetingResult.Error;
        var meeting = meetingResult.Value;
        var insert = tx.Query(seriesId is null
                ? "INSERT INTO public.calendar_meetings(id,starts_at,duration_minutes,staff_id,service_id,room_id,created_by_staff_id) VALUES (@id,@starts,@duration,@staff,@service,@room,@author)"
                : "INSERT INTO public.calendar_meetings(id,starts_at,duration_minutes,staff_id,service_id,room_id,created_by_staff_id,series_id,series_sequence_number,series_overrides) VALUES (@id,@starts,@duration,@staff,@service,@room,@author,@series,@sequence,@overrides)")
            .WithParameter("id", meeting.Id).WithParameter("starts", meeting.StartsAt).WithParameter("duration", meeting.Duration.Minutes)
            .WithParameter("staff", command.StaffId).WithParameter("service", command.ServiceId)
            .WithParameter("room", command.RoomId).WithParameter("author", authorId?.Value, DbType.Guid);
        if (seriesId is not null)
            insert = insert.WithParameter("series", seriesId, DbType.Guid)
                .WithParameter("sequence", sequenceNumber, DbType.Int64)
                .WithParameter("overrides", seriesOverrides ?? Array.Empty<string>());
        await insert.ExecuteAsync(cancellationToken);
        foreach (var participant in meeting.Participants)
            await tx.Query("INSERT INTO public.calendar_meeting_participants(meeting_id,client_id) VALUES (@meeting,@client)")
                .WithParameter("meeting", meeting.Id).WithParameter("client", participant.ClientId.Value).ExecuteAsync(cancellationToken);
        var receiptSql = authorId.HasValue
            ? """
              INSERT INTO public.calendar_commands(command_id,author_staff_id,meeting_id,request_fingerprint)
              VALUES (@id,@author,@meeting,@fingerprint)
              """
            : """
              INSERT INTO public.command_receipts(family,operation,command_id,target_id,request_fingerprint,actor_type,system_actor)
              VALUES ('calendar','appointment.create',@id,@meeting,@fingerprint,'system','background')
              """;
        await tx.Query(receiptSql).WithParameter("id", command.CommandId)
            .WithParameter("author", authorId?.Value, DbType.Guid).WithParameter("meeting", meeting.Id)
            .WithParameter("fingerprint", fingerprint).ExecuteAsync(cancellationToken);
        await tx.Query("SELECT set_config('melodytrack.calendar.author_id', @author, true), set_config('melodytrack.calendar.command_id', @command, true)")
            .WithParameter("author", authorId?.Value.ToString("D") ?? "").WithParameter("command", command.CommandId.ToString("D"))
            .ExecuteAsync(cancellationToken);
        if (command.RoomId is { } usedRoom)
            await tx.Query("UPDATE public.rooms SET has_been_used=true WHERE id=@id").WithParameter("id", usedRoom).ExecuteAsync(cancellationToken);
        return new CreatedCalendarAppointment(meeting.Id, meeting.StartsAt, meeting.EndsAt, meeting.Duration.Minutes, command.StaffId,
            command.ServiceId, command.RoomId, command.ClientIds.Select(id => (id, AppointmentStatus.Scheduled)).ToArray());
    }

    /// <summary>Changes one meeting's placement with an immutable command receipt.</summary>
    public async Task<UnitResult<ErrorList>> EditAsync(EditCalendarAppointment command, StaffId authorId,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        await SchedulingLocks.AcquireAsync(tx, [("meeting", command.MeetingId), ("command", command.CommandId)],
            cancellationToken);
        var meeting = await tx.Query("""
            SELECT starts_at AS "StartsAt", staff_id AS "StaffId", room_id AS "RoomId",
                duration_minutes AS "DurationMinutes"
            FROM public.calendar_meetings WHERE id=@id
            """).WithParameter("id", command.MeetingId).GetSingleOrDefaultAsync<CreatedRow>(cancellationToken);
        if (meeting is null) return ErrorList.Single(new ModelError.NotFound());
        var target = command.Placement;
        var participants = await tx.Query("""
            SELECT client_id AS "ClientId", status::text AS "Status"
            FROM public.calendar_meeting_participants WHERE meeting_id=@id
            """).WithParameter("id", command.MeetingId).GetAllAsync<ParticipantRow>(cancellationToken);
        if (participants.Count != 1) return ErrorList.Single(new ModelError.InvalidState(), "appointment");
        var person = participants.Single();
        var resources = new List<(string, Guid)>
        {
            ("client", person.ClientId), ("staff", meeting.StaffId), ("staff", target.StaffId)
        };
        if (meeting.RoomId is { } oldRoom) resources.Add(("room", oldRoom));
        if (target.RoomId is { } newRoom) resources.Add(("room", newRoom));
        await SchedulingLocks.AcquireAsync(tx, resources, cancellationToken);
        var liveRoom = await tx.Query("SELECT room_id FROM public.calendar_meetings WHERE id=@id")
            .WithParameter("id", command.MeetingId).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        var before = new CalendarPlacement(meeting.StartsAt, meeting.StaffId, liveRoom);
        var now = await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken);
        var currentTime = new DateTimeOffset(DateTime.SpecifyKind(now, DateTimeKind.Utc));
        foreach (var placement in new[] { before, target })
        {
            var authorized = await StaffPolicyStore.AuthorizeWriteAsync(tx, authorId,
                StaffPermission.SchedulePlan, [placement.StartsAt < currentTime ? placement.StartsAt : currentTime],
                cancellationToken, requireCorrectionComment: false, subjectOwner: new StaffId(placement.StaffId));
            if (authorized.IsFailure) return authorized.Error;
        }
        var role = await tx.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", authorId.Value).GetSingleAsync<string>(cancellationToken);
        var today = SchoolTime.Date(currentTime);
        if (role == "administrator" && new[] { before.StartsAt, target.StartsAt }.Any(at =>
            at < currentTime && (SchoolTime.Date(at).Year != today.Year || SchoolTime.Date(at).Month != today.Month)))
            return ErrorList.Single(new ModelError.Forbidden());
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(command, Json));
        var receipt = await tx.Query("""
            SELECT author_staff_id AS "AuthorId", meeting_id AS "MeetingId", request_fingerprint AS "Fingerprint"
            FROM public.calendar_commands WHERE operation='appointment.edit' AND command_id=@id
            """).WithParameter("id", command.CommandId).GetSingleOrDefaultAsync<ReceiptRow>(cancellationToken);
        if (receipt is not null)
            return receipt.AuthorId == authorId.Value && receipt.MeetingId == command.MeetingId
                && CryptographicOperations.FixedTimeEquals(receipt.Fingerprint, fingerprint)
                ? UnitResult.Success<ErrorList>()
                : UnitResult.Failure(ErrorList.Single(new CalendarError.IdempotencyConflict()));
        if (await tx.Query("SELECT deleted_at IS NOT NULL FROM public.calendar_meetings WHERE id=@id")
            .WithParameter("id", command.MeetingId).GetSingleAsync<bool>(cancellationToken))
            return ErrorList.Single(new ModelError.NotFound());
        if (before != command.Expected || person.Status == "cancelled")
            return ErrorList.Single(new ModelError.InvalidState(), "appointment");
        if (before.StartsAt != target.StartsAt && person.Status != "scheduled")
            return ErrorList.Single(new ModelError.InvalidState(), "startsAt");
        if (before == target) return UnitResult.Success<ErrorList>();

        var staffAvailable = await tx.Query("""
            SELECT EXISTS(SELECT 1 FROM public.staff_access_state WHERE staff_id=@id
              AND participates_in_scheduling AND NOT is_blocked AND NOT is_archived)
            """).WithParameter("id", target.StaffId).GetSingleAsync<bool>(cancellationToken);
        if (!staffAvailable) return ErrorList.Single(new BookingError.StaffUnavailable(), "staffId");
        if (target.RoomId is { } room)
        {
            var roomAvailable = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.rooms WHERE id=@id AND NOT is_archived)")
                .WithParameter("id", room).GetSingleAsync<bool>(cancellationToken);
            if (!roomAvailable) return ErrorList.Single(new BookingError.RoomArchived(), "roomId");
        }
        var endsAt = target.StartsAt.AddMinutes(meeting.DurationMinutes);
        var conflict = await CheckAvailabilityAsync(tx, [person.ClientId], target.StaffId, target.RoomId,
            target.StartsAt, endsAt, command.MeetingId, cancellationToken);
        if (conflict is not null) return conflict;

        await tx.Query("""
            INSERT INTO public.calendar_commands(operation, command_id, meeting_id, author_staff_id, request_fingerprint)
            VALUES ('appointment.edit', @command, @meeting, @author, @fingerprint)
            """).WithParameter("command", command.CommandId).WithParameter("meeting", command.MeetingId)
            .WithParameter("author", authorId.Value).WithParameter("fingerprint", fingerprint)
            .ExecuteAsync(cancellationToken);
        await tx.Query("""
            SELECT set_config('melodytrack.calendar.edit_command_id', @command, true),
                set_config('melodytrack.calendar.author_id', @author, true)
            """).WithParameter("command", command.CommandId.ToString("D"))
            .WithParameter("author", authorId.Value.ToString("D")).ExecuteAsync(cancellationToken);
        await tx.Query("""
            UPDATE public.calendar_meetings
            SET starts_at=@start, staff_id=@staff, room_id=@room,
                series_overrides=CASE WHEN series_id IS NULL THEN series_overrides ELSE ARRAY(
                    SELECT field FROM unnest(ARRAY['start_time', 'staff', 'room']) AS fields(field)
                    WHERE field=ANY(series_overrides)
                       OR (field='start_time' AND starts_at IS DISTINCT FROM @start)
                       OR (field='staff' AND staff_id IS DISTINCT FROM @staff)
                       OR (field='room' AND room_id IS DISTINCT FROM @room)
                ) END
            WHERE id=@id
            """).WithParameter("id", command.MeetingId).WithParameter("start", target.StartsAt)
            .WithParameter("staff", target.StaffId).WithParameter("room", target.RoomId)
            .ExecuteAsync(cancellationToken);
        if (target.RoomId is { } assignedRoom)
            await tx.Query("UPDATE public.rooms SET has_been_used=true WHERE id=@id")
                .WithParameter("id", assignedRoom).ExecuteAsync(cancellationToken);
        if (before.StartsAt != target.StartsAt || before.StaffId != target.StaffId)
        {
            var appointment = new AppointmentId(command.MeetingId);
            NotificationEvent notification = before.StaffId == target.StaffId
                ? new NotificationEvent.AppointmentMoved(appointment, before.StartsAt, target.StartsAt)
                : new NotificationEvent.AppointmentCreated(appointment);
            var published = await new NotificationPublisher().PublishAsync(tx, new NotificationId(Guid.NewGuid()),
                new Actor.Staff(new StaffId(target.StaffId), StaffRole.Teacher),
                notification, currentTime, cancellationToken);
            if (published.IsFailure) return published.Error;
        }
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Records deletion of an uncharged meeting while retaining its history.</summary>
    public async Task<UnitResult<ErrorList>> DeleteAsync(DeleteCalendarAppointment command, StaffId authorId,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        await SchedulingLocks.AcquireAsync(tx, [("meeting", command.MeetingId), ("command", command.CommandId)],
            cancellationToken);
        var meeting = await tx.Query("""
            SELECT starts_at AS "StartsAt", staff_id AS "StaffId", room_id AS "RoomId"
            FROM public.calendar_meetings WHERE id=@id
            """).WithParameter("id", command.MeetingId).GetSingleOrDefaultAsync<CreatedRow>(cancellationToken);
        if (meeting is null) return ErrorList.Single(new ModelError.NotFound());
        if (meeting.RoomId is { } room)
            await SchedulingLocks.AcquireAsync(tx, [("room", room)], cancellationToken);
        var now = await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken);
        var currentTime = new DateTimeOffset(DateTime.SpecifyKind(now, DateTimeKind.Utc));
        var authorized = await StaffPolicyStore.AuthorizeWriteAsync(tx, authorId,
            StaffPermission.SchedulePlan, [meeting.StartsAt < currentTime ? meeting.StartsAt : currentTime],
            cancellationToken, requireCorrectionComment: false, subjectOwner: new StaffId(meeting.StaffId));
        if (authorized.IsFailure) return authorized.Error;
        var role = await tx.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", authorId.Value).GetSingleAsync<string>(cancellationToken);
        if (role == "administrator" && meeting.StartsAt < currentTime
            && !SchoolTime.SameMonth(meeting.StartsAt, currentTime))
            return ErrorList.Single(new ModelError.Forbidden());

        var roomId = await tx.Query("SELECT room_id FROM public.calendar_meetings WHERE id=@id")
            .WithParameter("id", command.MeetingId).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (command.Expected != new CalendarPlacement(meeting.StartsAt, meeting.StaffId, roomId))
            return ErrorList.Single(new ModelError.InvalidState(), "appointment");
        var receipt = await tx.Query("""
            SELECT meeting_id AS "MeetingId", author_staff_id AS "AuthorId"
            FROM public.calendar_commands WHERE operation='appointment.delete' AND command_id=@command
            """).WithParameter("command", command.CommandId).GetSingleOrDefaultAsync<ReceiptRow>(cancellationToken);
        if (receipt is not null)
            return receipt.MeetingId == command.MeetingId && receipt.AuthorId == authorId.Value
                ? UnitResult.Success<ErrorList>()
                : UnitResult.Failure(ErrorList.Single(new CalendarError.IdempotencyConflict()));
        var deleted = await tx.Query("SELECT deleted_at IS NOT NULL FROM public.calendar_meetings WHERE id=@id")
            .WithParameter("id", command.MeetingId).GetSingleAsync<bool>(cancellationToken);
        if (deleted) return ErrorList.Single(new ModelError.NotFound());

        if (await HasActiveChargeAsync(tx, command.MeetingId, cancellationToken))
            return ErrorList.Single(new AppointmentError.ClearResultFirst());

        await tx.Query("""
            INSERT INTO public.calendar_commands(operation, meeting_id, command_id, author_staff_id)
            VALUES ('appointment.delete', @id, @command, @author)
            """).WithParameter("id", command.MeetingId).WithParameter("command", command.CommandId)
            .WithParameter("author", authorId.Value).ExecuteAsync(cancellationToken);
        await tx.Query("""
            SELECT set_config('melodytrack.calendar.delete_command_id', @command, true),
                set_config('melodytrack.calendar.author_id', @author, true)
            """).WithParameter("command", command.CommandId.ToString("D"))
            .WithParameter("author", authorId.Value.ToString("D")).ExecuteAsync(cancellationToken);
        await tx.Query("UPDATE public.calendar_meetings SET deleted_at=clock_timestamp() WHERE id=@id")
            .WithParameter("id", command.MeetingId).ExecuteAsync(cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    internal static Task<bool> HasActiveChargeAsync(DatabaseTransaction tx, Guid meetingId,
        CancellationToken cancellationToken) => tx.Query("""
        SELECT EXISTS(SELECT 1 FROM public.calendar_active_results WHERE meeting_id=@id AND amount>0)
        """).WithParameter("id", meetingId).GetSingleAsync<bool>(cancellationToken);

    internal static async Task<ErrorList?> CheckAvailabilityAsync(DatabaseTransaction tx,
        IReadOnlyList<Guid> clientIds, Guid staffId, Guid? roomId, DateTimeOffset startsAt,
        DateTimeOffset endsAt, Guid excludedMeetingId, CancellationToken cancellationToken,
        Guid[]? movingMeetings = null)
    {
        var excluded = movingMeetings ?? [excludedMeetingId];
        var scheduleJson = await tx.Query("SELECT schedule::text FROM public.working_schedules WHERE staff_id=@id")
            .WithParameter("id", staffId).GetSingleOrDefaultAsync<string>(cancellationToken);
        if (scheduleJson is null) return ErrorList.Single(new AvailabilityError.ScheduleUnavailable(), "staffId");
        WorkingScheduleDefinition? schedule;
        try { schedule = JsonSerializer.Deserialize<WorkingScheduleDefinition>(scheduleJson, Json); }
        catch (JsonException) { return ErrorList.Single(new AvailabilityError.ScheduleUnavailable(), "staffId"); }
        var availability = CalendarAvailabilityRules.CheckSchedule(schedule, startsAt, endsAt);
        if (availability is not null)
            return ErrorList.Single(availability, availability is AvailabilityError.Conflict conflict ? conflict.Resource : "staffId");

        var staffVacation = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.vacations WHERE subject_type='staff' AND staff_id=@staff AND NOT is_deleted AND starts_at < @ends AND ends_at > @starts)")
            .WithParameter("staff", staffId).WithParameter("starts", startsAt).WithParameter("ends", endsAt).GetSingleAsync<bool>(cancellationToken);
        if (staffVacation) return ErrorList.Single(new AvailabilityError.Conflict("staffVacation"), "staffVacation");
        var clientConflict = await CheckClientAvailabilityAsync(tx, clientIds, startsAt, endsAt, excluded, cancellationToken);
        if (clientConflict is not null) return clientConflict;
        var staffBusy = await tx.Query("""
            SELECT EXISTS(SELECT 1 FROM public.calendar_visible_meetings m WHERE m.staff_id=@staff
              AND EXISTS(SELECT 1 FROM public.calendar_meeting_participants p WHERE p.meeting_id=m.id AND p.status IN ('scheduled','completed'))
              AND m.id <> ALL(@excluded) AND m.starts_at < @ends AND m.starts_at + m.duration_minutes * interval '1 minute' > @starts)
            """).WithParameter("staff", staffId).WithParameter("excluded", excluded).WithParameter("starts", startsAt).WithParameter("ends", endsAt).GetSingleAsync<bool>(cancellationToken);
        if (staffBusy) return ErrorList.Single(new AvailabilityError.Conflict("staff"), "staff");
        return await CheckRoomAvailabilityAsync(tx, roomId, startsAt, endsAt, excluded, cancellationToken);
    }

    internal static async Task<ErrorList?> CheckClientAvailabilityAsync(DatabaseTransaction tx,
        IReadOnlyList<Guid> clientIds, DateTimeOffset startsAt, DateTimeOffset endsAt, Guid[] excluded,
        CancellationToken cancellationToken)
    {
        foreach (var clientId in clientIds)
        {
            var vacation = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.vacations WHERE subject_type='client' AND client_id=@client AND NOT is_deleted AND starts_at < @ends AND ends_at > @starts)")
                .WithParameter("client", clientId).WithParameter("starts", startsAt).WithParameter("ends", endsAt).GetSingleAsync<bool>(cancellationToken);
            if (vacation) return ErrorList.Single(new AvailabilityError.Conflict("clientVacation"), "clientVacation");
            var busy = await tx.Query("""
                SELECT EXISTS(SELECT 1 FROM public.calendar_meeting_participants p JOIN public.calendar_visible_meetings m ON m.id=p.meeting_id
                  WHERE p.client_id=@client AND p.status IN ('scheduled','completed')
                    AND m.id <> ALL(@excluded) AND m.starts_at < @ends AND m.starts_at + m.duration_minutes * interval '1 minute' > @starts)
                """).WithParameter("client", clientId).WithParameter("excluded", excluded).WithParameter("starts", startsAt).WithParameter("ends", endsAt).GetSingleAsync<bool>(cancellationToken);
            if (busy) return ErrorList.Single(new AvailabilityError.Conflict("client"), "client");
        }
        return null;
    }

    internal static async Task<ErrorList?> CheckRoomAvailabilityAsync(DatabaseTransaction tx,
        Guid? roomId, DateTimeOffset startsAt, DateTimeOffset endsAt, Guid[] excluded,
        CancellationToken cancellationToken)
    {
        if (roomId is { } assignedRoom)
        {
            var roomBusy = await tx.Query("""
                SELECT EXISTS(SELECT 1 FROM public.calendar_visible_meetings m WHERE m.room_id=@room
                  AND EXISTS(SELECT 1 FROM public.calendar_meeting_participants p WHERE p.meeting_id=m.id AND p.status IN ('scheduled','completed'))
                  AND m.id <> ALL(@excluded) AND m.starts_at < @ends AND m.starts_at + m.duration_minutes * interval '1 minute' > @starts)
                """).WithParameter("room", assignedRoom).WithParameter("excluded", excluded).WithParameter("starts", startsAt).WithParameter("ends", endsAt).GetSingleAsync<bool>(cancellationToken);
            if (roomBusy) return ErrorList.Single(new AvailabilityError.Conflict("room"), "room");
        }
        return null;
    }

    private static async Task<CreatedCalendarAppointment?> ReadCreatedAsync(DatabaseTransaction tx, Guid meetingId,
        CancellationToken cancellationToken)
    {
        var meeting = await tx.Query("""
            SELECT (audit.changed_fields #>> '{startsAt,after}')::timestamptz AS "StartsAt",
                m.duration_minutes AS "DurationMinutes",
                (audit.changed_fields #>> '{staffId,after}')::uuid AS "StaffId",
                m.service_id AS "ServiceId", (audit.changed_fields #>> '{roomId,after}')::uuid AS "RoomId"
            FROM public.calendar_meetings m
            JOIN public.calendar_audit_entries audit ON audit.meeting_id=m.id AND audit.operation='appointment.create'
            WHERE m.id=@id
            """)
            .WithParameter("id", meetingId).GetSingleOrDefaultAsync<CreatedRow>(cancellationToken);
        if (meeting is null) return null;
        var participants = await tx.Query("SELECT client_id AS \"ClientId\", status AS \"Status\" FROM public.calendar_meeting_participants WHERE meeting_id=@id ORDER BY client_id")
            .WithParameter("id", meetingId).GetAllAsync<ParticipantRow>(cancellationToken);
        return new CreatedCalendarAppointment(meetingId, meeting.StartsAt,
            meeting.StartsAt.AddMinutes(meeting.DurationMinutes), meeting.DurationMinutes, meeting.StaffId,
            meeting.ServiceId, meeting.RoomId, participants.Select(item => (item.ClientId, AppointmentStatus.Scheduled)).ToArray());
    }

    private static CalendarOption Map(CalendarOptionRow row) => new(row.Id, row.Name, row.DurationMinutes);
    private static AppointmentStatus ParseStatus(string status) => status switch
    {
        "scheduled" => AppointmentStatus.Scheduled, "completed" => AppointmentStatus.Completed,
        "burned" => AppointmentStatus.Burned, "cancelled" => AppointmentStatus.Cancelled,
        _ => throw new InvalidOperationException("Invalid calendar participant status.")
    };
    private static Result<CreatedCalendarAppointment, ErrorList> Error(DomainError error, string? field = null) => ErrorList.Single(error, field);

    private sealed class MeetingRow
    {
        public Guid Id { get; set; }
        public DateTimeOffset StartsAt { get; set; }
        public int DurationMinutes { get; set; }
        public Guid StaffId { get; set; }
        public string StaffName { get; set; } = "";
        public Guid ServiceId { get; set; }
        public string ServiceName { get; set; } = "";
        public bool IsConsultation { get; set; }
        public Guid? RoomId { get; set; }
        public string? RoomName { get; set; }
        public Guid ClientId { get; set; }
        public string ClientName { get; set; } = "";
        public string Status { get; set; } = "";
        public int[]? SeriesWeeklyHours { get; set; }
        public bool SeriesEnded { get; set; }
        public DateTime? SeriesEndsOn { get; set; }
    }
    private sealed class VacationRow { public Guid Id { get; set; } public DateTimeOffset StartsAt { get; set; } public DateTimeOffset EndsAt { get; set; } }
    private sealed class RangeIntervalRow { public Guid StaffId { get; set; } public DateTimeOffset StartsAt { get; set; } public DateTimeOffset EndsAt { get; set; } }
    private sealed class RangeScheduleRow { public Guid StaffId { get; set; } public string Schedule { get; set; } = ""; }
    private sealed class CalendarOptionRow { public Guid Id { get; set; } public string Name { get; set; } = ""; public int? DurationMinutes { get; set; } }
    private sealed class ReceiptRow { public Guid AuthorId { get; set; } public Guid MeetingId { get; set; } public byte[] Fingerprint { get; set; } = []; }
    private sealed class ActiveRow { public string Role { get; set; } = ""; public bool Participates { get; set; } public bool Blocked { get; set; } public bool Archived { get; set; } }
    private sealed class ServiceRow { public int DurationMinutes { get; set; } public bool Archived { get; set; } }
    private sealed class ClientRow { public Guid Id { get; set; } public bool Archived { get; set; } }
    private static int[]? WholeHourPlan(int[]? minutes) =>
        minutes is not null && minutes.All(minute => minute == -1 || minute % 60 == 0)
            ? Array.ConvertAll(minutes, minute => minute == -1 ? -1 : minute / 60)
            : null;

    private sealed class CreatedRow { public DateTimeOffset StartsAt { get; set; } public int DurationMinutes { get; set; } public Guid StaffId { get; set; } public Guid ServiceId { get; set; } public Guid? RoomId { get; set; } }
    private sealed class ParticipantRow { public Guid ClientId { get; set; } public string Status { get; set; } = ""; }
}
