using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Init;
using MelodyTrack.Rewrite.Persistence;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class CalendarSeriesAuditTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    [Fact]
    public async Task SeriesChanges_WithRolledBackAndCommittedTransactions_AuditOnlyCommittedChanges()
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
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at)
            VALUES (@client,'Test','Client',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
            VALUES (@service,'Series lesson',60,false);
            INSERT INTO public.calendar_series
                (id,client_id,service_id,duration_minutes,staff_id,starts_on,weekly_hours)
            VALUES (@series,@client,@service,60,@author,DATE '2031-01-06',ARRAY[18,-1,-1,-1,-1,-1,-1]::smallint[]);
            INSERT INTO public.calendar_series_conflicts (series_id,series_sequence_number,desired_start,desired_staff_id)
            VALUES (@series,1,TIMESTAMPTZ '2031-01-06 15:00:00+00',@author);
            """).WithParameter("author", author.Value).WithParameter("series", series)
            .WithParameter("client", Guid.NewGuid()).WithParameter("service", Guid.NewGuid()).ExecuteAsync(token);

        async Task WriteChangesAsync(DatabaseTransaction transaction, Guid commandId)
        {
            await AuditContext.SetStaffAsync(transaction, author, commandId, "calendar.series.edit", token);
            await transaction.Query("""
                UPDATE public.calendar_series SET weekly_hours=ARRAY[19,-1,-1,-1,-1,-1,-1]::smallint[]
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
                Assert.Equal(18, hours.GetProperty("before")[0].GetInt32());
                Assert.Equal(19, hours.GetProperty("after")[0].GetInt32());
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
                ARRAY[18,18,18,18,18,18,18]::smallint[]);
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
        var occupiedStart = SchoolTime.At(firstDate.AddDays(7), new TimeOnly(18, 0)).Value;
        var occupied = await new CalendarStore(database).CreateAsync(
            new CreateCalendarAppointment(Guid.NewGuid(), [client], service, teacher, null, occupiedStart), superuser, token);
        Assert.True(occupied.IsSuccess);

        var hours = Enumerable.Repeat((short)-1, 7).ToArray();
        hours[((int)firstDate.DayOfWeek + 6) % 7] = 18;
        // The lower bound is a different weekday from the first occurrence.
        var command = new CreateCalendarSeries(Guid.NewGuid(), [client], service, teacher, null,
            firstDate.AddDays(-1), firstDate.AddDays(14), hours, []);
        var seriesService = new CalendarSeriesService(new CalendarSeriesStore(database));
        var administratorActor = new Actor.Staff(administrator, StaffRole.Administrator);
        var administratorPreview = await seriesService.CreateAsync(command, administratorActor, token);
        Assert.Null(administratorPreview.Value.SeriesId);
        Assert.Equal(["pastDate", "pastDate"],
            administratorPreview.Value.Conflicts.Select(conflict => conflict.ReasonCode));

        var author = new Actor.Staff(superuser, StaffRole.Superuser);
        var preview = await seriesService.CreateAsync(command, author, token);
        Assert.Null(preview.Value.SeriesId);
        Assert.Equal(occupiedStart, Assert.Single(preview.Value.Conflicts).Occurrence.StartsAt);
        var saved = await seriesService.CreateAsync(command with { SkipNumbers = [2] }, author, token);
        var seriesId = Assert.IsType<Guid>(saved.Value.SeriesId);
        Assert.Equal(2, saved.Value.CreatedCount);
        var numbers = await database.Query("""
            SELECT series_sequence_number FROM public.calendar_meetings
            WHERE series_id=@series ORDER BY series_sequence_number
            """).WithParameter("series", seriesId).GetAllAsync<long>(token);
        Assert.Equal([1L, 3L], numbers);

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

    private sealed record AuditRow(string Action, Guid Author, Guid Command, string Changes);
}
