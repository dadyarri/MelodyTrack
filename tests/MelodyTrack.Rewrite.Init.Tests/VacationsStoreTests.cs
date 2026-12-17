using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.Security;
using MelodyTrack.Rewrite.Persistence.Vacations;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class VacationsStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Owner = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000501"));
    private static readonly StaffId Other = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000502"));
    private static readonly StaffId Super = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000503"));
    private static readonly Guid Client = Guid.Parse("019a2c63-8c00-7000-8000-000000000504");

    [Fact]
    public Task CreateAsync_UsesUtcHalfOpenPeriodsAndScopesOverlapToSubject() => WithStore(async (store, database) =>
    {
        var first = Guid.NewGuid();
        var boundary = Guid.NewGuid();
        var otherSubject = Guid.NewGuid();
        var overlap = Guid.NewGuid();
        var start = Utc(2027, 4, 10, 9);
        var end = Utc(2027, 4, 10, 11);

        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, first, Super,
            staffSubject: Owner.Value, start: start, end: end, comment: "synthetic first period"), Token)).IsSuccess);
        // Same instant as the previous exclusive end, expressed with a different offset.
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, boundary, Super,
            staffSubject: Owner.Value, start: end.ToOffset(TimeSpan.FromHours(3)),
            end: end.AddHours(2).ToOffset(TimeSpan.FromHours(3)), comment: "synthetic boundary period"), Token)).IsSuccess);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, otherSubject, Super,
            staffSubject: Other.Value, start: start, end: end, comment: "synthetic other subject"), Token)).IsSuccess);
        var rejected = await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, overlap, Super,
            staffSubject: Owner.Value, start: start.AddMinutes(1), end: end.AddHours(1),
            comment: "synthetic overlapping period"), Token);

        Assert.True(rejected.IsFailure);
        Assert.Equal(2, await database.Query("SELECT count(*) FROM public.vacations WHERE staff_id=@owner AND NOT is_deleted")
            .WithParameter("owner", Owner.Value).GetSingleAsync<long>(Token));
        Assert.Equal(TimeSpan.Zero, (await store.ReadVacationsAsync(Super, null, Token)).Value
            .Single(item => item.Id.Value == boundary).Period.StartsAt.Offset);
    });

    [Fact]
    public Task CreateAsync_ConcurrentOverlappingPeriodsForOneSubject_AllowsOnlyOne() => WithStore(async (store, database) =>
    {
        var firstId = Guid.NewGuid();
        var secondId = Guid.NewGuid();
        var start = Utc(2027, 5, 1, 10);
        var first = Command(VacationCommandKinds.CreateStaffVacation, firstId, Super,
            staffSubject: Owner.Value, start: start, end: start.AddHours(3), comment: "synthetic race one");
        var second = Command(VacationCommandKinds.CreateStaffVacation, secondId, Super,
            staffSubject: Owner.Value, start: start.AddMinutes(1), end: start.AddHours(2), comment: "synthetic race two");

        var results = await Task.WhenAll(store.ExecuteAsync(first, Token), store.ExecuteAsync(second, Token));

        Assert.Single(results, result => result.IsSuccess);
        Assert.Single(results, result => result.IsFailure);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.vacations WHERE staff_id=@owner AND NOT is_deleted")
            .WithParameter("owner", Owner.Value).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task ApproveChangeAsync_PreservesVacationIdentityAndDecisionHistory() => WithStore(async (store, database) =>
    {
        await database.Query("UPDATE public.staff_access_state SET first_name='Synthetic',last_name='Approver' WHERE staff_id=@id")
            .WithParameter("id", Super.Value).ExecuteAsync(Token);
        var vacationId = Guid.NewGuid();
        var requestId = Guid.NewGuid();
        var originalStart = Utc(2027, 6, 1, 9);
        var originalEnd = Utc(2027, 6, 5, 17);
        var requestedStart = Utc(2027, 6, 1, 9);
        var requestedEnd = Utc(2027, 6, 6, 17);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, vacationId, Super,
            staffSubject: Owner.Value, start: originalStart, end: originalEnd, comment: "synthetic vacation"), Token)).IsSuccess);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateRequest, requestId, Owner,
            expectedRevision: 0, targetVacation: vacationId, start: requestedStart, end: requestedEnd,
            comment: "synthetic change request"), Token)).IsSuccess);

        var approved = await store.ExecuteAsync(Command(VacationCommandKinds.ApproveVacationChange, requestId, Super,
            expectedRevision: 1, targetVacation: vacationId, start: requestedStart, end: requestedEnd,
            decisionComment: "synthetic approval"), Token);

        Assert.True(approved.IsSuccess);
        var vacations = (await store.ReadVacationsAsync(Super, null, Token)).Value;
        var vacation = Assert.Single(vacations, item => item.Id.Value == vacationId);
        Assert.Equal(requestedEnd, vacation.Period.EndsAt);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.vacations WHERE staff_id=@owner AND NOT is_deleted")
            .WithParameter("owner", Owner.Value).GetSingleAsync<long>(Token));
        var history = (await store.ReadRequestHistoryAsync(Super, new VacationRequestId(requestId), Token)).Value;
        Assert.Contains(history, item => item.Action == "request-approved-vacation-change"
            && item.DecisionComment == "synthetic approval" && item.ActorName == "Approver Synthetic");
        Assert.Equal(1, (await store.ReadVacationHistoryAsync(Super, new VacationId(vacationId), Token)).Value
            .Count(item => item.Action == "request-approved-vacation-change"));
    });

    [Fact]
    public Task ApproveNewVacationAsync_AdjustedDatesPreserveRequestedPeriodAndRecordDecision()
        => WithStore(async (store, _) =>
        {
            var requestId = Guid.NewGuid();
            var vacationId = Guid.NewGuid();
            var requestedStart = Utc(2027, 6, 10, 9);
            var requestedEnd = Utc(2027, 6, 12, 17);
            var approvedStart = Utc(2027, 6, 11, 10);
            var approvedEnd = Utc(2027, 6, 14, 16);
            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateRequest, requestId, Owner,
                expectedRevision: 0, start: requestedStart, end: requestedEnd,
                comment: "synthetic requested period"), Token)).IsSuccess);

            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.ApproveNewVacation, requestId, Super,
                expectedRevision: 1, vacationId: vacationId, start: approvedStart, end: approvedEnd,
                decisionComment: "synthetic adjusted decision"), Token)).IsSuccess);

            var vacation = (await store.ReadVacationsAsync(Owner, null, Token)).Value
                .Single(item => item.Id.Value == vacationId);
            Assert.Equal(approvedStart, vacation.Period.StartsAt);
            Assert.Equal(approvedEnd, vacation.Period.EndsAt);
            var request = (await store.ReadRequestsAsync(Owner, Token)).Value.Single(item => item.Id.Value == requestId);
            Assert.Equal(VacationRequestState.Approved, request.State);
            Assert.Equal(TimeInterval.Create(requestedStart, requestedEnd).Value, request.Period);
            Assert.Equal(new VacationId(vacationId), request.ResultVacationId);
            var history = (await store.ReadRequestHistoryAsync(Owner, new VacationRequestId(requestId), Token)).Value;
            Assert.Contains(history, item => item.Action == "request-approved-new-vacation"
                && item.DecisionComment == "synthetic adjusted decision"
                && item.AfterPeriod == TimeInterval.Create(approvedStart, approvedEnd).Value);
        });

    [Fact]
    public Task ApproveChangeAsync_TargetRevisionCanDifferFromRequestRevision()
        => WithStore(async (store, _) =>
        {
            var vacationId = Guid.NewGuid();
            var requestId = Guid.NewGuid();
            var initialStart = Utc(2027, 6, 20, 9);
            var initialEnd = Utc(2027, 6, 24, 17);
            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, vacationId, Super,
                staffSubject: Owner.Value, start: initialStart, end: initialEnd, comment: "synthetic initial period"), Token)).IsSuccess);

            // A separate superuser edit advances only the vacation revision before the employee requests a change.
            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.ChangeVacation, vacationId, Super,
                expectedRevision: 1, start: initialStart, end: initialEnd.AddDays(1),
                comment: "synthetic earlier superuser edit"), Token)).IsSuccess);
            var requestedStart = Utc(2027, 6, 20, 9);
            var requestedEnd = Utc(2027, 6, 26, 17);
            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateRequest, requestId, Owner,
                expectedRevision: 0, targetVacation: vacationId, start: requestedStart, end: requestedEnd,
                comment: "synthetic later change request"), Token)).IsSuccess);

            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.ApproveVacationChange, requestId, Super,
                expectedRevision: 1, targetVacation: vacationId, start: requestedStart, end: requestedEnd,
                decisionComment: "synthetic final approval"), Token)).IsSuccess);
            var current = (await store.ReadVacationsAsync(Super, null, Token)).Value
                .Single(item => item.Id.Value == vacationId);
            Assert.Equal(requestedEnd, current.Period.EndsAt);
            Assert.Equal(3, current.Revision);
        });

    [Fact]
    public Task ExecuteAsync_ReceiptReplayAndStaleRevision_DoNotDuplicateHistoryOrNotifications() => WithStore(async (store, database) =>
    {
        var requestId = Guid.NewGuid();
        var create = Command(VacationCommandKinds.CreateRequest, requestId, Owner, expectedRevision: 0,
            start: Utc(2027, 7, 10, 9), end: Utc(2027, 7, 12, 17), comment: "synthetic private request");

        Assert.True((await store.ExecuteAsync(create, Token)).IsSuccess);
        Assert.True((await store.ExecuteAsync(create, Token)).IsSuccess);
        var replayMismatch = await store.ExecuteAsync(create with { Comment = "different synthetic payload" }, Token);
        Assert.True(replayMismatch.IsFailure);
        var staleEdit = await store.ExecuteAsync(Command(VacationCommandKinds.EditRequest, requestId, Owner,
            expectedRevision: 0, start: Utc(2027, 7, 10, 9), end: Utc(2027, 7, 13, 17),
            comment: "synthetic stale edit"), Token);
        Assert.True(staleEdit.IsFailure);

        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.vacation_history WHERE request_id=@id")
            .WithParameter("id", requestId).GetSingleAsync<long>(Token));
        Assert.Equal(2, await database.Query("SELECT count(*) FROM public.notifications WHERE event_kind='vacationRequestChanged' AND subject_id=@id")
            .WithParameter("id", requestId).GetSingleAsync<long>(Token));
        var own = (await store.ReadRequestsAsync(Owner, Token)).Value;
        Assert.Equal("synthetic private request", Assert.Single(own).Comment);
        var otherRequests = await store.ReadRequestsAsync(Other, Token);
        Assert.True(otherRequests.IsSuccess);
        Assert.Empty(otherRequests.Value);
        Assert.True((await store.ReadRequestHistoryAsync(Other, new VacationRequestId(requestId), Token)).IsFailure);
        Assert.Single((await store.ReadRequestsAsync(Super, Token)).Value);
    });

    [Fact]
    public Task ExecuteAsync_UsesCurrentRoleAndBlockedStateFromDatabase() => WithStore(async (store, database) =>
    {
        var requestId = Guid.NewGuid();
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateRequest, requestId, Owner,
            expectedRevision: 0, start: Utc(2027, 8, 10, 9), end: Utc(2027, 8, 12, 17),
            comment: "synthetic authorization request"), Token)).IsSuccess);
        var unauthorizedApproval = await store.ExecuteAsync(Command(VacationCommandKinds.RejectRequest,
            requestId, Other, expectedRevision: 1, decisionComment: "synthetic unauthorized decision"), Token);
        Assert.True(unauthorizedApproval.IsFailure);

        await database.Query("UPDATE public.staff_access_state SET role='superuser' WHERE staff_id=@id")
            .WithParameter("id", Other.Value).ExecuteAsync(Token);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.RejectRequest, requestId, Other,
            expectedRevision: 1, decisionComment: "synthetic authorized decision"), Token)).IsSuccess);

        var nextRequest = Guid.NewGuid();
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateRequest, nextRequest, Owner,
            expectedRevision: 0, start: Utc(2027, 9, 10, 9), end: Utc(2027, 9, 12, 17),
            comment: "synthetic blocked request"), Token)).IsSuccess);
        await database.Query("UPDATE public.staff_access_state SET is_blocked=true WHERE staff_id=@id")
            .WithParameter("id", Other.Value).ExecuteAsync(Token);
        var blockedSuperuser = await store.ExecuteAsync(Command(VacationCommandKinds.RejectRequest,
            nextRequest, Other, expectedRevision: 1, decisionComment: "synthetic blocked decision"), Token);
        Assert.True(blockedSuperuser.IsFailure);
    });

    [Fact]
    public Task ClientVacation_TeacherCanEditAndDeleteUnderClientAbsencePermission() => WithStore(async (store, database) =>
    {
        await database.Query("INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@id,'Synthetic','Client',@at)")
            .WithParameter("id", Client).WithParameter("at", Utc(2026, 1, 1, 0)).ExecuteAsync(Token);
        var vacationId = Guid.NewGuid();
        var start = Utc(2027, 10, 10, 9);
        var end = Utc(2027, 10, 12, 17);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateClientVacation, vacationId, Owner,
            clientId: Client, start: start, end: end, comment: "synthetic client vacation"), Token)).IsSuccess);

        var changed = await store.ExecuteAsync(Command(VacationCommandKinds.ChangeVacation, vacationId, Owner,
            expectedRevision: 1, start: start, end: end.AddDays(1), comment: "synthetic client edit"), Token);
        Assert.True(changed.IsSuccess);
        var deleted = await store.ExecuteAsync(Command(VacationCommandKinds.DeleteVacation, vacationId, Owner,
            expectedRevision: 2), Token);
        Assert.True(deleted.IsSuccess);
        var row = await database.Query("SELECT is_deleted AS \"IsDeleted\",revision AS \"Revision\" FROM public.vacations WHERE id=@id")
            .WithParameter("id", vacationId).GetSingleAsync<ClientVacationRow>(Token);
        Assert.True(row.IsDeleted);
        Assert.Equal(3, row.Revision);
    });

    [Fact]
    public Task SuperuserOwnVacation_CanBeCreatedChangedAndDeletedDirectly() => WithStore(async (store, database) =>
    {
        var vacationId = Guid.NewGuid();
        var start = Utc(2027, 10, 20, 9);
        var end = Utc(2027, 10, 22, 17);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, vacationId, Super,
            staffSubject: Super.Value, start: start, end: end, comment: "synthetic own superuser vacation"), Token)).IsSuccess);

        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.ChangeVacation, vacationId, Super,
            expectedRevision: 1, start: start, end: end.AddDays(1), comment: "synthetic own superuser change"), Token)).IsSuccess);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.DeleteVacation, vacationId, Super,
            expectedRevision: 2), Token)).IsSuccess);

        var row = await database.Query("SELECT staff_id AS \"StaffId\",is_deleted AS \"IsDeleted\",revision AS \"Revision\" FROM public.vacations WHERE id=@id")
            .WithParameter("id", vacationId).GetSingleAsync<SuperVacationRow>(Token);
        Assert.Equal(Super.Value, row.StaffId);
        Assert.True(row.IsDeleted);
        Assert.Equal(3, row.Revision);
    });

    [Fact]
    public Task CreateRequestAsync_NotificationFailureRollsBackRequestReceiptAndHistory() => WithStore(async (store, database) =>
    {
        await database.Query("""
            CREATE FUNCTION public.fail_vacation_notification() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.event_kind = 'vacationRequestChanged' THEN
                    RAISE EXCEPTION 'test notification failure';
                END IF;
                RETURN NEW;
            END;
            $$;
            CREATE TRIGGER trg_fail_vacation_notification BEFORE INSERT ON public.notifications
            FOR EACH ROW EXECUTE FUNCTION public.fail_vacation_notification();
            """).ExecuteAsync(Token);
        var requestId = Guid.NewGuid();
        var command = Command(VacationCommandKinds.CreateRequest, requestId, Owner, expectedRevision: 0,
            start: Utc(2027, 11, 10, 9), end: Utc(2027, 11, 12, 17), comment: "synthetic rollback request");

        var failure = await Record.ExceptionAsync(async () => await store.ExecuteAsync(command, Token));

        var databaseFailure = Assert.IsType<PostgresException>(failure);
        Assert.Equal("P0001", databaseFailure.SqlState);
        Assert.Equal("test notification failure", databaseFailure.MessageText);
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.vacation_requests WHERE id=@id")
            .WithParameter("id", requestId).GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.vacation_commands WHERE command_id=@id")
            .WithParameter("id", command.CommandId).GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.vacation_history WHERE request_id=@id")
            .WithParameter("id", requestId).GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.notifications WHERE subject_id=@id")
            .WithParameter("id", requestId).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task CreateVacationAsync_ReusedEntityIdWithNewCommandReturnsControlledConflict() => WithStore(async (store, _) =>
    {
        var vacationId = Guid.NewGuid();
        var start = Utc(2027, 12, 10, 9);
        var first = Command(VacationCommandKinds.CreateStaffVacation, vacationId, Super,
            staffSubject: Owner.Value, start: start, end: start.AddDays(2), comment: "synthetic original");
        Assert.True((await store.ExecuteAsync(first, Token)).IsSuccess);

        var duplicate = await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, vacationId, Super,
            staffSubject: Owner.Value, start: start.AddDays(3), end: start.AddDays(4), comment: "synthetic duplicate"), Token);

        Assert.True(duplicate.IsFailure);
    });

    [Fact]
    public Task ReadRequestsAsync_ProfileRenamedAfterSubmission_ReturnsCurrentName() => WithStore(async (store, database) =>
    {
        var id = Guid.NewGuid();
        var start = Utc(2027, 12, 1, 9);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateRequest, id, Owner,
            start: start, end: start.AddDays(1), comment: "synthetic request"), Token)).IsSuccess);

        const string login = "vacation-owner@example.test";
        await database.Query("""
            UPDATE public.staff_access_state SET first_name=NULL,last_name=NULL WHERE staff_id=@owner;
            INSERT INTO public.staff_credentials (staff_id, login, normalized_login)
            VALUES (@owner, @login, @login)
            ON CONFLICT (staff_id) DO UPDATE SET login=EXCLUDED.login, normalized_login=EXCLUDED.normalized_login
            """).WithParameter("owner", Owner.Value).WithParameter("login", login).ExecuteAsync(Token);
        var unnamed = await store.ReadRequestsAsync(Super, Token);
        var byEmail = await store.ReadRequestPageAsync(Super, new(Q: login), Token);
        Assert.Equal(login, Assert.Single(unnamed.Value).Name);
        Assert.Equal(login, Assert.Single(byEmail.Value.Items).Name);

        await database.Query("UPDATE public.staff_access_state SET first_name='Synthetic',last_name='Renamed' WHERE staff_id=@owner")
            .WithParameter("owner", Owner.Value).ExecuteAsync(Token);

        var requests = await store.ReadRequestsAsync(Super, Token);
        var page = await store.ReadRequestPageAsync(Super, new(), Token);
        Assert.Equal("Renamed Synthetic", Assert.Single(requests.Value).Name);
        Assert.Equal(Assert.Single(page.Value.Items).Name, Assert.Single(requests.Value).Name);
    });

    [Fact]
    public Task Directory_SearchesNamesBeforePaging_AndDoesNotCountOtherOwners() => WithStore(async (store, database) =>
    {
        await database.Query("""
            UPDATE public.staff_access_state SET first_name='Семён',last_name='Тестовый' WHERE staff_id=@owner;
            UPDATE public.staff_access_state SET first_name='Пётр',last_name='Другой' WHERE staff_id=@other;
            """).WithParameter("owner", Owner.Value).WithParameter("other", Other.Value).ExecuteAsync(Token);
        var first = Guid.NewGuid();
        var second = Guid.NewGuid();
        var start = Utc(2027, 12, 1, 9);
        foreach (var (id, owner, offset) in new[] { (first, Owner, 0), (second, Owner, 5), (Guid.NewGuid(), Other, 10) })
            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateStaffVacation, id, Super,
                staffSubject: owner.Value, start: start.AddDays(offset), end: start.AddDays(offset + 2),
                comment: "synthetic vacation"), Token)).IsSuccess);

        var page = await store.ReadVacationPageAsync(Super, new(Q: "семен тестовый", Sort: "startsAt:asc", Page: 2, PageSize: 1), Token);
        Assert.True(page.IsSuccess);
        Assert.Equal(2, page.Value.TotalCount);
        Assert.Equal(2, page.Value.TotalPages);
        Assert.Equal(2, page.Value.Page);
        var item = Assert.Single(page.Value.Items);
        Assert.Equal(second, item.Vacation.Id.Value);
        Assert.Equal("Тестовый Семён", item.Name);

        var own = await store.ReadVacationPageAsync(Owner, new(PageSize: 1), Token);
        Assert.True(own.IsSuccess);
        Assert.Equal(2, own.Value.TotalCount);
        Assert.Equal(second, Assert.Single(own.Value.Items).Vacation.Id.Value);
        var hidden = await store.ReadVacationPageAsync(Owner, new(Q: "Другой"), Token);
        Assert.True(hidden.IsSuccess);
        Assert.Empty(hidden.Value.Items);
        Assert.Equal(0, hidden.Value.TotalCount);
    });

    [Fact]
    public Task RequestDirectory_AppliesStateAndOwnerScopeBeforePaging() => WithStore(async (store, _) =>
    {
        var pending = Guid.NewGuid();
        var withdrawn = Guid.NewGuid();
        var start = Utc(2027, 12, 1, 9);
        foreach (var (id, owner) in new[] { (pending, Owner), (withdrawn, Owner), (Guid.NewGuid(), Other) })
            Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.CreateRequest, id, owner,
                start: start, end: start.AddDays(2), comment: "synthetic request"), Token)).IsSuccess);
        Assert.True((await store.ExecuteAsync(Command(VacationCommandKinds.WithdrawRequest, withdrawn, Owner,
            expectedRevision: 1), Token)).IsSuccess);

        var page = await store.ReadRequestPageAsync(Owner, new(State: "pending", PageSize: 1), Token);
        Assert.True(page.IsSuccess);
        Assert.Equal(1, page.Value.TotalCount);
        Assert.Equal(pending, Assert.Single(page.Value.Items).Request.Id.Value);
        var all = await store.ReadRequestPageAsync(Super, new(State: "all", PageSize: 1, Page: 3), Token);
        Assert.True(all.IsSuccess);
        Assert.Equal(3, all.Value.TotalCount);
        Assert.Equal(3, all.Value.TotalPages);
        Assert.Single(all.Value.Items);
    });

    [Fact]
    public Task VacationDirectory_FiltersComputedPeriodsAndReadsAllClientsWithoutClientId() => WithStore(async (store, database) =>
    {
        var now = DateTimeOffset.UtcNow;
        var completed = Guid.NewGuid();
        var ongoing = Guid.NewGuid();
        var upcoming = Guid.NewGuid();
        var deleted = Guid.NewGuid();
        await database.Query("""
            INSERT INTO public.vacations(id,subject_type,staff_id,starts_at,ends_at,is_deleted)
            VALUES (@completed,'staff',@owner,@pastStart,@pastEnd,false),
                   (@ongoing,'staff',@owner,@ongoingStart,@ongoingEnd,false),
                   (@upcoming,'staff',@owner,@futureStart,@futureEnd,false),
                   (@deleted,'staff',@owner,@futureStart,@futureEnd,true)
            """)
            .WithParameter("completed", completed).WithParameter("ongoing", ongoing)
            .WithParameter("upcoming", upcoming).WithParameter("deleted", deleted)
            .WithParameter("owner", Owner.Value)
            .WithParameter("pastStart", now.AddDays(-4)).WithParameter("pastEnd", now.AddDays(-2))
            .WithParameter("ongoingStart", now.AddDays(-1)).WithParameter("ongoingEnd", now.AddDays(1))
            .WithParameter("futureStart", now.AddDays(2)).WithParameter("futureEnd", now.AddDays(3))
            .ExecuteAsync(Token);

        var allStaff = await store.ReadVacationPageAsync(Super, new(State: "all"), Token);
        Assert.True(allStaff.IsSuccess);
        Assert.Equal(4, allStaff.Value.TotalCount);
        Assert.Equal(1, await Count("completed"));
        Assert.Equal(1, await Count("ongoing"));
        Assert.Equal(1, await Count("upcoming"));

        var firstClient = Guid.NewGuid();
        var secondClient = Guid.NewGuid();
        await database.Query("""
            INSERT INTO public.clients(id,first_name,last_name,created_at)
            VALUES (@first,'Синтетический','Клиент A',@now),(@second,'Синтетический','Клиент B',@now);
            INSERT INTO public.vacations(id,subject_type,client_id,starts_at,ends_at)
            VALUES (@firstVacation,'client',@first,@futureStart,@futureEnd),
                   (@secondVacation,'client',@second,@futureStart,@futureEnd)
            """)
            .WithParameter("first", firstClient).WithParameter("second", secondClient)
            .WithParameter("now", now).WithParameter("firstVacation", Guid.NewGuid())
            .WithParameter("secondVacation", Guid.NewGuid()).WithParameter("futureStart", now.AddDays(2))
            .WithParameter("futureEnd", now.AddDays(3)).ExecuteAsync(Token);

        var allClients = await store.ReadVacationPageAsync(Super, new(SubjectType: "client"), Token);
        Assert.True(allClients.IsSuccess);
        Assert.Equal(2, allClients.Value.TotalCount);
        Assert.Equal(2, allClients.Value.Items.Select(item => item.Vacation.Subject).Distinct().Count());

        async Task<int> Count(string state)
        {
            var page = await store.ReadVacationPageAsync(Super, new(State: state), Token);
            Assert.True(page.IsSuccess);
            return page.Value.TotalCount;
        }
    });

    private async Task WithStore(Func<VacationsStore, Database, Task> scenario)
    {
        var connectionString = await fixture.CreateDatabaseAsync(Token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql",
            "0010_CreateStaffAccessTokens.sql", "0011_CreateStaffCredentials.sql",
            "0019_TrackContactKindUse.sql", "0022_CreateStaffProfiles.sql", "0023_CreateServicesCatalogue.sql", "0026_AddServiceCatalogueCommands.sql",
            "0031_EnableStaffParticipation.sql", "0050_CreateRoomsAndAudit.sql", "0051_CreateNotifications.sql",
            "0052_CreateVacations.sql", "0053_AddVacationNotifications.sql", "0054_CreateWorkingSchedules.sql",
            "0055_AddWorkingScheduleNotifications.sql", "0057_CreateCalendarMeetings.sql",
            "0058_FixCalendarParticipantValidation.sql", "0059_AddWorkingScheduleRequestNotifications.sql",
            "0065_RecordCalendarDeletions.sql", "0082_AddCalendarSeriesNotifications.sql",
            "0083_AddNotificationRetention.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role)
            VALUES (@owner,'teacher'),(@other,'teacher'),(@super,'superuser')
            """).WithParameter("owner", Owner.Value).WithParameter("other", Other.Value)
            .WithParameter("super", Super.Value).ExecuteAsync(Token);
        using var protector = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        await scenario(new VacationsStore(database, protector, new NotificationPublisher()), database);
    }

    private static VacationCommand Command(string kind, Guid targetId, StaffId author,
        long expectedRevision = 0, Guid? clientId = null, Guid? staffSubject = null,
        Guid? targetVacation = null, Guid? vacationId = null, bool isDeletion = false, DateTimeOffset? start = null,
        DateTimeOffset? end = null, string? comment = null, string? decisionComment = null) =>
        new(Guid.NewGuid(), author, kind, targetId, expectedRevision, ClientId: clientId,
            StaffSubjectId: staffSubject, VacationId: vacationId, TargetVacationId: targetVacation,
            IsDeletion: isDeletion, StartsAt: start, EndsAt: end, Comment: comment, DecisionComment: decisionComment);

    private static DateTimeOffset Utc(int year, int month, int day, int hour) =>
        new(year, month, day, hour, 0, 0, TimeSpan.Zero);

    private sealed class ClientVacationRow
    {
        public bool IsDeleted { get; init; }
        public long Revision { get; init; }
    }

    private sealed class SuperVacationRow
    {
        public Guid StaffId { get; init; }
        public bool IsDeleted { get; init; }
        public long Revision { get; init; }
    }
}
