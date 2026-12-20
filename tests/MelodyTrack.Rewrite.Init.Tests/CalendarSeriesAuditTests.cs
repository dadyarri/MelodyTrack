using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Init;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.RecurringWork;
using MelodyTrack.Rewrite.Persistence.Security;
using MelodyTrack.Rewrite.Persistence.Vacations;
using MelodyTrack.Rewrite.Persistence.WorkingSchedules;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class CalendarSeriesAuditTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    [Fact]
    public async Task AvailabilityChange_RestoresFutureSkipAfterAllObstaclesAreRemoved()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateMigratedDatabaseAsync(token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        var calendar = new CalendarStore(database);
        var author = new StaffId(Guid.NewGuid());
        var teacher = Guid.NewGuid();
        var client = Guid.NewGuid();
        var service = Guid.NewGuid();
        var first = new DateOnly(2031, 1, 6);
        var today = SchoolTime.At(first, TimeOnly.MinValue).Value;
        var days = Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, false,
            [new WorkingScheduleWindow("00:00", "23:59")])).ToArray();
        var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        var schedule = JsonSerializer.Serialize(new WorkingScheduleDefinition(days, [], []), json);
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,participates_in_scheduling)
            VALUES (@author,'superuser',true),(@teacher,'teacher',true);
            INSERT INTO public.clients(id,first_name,last_name,created_at)
            VALUES (@client,'Test','Client',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
            VALUES (@service,'Series lesson',60,false);
            INSERT INTO public.working_schedules(staff_id,schedule) VALUES (@teacher,@schedule::jsonb);
            """).WithParameter("author", author.Value).WithParameter("teacher", teacher)
            .WithParameter("client", client).WithParameter("service", service)
            .WithParameter("schedule", schedule).ExecuteAsync(token);

        var actor = new Actor.Staff(author, StaffRole.Superuser);
        var create = new CreateCalendarSeries(Guid.NewGuid(), [client], service, teacher, null,
            first, null, [18, -1, -1, -1, -1, -1, -1], []);
        var seriesService = new CalendarSeriesService(new CalendarSeriesStore(database), new RenewalClock(today));
        var created = (await seriesService.CreateAsync(create, actor, token)).Value;
        Assert.Equal(53, created.CreatedCount);
        Assert.NotNull(created.SeriesId);

        var collision = SchoolTime.At(first.AddDays(53 * 7), new TimeOnly(18, 0)).Value;
        var breakDate = first.AddDays(54 * 7);
        var occupied = await calendar.CreateAsync(new CreateCalendarAppointment(Guid.NewGuid(), [client], service,
            teacher, null, collision), author, token);
        Assert.True(occupied.IsSuccess);
        var withBreak = JsonSerializer.Serialize(new WorkingScheduleDefinition(days, [],
            [new WorkingScheduleBreak(null, breakDate, "18:00", "19:00"),
             new WorkingScheduleBreak(null, breakDate.AddDays(7), "18:00", "19:00")]), json);
        await database.Query("UPDATE public.working_schedules SET schedule=@schedule::jsonb WHERE staff_id=@staff")
            .WithParameter("schedule", withBreak).WithParameter("staff", teacher).ExecuteAsync(token);

        var runner = new RecurringWorkRunner(database);
        var renewal = new CalendarSeriesRenewal(new RenewalClock(today.AddMonths(1)));
        await runner.RunAsync("calendar-series-renewal", renewal, 1, 10, token);
        Assert.Equal(54, await database.Query("""
            SELECT series_sequence_number FROM public.calendar_series_conflicts
            WHERE series_id=@series AND resolution='pending'
            """).WithParameter("series", created.SeriesId).GetSingleAsync<long>(token));
        Assert.Equal("break", await database.Query("""
            SELECT reason_code FROM public.calendar_series_availability_skips
            WHERE series_id=@series AND series_sequence_number=55 AND restored_at IS NULL
            """).WithParameter("series", created.SeriesId).GetSingleAsync<string>(token));

        var vacation = Guid.NewGuid();
        var breakStart = SchoolTime.At(breakDate, new TimeOnly(18, 0)).Value;
        await database.Query("""
            INSERT INTO public.vacations(id,subject_type,client_id,starts_at,ends_at)
            VALUES (@id,'client',@client,@start,@end)
            """).WithParameter("id", vacation).WithParameter("client", client)
            .WithParameter("start", breakStart).WithParameter("end", breakStart.AddHours(1)).ExecuteAsync(token);

        using var protector = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        var notifications = new NotificationPublisher();
        var schedules = new WorkingSchedulesStore(database, protector, notifications);
        var vacations = new VacationsStore(database, protector, notifications);
        var apply = new WorkingScheduleCommand(Guid.NewGuid(), author, WorkingScheduleCommandKind.ApplyDirect,
            teacher, 1, new WorkingScheduleDefinition(days, [], []), null, null);
        Assert.True((await schedules.ExecuteAsync(apply, token)).IsSuccess);
        Assert.Equal([56L, 57L], await ReadSystemMeetingNumbersAsync());

        var delete = new VacationCommand(Guid.NewGuid(), author, VacationCommandKinds.DeleteVacation, vacation, 1);
        Assert.True((await vacations.ExecuteAsync(delete, token)).IsSuccess);
        Assert.True((await vacations.ExecuteAsync(delete, token)).IsSuccess);
        Assert.Equal([55L, 56L, 57L], await ReadSystemMeetingNumbersAsync());
        Assert.Equal(created, (await seriesService.CreateAsync(create, actor, token)).Value);

        Task<IReadOnlyList<long>> ReadSystemMeetingNumbersAsync() => database.Query("""
            SELECT m.series_sequence_number FROM public.calendar_meetings m
            JOIN public.change_audit_entries a ON a.entity_id=m.id AND a.operation='appointment.create'
            WHERE m.series_id=@series AND a.actor_type='system' AND a.system_actor='background'
            ORDER BY m.series_sequence_number
            """).WithParameter("series", created.SeriesId).GetAllAsync<long>(token);
    }

    private sealed class RenewalClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    [Fact]
    public async Task SeriesChanges_WithRolledBackAndCommittedTransactions_AuditOnlyCommittedChanges()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        foreach (var step in GeneratedMigrations.All.Where(step => step.Version < 86))
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        var author = new StaffId(Guid.NewGuid());
        var series = Guid.NewGuid();
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at)
            VALUES (@client,'Test','Client',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
            VALUES (@service,'Series lesson',60,false);
            INSERT INTO public.calendar_series
                (id,client_id,service_id,duration_minutes,staff_id,starts_on,weekly_hours,original_weekly_hours)
            VALUES (@series,@client,@service,60,@author,DATE '2031-01-06',
                ARRAY[18,-1,-1,-1,-1,-1,-1]::smallint[], ARRAY[-1,17,-1,-1,-1,-1,-1]::smallint[]);
            INSERT INTO public.calendar_series_conflicts (series_id,series_sequence_number,desired_start,desired_staff_id)
            VALUES (@series,1,TIMESTAMPTZ '2031-01-06 15:00:00+00',@author);
            """).WithParameter("author", author.Value).WithParameter("series", series)
            .WithParameter("client", Guid.NewGuid()).WithParameter("service", Guid.NewGuid()).ExecuteAsync(token);

        await MigrationRunner.ApplyAsync(connection, GeneratedMigrations.All.Single(step => step.Version == 86),
            NullLogger.Instance, token);
        Assert.Equal((short)1020, await database.Query("""
            SELECT original_weekly_hours[2] FROM public.calendar_series WHERE id=@series
            """).WithParameter("series", series).GetSingleAsync<short>(token));

        async Task WriteChangesAsync(DatabaseTransaction transaction, Guid commandId)
        {
            await AuditContext.SetStaffAsync(transaction, author, commandId, "calendar.series.edit", token);
            await transaction.Query("""
                UPDATE public.calendar_series SET weekly_hours=ARRAY[1157,-1,-1,-1,-1,-1,-1]::smallint[]
                WHERE id=@series;
                UPDATE public.calendar_series SET weekly_hours=weekly_hours WHERE id=@series;
                INSERT INTO public.calendar_series_skips
                    (series_id,series_sequence_number,starts_at,author_staff_id,protected_reason)
                VALUES (@series,1,TIMESTAMPTZ '2031-01-06 15:00:00+00',@author,'Protected test reason');
                UPDATE public.calendar_series_conflicts
                SET resolution='skipped',resolved_at=clock_timestamp(),resolved_by_staff_id=@author
                WHERE series_id=@series AND series_sequence_number=1;
                """).WithParameter("author", author.Value).WithParameter("series", series).ExecuteAsync(token);
        }

        await using (var transaction = await database.BeginTransactionAsync(token))
        {
            await WriteChangesAsync(transaction, Guid.NewGuid());
            await transaction.RollbackAsync(token);
        }

        var command = Guid.NewGuid();
        await using (var transaction = await database.BeginTransactionAsync(token))
        {
            await WriteChangesAsync(transaction, command);
            await transaction.CommitAsync(token);
        }

        var rows = await database.Query("""
            SELECT operation AS "Action", author_staff_id AS "Author", command_id AS "Command", changed_fields::text AS "Changes"
            FROM public.change_audit_entries WHERE entity_type='appointment' AND entity_id=@series ORDER BY id
            """).WithParameter("series", series).GetAllAsync<AuditRow>(token);
        Assert.Collection(rows,
            row =>
            {
                Assert.Equal("appointment.series_plan_edited", row.Action);
                using var changes = JsonDocument.Parse(row.Changes);
                var hours = changes.RootElement.GetProperty("weeklyHours");
                Assert.Equal(1080, hours.GetProperty("before").GetProperty("minutes")[0].GetInt32());
                Assert.Equal(1157, hours.GetProperty("after").GetProperty("minutes")[0].GetInt32());
            },
            row =>
            {
                Assert.Equal("appointment.series_skipped", row.Action);
                using var changes = JsonDocument.Parse(row.Changes);
                Assert.Equal(1, changes.RootElement.GetProperty("seriesSequenceNumber").GetProperty("after").GetInt64());
                Assert.True(changes.RootElement.GetProperty("commentChanged").GetBoolean());
                Assert.DoesNotContain("Protected test reason", row.Changes, StringComparison.Ordinal);
            },
            row =>
            {
                Assert.Equal("appointment.series_conflict_resolved", row.Action);
                using var changes = JsonDocument.Parse(row.Changes);
                var resolution = changes.RootElement.GetProperty("conflictResolution");
                Assert.Equal("pending", resolution.GetProperty("before").GetString());
                Assert.Equal("skipped", resolution.GetProperty("after").GetString());
            });
        Assert.All(rows, row =>
        {
            Assert.Equal(author.Value, row.Author);
            Assert.Equal(command, row.Command);
        });
    }

    [Fact]
    public async Task SkipConflict_WithRepeatedCommand_RecordsOneDecisionAndOneSkip()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        foreach (var step in GeneratedMigrations.All)
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        var author = new StaffId(Guid.NewGuid());
        var series = Guid.NewGuid();
        var start = SchoolTime.At(SchoolTime.Date(DateTimeOffset.UtcNow).AddDays(7), new TimeOnly(18, 0)).Value;
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at)
            VALUES (@client,'Test','Client',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
            VALUES (@service,'Series lesson',60,false);
            INSERT INTO public.calendar_series
                (id,client_id,service_id,duration_minutes,staff_id,starts_on,weekly_hours)
            VALUES (@series,@client,@service,60,@author,(@start AT TIME ZONE 'Europe/Moscow')::date,
                ARRAY[1080,1080,1080,1080,1080,1080,1080]::smallint[]);
            INSERT INTO public.calendar_series_conflicts (series_id,series_sequence_number,desired_start,desired_staff_id)
            VALUES (@series,1,@start,@author);
            """).WithParameter("author", author.Value).WithParameter("series", series)
            .WithParameter("client", Guid.NewGuid()).WithParameter("service", Guid.NewGuid())
            .WithParameter("start", start).ExecuteAsync(token);

        var store = new CalendarSeriesStore(database);
        var command = new SkipCalendarSeriesConflict(Guid.NewGuid(), series, 1, new CalendarPlacement(start, author.Value, null));
        var stale = command with { Expected = command.Expected with { StartsAt = start.AddHours(1) } };
        Assert.True((await store.SkipConflictAsync(stale, author, token)).IsFailure);
        Assert.True((await store.SkipConflictAsync(command, author, token)).IsSuccess);
        Assert.True((await store.SkipConflictAsync(command, author, token)).IsSuccess);
        Assert.True((await store.SkipConflictAsync(stale, author, token)).IsFailure);

        var actions = await database.Query("""
            SELECT operation FROM public.change_audit_entries WHERE entity_id=@series AND command_id=@command ORDER BY id
            """).WithParameter("series", series).WithParameter("command", command.CommandId).GetAllAsync<string>(token);
        Assert.Equal(["appointment.series_skipped", "appointment.series_conflict_resolved"], actions);
    }

    [Fact]
    public async Task CreateSeries_StartingInPast_UsesMeetingRightsAndChecksConflicts()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        foreach (var step in GeneratedMigrations.All)
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        var superuser = new StaffId(Guid.NewGuid());
        var administrator = new StaffId(Guid.NewGuid());
        var teacher = Guid.NewGuid();
        var client = Guid.NewGuid();
        var service = Guid.NewGuid();
        var days = Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, false,
            [new WorkingScheduleWindow("00:00", "23:59")])).ToArray();
        var schedule = JsonSerializer.Serialize(new WorkingScheduleDefinition(days, [], []),
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,participates_in_scheduling)
            VALUES (@superuser,'superuser',true),(@administrator,'administrator',true),(@teacher,'teacher',true);
            INSERT INTO public.clients(id,first_name,last_name,created_at)
            VALUES (@client,'Test','Client',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
            VALUES (@service,'Series lesson',60,false);
            INSERT INTO public.working_schedules(staff_id,schedule) VALUES (@teacher,@schedule::jsonb);
            """).WithParameter("superuser", superuser.Value).WithParameter("administrator", administrator.Value)
            .WithParameter("teacher", teacher).WithParameter("client", client).WithParameter("service", service)
            .WithParameter("schedule", schedule).ExecuteAsync(token);

        var firstDate = SchoolTime.Date(DateTimeOffset.UtcNow).AddDays(-10);
        var occupiedStart = SchoolTime.At(firstDate.AddDays(7), new TimeOnly(18, 17)).Value;
        var occupied = await new CalendarStore(database).CreateAsync(
            new CreateCalendarAppointment(Guid.NewGuid(), [client], service, teacher, null, occupiedStart), superuser, token);
        Assert.True(occupied.IsSuccess);

        var minutes = Enumerable.Repeat((short)-1, 7).ToArray();
        minutes[((int)firstDate.DayOfWeek + 6) % 7] = 18 * 60 + 17;
        // The lower bound is a different weekday from the first occurrence.
        var command = new CreateCalendarSeries(Guid.NewGuid(), [client], service, teacher, null,
            firstDate.AddDays(-1), firstDate.AddDays(14), [], [], WeeklyStartMinutes: minutes);
        var seriesService = new CalendarSeriesService(new CalendarSeriesStore(database));
        var administratorActor = new Actor.Staff(administrator, StaffRole.Administrator);
        var administratorPreview = await seriesService.CreateAsync(command, administratorActor, token);
        Assert.Null(administratorPreview.Value.SeriesId);
        Assert.Equal(["pastDate", "pastDate"],
            administratorPreview.Value.Conflicts.Select(conflict => conflict.ReasonCode));
        Assert.All(administratorPreview.Value.Conflicts, conflict =>
        {
            Assert.False(conflict.CanMove);
            Assert.False(conflict.CanReplaceStaff);
        });

        var author = new Actor.Staff(superuser, StaffRole.Superuser);
        var preview = await seriesService.CreateAsync(command, author, token);
        Assert.Null(preview.Value.SeriesId);
        var creationConflict = Assert.Single(preview.Value.Conflicts);
        Assert.Equal(occupiedStart, creationConflict.Occurrence.StartsAt);
        Assert.True(creationConflict.CanMove);
        Assert.False(creationConflict.CanReplaceStaff);
        var saved = await seriesService.CreateAsync(command with { SkipNumbers = [2] }, author, token);
        var seriesId = Assert.IsType<Guid>(saved.Value.SeriesId);
        Assert.Equal(2, saved.Value.CreatedCount);
        var numbers = await database.Query("""
            SELECT series_sequence_number FROM public.calendar_meetings
            WHERE series_id=@series ORDER BY series_sequence_number
            """).WithParameter("series", seriesId).GetAllAsync<long>(token);
        Assert.Equal([1L, 3L], numbers);

        var calendarStore = new CalendarStore(database);
        var range = new CalendarFilter(occupiedStart.AddDays(-14), occupiedStart.AddDays(14));
        var appointments = (await calendarStore.ReadAsync(range, superuser, true, token)).Appointments;
        Assert.Null(Assert.Single(appointments, item => item.Id == occupied.Value.Id).SeriesWeeklyHours);
        var seriesMeetings = appointments.Where(item => item.Id != occupied.Value.Id).ToArray();
        Assert.Equal(2, seriesMeetings.Length);
        var expectedMinutes = Array.ConvertAll(minutes, minute => (int)minute);
        Assert.All(seriesMeetings, item =>
        {
            Assert.Equal(expectedMinutes, item.SeriesWeeklyStartMinutes);
            Assert.Equal(18 * 60 + 17, SchoolTime.MinuteOfDay(item.StartsAt));
        });
        var detail = await calendarStore.ReadOneAsync(seriesMeetings[0].Id, superuser, true, token);
        Assert.Equal(expectedMinutes, detail?.SeriesWeeklyStartMinutes);

        var allSkipped = command with
        {
            CommandId = Guid.NewGuid(), StartsOn = firstDate.AddDays(7), EndsOn = firstDate.AddDays(7), SkipNumbers = [1],
        };
        var emptySeries = await seriesService.CreateAsync(allSkipped, author, token);
        Assert.NotNull(emptySeries.Value.SeriesId);
        Assert.Equal(0, emptySeries.Value.CreatedCount);
        var replay = await seriesService.CreateAsync(allSkipped, author, token);
        Assert.Equal(emptySeries.Value.SeriesId, replay.Value.SeriesId);
        Assert.Equal(0, replay.Value.CreatedCount);

        var audit = await new AuditReadStore(database).ReadAsync(superuser,
            new(null, null, "appointment", "appointment.series_skipped", 1, 10), token);
        Assert.NotNull(audit);
        Assert.Equal(2, audit.Total);
        Assert.All(audit.Entries, entry => Assert.Equal(preview.Value.Conflicts[0].ReasonCode, entry.SeriesSkipReasonCode));

        var administratorCommand = command with { CommandId = Guid.NewGuid(), EndsOn = firstDate.AddDays(21) };
        var partial = await seriesService.CreateAsync(administratorCommand with { SkipNumbers = [1, 2] }, administratorActor, token);
        Assert.Null(partial.Value.SeriesId);
        Assert.Collection(partial.Value.Conflicts,
            conflict => Assert.Equal("pastDate", conflict.ReasonCode),
            conflict => Assert.Equal("pastDate", conflict.ReasonCode),
            conflict => Assert.NotEqual("pastDate", conflict.ReasonCode));
        var administratorSaved = await seriesService.CreateAsync(
            administratorCommand with { SkipNumbers = [1, 2, 3] }, administratorActor, token);
        Assert.NotNull(administratorSaved.Value.SeriesId);
        Assert.Equal(1, administratorSaved.Value.CreatedCount);
        var updatedAudit = await new AuditReadStore(database).ReadAsync(superuser,
            new(null, null, "appointment", "appointment.series_skipped", 1, 10), token);
        Assert.NotNull(updatedAudit);
        Assert.Equal(2, updatedAudit.Entries.Count(entry => entry.SeriesSkipReasonCode == "pastDate"));
    }

    [Fact]
    public async Task ChangeSeries_RequiresConflictResolutionAndPreservesEarlierMeetingBeforeEnding()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        foreach (var step in GeneratedMigrations.All)
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        using var protection = new PersonalDataProtector("test", new Dictionary<string, string>
        {
            ["test"] = Convert.ToBase64String(new byte[32])
        });
        var database = new Database(dataSource);
        var store = new CalendarSeriesStore(database, protection);
        var calendar = new CalendarStore(database);
        var superuser = new StaffId(Guid.NewGuid());
        var teacher = Guid.NewGuid();
        var client = Guid.NewGuid();
        var service = Guid.NewGuid();
        var days = Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, false,
            [new WorkingScheduleWindow("00:00", "23:59")])).ToArray();
        var schedule = JsonSerializer.Serialize(new WorkingScheduleDefinition(days, [], []),
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,participates_in_scheduling)
            VALUES (@author,'superuser',true),(@teacher,'teacher',true);
            INSERT INTO public.clients(id,first_name,last_name,created_at)
            VALUES (@client,'Test','Client',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
            VALUES (@service,'Series lesson',60,false);
            INSERT INTO public.working_schedules(staff_id,schedule) VALUES (@teacher,@schedule::jsonb);
            """).WithParameter("author", superuser.Value).WithParameter("teacher", teacher)
            .WithParameter("client", client).WithParameter("service", service)
            .WithParameter("schedule", schedule).ExecuteAsync(token);

        var first = SchoolTime.Date(DateTimeOffset.UtcNow).AddDays(14);
        var weekday = ((int)first.DayOfWeek + 6) % 7;
        var hours = Enumerable.Repeat((short)-1, 7).ToArray();
        hours[weekday] = 18;
        var actor = new Actor.Staff(superuser, StaffRole.Superuser);
        var seriesService = new CalendarSeriesService(store);
        var created = await seriesService.CreateAsync(new CreateCalendarSeries(Guid.NewGuid(), [client], service,
            teacher, null, first, first.AddDays(14), hours, []), actor, token);
        Assert.Equal(3, created.Value.CreatedCount);
        var appointments = (await calendar.ReadAsync(new CalendarFilter(
            SchoolTime.At(first, TimeOnly.MinValue).Value,
            SchoolTime.At(first.AddDays(15), TimeOnly.MinValue).Value), superuser, true, token)).Appointments;
        var anchor = appointments[1];
        var last = appointments[2];
        var occupied = await calendar.CreateAsync(new CreateCalendarAppointment(Guid.NewGuid(), [client], service,
            teacher, null, last.StartsAt.AddHours(1)), superuser, token);
        Assert.True(occupied.IsSuccess);

        var scheduleWithBreak = JsonSerializer.Serialize(new WorkingScheduleDefinition(days, [],
                [new WorkingScheduleBreak(null, SchoolTime.Date(last.StartsAt), "19:00", "20:00")]),
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        await database.Query("UPDATE public.working_schedules SET schedule=@schedule::jsonb WHERE staff_id=@teacher")
            .WithParameter("teacher", teacher).WithParameter("schedule", scheduleWithBreak).ExecuteAsync(token);

        var edit = new ChangeCalendarSeries(anchor.Id, Guid.NewGuid(), null, 19, null, null, null);
        var blocked = (await seriesService.ChangeAsync(edit, actor, token)).Value;
        var editConflict = Assert.Single(blocked.Meetings, row => row.Conflict is not null);
        Assert.Equal(last.Id, editConflict.MeetingId);
        Assert.Equal("client", editConflict.Conflict);
        Assert.True(editConflict.CanMove);
        Assert.False(editConflict.CanReplaceStaff);
        Assert.False((await seriesService.ChangeAsync(edit with { PreviewToken = blocked.Token }, actor, token)).Value.Applied);
        Assert.Equal(anchor.StartsAt, (await calendar.ReadOneAsync(anchor.Id, superuser, true, token))?.StartsAt);

        edit = edit with { Resolutions = [new CalendarSeriesResolution(last.Id, last.StartsAt.AddHours(2), teacher)] };
        var proposal = (await seriesService.ChangeAsync(edit, actor, token)).Value;
        Assert.All(proposal.Meetings, row => Assert.Null(row.Conflict));
        var inbox = new StaffNotificationsStore(database);
        Assert.DoesNotContain(await inbox.ReadAsync(new StaffId(teacher), token),
            item => item.EventKind == "calendarSeriesChanged");
        edit = edit with { PreviewToken = proposal.Token };
        Assert.True((await seriesService.ChangeAsync(edit, actor, token)).Value.Applied);
        Assert.True((await seriesService.ChangeAsync(edit, actor, token)).Value.Applied);
        var notifications = await inbox.ReadAsync(new StaffId(teacher), token);
        var summary = Assert.Single(notifications, item => item.EventKind == "calendarSeriesChanged");
        Assert.Equal(edit.CommandId, summary.RelatedId);
        Assert.Equal(2, summary.MovedCount);
        Assert.Null(summary.PreviousStart);
        Assert.Null(summary.CurrentStart);
        Assert.DoesNotContain(notifications, item => item.EventKind == "appointmentMoved");
        Assert.Equal(appointments[0].StartsAt, (await calendar.ReadOneAsync(appointments[0].Id, superuser, true, token))?.StartsAt);
        Assert.Equal(19, (await calendar.ReadOneAsync(anchor.Id, superuser, true, token))?.SeriesWeeklyHours?[weekday]);

        var targetDate = SchoolTime.Date(anchor.StartsAt).AddDays(weekday == 6 ? -1 : 1);
        var targetWeekday = ((int)targetDate.DayOfWeek + 6) % 7;
        var moveDay = new ChangeCalendarSeries(anchor.Id, Guid.NewGuid(), null, 19, null, null, null,
            TargetDate: targetDate);
        var dayPreview = (await seriesService.ChangeAsync(moveDay, actor, token)).Value;
        Assert.False(dayPreview.Applied);
        Assert.All(dayPreview.Meetings, row => Assert.Null(row.Conflict));
        var targetStart = SchoolTime.At(targetDate, new TimeOnly(19, 0)).Value;
        Assert.Equal(targetStart, Assert.Single(dayPreview.Meetings, row => row.MeetingId == anchor.Id).NewStartsAt);
        Assert.Equal("keep", Assert.Single(dayPreview.Meetings, row => row.MeetingId == last.Id).Effect);
        Assert.True((await seriesService.ChangeAsync(moveDay with { PreviewToken = dayPreview.Token }, actor, token)).Value.Applied);
        var daySummary = Assert.Single(await inbox.ReadAsync(new StaffId(teacher), token),
            item => item.RelatedId == moveDay.CommandId);
        Assert.Equal(1, daySummary.MovedCount);
        Assert.Equal(anchor.StartsAt.AddHours(1), daySummary.PreviousStart);
        Assert.Equal(targetStart, daySummary.CurrentStart);

        var movedAnchor = await calendar.ReadOneAsync(anchor.Id, superuser, true, token);
        Assert.NotNull(movedAnchor);
        Assert.Equal(targetStart, movedAnchor.StartsAt);
        Assert.Equal(-1, movedAnchor.SeriesWeeklyHours?[weekday]);
        Assert.Equal(19, movedAnchor.SeriesWeeklyHours?[targetWeekday]);
        Assert.Equal(appointments[0].StartsAt, (await calendar.ReadOneAsync(appointments[0].Id, superuser, true, token))?.StartsAt);
        Assert.Equal(last.StartsAt.AddHours(2), (await calendar.ReadOneAsync(last.Id, superuser, true, token))?.StartsAt);

        var extensionDate = targetDate.AddDays(14);
        var extensionStart = SchoolTime.At(extensionDate, new TimeOnly(19, 0)).Value;
        var extend = new ChangeCalendarSeries(anchor.Id, Guid.NewGuid(), null, null, null, null, null,
            ExtendThrough: extensionDate);
        var extension = (await seriesService.ChangeAsync(extend, actor, token)).Value;
        Assert.False(extension.Applied);
        var added = Assert.Single(extension.Meetings);
        Assert.Equal("create", added.Effect);
        Assert.Equal(extensionStart, added.StartsAt);
        Assert.Null(added.Conflict);
        extend = extend with { PreviewToken = extension.Token };
        Assert.True((await seriesService.ChangeAsync(extend, actor, token)).Value.Applied);
        Assert.True((await seriesService.ChangeAsync(extend, actor, token)).Value.Applied);
        var addedMeeting = Assert.Single((await calendar.ReadAsync(new CalendarFilter(
            extensionStart, extensionStart.AddHours(1)), superuser, true, token)).Appointments);
        Assert.Equal(extensionDate, addedMeeting.SeriesEndsOn);
        Assert.Equal(extensionStart, addedMeeting.StartsAt);

        var end = new ChangeCalendarSeries(anchor.Id, Guid.NewGuid(), first.AddDays(14), null, null, null, null);
        var ending = (await seriesService.ChangeAsync(end, actor, token)).Value;
        Assert.Equal(new[] { last.Id, addedMeeting.Id }, ending.Meetings.Select(row => row.MeetingId));
        var cancellation = ending.Meetings[0];
        Assert.Equal("cancel", cancellation.Effect);
        Assert.True(cancellation.IndividualMove);
        end = end with { PreviewToken = ending.Token };
        Assert.True((await seriesService.ChangeAsync(end, actor, token)).Value.Applied);
        Assert.True((await seriesService.ChangeAsync(end, actor, token)).Value.Applied);
        var ended = await calendar.ReadOneAsync(last.Id, superuser, true, token);
        Assert.NotNull(ended);
        Assert.True(ended.SeriesEnded);
        Assert.Equal(AppointmentStatus.Cancelled, Assert.Single(ended.Participants).Status);
        Assert.Equal(0m, await database.Query("SELECT amount FROM public.calendar_active_results WHERE meeting_id=@id")
            .WithParameter("id", last.Id).GetSingleAsync<decimal>(token));

        var delete = new ChangeCalendarSeries(anchor.Id, Guid.NewGuid(), null, null, null, null, null,
            DeleteFollowing: true);
        var deletion = (await seriesService.ChangeAsync(delete, actor, token)).Value;
        Assert.False(deletion.Applied);
        Assert.Equal(new[] { anchor.Id, last.Id, addedMeeting.Id }, deletion.Meetings.Select(row => row.MeetingId));
        Assert.All(deletion.Meetings, row => Assert.Equal("delete", row.Effect));
        Assert.NotNull(await calendar.ReadOneAsync(anchor.Id, superuser, true, token));

        delete = delete with { PreviewToken = deletion.Token };
        Assert.True((await seriesService.ChangeAsync(delete, actor, token)).Value.Applied);
        Assert.True((await seriesService.ChangeAsync(delete, actor, token)).Value.Applied);
        Assert.NotNull(await calendar.ReadOneAsync(appointments[0].Id, superuser, true, token));
        Assert.Null(await calendar.ReadOneAsync(anchor.Id, superuser, true, token));
        Assert.Null(await calendar.ReadOneAsync(last.Id, superuser, true, token));
        var deletionCount = await database.Query("""
            SELECT count(*) FROM public.calendar_meetings WHERE id=ANY(@ids) AND deleted_at IS NOT NULL
            """).WithParameter("ids", new[] { anchor.Id, last.Id, addedMeeting.Id }).GetSingleAsync<long>(token);
        Assert.Equal(3L, deletionCount);
    }

    private sealed record AuditRow(string Action, Guid Author, Guid Command, string Changes);
}
