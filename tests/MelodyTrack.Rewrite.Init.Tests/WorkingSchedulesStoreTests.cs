using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.Security;
using MelodyTrack.Rewrite.Persistence.WorkingSchedules;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class WorkingSchedulesStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Teacher = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000601"));
    private static readonly StaffId Administrator = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000602"));
    private static readonly StaffId OtherTeacher = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000603"));
    private static readonly StaffId Super = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000604"));

    private static WorkingScheduleDefinition Schedule(string start = "20:00", string end = "23:00") => new(
        Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, day != 0,
            day == 0 ? [new(start, end), new("09:00", "12:00")] : [])).ToArray(),
        [new(new DateOnly(2026, 12, 12), true, [])],
        [new(0, null, "22:00", "22:30"), new(null, new DateOnly(2026, 12, 13), "12:00", "13:00")]);

    [Fact]
    public Task CreateRequest_NotifiesEachSuperuserOnceAndKeepsOtherInboxesPrivate() => WithStore(async (store, database) =>
    {
        var secondSuper = new StaffId(Guid.NewGuid());
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,first_name,last_name)
            VALUES (@id,'superuser','Synthetic','Manager')
            """).WithParameter("id", secondSuper.Value).ExecuteAsync(Token);
        var requestId = Guid.NewGuid();
        var command = Command(Guid.NewGuid(), Teacher, WorkingScheduleCommandKind.CreateRequest,
            requestId, schedule: Schedule(), comment: "synthetic private request");

        Assert.True((await store.ExecuteAsync(command, Token)).IsSuccess);
        Assert.True((await store.ExecuteAsync(command, Token)).IsSuccess);

        var inbox = new StaffNotificationsStore(database);
        foreach (var recipient in new[] { Super, secondSuper })
        {
            var notification = Assert.Single(await inbox.ReadAsync(recipient, Token));
            Assert.Equal("workingScheduleRequestCreated", notification.EventKind);
            Assert.Equal(Teacher.Value, notification.SubjectId);
            Assert.Equal(requestId, notification.RelatedId);
            Assert.Null(notification.ReadAt);
        }
        Assert.Empty(await inbox.ReadAsync(Teacher, Token));
        Assert.Empty(await inbox.ReadAsync(Administrator, Token));
        Assert.Empty(await inbox.ReadAsync(OtherTeacher, Token));
    });

    [Fact]
    public Task CreateRequest_NotificationFailureRollsBackRequestReceiptAndHistory() => WithStore(async (store, database) =>
    {
        await database.Query("""
            CREATE FUNCTION public.fail_schedule_notification() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.event_kind = 'workingScheduleRequestCreated' THEN
                    RAISE EXCEPTION 'test notification failure';
                END IF;
                RETURN NEW;
            END;
            $$;
            CREATE TRIGGER trg_fail_schedule_notification BEFORE INSERT ON public.notifications
            FOR EACH ROW EXECUTE FUNCTION public.fail_schedule_notification();
            """).ExecuteAsync(Token);
        var requestId = Guid.NewGuid();
        var command = Command(Guid.NewGuid(), Teacher, WorkingScheduleCommandKind.CreateRequest,
            requestId, schedule: Schedule(), comment: "synthetic rollback request");

        var failure = await Record.ExceptionAsync(async () => await store.ExecuteAsync(command, Token));

        Assert.Equal("P0001", Assert.IsType<PostgresException>(failure).SqlState);
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.working_schedule_requests")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.working_schedule_commands")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.working_schedule_history")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.notifications")
            .GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task RequestCommands_ProtectCommentsAndKeepAppendOnlyHistory() => WithStore(async (store, database) =>
    {
        var id = Guid.NewGuid();
        var create = Command(id, Teacher, WorkingScheduleCommandKind.CreateRequest, id,
            schedule: Schedule(), comment: "synthetic private request");

        Assert.True((await store.ExecuteAsync(create, Token)).IsSuccess);
        Assert.True((await store.ExecuteAsync(create, Token)).IsSuccess);
        var edit = Command(Guid.NewGuid(), Teacher, WorkingScheduleCommandKind.EditRequest, id, 1,
            Schedule("21:00", "23:30"), "synthetic revised comment");
        Assert.True((await store.ExecuteAsync(edit, Token)).IsSuccess);

        var overview = (await store.ReadOverviewAsync(Teacher, Token)).Value;
        var request = Assert.Single(overview.Requests);
        Assert.Equal(WorkingScheduleRequestState.Pending, request.State);
        Assert.Equal("synthetic revised comment", request.Comment);
        Assert.Equal("23:30", request.Schedule.Days[0].Windows[0].EndsAt);
        Assert.False(request.Comment.StartsWith("mtpii:", StringComparison.Ordinal));
        Assert.Equal(2, await database.Query("SELECT count(*) FROM public.working_schedule_history WHERE request_id=@id")
            .WithParameter("id", id).GetSingleAsync<long>(Token));
        Assert.Equal(2, await database.Query("SELECT count(*) FROM public.working_schedule_commands")
            .GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task ApproveAndDirectApply_NoCalendarConflicts_PersistSchedulesAndReceipts() => WithStore(async (store, database) =>
    {
        var requestId = Guid.NewGuid();
        Assert.True((await store.ExecuteAsync(Command(Guid.NewGuid(), Teacher,
            WorkingScheduleCommandKind.CreateRequest, requestId, schedule: Schedule(), comment: "synthetic request"), Token)).IsSuccess);
        var receiptCount = await database.Query("SELECT count(*) FROM public.working_schedule_commands").GetSingleAsync<long>(Token);

        var approval = await store.ExecuteAsync(Command(Guid.NewGuid(), Super,
            WorkingScheduleCommandKind.ApproveRequest, requestId, 1), Token);
        var direct = await store.ExecuteAsync(Command(Guid.NewGuid(), Super,
            WorkingScheduleCommandKind.ApplyDirect, OtherTeacher.Value, 0, Schedule()), Token);

        Assert.True(approval.IsSuccess);
        Assert.True(direct.IsSuccess);
        Assert.Equal(receiptCount + 2, await database.Query("SELECT count(*) FROM public.working_schedule_commands").GetSingleAsync<long>(Token));
        Assert.Equal("approved", await database.Query("SELECT state FROM public.working_schedule_requests WHERE id=@id")
            .WithParameter("id", requestId).GetSingleAsync<string>(Token));
        Assert.Equal(2, await database.Query("SELECT count(*) FROM public.working_schedules").GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task RequestCommands_AllowAdministratorByDefaultButKeepPersonalDenial() => WithStore(async (store, database) =>
    {
        var allowedId = Guid.NewGuid();
        Assert.True((await store.ExecuteAsync(Command(Guid.NewGuid(), Administrator,
            WorkingScheduleCommandKind.CreateRequest, allowedId, schedule: Schedule(), comment: "synthetic request"), Token)).IsSuccess);
        await database.Query("""
            INSERT INTO public.staff_permission_override(staff_id, permission, allowed, data_scope, time_scope)
            VALUES (@id, 'working_schedule_prepare', false, 'own', 'any')
            """).WithParameter("id", Administrator.Value).ExecuteAsync(Token);
        var deniedId = Guid.NewGuid();

        var denied = await store.ExecuteAsync(Command(Guid.NewGuid(), Administrator,
            WorkingScheduleCommandKind.CreateRequest, deniedId, schedule: Schedule(), comment: "synthetic request"), Token);

        Assert.True(denied.IsFailure);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.working_schedule_requests WHERE staff_id=@id")
            .WithParameter("id", Administrator.Value).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task OwnRequestCommands_AcceptAvailableScopePermissionOverride() => WithStore(async (store, database) =>
    {
        await database.Query("""
            INSERT INTO public.staff_permission_override(staff_id, permission, allowed, data_scope, time_scope)
            VALUES (@id, 'working_schedule_prepare', true, 'available', 'any')
            """).WithParameter("id", Teacher.Value).ExecuteAsync(Token);
        var requestId = Guid.NewGuid();

        var create = await store.ExecuteAsync(Command(Guid.NewGuid(), Teacher,
            WorkingScheduleCommandKind.CreateRequest, requestId, schedule: Schedule(), comment: "synthetic request"), Token);
        var edit = await store.ExecuteAsync(Command(Guid.NewGuid(), Teacher,
            WorkingScheduleCommandKind.EditRequest, requestId, 1, Schedule("21:00", "23:30"), "synthetic edit"), Token);
        var withdraw = await store.ExecuteAsync(Command(Guid.NewGuid(), Teacher,
            WorkingScheduleCommandKind.WithdrawRequest, requestId, 2), Token);

        Assert.True(create.IsSuccess);
        Assert.True(edit.IsSuccess);
        Assert.True(withdraw.IsSuccess);
        Assert.Equal("withdrawn", await database.Query("SELECT state FROM public.working_schedule_requests WHERE id=@id")
            .WithParameter("id", requestId).GetSingleAsync<string>(Token));
    });

    [Fact]
    public Task SuperuserCannotCreateApprovalRequest()
    {
        return WithStore(async (store, database) =>
        {
            var result = await store.ExecuteAsync(Command(Guid.NewGuid(), Super,
                WorkingScheduleCommandKind.CreateRequest, Guid.NewGuid(), schedule: Schedule(), comment: "synthetic request"), Token);

            Assert.True(result.IsFailure);
            Assert.Equal(0, await database.Query("SELECT count(*) FROM public.working_schedule_requests")
                .GetSingleAsync<long>(Token));
            Assert.Equal(0, await database.Query("SELECT count(*) FROM public.working_schedule_commands")
                .GetSingleAsync<long>(Token));
        });
    }

    [Fact]
    public Task ConcurrentRequestsForOneEmployee_AllowOnlyOnePendingRequest() => WithStore(async (store, database) =>
    {
        var first = Guid.NewGuid();
        var second = Guid.NewGuid();
        var results = await Task.WhenAll(
            store.ExecuteAsync(Command(Guid.NewGuid(), Teacher, WorkingScheduleCommandKind.CreateRequest,
                first, schedule: Schedule(), comment: "synthetic first"), Token),
            store.ExecuteAsync(Command(Guid.NewGuid(), Teacher, WorkingScheduleCommandKind.CreateRequest,
                second, schedule: Schedule(), comment: "synthetic second"), Token));

        Assert.Single(results, result => result.IsSuccess);
        Assert.Single(results, result => result.IsFailure);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.working_schedule_requests WHERE staff_id=@id AND state='pending'")
            .WithParameter("id", Teacher.Value).GetSingleAsync<long>(Token));
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.working_schedule_commands")
            .GetSingleAsync<long>(Token));
    });

    private async Task WithStore(Func<WorkingSchedulesStore, Database, Task> scenario)
    {
        var connectionString = await fixture.CreateDatabaseAsync(Token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql",
            "0010_CreateStaffAccessTokens.sql", "0011_CreateStaffCredentials.sql", "0022_CreateStaffProfiles.sql",
            "0019_TrackContactKindUse.sql", "0023_CreateServicesCatalogue.sql", "0026_AddServiceCatalogueCommands.sql", "0031_EnableStaffParticipation.sql",
            "0050_CreateRoomsAndAudit.sql", "0051_CreateNotifications.sql", "0052_CreateVacations.sql",
            "0053_AddVacationNotifications.sql", "0054_CreateWorkingSchedules.sql", "0055_AddWorkingScheduleNotifications.sql",
            "0057_CreateCalendarMeetings.sql", "0058_FixCalendarParticipantValidation.sql",
            "0059_AddWorkingScheduleRequestNotifications.sql", "0065_RecordCalendarDeletions.sql",
            "0082_AddCalendarSeriesNotifications.sql", "0083_AddNotificationRetention.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,first_name,last_name)
            VALUES (@teacher,'teacher','T','One'),(@admin,'administrator','A','Two'),
                (@other,'teacher','T','Three'),(@super,'superuser','S','Four')
            """).WithParameter("teacher", Teacher.Value).WithParameter("admin", Administrator.Value)
            .WithParameter("other", OtherTeacher.Value).WithParameter("super", Super.Value).ExecuteAsync(Token);
        using var protector = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        await scenario(new WorkingSchedulesStore(database, protector,
            new MelodyTrack.Rewrite.Persistence.Notifications.NotificationPublisher()), database);
    }

    private static WorkingScheduleCommand Command(Guid commandId, StaffId author, WorkingScheduleCommandKind kind,
        Guid target, long revision = 0, WorkingScheduleDefinition? schedule = null, string? comment = null,
        string? decisionComment = null) => new(commandId, author, kind, target, revision, schedule, comment, decisionComment);
}
