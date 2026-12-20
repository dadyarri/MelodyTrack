using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Catalogues;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.Security;
using MelodyTrack.Rewrite.Persistence.WorkingSchedules;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class CalendarStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000701"));
    private static readonly Guid Staff = Guid.Parse("019a2c63-8c00-7000-8000-000000000702");
    private static readonly Guid OtherStaff = Guid.Parse("019a2c63-8c00-7000-8000-000000000703");
    private static readonly Guid Service = Guid.Parse("019a2c63-8c00-7000-8000-000000000704");
    private static readonly Guid ClientA = Guid.Parse("019a2c63-8c00-7000-8000-000000000705");
    private static readonly Guid ClientB = Guid.Parse("019a2c63-8c00-7000-8000-000000000706");
    private static readonly Guid ClientC = Guid.Parse("019a2c63-8c00-7000-8000-000000000707");

    [Fact]
    public async Task SeriesOccurrence_PendingConflict_RequiresAtomicResolutionBeforeLinkingMeeting()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var start = FutureStart();
        var meeting = await Store(setup.Database).CreateAsync(Command(Guid.NewGuid(), [ClientA], start), Author, Token);
        Assert.True(meeting.IsSuccess);
        var series = Guid.NewGuid();
        await setup.Database.Query("""
            INSERT INTO public.calendar_series
                (id, client_id, service_id, duration_minutes, staff_id, starts_on, next_date, next_sequence_number, weekly_hours)
            VALUES (@series, @client, @service, 60, @staff, DATE '2031-01-01', DATE '2031-01-08',
                2, ARRAY[1080,-1,-1,-1,-1,-1,-1]::smallint[]);
            INSERT INTO public.calendar_series_conflicts (series_id, series_sequence_number, desired_start, desired_staff_id)
            VALUES (@series, 1, @start, @staff);
            """).WithParameter("series", series).WithParameter("client", ClientA)
            .WithParameter("service", Service).WithParameter("staff", Staff).WithParameter("start", start)
            .ExecuteAsync(Token);

        async Task LinkAsync(DatabaseTransaction transaction) => await transaction.Query("""
            UPDATE public.calendar_meetings SET series_id=@series, series_sequence_number=1,
                series_overrides=ARRAY['start_time'] WHERE id=@meeting
            """).WithParameter("series", series).WithParameter("meeting", meeting.Value.Id).ExecuteAsync(Token);

        await using (var transaction = await setup.Database.BeginTransactionAsync(Token))
        {
            await LinkAsync(transaction);
            var error = await Assert.ThrowsAsync<PostgresException>(() => transaction.CommitAsync(Token));
            Assert.Equal("calendar_series_occurrence_facts", error.ConstraintName);
        }

        await using (var transaction = await setup.Database.BeginTransactionAsync(Token))
        {
            await LinkAsync(transaction);
            await transaction.Query("""
                UPDATE public.calendar_series_conflicts
                SET resolution='created', resolved_at=clock_timestamp(), resolved_by_staff_id=@author
                WHERE series_id=@series AND series_sequence_number=1
                """).WithParameter("series", series).WithParameter("author", Author.Value).ExecuteAsync(Token);
            await transaction.CommitAsync(Token);
        }

        Assert.Equal(meeting.Value.Id, await setup.Database.Query("""
            SELECT id FROM public.calendar_meetings WHERE series_id=@series AND series_sequence_number=1
            """).WithParameter("series", series).GetSingleAsync<Guid>(Token));
        Assert.Equal("created", await setup.Database.Query("""
            SELECT resolution FROM public.calendar_series_conflicts WHERE series_id=@series AND series_sequence_number=1
            """).WithParameter("series", series).GetSingleAsync<string>(Token));
    }

    [Fact]
    public async Task Edit_WithConflictThenNewPlacement_PreservesDurationAndReplaysOnce()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = Store(setup.Database);
        var room = await CreateRoomAsync(setup.Database);
        var start = FutureStart();
        var creation = Command(Guid.NewGuid(), [ClientA], start, room);
        var original = await store.CreateAsync(creation, Author, Token);
        Assert.True(original.IsSuccess);
        var blocker = await store.CreateAsync(Command(Guid.NewGuid(), [ClientB], start, staffId: OtherStaff),
            Author, Token);
        Assert.True(blocker.IsSuccess);
        var before = new CalendarPlacement(start, Staff, room);
        var edit = new EditCalendarAppointment(Guid.NewGuid(), original.Value.Id, before,
            new CalendarPlacement(start, OtherStaff, null));

        var rejected = await store.EditAsync(edit, Author, Token);
        Assert.True(rejected.IsFailure);
        Assert.Contains(rejected.Error.Issues, issue => issue.Error is AvailabilityError.Conflict { Resource: "staff" });
        await setup.Database.Query("UPDATE public.services SET duration_minutes=45 WHERE id=@id")
            .WithParameter("id", Service).ExecuteAsync(Token);

        edit = edit with { Placement = edit.Placement with { StartsAt = start.AddHours(1) } };
        Assert.True((await store.EditAsync(edit, Author, Token)).IsSuccess);
        Assert.True((await store.EditAsync(edit, Author, Token)).IsSuccess);
        var meeting = await store.ReadOneAsync(original.Value.Id, Author, true, Token);
        Assert.NotNull(meeting);
        Assert.Equal(start.AddHours(1), meeting.StartsAt);
        Assert.Equal(start.AddHours(2), meeting.EndsAt);
        Assert.Equal(OtherStaff, meeting.StaffId);
        Assert.Null(meeting.RoomId);
        Assert.Equal(ClientA, Assert.Single(meeting.Participants).ClientId);
        var replay = await store.CreateAsync(creation, Author, Token);
        Assert.True(replay.IsSuccess);
        Assert.Equal(start, replay.Value.StartsAt);
        Assert.Equal(Staff, replay.Value.StaffId);
        Assert.Equal(room, replay.Value.RoomId);
        Assert.Equal(1L, await setup.Database.Query("""
            SELECT count(*) FROM public.change_audit_entries
            WHERE operation='appointment.edit' AND command_id=@command
            """).WithParameter("command", edit.CommandId).GetSingleAsync<long>(Token));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Read_StaffWithoutProfileNameUsesLoginInMeetingsAndOptions(bool allStaff)
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        await setup.Database.Query("""
            UPDATE public.staff_access_state SET first_name=NULL,last_name=NULL WHERE staff_id=@staff;
            INSERT INTO public.staff_credentials(staff_id,login,normalized_login)
            VALUES (@staff,'calendar-teacher','CALENDAR-TEACHER');
            """).WithParameter("staff", Staff).ExecuteAsync(Token);
        var store = Store(setup.Database);
        var start = FutureStart();
        var created = await store.CreateAsync(Command(Guid.NewGuid(), [ClientA], start), Author, Token);
        Assert.True(created.IsSuccess);

        var calendar = await store.ReadAsync(new CalendarFilter(start, start.AddHours(2)), new(Staff), allStaff, Token);
        var appointment = await store.ReadOneAsync(created.Value.Id, new(Staff), allStaff, Token);
        var options = await store.ReadOptionsAsync(new(Staff), true, allStaff, allStaff, true, ClientA,
            null, null, Token);

        Assert.Equal("calendar-teacher", Assert.Single(calendar.Appointments).StaffName);
        Assert.NotNull(appointment);
        Assert.Equal("calendar-teacher", appointment.StaffName);
        Assert.Equal("calendar-teacher", Assert.Single(options.Staff, item => item.Id == Staff).Name);
        Assert.Equal("calendar-teacher", Assert.Single(options.FilterStaff, item => item.Id == Staff).Name);
        Assert.Equal("calendar-teacher", Assert.Single(options.RecentStaff).Name);
    }

    [Fact]
    public async Task Read_SelectedStaffReturnsWorkingHoursMinusActiveVacationWithinAuthorizedRange()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var start = FutureStart();
        await setup.Database.Query("""
            INSERT INTO public.vacations(id,subject_type,staff_id,starts_at,ends_at)
            VALUES (@id,'staff',@staff,@starts,@ends)
            """).WithParameter("id", Guid.NewGuid()).WithParameter("staff", Staff)
            .WithParameter("starts", start).WithParameter("ends", start.AddHours(1)).ExecuteAsync(Token);
        var range = new CalendarFilter(start.AddHours(-2), start.AddHours(3));
        var store = Store(setup.Database);

        var selected = await store.ReadAsync(range with { StaffId = Staff, ClientId = ClientA }, new(Staff), false, Token);
        var availability = Assert.IsType<CalendarStaffAvailabilityEntry>(selected.StaffAvailability);

        Assert.Equal(Staff, availability.StaffId);
        Assert.True(availability.HasSchedule);
        Assert.Equal(start, Assert.Single(availability.Vacations).StartsAt);
        Assert.Equal(new[] { new CalendarWorkingIntervalEntry(range.StartsAt, start),
            new CalendarWorkingIntervalEntry(start.AddHours(1), range.EndsAt) }, availability.WorkingHours);
        Assert.Null((await store.ReadAsync(range, new(Staff), false, Token)).StaffAvailability);
        Assert.Null((await store.ReadAsync(range with { StaffId = Staff }, new(OtherStaff), false, Token)).StaffAvailability);
        Assert.NotNull((await store.ReadAsync(range with { StaffId = Staff }, Author, true, Token)).StaffAvailability);
    }

    [Fact]
    public async Task Read_UsesSharedWeeklyRangeAcrossAvailableStaffSchedulesAndMeetingsRegardlessOfFilters()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = Store(setup.Database);
        var monday = MondayOf(SchoolTime.Date(FutureStart()));
        var weekStartsAt = SchoolTime.At(monday, TimeOnly.MinValue).Value;
        var weekEndsAt = SchoolTime.At(monday.AddDays(7), TimeOnly.MinValue).Value;

        // The meeting remains readable after its teacher's schedule is narrowed.
        var lateMeeting = SchoolTime.At(monday.AddDays(1), new TimeOnly(22, 0)).Value;
        Assert.True((await store.CreateAsync(Command(Guid.NewGuid(), [ClientA], lateMeeting,
            staffId: OtherStaff), Author, Token)).IsSuccess);
        await SetScheduleAsync(setup.Database, Staff, "07:00", "09:00");
        await SetScheduleAsync(setup.Database, OtherStaff, "20:00", "22:00");
        var range = new CalendarFilter(weekStartsAt, weekEndsAt);
        var beforeVacation = await store.ReadAsync(range, Author, true, Token);
        Assert.Equal((7, 23), (beforeVacation.FirstHour, beforeVacation.LastHour));
        await setup.Database.Query("""
            INSERT INTO public.vacations(id,subject_type,staff_id,starts_at,ends_at)
            VALUES (@id,'staff',@staff,@starts,@ends)
            """).WithParameter("id", Guid.NewGuid()).WithParameter("staff", Staff)
            .WithParameter("starts", weekStartsAt).WithParameter("ends", weekEndsAt).ExecuteAsync(Token);

        var shared = await store.ReadAsync(range, Author, true, Token);
        var filtered = await store.ReadAsync(range with
        {
            StaffId = Staff,
            ClientId = ClientB,
            ServiceId = Guid.NewGuid(),
            RoomId = Guid.NewGuid()
        }, Author, true, Token);
        var ownScope = await store.ReadAsync(range, new(Staff), false, Token);

        Assert.Equal((10, 23), (shared.FirstHour, shared.LastHour));
        Assert.Equal((shared.FirstHour, shared.LastHour), (filtered.FirstHour, filtered.LastHour));
        Assert.Empty(filtered.Appointments);
        Assert.Equal((10, 21), (ownScope.FirstHour, ownScope.LastHour));
        Assert.Empty(ownScope.Appointments);
    }

    [Fact]
    public async Task ApplySchedule_WithExistingMeeting_SavesCompatibleHoursAndRejectsConflictingHours()
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateMigratedDatabaseAsync(Token));
        var database = new Database(dataSource);
        await SeedDatabaseAsync(database);
        Assert.True((await Store(database).CreateAsync(
            Command(Guid.NewGuid(), [ClientA], FutureStart()), Author, Token)).IsSuccess);
        using var protector = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        var schedules = new WorkingSchedulesStore(database, protector, new NotificationPublisher());
        var compatible = new WorkingScheduleDefinition(Enumerable.Range(0, 7)
            .Select(day => new WorkingScheduleDay(day, false, [new("14:00", "17:00")])).ToArray(), [], []);
        var conflicting = new WorkingScheduleDefinition(Enumerable.Range(0, 7)
            .Select(day => new WorkingScheduleDay(day, false, [new("09:00", "12:00")])).ToArray(), [], []);
        var revision = await database.Query("SELECT revision FROM public.working_schedules WHERE staff_id=@staff")
            .WithParameter("staff", Staff).GetSingleAsync<long>(Token);

        var applied = await schedules.ExecuteAsync(new WorkingScheduleCommand(Guid.NewGuid(), Author,
            WorkingScheduleCommandKind.ApplyDirect, Staff, revision, compatible, null, null), Token);
        var rejected = await schedules.ExecuteAsync(new WorkingScheduleCommand(Guid.NewGuid(), Author,
            WorkingScheduleCommandKind.ApplyDirect, Staff, revision + 1, conflicting, null, null), Token);

        Assert.True(applied.IsSuccess);
        Assert.True(rejected.IsFailure);
        Assert.Contains(rejected.Error.Issues, issue => issue.Error is WorkingScheduleError.ConflictingAppointments);
        var persisted = await database.Query("SELECT schedule::text FROM public.working_schedules WHERE staff_id=@staff")
            .WithParameter("staff", Staff).GetSingleAsync<string>(Token);
        var saved = JsonSerializer.Deserialize<WorkingScheduleDefinition>(persisted,
            new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        Assert.All(saved.Days, day => Assert.Equal("14:00", Assert.Single(day.Windows).StartsAt));
        Assert.Equal(revision + 1, await database.Query("SELECT revision FROM public.working_schedules WHERE staff_id=@staff")
            .WithParameter("staff", Staff).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Create_TwoClients_ReadByEitherParticipantKeepsTheWholeMeetingAndSelectedVacation()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var room = await CreateRoomAsync(setup.Database);
        var startsAt = FutureStart();
        var store = Store(setup.Database);
        var command = Command(Guid.NewGuid(), [ClientA, ClientB], startsAt, room);
        var created = await store.CreateAsync(command, Author, Token);
        Assert.True(created.IsSuccess);
        var vacationId = Guid.NewGuid();
        await setup.Database.Query("""
            INSERT INTO public.vacations(id,subject_type,client_id,starts_at,ends_at)
            VALUES (@id,'client',@client,@starts,@ends)
            """).WithParameter("id", vacationId).WithParameter("client", ClientA)
            .WithParameter("starts", startsAt.AddDays(2)).WithParameter("ends", startsAt.AddDays(3))
            .ExecuteAsync(Token);
        var filterRange = new CalendarFilter(startsAt.AddDays(-1), startsAt.AddDays(4));
        var forFirstClient = await store.ReadAsync(filterRange with { ClientId = ClientA }, new(Staff), false, Token);
        var forSecondClient = await store.ReadAsync(filterRange with { ClientId = ClientB }, new(Staff), false, Token);
        var unfiltered = await store.ReadAsync(filterRange, new(Staff), false, Token);

        Assert.Equal(new[] { ClientA, ClientB }, Assert.Single(forFirstClient.Appointments).Participants
            .Select(participant => participant.ClientId).Order());
        Assert.Equal(new[] { ClientA, ClientB }, Assert.Single(forSecondClient.Appointments).Participants
            .Select(participant => participant.ClientId).Order());
        Assert.Equal(vacationId, Assert.Single(forFirstClient.ClientVacations).Id);
        Assert.Empty(forSecondClient.ClientVacations);
        Assert.Equal(created.Value.Id, Assert.Single(unfiltered.Appointments).Id);
        Assert.Empty(unfiltered.ClientVacations);
        var audit = await setup.Database.Query("""
            SELECT changed_fields::text FROM public.calendar_audit_entries WHERE command_id=@id
            """).WithParameter("id", command.CommandId).GetSingleAsync<string>(Token);
        Assert.Contains("startsAt", audit, StringComparison.Ordinal);
        Assert.Contains("clientIds", audit, StringComparison.Ordinal);
        Assert.Contains(ClientA.ToString(), audit, StringComparison.Ordinal);
        Assert.Contains(ClientB.ToString(), audit, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Create_WithEitherAuthorAndReplay_DoesNotPublishNotifications(bool selfAuthored)
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = Store(setup.Database);
        var command = Command(Guid.NewGuid(), [ClientA], FutureStart());
        var author = selfAuthored ? new StaffId(Staff) : Author;
        if (selfAuthored)
            await setup.Database.Query("""
                INSERT INTO public.staff_permission_override(staff_id,permission,allowed,data_scope,time_scope)
                VALUES (@staff,'schedule_plan',true,'own','any')
                """).WithParameter("staff", Staff).ExecuteAsync(Token);

        var created = await store.CreateAsync(command, author, Token);
        var replayed = await store.CreateAsync(command, author, Token);

        Assert.True(created.IsSuccess);
        Assert.True(replayed.IsSuccess);
        Assert.Equal(created.Value.Id, replayed.Value.Id);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.notifications")
            .GetSingleAsync<long>(Token));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task ReadOptions_OptionalHistoryBoundsKeepClientSuggestions(bool hasStart, bool hasEnd)
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var startsAt = FutureStart();
        var room = await CreateRoomAsync(setup.Database);
        var store = Store(setup.Database);
        Assert.True((await store.CreateAsync(Command(Guid.NewGuid(), [ClientA], startsAt, room), Author, Token)).IsSuccess);

        var options = await store.ReadOptionsAsync(new(Staff), false, false, false, true, ClientA,
            hasStart ? startsAt.AddDays(-1) : null, hasEnd ? startsAt.AddDays(1) : null, Token);

        Assert.Equal(Staff, Assert.Single(options.RecentStaff).Id);
        Assert.Equal(ClientA, Assert.Single(options.FilterClients).Id);
        Assert.Equal(Service, Assert.Single(options.FilterServices).Id);
        Assert.Equal(room, Assert.Single(options.FilterRooms).Id);
    }

    [Fact]
    public async Task Create_OverlappingResourceConflicts_AndExactAdjacencyIsAllowed()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var room = await CreateRoomAsync(setup.Database);
        var startsAt = FutureStart();
        var store = Store(setup.Database);
        Assert.True((await store.CreateAsync(Command(Guid.NewGuid(), [ClientA], startsAt, room), Author, Token)).IsSuccess);

        var staffConflict = await store.CreateAsync(Command(Guid.NewGuid(), [ClientB], startsAt, null, Staff), Author, Token);
        var clientConflict = await store.CreateAsync(Command(Guid.NewGuid(), [ClientA], startsAt, null, OtherStaff), Author, Token);
        var roomConflict = await store.CreateAsync(Command(Guid.NewGuid(), [ClientC], startsAt, room, OtherStaff), Author, Token);
        var adjacent = await store.CreateAsync(Command(Guid.NewGuid(), [ClientB], startsAt.AddHours(1), room, Staff), Author, Token);

        AssertConflict(staffConflict, "staff");
        AssertConflict(clientConflict, "client");
        AssertConflict(roomConflict, "room");
        Assert.True(adjacent.IsSuccess);
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.calendar_meetings")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Create_ReplayAfterRoomArchiveReturnsTheOriginalReceipt()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var room = await CreateRoomAsync(setup.Database);
        var command = Command(Guid.NewGuid(), [ClientA, ClientB], FutureStart(), room);
        var store = Store(setup.Database);

        var first = await store.CreateAsync(command, Author, Token);
        Assert.True(first.IsSuccess);
        var archiveCommandId = Guid.NewGuid();
        var archive = await new RoomsStore(setup.Database).ArchiveAsync(
            RoomCommand(archiveCommandId, room, "room.archive"), new RoomExpectedState("Test room", null, false), Token);
        var replay = await store.CreateAsync(command with { ClientIds = [ClientB, ClientA] }, Author, Token);
        var changedPayload = await store.CreateAsync(command with { RoomId = null }, Author, Token);
        var live = await store.ReadOneAsync(first.Value.Id, new(Staff), false, Token);

        Assert.True(archive.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.Equal(first.Value.Id, replay.Value.Id);
        Assert.Equal(first.Value.StartsAt, replay.Value.StartsAt);
        Assert.Equal(room, replay.Value.RoomId);
        Assert.Equal(first.Value.Participants.OrderBy(item => item.ClientId),
            replay.Value.Participants.OrderBy(item => item.ClientId));
        Assert.Null(live?.RoomId);
        Assert.True(changedPayload.IsFailure);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_meetings")
            .GetSingleAsync<long>(Token));
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.calendar_audit_entries")
            .GetSingleAsync<long>(Token));
        var detachAudit = await setup.Database.Query("""
            SELECT operation AS "Operation", catalogue_command_id AS "CommandId", changed_fields::text AS "Fields"
            FROM public.calendar_audit_entries WHERE meeting_id=@meeting AND operation='appointment.room_detach'
            """).WithParameter("meeting", first.Value.Id).GetSingleAsync<DetachAuditRow>(Token);
        Assert.Equal("appointment.room_detach", detachAudit.Operation);
        Assert.Equal(archiveCommandId, detachAudit.CommandId);
        Assert.Contains("roomId", detachAudit.Fields, StringComparison.Ordinal);
        Assert.Contains(room.ToString(), detachAudit.Fields, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Delete_LastParticipant_RejectsCommitAndKeepsTheParticipant()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var created = await Store(setup.Database).CreateAsync(Command(Guid.NewGuid(), [ClientA], FutureStart()), Author, Token);
        Assert.True(created.IsSuccess);

        await using (var tx = await setup.Database.BeginTransactionAsync(Token))
        {
            await tx.Query("DELETE FROM public.calendar_meeting_participants WHERE meeting_id=@meeting")
                .WithParameter("meeting", created.Value.Id).ExecuteAsync(Token);
            var error = await Assert.ThrowsAsync<PostgresException>(() => tx.CommitAsync(Token));
            Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
            Assert.Equal("calendar_participant_count", error.ConstraintName);
        }

        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_meeting_participants WHERE meeting_id=@meeting")
            .WithParameter("meeting", created.Value.Id).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Create_AuditTriggerFailureRollsBackMeetingParticipantsReceiptAndNotification()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        await setup.Database.Query("""
            CREATE FUNCTION public.reject_calendar_audit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'synthetic audit failure'; END; $$;
            CREATE TRIGGER reject_calendar_audit BEFORE INSERT ON public.calendar_audit_entries
                FOR EACH ROW EXECUTE FUNCTION public.reject_calendar_audit();
            """).ExecuteAsync(Token);
        var command = Command(Guid.NewGuid(), [ClientA, ClientB], FutureStart());

        await Assert.ThrowsAsync<PostgresException>(() => Store(setup.Database).CreateAsync(command, Author, Token));

        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_meetings")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_meeting_participants")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_commands")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_audit_entries")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.notifications")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Create_FutureAppointmentPreventsServiceArchive()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var command = Command(Guid.NewGuid(), [ClientA], FutureStart());
        Assert.True((await Store(setup.Database).CreateAsync(command, Author, Token)).IsSuccess);

        var archive = await new ServicesCatalogueStore(setup.Database).ArchiveAsync(
            new ServiceCatalogueCommand(Guid.NewGuid(), Author, "service.archive", Service,
                SHA256.HashData(Encoding.UTF8.GetBytes("archive-service"))), 1, Token);

        Assert.True(archive.IsFailure);
        Assert.Contains(archive.Error.Issues, issue => issue.Error is CatalogueError.FutureAppointmentsExist);
        Assert.False(await setup.Database.Query("SELECT is_archived FROM public.services WHERE id=@id")
            .WithParameter("id", Service).GetSingleAsync<bool>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.catalogue_commands WHERE operation='service.archive'")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Create_ConcurrentCommandsForTheSameClient_CannotBothReserveTheInterval()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var startsAt = FutureStart();
        var store = Store(setup.Database);
        var first = Command(Guid.NewGuid(), [ClientA], startsAt, staffId: Staff);
        var second = Command(Guid.NewGuid(), [ClientA], startsAt, staffId: OtherStaff);

        var results = await Task.WhenAll(store.CreateAsync(first, Author, Token),
            store.CreateAsync(second, Author, Token));

        Assert.Single(results, result => result.IsSuccess);
        Assert.Single(results, result => result.IsFailure);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_meetings")
            .GetSingleAsync<long>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_commands")
            .GetSingleAsync<long>(Token));
    }

    private const string CalendarHistoryMigration = "0066_ConsolidateCalendarEditAndDeletionHistory.sql";

    [Fact]
    public async Task Upgrade_LegacyEditAndDeletionWithSameCommandId_PreservesHistoryAndReplays()
    {
        var setup = await CreateDatabaseAsync(includeCalendarHistoryMigration: false);
        await using var dataSource = setup.DataSource;
        var store = Store(setup.Database);
        var start = FutureStart();
        var commandId = Guid.NewGuid();
        var meeting = Guid.NewGuid();
        var before = new CalendarPlacement(start, Staff, null);
        var after = before with { StartsAt = start.AddHours(1) };
        var edit = new EditCalendarAppointment(commandId, meeting, before, after);
        var deletion = new DeleteCalendarAppointment(commandId, meeting, after);
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(edit,
            new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        var editedAt = start.AddDays(-1);
        var deletedAt = editedAt.AddMinutes(1);
        await using (var transaction = await setup.Database.BeginTransactionAsync(Token))
        {
            await transaction.Query("""
                INSERT INTO public.calendar_meetings(id, starts_at, duration_minutes, staff_id, service_id, created_by_staff_id)
                VALUES (@meeting, @before, 60, @staff, @service, @author);
                INSERT INTO public.calendar_meeting_participants(meeting_id, client_id) VALUES (@meeting, @client);
                INSERT INTO public.calendar_commands(command_id, meeting_id, author_staff_id, request_fingerprint)
                VALUES (@command, @meeting, @author, @fingerprint);
                SELECT set_config('melodytrack.calendar.command_id', @command::text, true),
                    set_config('melodytrack.calendar.author_id', @author::text, true);
                INSERT INTO public.calendar_edit_commands(command_id, meeting_id, author_staff_id, request_fingerprint,
                    previous_start, current_start, previous_staff_id, current_staff_id, recorded_at)
                VALUES (@command, @meeting, @author, @fingerprint, @before, @after, @staff, @staff, @edited_at);
                SELECT set_config('melodytrack.calendar.edit_command_id', @command::text, true);
                UPDATE public.calendar_meetings SET starts_at=@after WHERE id=@meeting;
                INSERT INTO public.calendar_deletions(meeting_id, command_id, author_staff_id, recorded_at)
                VALUES (@meeting, @command, @author, @deleted_at);
                """).WithParameter("command", commandId).WithParameter("meeting", meeting)
                .WithParameter("author", Author.Value).WithParameter("staff", Staff)
                .WithParameter("service", Service).WithParameter("client", ClientA)
                .WithParameter("fingerprint", fingerprint).WithParameter("before", before.StartsAt)
                .WithParameter("after", after.StartsAt).WithParameter("edited_at", editedAt)
                .WithParameter("deleted_at", deletedAt).ExecuteAsync(Token);
            await transaction.CommitAsync(Token);
        }

        await ApplyMigrationAsync(setup.Database, CalendarHistoryMigration);

        Assert.True((await store.EditAsync(edit, Author, Token)).IsSuccess);
        Assert.True((await store.DeleteAsync(deletion, Author, Token)).IsSuccess);
        Assert.Null(await store.ReadOneAsync(meeting, Author, true, Token));
        Assert.Equal(2L, await setup.Database.Query("""
            SELECT count(*) FROM public.change_audit_entries
            WHERE entity_type='appointment' AND entity_id=@meeting AND command_id=@command AND author_staff_id=@author
                AND ((operation='appointment.edit' AND recorded_at=@edited_at
                    AND (changed_fields #>> '{startsAt,before}')::timestamptz=@before
                    AND (changed_fields #>> '{startsAt,after}')::timestamptz=@after)
                    OR (operation='appointment.delete' AND recorded_at=@deleted_at
                    AND (changed_fields #>> '{deletedAt,after}')::timestamptz=@deleted_at))
            """).WithParameter("meeting", meeting).WithParameter("command", commandId)
            .WithParameter("author", Author.Value).WithParameter("edited_at", editedAt)
            .WithParameter("before", before.StartsAt).WithParameter("after", after.StartsAt)
            .WithParameter("deleted_at", deletedAt).GetSingleAsync<long>(Token));
    }

    private static async Task ApplyMigrationAsync(Database database, string migration)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
        await using var transaction = await database.BeginTransactionAsync(Token);
        await transaction.Query(sql).ExecuteAsync(Token);
        await transaction.CommitAsync(Token);
    }

    private async Task<DatabaseSetup> CreateDatabaseAsync(bool includeCalendarHistoryMigration = true)
    {
        var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
            "0006_CreateExpenses.sql", "0008_CreateStaffPermissions.sql",
            "0010_CreateStaffAccessTokens.sql", "0011_CreateStaffCredentials.sql", "0019_TrackContactKindUse.sql",
            "0020_TrackExpenseCategoryUse.sql", "0022_CreateStaffProfiles.sql", "0023_CreateServicesCatalogue.sql",
            "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql", "0026_AddServiceCatalogueCommands.sql",
            "0028_EnableServiceRestore.sql", "0042_ArchiveExpenseCategories.sql", "0043_AllowFiveMinuteServiceDurations.sql",
            "0044_ArchiveClientSources.sql", "0045_EnableServiceArchive.sql", "0046_RemoveServiceDurationUpperLimit.sql",
            "0031_EnableStaffParticipation.sql", "0050_CreateRoomsAndAudit.sql", "0051_CreateNotifications.sql",
            "0052_CreateVacations.sql", "0053_AddVacationNotifications.sql", "0054_CreateWorkingSchedules.sql",
            "0055_AddWorkingScheduleNotifications.sql", "0057_CreateCalendarMeetings.sql",
            "0058_FixCalendarParticipantValidation.sql", "0059_AddWorkingScheduleRequestNotifications.sql",
            "0064_RecordCalendarEdits.sql", "0065_RecordCalendarDeletions.sql",
            "0074_CreateCalendarSeries.sql", "0080_TrackCalendarSeriesWeekdayChanges.sql",
            "0082_AddCalendarSeriesNotifications.sql", "0083_AddNotificationRetention.sql",
            "0086_AllowCalendarStartMinutes.sql"
        })
            await ApplyMigrationAsync(database, migration);
        if (includeCalendarHistoryMigration)
            await ApplyMigrationAsync(database, CalendarHistoryMigration);

        await SeedDatabaseAsync(database);
        return new(database, dataSource);
    }

    private static Task SeedDatabaseAsync(Database database) =>
        database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,first_name,last_name,participates_in_scheduling)
            VALUES (@author,'superuser','Test','Author',true),
                   (@staff,'teacher','Test','Teacher',true),
                   (@other_staff,'teacher','Other','Teacher',true);
            INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES
                (@client_a,'Client','Alpha',clock_timestamp()),
                (@client_b,'Client','Beta',clock_timestamp()),
                (@client_c,'Client','Gamma',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
                VALUES (@service,'Lesson',60,false);
            INSERT INTO public.working_schedules(staff_id,schedule)
            SELECT staff_id, @schedule::jsonb FROM public.staff_access_state
            WHERE staff_id IN (@staff,@other_staff);
            """).WithParameter("author", Author.Value).WithParameter("staff", Staff).WithParameter("other_staff", OtherStaff)
            .WithParameter("client_a", ClientA).WithParameter("client_b", ClientB).WithParameter("client_c", ClientC)
            .WithParameter("service", Service).WithParameter("schedule", ScheduleJson()).ExecuteAsync(Token);

    private static async Task<Guid> CreateRoomAsync(Database database)
    {
        var id = Guid.NewGuid();
        var result = await new RoomsStore(database).CreateAsync(RoomCommand(Guid.NewGuid(), id, "room.create"),
            "Test room", null, Token);
        Assert.True(result.IsSuccess);
        return id;
    }

    private static CalendarStore Store(Database database) => new(database);

    private static CreateCalendarAppointment Command(Guid commandId, IReadOnlyList<Guid> clients,
        DateTimeOffset startsAt, Guid? roomId = null, Guid? staffId = null) =>
        new(commandId, clients, Service, staffId ?? Staff, roomId, startsAt);

    private static RoomCommand RoomCommand(Guid commandId, Guid roomId, string operation) =>
        new(commandId, Author, operation, roomId, SHA256.HashData(Encoding.UTF8.GetBytes(operation + roomId)));

    private static DateTimeOffset FutureStart() => AtNoon(DateTimeOffset.UtcNow.AddDays(14));
    private static DateTimeOffset PastStart() => AtNoon(DateTimeOffset.UtcNow.AddDays(-14));
    private static DateTimeOffset AtNoon(DateTimeOffset value) =>
        new(value.Year, value.Month, value.Day, 12, 0, 0, TimeSpan.Zero);

    private static string ScheduleJson()
    {
        return ScheduleJson("00:00", "23:59");
    }

    private static string ScheduleJson(string startsAt, string endsAt)
    {
        var days = Enumerable.Range(0, 7).Select(weekday => new WorkingScheduleDay(weekday, false,
            [new WorkingScheduleWindow(startsAt, endsAt)])).ToArray();
        var schedule = new WorkingScheduleDefinition(days, [], []);
        return JsonSerializer.Serialize(schedule, new JsonSerializerOptions(JsonSerializerDefaults.Web));
    }

    private static async Task SetScheduleAsync(Database database, Guid staffId, string startsAt, string endsAt) =>
        await database.Query("UPDATE public.working_schedules SET schedule=@schedule::jsonb WHERE staff_id=@staff")
            .WithParameter("schedule", ScheduleJson(startsAt, endsAt)).WithParameter("staff", staffId).ExecuteAsync(Token);

    private static DateOnly MondayOf(DateOnly date) => date.AddDays(-(((int)date.DayOfWeek + 6) % 7));

    private static void AssertConflict(CSharpFunctionalExtensions.Result<CreatedCalendarAppointment, ErrorList> result,
        string resource)
    {
        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is AvailabilityError.Conflict conflict
            && conflict.Resource == resource);
    }

    private sealed record DatabaseSetup(Database Database, NpgsqlDataSource DataSource);
    private sealed class DetachAuditRow
    {
        public string Operation { get; set; } = "";
        public Guid? CommandId { get; set; }
        public string Fields { get; set; } = "";
    }
}
