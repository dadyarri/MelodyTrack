using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.RecurringWork;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class NotificationPersistenceTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Owner = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000201"));
    private static readonly StaffId Other = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000202"));
    private static readonly StaffId Superuser = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000203"));

    [Fact]
    public Task Inbox_IsRecipientScoped_AndReadStateIsIdempotent() => WithNotifications(async (database, store, publisher) =>
    {
        var notificationId = Guid.NewGuid();
        var now = new DateTimeOffset(2026, 12, 5, 10, 0, 0, TimeSpan.Zero);
        Assert.True((await Publish(publisher, database, notificationId, Staff(Owner),
            new NotificationEvent.AppointmentCreated(new(Guid.NewGuid())), now)).IsSuccess);
        Assert.True((await Publish(publisher, database, Guid.NewGuid(), Staff(Other),
            new NotificationEvent.AppointmentCancelled(new(Guid.NewGuid())), now)).IsSuccess);
        var superNotificationId = Guid.NewGuid();
        Assert.True((await Publish(publisher, database, superNotificationId, Staff(Superuser, StaffRole.Superuser),
            new NotificationEvent.AppointmentCreated(new(Guid.NewGuid())), now)).IsSuccess);

        var own = await store.ReadAsync(Owner, Token);
        Assert.Single(own);
        Assert.Equal(notificationId, own[0].Id);
        Assert.Null(own[0].ReadAt);
        var superInbox = await store.ReadAsync(Superuser, Token);
        Assert.Equal(superNotificationId, Assert.Single(superInbox).Id);
        Assert.False(await store.MarkReadAsync(Other, notificationId, Token));
        Assert.True(await store.MarkReadAsync(Owner, notificationId, Token));
        var readAt = Assert.IsType<DateTimeOffset>((await store.ReadAsync(Owner, Token))[0].ReadAt);
        Assert.True(await store.MarkReadAsync(Owner, notificationId, Token));
        Assert.Equal(readAt, (await store.ReadAsync(Owner, Token))[0].ReadAt);
    });

    [Fact]
    public Task Inbox_ReadsMovedTimesInStableNewestFirstOrder() => WithNotifications(async (database, store, publisher) =>
    {
        var cancelledId = Guid.Parse("019a2c63-8c00-7000-8000-000000000301");
        var movedId = Guid.Parse("019a2c63-8c00-7000-8000-000000000302");
        var earlierId = Guid.Parse("019a2c63-8c00-7000-8000-000000000303");
        var appointment = new AppointmentId(Guid.NewGuid());
        var now = new DateTimeOffset(2026, 12, 5, 13, 0, 0, TimeSpan.FromHours(3));
        var next = now.AddDays(1);
        Assert.True((await Publish(publisher, database, cancelledId, Staff(Owner),
            new NotificationEvent.AppointmentCancelled(appointment), now)).IsSuccess);
        Assert.True((await Publish(publisher, database, movedId, Staff(Owner),
            new NotificationEvent.AppointmentMoved(appointment, now, next), now)).IsSuccess);
        Assert.True((await Publish(publisher, database, earlierId, Staff(Owner),
            new NotificationEvent.AppointmentCreated(appointment), now.AddMinutes(-1))).IsSuccess);

        var inbox = await store.ReadAsync(Owner, Token);

        Assert.Equal(new[] { movedId, cancelledId, earlierId }, inbox.Select(item => item.Id));
        Assert.Equal(now.ToUniversalTime(), inbox[0].PreviousStart);
        Assert.Equal(next.ToUniversalTime(), inbox[0].CurrentStart);
        Assert.Equal(TimeSpan.Zero, inbox[0].CreatedAt.Offset);
        Assert.Equal(appointment.Value, inbox[1].SubjectId);
        Assert.Empty(inbox[1].TopicIds);
        Assert.Null(inbox[1].RelatedId);
        Assert.Null(inbox[1].PreviousStart);
    });

    [Fact]
    public Task Inbox_ReturnsAllUnreadAndOnlyTwentyNewestReadForRecipient() => WithNotifications(async (database, store, _) =>
    {
        await database.Query("""
            INSERT INTO public.notifications(id, recipient_type, recipient_staff_id, event_kind, subject_id, created_at, read_at)
            SELECT ('019a2c63-8c00-7000-8000-' || lpad(i::text, 12, '0'))::uuid,
                'staff', CASE WHEN i <= 50 THEN @owner ELSE @other END,
                'appointmentCreated', @subject,
                CASE WHEN i <= 50 THEN @created - i * interval '1 minute' ELSE @created + interval '1 day' END,
                CASE WHEN i <= 25 OR i > 50 THEN @created + i * interval '1 minute' ELSE NULL END
            FROM generate_series(1, 75) AS i
            """).WithParameter("owner", Owner.Value).WithParameter("other", Other.Value)
            .WithParameter("subject", Guid.NewGuid())
            .WithParameter("created", new DateTimeOffset(2026, 12, 5, 10, 0, 0, TimeSpan.Zero)).ExecuteAsync(Token);

        var inbox = await store.ReadAsync(Owner, Token);

        Assert.Equal(25, inbox.Count(item => item.ReadAt is null));
        Assert.Equal(20, inbox.Count(item => item.ReadAt is not null));
        var expectedIds = Enumerable.Range(1, 20).Concat(Enumerable.Range(26, 25))
            .Select(i => Guid.Parse($"019a2c63-8c00-7000-8000-{i:D12}"));
        Assert.Equal(expectedIds, inbox.Select(item => item.Id));
    });

    [Fact]
    public Task Publication_UsesCallerTransactionAndRollsBackWithSourceChange() =>
        WithNotifications(async (database, _, publisher) =>
        {
            var id = Guid.NewGuid();
            await using var transaction = await database.BeginTransactionAsync(Token);
            var result = await publisher.PublishAsync(transaction, new(id), Staff(Owner),
                new NotificationEvent.AppointmentCreated(new(Guid.NewGuid())),
                new DateTimeOffset(2026, 12, 5, 10, 0, 0, TimeSpan.Zero), Token);
            Assert.True(result.IsSuccess);
            await transaction.RollbackAsync(Token);

            Assert.Equal(0, await database.Query("SELECT count(*) FROM public.notifications WHERE id=@id")
                .WithParameter("id", id).GetSingleAsync<long>(Token));
        });

    [Fact]
    public Task Publication_ReplaysSameEventAndRejectsPayloadMismatch() =>
        WithNotifications(async (database, _, publisher) =>
        {
            var id = new NotificationId(Guid.NewGuid());
            var eventId = new AppointmentId(Guid.NewGuid());
            var now = new DateTimeOffset(2026, 12, 5, 10, 0, 0, TimeSpan.Zero);
            var created = new NotificationEvent.AppointmentCreated(eventId);
            await using (var transaction = await database.BeginTransactionAsync(Token))
            {
                Assert.True((await publisher.PublishAsync(transaction, id, Staff(Owner), created, now, Token)).IsSuccess);
                await transaction.CommitAsync(Token);
            }

            await using (var transaction = await database.BeginTransactionAsync(Token))
            {
                Assert.True((await publisher.PublishAsync(transaction, id, Staff(Owner), created, now, Token)).IsSuccess);
                await transaction.CommitAsync(Token);
            }

            await using (var transaction = await database.BeginTransactionAsync(Token))
            {
                var mismatch = await publisher.PublishAsync(transaction, id, Staff(Owner),
                    new NotificationEvent.AppointmentCancelled(eventId), now, Token);
                Assert.True(mismatch.IsFailure);
                Assert.Contains(mismatch.Error.Issues, issue => issue.Error is ModelError.Duplicate);
                await transaction.RollbackAsync(Token);
            }

            Assert.Equal(1, await database.Query("SELECT count(*) FROM public.notifications WHERE id=@id")
                .WithParameter("id", id.Value).GetSingleAsync<long>(Token));
        });

    [Fact]
    public Task Retention_KeepsNewestTwentyPerEmployeeAndPreventsReplayAfterDeletion() =>
        WithNotifications(async (database, _, publisher) =>
        {
            var id = Guid.NewGuid();
            var created = new DateTimeOffset(2020, 1, 1, 10, 0, 0, TimeSpan.Zero);
            var subject = new NotificationEvent.AppointmentCreated(new(Guid.NewGuid()));
            Assert.True((await Publish(publisher, database, id, Staff(Owner), subject, created)).IsSuccess);
            await database.Query("""
                UPDATE public.notifications SET read_at = now() - interval '100 days' WHERE id = @id;

                INSERT INTO public.notifications(id, recipient_type, recipient_staff_id, event_kind,
                    subject_id, created_at, read_at)
                SELECT ('019a2c63-8c00-7000-8000-' || lpad(i::text, 12, '0'))::uuid,
                    'staff', CASE WHEN i <= 25 THEN @owner ELSE @other END,
                    'appointmentCreated', @subject, @created + interval '1 day', now() - interval '100 days'
                FROM generate_series(1, 50) AS i;

                INSERT INTO public.notifications(id, recipient_type, recipient_staff_id, event_kind,
                    subject_id, created_at, read_at)
                VALUES (@recentlyRead, 'staff', @owner, 'appointmentCreated', @subject, @created,
                        now() - interval '89 days'),
                    (@unread, 'staff', @owner, 'appointmentCreated', @subject, @created, NULL);
                """).WithParameter("id", id).WithParameter("owner", Owner.Value).WithParameter("other", Other.Value)
                .WithParameter("subject", subject.AppointmentId.Value).WithParameter("created", created)
                .WithParameter("recentlyRead", Guid.NewGuid()).WithParameter("unread", Guid.NewGuid())
                .ExecuteAsync(Token);
            var runner = new RecurringWorkRunner(database);
            var handler = new StaffNotificationRetention();

            await runner.RunAsync("staff-notification-retention", handler, 3, 10, Token);
            await runner.RunAsync("staff-notification-retention", handler, 3, 10, Token);
            Assert.True((await Publish(publisher, database, id, Staff(Owner), subject, created)).IsSuccess);
            var mismatch = await Publish(publisher, database, id, Staff(Other), subject, created);
            Assert.True(mismatch.IsFailure);
            Assert.Contains(mismatch.Error.Issues, issue => issue.Error is ModelError.Duplicate);

            var oldRead = await database.Query("""
                SELECT id FROM public.notifications WHERE read_at < now() - interval '90 days' ORDER BY id
                """).GetAllAsync<Guid>(Token);
            var expected = Enumerable.Range(6, 20).Concat(Enumerable.Range(31, 20))
                .Select(i => Guid.Parse($"019a2c63-8c00-7000-8000-{i:D12}"));
            Assert.Equal(expected, oldRead);
            Assert.Equal(1, await database.Query("SELECT count(*) FROM public.notifications WHERE read_at IS NULL")
                .GetSingleAsync<long>(Token));
            Assert.Equal(1, await database.Query("SELECT count(*) FROM public.notifications WHERE read_at >= now() - interval '90 days'")
                .GetSingleAsync<long>(Token));
        });

    [Fact]
    public Task WorkingScheduleNotificationUpgrade_PreservesExistingEventsAndScopesNewEventToRecipient() =>
        WithNotifications(async (database, store, publisher) =>
        {
            var vacationMigration = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory,
                "Schema", "0053_AddVacationNotifications.sql"), Token);
            await database.Query(vacationMigration).ExecuteAsync(Token);
            var now = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero);
            var vacationId = Guid.NewGuid();
            var vacation = new VacationId(Guid.NewGuid());
            var vacationCommand = Guid.NewGuid();
            await database.Query("""
                INSERT INTO public.notifications (id, recipient_type, recipient_staff_id, event_kind,
                    subject_id, related_id, created_at)
                VALUES (@id, 'staff', @owner, 'vacationChanged', @subject, @command, @now)
                """).WithParameter("id", vacationId).WithParameter("owner", Owner.Value)
                .WithParameter("subject", vacation.Value).WithParameter("command", vacationCommand)
                .WithParameter("now", now).ExecuteAsync(Token);

            var migration = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory,
                "Schema", "0055_AddWorkingScheduleNotifications.sql"), Token);
            await database.Query(migration).ExecuteAsync(Token);
            await ApplyMigration(database, "0059_AddWorkingScheduleRequestNotifications.sql");
            await ApplyMigration(database, "0082_AddCalendarSeriesNotifications.sql");
            await ApplyMigration(database, "0083_AddNotificationRetention.sql");
            Assert.True((await Publish(publisher, database, vacationId, Staff(Owner),
                new NotificationEvent.VacationChanged(vacation, vacationCommand), now)).IsSuccess);
            var notificationId = Guid.NewGuid();
            var commandId = Guid.NewGuid();
            var subject = new NotificationEvent.WorkingScheduleChanged(Owner, commandId);
            Assert.True((await Publish(publisher, database, notificationId, Staff(Owner), subject, now)).IsSuccess);
            Assert.True((await Publish(publisher, database, notificationId, Staff(Owner), subject, now)).IsSuccess);

            var inbox = await store.ReadAsync(Owner, Token);

            Assert.Equal(2, inbox.Count);
            Assert.Contains(inbox, item => item.Id == vacationId && item.EventKind == "vacationChanged");
            var notification = Assert.Single(inbox, item => item.Id == notificationId);
            Assert.Equal("workingScheduleChanged", notification.EventKind);
            Assert.Equal(Owner.Value, notification.SubjectId);
            Assert.Equal(commandId, notification.RelatedId);
            Assert.Null(notification.PreviousStart);
            Assert.Null(notification.CurrentStart);
            Assert.Empty(notification.TopicIds);
            Assert.Empty(await store.ReadAsync(Other, Token));
        }, upgrade: false);

    private async Task WithNotifications(Func<Database, StaffNotificationsStore, NotificationPublisher, Task> scenario,
        bool upgrade = true)
    {
        var connectionString = await fixture.CreateDatabaseAsync(Token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        foreach (var migration in new[] { "0001_CreateClients.sql", "0003_CreateClientNotesHistory.sql",
                     "0008_CreateStaffPermissions.sql", "0051_CreateNotifications.sql" })
        {
            await ApplyMigration(database, migration);
        }
        if (upgrade)
            foreach (var migration in new[] { "0053_AddVacationNotifications.sql", "0055_AddWorkingScheduleNotifications.sql",
                         "0059_AddWorkingScheduleRequestNotifications.sql", "0073_CreateRecurringWork.sql",
                         "0082_AddCalendarSeriesNotifications.sql", "0083_AddNotificationRetention.sql" })
                await ApplyMigration(database, migration);
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@owner,'teacher'),(@other,'teacher'),(@super,'superuser')
            """).WithParameter("owner", Owner.Value).WithParameter("other", Other.Value)
            .WithParameter("super", Superuser.Value).ExecuteAsync(Token);
        await scenario(database, new StaffNotificationsStore(database), new NotificationPublisher());
    }

    private static async Task ApplyMigration(Database database, string migration)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
        await database.Query(sql).ExecuteAsync(Token);
    }

    private static Actor.Staff Staff(StaffId id, StaffRole role = StaffRole.Teacher) => new(id, role,
        InitialPermissionPolicies.ForRole(role));

    private static Task<CSharpFunctionalExtensions.UnitResult<ErrorList>> Publish(NotificationPublisher publisher,
        Database database, Guid id, Actor recipient, NotificationEvent subject, DateTimeOffset now) =>
        PublishInTransaction(publisher, database, new NotificationId(id), recipient, subject, now);

    private static async Task<CSharpFunctionalExtensions.UnitResult<ErrorList>> PublishInTransaction(
        NotificationPublisher publisher, Database database, NotificationId id, Actor recipient,
        NotificationEvent subject, DateTimeOffset now)
    {
        await using var transaction = await database.BeginTransactionAsync(Token);
        var result = await publisher.PublishAsync(transaction, id, recipient, subject, now, Token);
        if (result.IsSuccess) await transaction.CommitAsync(Token);
        return result;
    }
}
