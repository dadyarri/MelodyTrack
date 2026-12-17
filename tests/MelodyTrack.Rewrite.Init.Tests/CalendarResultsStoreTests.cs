using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Clients;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.Security;
using MelodyTrack.Rewrite.Persistence.Vacations;
using MelodyTrack.Rewrite.Persistence.WorkingSchedules;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class CalendarResultsStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000801"));
    private static readonly Guid Staff = Guid.Parse("019a2c63-8c00-7000-8000-000000000802");
    private static readonly Guid Lesson = Guid.Parse("019a2c63-8c00-7000-8000-000000000803");
    private static readonly Guid Consultation = Guid.Parse("019a2c63-8c00-7000-8000-000000000804");
    private static readonly Guid SourceService = Guid.Parse("019a2c63-8c00-7000-8000-000000000805");
    private static readonly Guid ClientA = Guid.Parse("019a2c63-8c00-7000-8000-000000000806");
    private static readonly Guid ClientB = Guid.Parse("019a2c63-8c00-7000-8000-000000000807");

    [Fact]
    public async Task UpgradeTo0070_PreservesHistoryAndReplaysWithOriginalFingerprints()
    {
        await using var setup = await CreateDatabaseAsync();
        var database = setup.Database;
        await ApplyReceiptMigration(database, "0068_NormalizeCommandReceiptOperations.sql");
        var id = Guid.NewGuid();
        var vacation = new VacationCommand(id, Author, VacationCommandKinds.CreateStaffVacation,
            Guid.NewGuid(), 0, StaffSubjectId: Staff);
        var schedule = new WorkingScheduleCommand(Guid.NewGuid(), Author, WorkingScheduleCommandKind.ApplyDirect, Staff, 0);
        await database.Query("""
            INSERT INTO public.vacation_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@id, @author, 'staff-vacation-created', @vacation, @vacationHash),
                   (@fixture, @author, 'ui-fixture', @vacation, @vacationHash);
            INSERT INTO public.working_schedule_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@scheduleId, @author, 'ApplyDirect', @staff, @scheduleHash);
            INSERT INTO public.working_schedule_history(command_id, actor_staff_id, staff_id, action)
            VALUES (@scheduleId, @author, @staff, 'schedule_applied');
            """).WithParameter("id", id).WithParameter("author", Author.Value)
            .WithParameter("fixture", Guid.NewGuid()).WithParameter("vacation", vacation.TargetId)
            .WithParameter("vacationHash", (vacation with { Kind = "staff-vacation-created" }).Fingerprint())
            .WithParameter("scheduleId", schedule.CommandId).WithParameter("staff", Staff)
            .WithParameter("scheduleHash", schedule.Fingerprint())
            .ExecuteAsync(Token);

        await ApplyReceiptMigration(database, "0069_KeepSingleCommandReceiptOperation.sql");
        var calendar = new CalendarStore(database);
        var create = new CreateCalendarAppointment(Guid.NewGuid(), [ClientA], Lesson, Staff, null, PastStart());
        var created = await calendar.CreateAsync(create, Author, Token);
        Assert.True(created.IsSuccess);

        await ApplyReceiptMigration(database, "0070_KeyCommandReceiptsByCommandId.sql");

        Assert.Equal("ui-fixture,vacation.create-staff,working-schedule.apply-direct",
            await database.Query("""
                SELECT string_agg(operation, ',' ORDER BY operation COLLATE "C")
                FROM public.command_receipts WHERE family IN ('vacation', 'working_schedule')
                """)
                .GetSingleAsync<string>(Token));
        Assert.False(await database.Query("""
            SELECT EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema='public' AND table_name='command_receipts'
                  AND column_name IN ('replay_operation', 'uniqueness_scope'))
            """).GetSingleAsync<bool>(Token));
        Assert.Equal(1L, await database.Query("""
            SELECT count(*) FROM public.working_schedule_history h JOIN public.command_receipts c
              ON h.command_scope=c.family AND h.command_id=c.command_id
            WHERE h.command_id=@id AND h.action='schedule_applied'
            """).WithParameter("id", schedule.CommandId).GetSingleAsync<long>(Token));
        var reusedId = await database.Query("""
            INSERT INTO public.vacation_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@id, @author, 'ui-fixture', @target, @hash)
            ON CONFLICT DO NOTHING RETURNING command_id
            """).WithParameter("id", schedule.CommandId).WithParameter("author", Author.Value)
            .WithParameter("target", vacation.TargetId).WithParameter("hash", vacation.Fingerprint())
            .GetSingleOrDefaultAsync<Guid?>(Token);
        Assert.Null(reusedId);
        var replayed = await calendar.CreateAsync(create, Author, Token);
        Assert.True(replayed.IsSuccess);
        Assert.Equal(created.Value.Id, replayed.Value.Id);

        using var protector = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        var notifications = new NotificationPublisher();
        var vacations = new VacationsStore(database, protector, notifications);
        var schedules = new WorkingSchedulesStore(database, protector, notifications);
        Assert.True((await vacations.ExecuteAsync(vacation, Token)).IsSuccess);
        Assert.True((await schedules.ExecuteAsync(schedule, Token)).IsSuccess);
        Assert.True((await vacations.ExecuteAsync(vacation with { Comment = "modified" }, Token)).IsFailure);
        Assert.True((await schedules.ExecuteAsync(schedule with { ExpectedRevision = 1 }, Token)).IsFailure);
    }

    [Fact]
    public async Task Save_TwoParticipantsWithIndependentResults_CommitsBothTogether()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA, ClientB], PastStart());
        var command = new SaveCalendarResults(Guid.NewGuid(), meeting,
            [new(ClientA, "scheduled", "completed"), new(ClientB, "scheduled", "burned")]);

        var saved = await setup.Store.SaveAsync(command, Author, Token);
        var rows = await setup.Database.Query("""
            SELECT p.client_id AS "ClientId",p.status AS "Status",r.amount AS "Amount",r.debt_amount AS "DebtAmount"
            FROM public.calendar_meeting_participants p JOIN public.calendar_results r
              ON r.meeting_id=p.meeting_id AND r.client_id=p.client_id
            WHERE p.meeting_id=@meeting ORDER BY p.client_id
            """).WithParameter("meeting", meeting).GetAllAsync<ResultRow>(Token);

        Assert.True(saved.IsSuccess);
        Assert.Equal(meeting, saved.Value.Id);
        Assert.Collection(rows,
            row => { Assert.Equal(ClientA, row.ClientId); Assert.Equal("completed", row.Status); Assert.Equal(2000m, row.Amount); },
            row => { Assert.Equal(ClientB, row.ClientId); Assert.Equal("burned", row.Status); Assert.Equal(2000m, row.Amount); });
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.calendar_results WHERE meeting_id=@id")
            .WithParameter("id", meeting).GetSingleAsync<long>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_commands WHERE command_id=@id")
            .WithParameter("id", command.CommandId).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Delete_WithActiveChargeThenReversal_PreservesHistoryAndReleasesSlot()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var start = PastStart();
        var meeting = await CreateMeeting(setup.Database, [ClientA, ClientB], start);
        var calendar = new CalendarStore(setup.Database);
        var deletion = new DeleteCalendarAppointment(Guid.NewGuid(), meeting, new(start, Staff, null));
        var result = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);
        Assert.True((await setup.Store.SaveAsync(result, Author, Token)).IsSuccess);

        var denied = await calendar.DeleteAsync(deletion, Author, Token);
        Assert.True(denied.IsFailure);
        Assert.Contains(denied.Error.Issues, issue => issue.Error is AppointmentError.ClearResultFirst);
        Assert.NotNull(await calendar.ReadOneAsync(meeting, Author, true, Token));

        var reversal = ResultCommand(meeting, [new(ClientA, "completed", "scheduled")]);
        Assert.True((await setup.Store.SaveAsync(reversal, Author, Token)).IsSuccess);
        Assert.True((await calendar.DeleteAsync(deletion, Author, Token)).IsSuccess);
        Assert.True((await calendar.DeleteAsync(deletion, Author, Token)).IsSuccess);
        Assert.True((await setup.Store.SaveAsync(reversal, Author, Token)).IsSuccess);
        var lateResult = await setup.Store.SaveAsync(result with { CommandId = Guid.NewGuid() }, Author, Token);
        Assert.True(lateResult.IsFailure);
        Assert.Contains(lateResult.Error.Issues, issue => issue.Error is ModelError.NotFound);
        Assert.Null(await calendar.ReadOneAsync(meeting, Author, true, Token));
        var week = await calendar.ReadAsync(new CalendarFilter(start, start.AddHours(1)), Author, true, Token);
        Assert.Empty(week.Appointments);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_results WHERE meeting_id=@id")
            .WithParameter("id", meeting).GetSingleAsync<long>(Token));
        Assert.Equal(1L, await setup.Database.Query("""
            SELECT count(*) FROM public.change_audit_entries WHERE operation='appointment.delete' AND entity_id=@id
            """)
            .WithParameter("id", meeting).GetSingleAsync<long>(Token));
        Assert.NotEqual(meeting, await CreateMeeting(setup.Database, [ClientA, ClientB], start));
    }

    [Fact]
    public async Task Save_Consultation_RecordsZeroWithoutFinancialAllocation()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA], PastStart(), Consultation);
        var command = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);

        var saved = await setup.Store.SaveAsync(command, Author, Token);
        var result = await setup.Database.Query("SELECT amount AS \"Amount\",debt_amount AS \"DebtAmount\" FROM public.calendar_results WHERE meeting_id=@id")
            .WithParameter("id", meeting).GetSingleAsync<ResultAmount>(Token);

        Assert.True(saved.IsSuccess);
        Assert.Equal(0m, result.Amount);
        Assert.Equal(0m, result.DebtAmount);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_allocations")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Save_FutureMeeting_DeniesWithoutReceiptOrParticipantChange()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA], FutureStart());
        var command = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);

        var result = await setup.Store.SaveAsync(command, Author, Token);

        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is AppointmentError.ResultInFuture);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_commands")
            .GetSingleAsync<long>(Token));
        Assert.Equal("scheduled", await setup.Database.Query("SELECT status FROM public.calendar_meeting_participants WHERE meeting_id=@id")
            .WithParameter("id", meeting).GetSingleAsync<string>(Token));
    }

    [Fact]
    public async Task Save_FutureCancellationIsRecordedWithoutCharge()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA], FutureStart());
        var result = await setup.Store.SaveAsync(ResultCommand(meeting,
            [new(ClientA, "scheduled", "cancelled")]), Author, Token);

        Assert.True(result.IsSuccess);
        var saved = await setup.Database.Query("SELECT status AS \"Status\",amount AS \"Amount\",debt_amount AS \"DebtAmount\" FROM public.calendar_results WHERE meeting_id=@id")
            .WithParameter("id", meeting).GetSingleAsync<ResultAmountRow>(Token);
        Assert.Equal("cancelled", saved.Status);
        Assert.Equal(0m, saved.Amount);
        Assert.Equal(0m, saved.DebtAmount);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_allocations")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Save_CorrectionToScheduledKeepsOldFactsAndRefundsThenCanBeMarkedAgain()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var startsAt = PastStart();
        await setup.Database.Query("""
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@id,@client,@service,@author,1,2000,2000,@paidAt,@paidAt,NULL,'opaque')
            """).WithParameter("id", Guid.NewGuid()).WithParameter("client", ClientA)
            .WithParameter("service", Lesson).WithParameter("author", Author.Value)
            .WithParameter("paidAt", startsAt.AddDays(-1)).ExecuteAsync(Token);
        var meeting = await CreateMeeting(setup.Database, [ClientA], startsAt);
        var first = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);
        Assert.True((await setup.Store.SaveAsync(first, Author, Token)).IsSuccess);
        var original = await setup.Database.Query("SELECT id FROM public.calendar_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<Guid>(Token);

        var remove = new SaveCalendarResults(Guid.NewGuid(), meeting,
            [new(ClientA, "completed", "scheduled")], "Исправление результата");
        var removed = await setup.Store.SaveAsync(remove, Author, Token);

        Assert.True(removed.IsSuccess);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_active_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<long>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_allocations WHERE result_id=@id")
            .WithParameter("id", original).GetSingleAsync<long>(Token));
        Assert.Equal("scheduled", await setup.Database.Query("SELECT status FROM public.calendar_meeting_participants WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<string>(Token));
        Assert.Equal("appointment.result_retracted", await setup.Database.Query("""
            SELECT operation FROM public.calendar_result_audit_entries WHERE command_id=@command
            """).WithParameter("command", remove.CommandId).GetSingleAsync<string>(Token));

        var repeat = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);
        Assert.True((await setup.Store.SaveAsync(repeat, Author, Token)).IsSuccess);
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.calendar_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<long>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_active_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<long>(Token));
        Assert.Equal(2000m, await setup.Database.Query("SELECT coalesce(sum(amount),0) FROM public.calendar_active_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<decimal>(Token));
    }

    [Fact]
    public async Task Save_PastCorrectionWithoutCommentChangesResultAndPreservesHistory()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA], PastStart());
        Assert.True((await setup.Store.SaveAsync(ResultCommand(meeting,
            [new(ClientA, "scheduled", "completed")]), Author, Token)).IsSuccess);
        var correction = ResultCommand(meeting, [new(ClientA, "completed", "burned")]);

        var result = await setup.Store.SaveAsync(correction, Author, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal("burned", await setup.Database.Query("SELECT status FROM public.calendar_meeting_participants WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<string>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_reversals")
            .GetSingleAsync<long>(Token));
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.calendar_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<long>(Token));
    }

    [Theory]
    [InlineData("burned", 2000)]
    [InlineData("cancelled", 0)]
    public async Task Save_CorrectedStatusWritesAuditAndLeavesOtherParticipantUntouched(string targetStatus,
        decimal expectedAmount)
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA, ClientB], PastStart());
        Assert.True((await setup.Store.SaveAsync(ResultCommand(meeting,
            [new(ClientA, "scheduled", "completed"), new(ClientB, "scheduled", "burned")]), Author, Token)).IsSuccess);
        var correction = new SaveCalendarResults(Guid.NewGuid(), meeting,
            [new(ClientA, "completed", targetStatus)], "Исправление статуса");

        var result = await setup.Store.SaveAsync(correction, Author, Token);

        Assert.True(result.IsSuccess);
        var replacement = await setup.Database.Query("""
            SELECT id AS "Id",status AS "Status",amount AS "Amount",command_id AS "CommandId"
            FROM public.calendar_active_results WHERE meeting_id=@meeting AND client_id=@client
            """).WithParameter("meeting", meeting).WithParameter("client", ClientA).GetSingleAsync<ReplacementRow>(Token);
        Assert.Equal(targetStatus, replacement.Status);
        Assert.Equal(expectedAmount, replacement.Amount);
        Assert.Equal(correction.CommandId, replacement.CommandId);
        Assert.Equal("burned", await setup.Database.Query("SELECT status FROM public.calendar_meeting_participants WHERE meeting_id=@meeting AND client_id=@client")
            .WithParameter("meeting", meeting).WithParameter("client", ClientB).GetSingleAsync<string>(Token));
        Assert.Equal("burned", await setup.Database.Query("SELECT status FROM public.calendar_active_results WHERE meeting_id=@meeting AND client_id=@client")
            .WithParameter("meeting", meeting).WithParameter("client", ClientB).GetSingleAsync<string>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_reversals WHERE command_id=@command AND client_id=@client")
            .WithParameter("command", correction.CommandId).WithParameter("client", ClientA).GetSingleAsync<long>(Token));
        Assert.Equal(expectedAmount, await setup.Database.Query("""
            SELECT (changed_fields->'amount'->>'after')::numeric FROM public.calendar_result_audit_entries
            WHERE command_id=@command AND client_id=@client AND operation='appointment.result_retracted'
            """).WithParameter("command", correction.CommandId).WithParameter("client", ClientA).GetSingleAsync<decimal>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_reversals WHERE client_id=@client")
            .WithParameter("client", ClientB).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Save_AdministratorCanRestoreFutureCancellationOutsideCurrentMonth()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        await setup.Database.Query("UPDATE public.staff_access_state SET role='administrator' WHERE staff_id=@author")
            .WithParameter("author", Author.Value).ExecuteAsync(Token);
        var meeting = await CreateMeeting(setup.Database, [ClientA], FutureStart());
        Assert.True((await setup.Store.SaveAsync(ResultCommand(meeting,
            [new(ClientA, "scheduled", "cancelled")]), Author, Token)).IsSuccess);

        var restored = new SaveCalendarResults(Guid.NewGuid(), meeting,
            [new(ClientA, "cancelled", "scheduled")]);
        var result = await setup.Store.SaveAsync(restored, Author, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal("scheduled", await setup.Database.Query("SELECT status FROM public.calendar_meeting_participants WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<string>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_active_results WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Save_RestoringCancelledMeetingWithOverlapIsRejected()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var startsAt = PastStart();
        var meeting = await CreateMeeting(setup.Database, [ClientA], startsAt);
        Assert.True((await setup.Store.SaveAsync(ResultCommand(meeting,
            [new(ClientA, "scheduled", "cancelled")]), Author, Token)).IsSuccess);
        var conflictingMeeting = await CreateMeeting(setup.Database, [ClientA], startsAt);
        Assert.NotEqual(meeting, conflictingMeeting);
        var correction = new SaveCalendarResults(Guid.NewGuid(), meeting,
            [new(ClientA, "cancelled", "scheduled")], "Вернуть ошибочную отмену");

        var result = await setup.Store.SaveAsync(correction, Author, Token);

        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is AvailabilityError.Conflict);
        Assert.Equal("cancelled", await setup.Database.Query("SELECT status FROM public.calendar_meeting_participants WHERE meeting_id=@meeting")
            .WithParameter("meeting", meeting).GetSingleAsync<string>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_reversals")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Save_SecondParticipantFailureRollsBackFirstParticipantsSettlement()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var startsAt = PastStart();
        var meeting = await CreateMeeting(setup.Database, [ClientA, ClientB], startsAt);
        await setup.Database.Query("""
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@id,@client,@service,@author,1,1500,1500,@paidAt,@paidAt,NULL,'opaque');
            DELETE FROM public.service_prices WHERE service_id=@service;
            """).WithParameter("id", Guid.NewGuid()).WithParameter("client", ClientA).WithParameter("service", Lesson)
            .WithParameter("author", Author.Value).WithParameter("paidAt", startsAt.AddDays(-1)).ExecuteAsync(Token);
        var command = ResultCommand(meeting,
            [new(ClientA, "scheduled", "completed"), new(ClientB, "scheduled", "burned")]);

        var result = await setup.Store.SaveAsync(command, Author, Token);

        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is FinanceError.MissingPrice);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_commands")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_results")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_allocations")
            .GetSingleAsync<long>(Token));
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.calendar_meeting_participants WHERE meeting_id=@id AND status='scheduled'")
            .WithParameter("id", meeting).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Save_RetryIsIdempotentAndChangedPayloadConflicts()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA], PastStart());
        var command = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);

        var saved = await setup.Store.SaveAsync(command, Author, Token);
        var replay = await setup.Store.SaveAsync(command, Author, Token);
        var changed = await setup.Store.SaveAsync(command with
        {
            Participants = [new(ClientA, "scheduled", "burned")]
        }, Author, Token);

        Assert.True(saved.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.Equal(saved.Value, replay.Value);
        Assert.True(changed.IsFailure);
        Assert.Contains(changed.Error.Issues, issue => issue.Error is CalendarError.IdempotencyConflict);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_result_commands")
            .GetSingleAsync<long>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.calendar_results")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Save_MixedTariffUsesOldestPriceAndPreservesUnspentBalanceSnapshot()
    {
        var setup = await CreateDatabaseAsync();
        await using var _ = setup;
        var startsAt = PastStart();
        var transferId = Guid.NewGuid();
        var sourcePaymentId = Guid.NewGuid();
        var paymentId = Guid.NewGuid();
        await setup.Database.Query("""
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@sourcePayment,@client,@source,@author,1,1500,1500,@sourcePaymentAt,@sourcePaymentAt,NULL,'opaque');
            INSERT INTO public.balance_transfers(id,client_id,target_client_id,source_service_id,target_service_id,
                quantity,unit_price,custom_amount,amount,transferred_at,author_staff_id,protected_comment,
                protected_request_fingerprint,target_unit_price_snapshot)
            VALUES (@transfer,@client,@client,@source,@lesson,NULL,NULL,500,500,@transferAt,@author,NULL,'opaque',1500);
            INSERT INTO public.balance_transfer_source_snapshots(transfer_id,unattributed_amount)
            VALUES (@transfer,0);
            INSERT INTO public.balance_transfer_source_allocations(transfer_id,ordinal,source_kind,source_id,amount,unit_price)
            VALUES (@transfer,0,'payment',@sourcePayment,500,1500);
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@payment,@client,@lesson,@author,1,2000,2000,@paymentAt,@paymentAt,NULL,'opaque');
            """).WithParameter("transfer", transferId).WithParameter("payment", paymentId)
            .WithParameter("sourcePayment", sourcePaymentId)
            .WithParameter("client", ClientA).WithParameter("source", SourceService).WithParameter("lesson", Lesson)
            .WithParameter("author", Author.Value).WithParameter("sourcePaymentAt", startsAt.AddDays(-3))
            .WithParameter("transferAt", startsAt.AddDays(-2))
            .WithParameter("paymentAt", startsAt.AddDays(-1)).ExecuteAsync(Token);
        var meeting = await CreateMeeting(setup.Database, [ClientA], startsAt);
        var command = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);

        var saved = await setup.Store.SaveAsync(command, Author, Token);
        var result = await setup.Database.Query("SELECT amount AS \"Amount\",debt_amount AS \"DebtAmount\" FROM public.calendar_results WHERE meeting_id=@id")
            .WithParameter("id", meeting).GetSingleAsync<ResultAmount>(Token);
        var allocations = await setup.Database.Query("SELECT source_kind AS \"Kind\",source_id AS \"Id\",amount AS \"Amount\" FROM public.calendar_result_allocations ORDER BY ordinal")
            .GetAllAsync<AllocationRow>(Token);
        var directory = await setup.Directory.ReadAsync(new(Archive: "all"), Author, Token, false);
        var balance = Assert.Single(directory.Items, item => item.Id == ClientA).Balance!;

        Assert.True(saved.IsSuccess);
        Assert.Equal(1500m, result.Amount);
        Assert.Equal(0m, result.DebtAmount);
        Assert.Collection(allocations,
            row => { Assert.Equal("transfer", row.Kind); Assert.Equal(transferId, row.Id); Assert.Equal(500m, row.Amount); },
            row => { Assert.Equal("payment", row.Kind); Assert.Equal(paymentId, row.Id); Assert.Equal(1000m, row.Amount); });
        Assert.Equal(2000m, balance.Amount);
        Assert.Equal(1000m, Assert.Single(balance.Services, item => item.ServiceId == Lesson).Amount);
    }

    [Fact]
    public async Task UpgradeFrom0066_PreservesCalendarAuditAndReceiptScopes()
    {
        var setup = await CreateDatabaseAsync(applyUnifiedAudit: false);
        await using var _ = setup;
        var calendar = new CalendarStore(setup.Database);
        var commandId = Guid.NewGuid();
        var create = new CreateCalendarAppointment(commandId, [ClientA], Lesson, Staff, null, PastStart());
        var created = await calendar.CreateAsync(create, Author, Token);
        Assert.True(created.IsSuccess);
        var meeting = created.Value.Id;
        var result = ResultCommand(meeting, [new(ClientA, "scheduled", "completed")]);
        Assert.True((await setup.Store.SaveAsync(result, Author, Token)).IsSuccess);
        await setup.Database.Query("""
            INSERT INTO public.catalogue_commands(command_id, author_staff_id, operation, target_id, request_fingerprint)
            VALUES (@id, @author, 'service.create', @target, decode(repeat('aa', 32), 'hex'));
            INSERT INTO public.calendar_commands(command_id, author_staff_id, operation, meeting_id, request_fingerprint)
            VALUES (@id, @author, 'appointment.edit', @meeting, decode(repeat('bb', 32), 'hex'));
            INSERT INTO public.vacation_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@id, @author, 'create', @target, decode(repeat('cc', 32), 'hex'));
            INSERT INTO public.working_schedule_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@id, @author, 'apply', @target, decode(repeat('dd', 32), 'hex'));
            INSERT INTO public.working_schedule_history(command_id, actor_staff_id, staff_id, action)
            VALUES (@id, @author, @staff, 'schedule_applied');
            """).WithParameter("id", commandId).WithParameter("author", Author.Value)
            .WithParameter("meeting", meeting).WithParameter("target", Lesson).WithParameter("staff", Staff)
            .ExecuteAsync(Token);
        const string auditSnapshot = """
            SELECT jsonb_build_array(
                (SELECT to_jsonb(a) - 'id' FROM public.calendar_audit_entries a WHERE meeting_id=@meeting),
                (SELECT to_jsonb(a) - 'id' FROM public.calendar_result_audit_entries a WHERE meeting_id=@meeting)
            )::text
            """;
        var before = await setup.Database.Query(auditSnapshot).WithParameter("meeting", meeting).GetSingleAsync<string>(Token);

        await ApplyUnifiedAuditUpgrade(setup.Database);

        var replayed = await calendar.CreateAsync(create, Author, Token);
        Assert.True(replayed.IsSuccess);
        Assert.Equal(created.Value.Id, replayed.Value.Id);
        Assert.Equal(created.Value.StartsAt, replayed.Value.StartsAt);
        Assert.True((await setup.Store.SaveAsync(result, Author, Token)).IsSuccess);
        Assert.Equal(before, await setup.Database.Query(auditSnapshot)
            .WithParameter("meeting", meeting).GetSingleAsync<string>(Token));
        Assert.Equal(5L, await setup.Database.Query("SELECT count(*) FROM public.command_receipts WHERE command_id=@id")
            .WithParameter("id", commandId).GetSingleAsync<long>(Token));
        Assert.Equal(2L, await setup.Database.Query("""
            SELECT count(*) FROM public.change_audit_entries
            WHERE entity_type='appointment' AND entity_id=@meeting AND legacy_calendar_entry_id IS NOT NULL
            """).WithParameter("meeting", meeting).GetSingleAsync<long>(Token));
        Assert.Equal(1L, await setup.Database.Query("""
            SELECT count(*) FROM public.working_schedule_history h JOIN public.command_receipts c
              ON h.command_scope=c.uniqueness_scope AND h.command_id=c.command_id
            WHERE c.command_id=@id AND c.family='working_schedule'
            """).WithParameter("id", commandId).GetSingleAsync<long>(Token));

        var duplicate = await setup.Database.Query("""
            INSERT INTO public.vacation_commands(command_id, author_staff_id, operation, target_id, fingerprint)
            VALUES (@id, @author, 'delete', @target, decode(repeat('ee', 32), 'hex'))
            ON CONFLICT DO NOTHING RETURNING command_id
            """).WithParameter("id", commandId).WithParameter("author", Author.Value)
            .WithParameter("target", Lesson).GetSingleOrDefaultAsync<Guid?>(Token);
        Assert.Null(duplicate);
    }

    [Fact]
    public async Task UpgradeFrom0060_PreservesReceiptsResultsAllocationsAndAudit_AndAllowsCancellationWithoutComment()
    {
        var setup = await CreateDatabaseAsync(applyUpgrade: false);
        await using var _ = setup;
        var meeting = await CreateMeeting(setup.Database, [ClientA], PastStart());
        var payment = Guid.NewGuid();
        await setup.Database.Query("""
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@payment,@client,@service,@author,1,1500,1500,@paidAt,@paidAt,NULL,'opaque');
            INSERT INTO public.calendar_result_commands(command_id,meeting_id,author_staff_id,
                protected_request_fingerprint,protected_comment)
            VALUES (@command,@meeting,@author,'protected-fingerprint','protected-historical-comment');
            SELECT set_config('melodytrack.calendar.result_command_id',@command::text,true);
            INSERT INTO public.calendar_results(id,meeting_id,client_id,status,amount,debt_amount,recorded_at,command_id)
            VALUES (@result,@meeting,@client,'completed',1500,500,clock_timestamp(),@command);
            INSERT INTO public.calendar_result_allocations(result_id,ordinal,source_kind,source_id,amount,unit_price,covers_debt)
            VALUES (@result,0,'payment',@payment,1000,1500,false),(@result,1,'payment',@payment,500,1500,true);
            UPDATE public.calendar_meeting_participants SET status='completed'
            WHERE meeting_id=@meeting AND client_id=@client;
            """).WithParameter("payment", payment).WithParameter("client", ClientA)
            .WithParameter("service", Lesson).WithParameter("author", Author.Value)
            .WithParameter("paidAt", PastStart().AddDays(-1)).WithParameter("command", Guid.NewGuid())
            .WithParameter("meeting", meeting).WithParameter("result", Guid.NewGuid()).ExecuteAsync(Token);
        const string snapshotSql = """
            SELECT jsonb_build_object(
                'commands',(SELECT jsonb_agg(to_jsonb(c) ORDER BY command_id) FROM public.calendar_result_commands c),
                'results',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.calendar_results r),
                'allocations',(SELECT jsonb_agg(to_jsonb(a) ORDER BY result_id,ordinal) FROM public.calendar_result_allocations a),
                'audit',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.calendar_result_audit_entries e))::text
            """;
        var before = await setup.Database.Query(snapshotSql).GetSingleAsync<string>(Token);

        await ApplyResultsUpgrade(setup.Database);
        await ApplyCorrectionsUpgrade(setup.Database);
        await ApplyTransferSourceSnapshotsUpgrade(setup.Database);

        Assert.Equal(before, await setup.Database.Query(snapshotSql).GetSingleAsync<string>(Token));
        var futureMeeting = await CreateMeeting(setup.Database, [ClientA], FutureStart());
        var cancelled = await setup.Store.SaveAsync(ResultCommand(futureMeeting,
            [new(ClientA, "scheduled", "cancelled")]), Author, Token);
        Assert.True(cancelled.IsSuccess);
        Assert.Equal(1L, await setup.Database.Query("""
            SELECT count(*) FROM public.calendar_results r
            JOIN public.calendar_result_commands c ON c.command_id=r.command_id
            WHERE r.meeting_id=@id AND r.status='cancelled' AND r.amount=0 AND r.debt_amount=0
                AND c.protected_comment IS NULL
            """).WithParameter("id", futureMeeting).GetSingleAsync<long>(Token));
        var error = await Assert.ThrowsAsync<PostgresException>(async () =>
            await setup.Database.Query("""
                INSERT INTO public.calendar_result_allocations(result_id,ordinal,source_kind,source_id,amount,unit_price,covers_debt)
                SELECT id,0,'payment',@payment,500,1500,true FROM public.calendar_results WHERE meeting_id=@meeting
                """).WithParameter("payment", payment).WithParameter("meeting", futureMeeting).ExecuteAsync(Token));
        Assert.Equal("calendar_result_cancelled_allocation", error.ConstraintName);
    }

    private static async Task ApplyResultsUpgrade(Database database)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema",
            "0061_UpdateCalendarResults.sql"), Token);
        await database.Query(sql).ExecuteAsync(Token);
    }

    private static async Task ApplyCorrectionsUpgrade(Database database)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema",
            "0062_AddCalendarResultCorrections.sql"), Token);
        await database.Query(sql).ExecuteAsync(Token);
    }

    private static async Task ApplyTransferSourceSnapshotsUpgrade(Database database)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema",
            "0063_SnapshotBalanceTransferSources.sql"), Token);
        await database.Query(sql).ExecuteAsync(Token);
    }

    private static Task ApplyUnifiedAuditUpgrade(Database database) =>
        ApplyReceiptMigration(database, "0067_UnifyCalendarAuditAndCommandReceipts.sql");

    private static async Task ApplyReceiptMigration(Database database, string filename)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", filename), Token);
        await using var transaction = await database.BeginTransactionAsync(Token);
        await transaction.Query(sql).ExecuteAsync(Token);
        await transaction.CommitAsync(Token);
    }

    private async Task<DatabaseSetup> CreateDatabaseAsync(bool applyUpgrade = true, bool applyUnifiedAudit = true)
    {
        var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
            "0006_CreateExpenses.sql", "0008_CreateStaffPermissions.sql", "0010_CreateStaffAccessTokens.sql",
            "0011_CreateStaffCredentials.sql", "0019_TrackContactKindUse.sql", "0020_TrackExpenseCategoryUse.sql",
            "0022_CreateStaffProfiles.sql", "0023_CreateServicesCatalogue.sql", "0024_AddContactKindIcons.sql",
            "0025_AddContactKindConversions.sql", "0026_AddServiceCatalogueCommands.sql", "0028_EnableServiceRestore.sql",
            "0029_CreatePayments.sql", "0030_EnablePaymentImport.sql", "0031_EnableStaffParticipation.sql",
            "0033_UnifyPayments.sql", "0036_AddPaymentDeletePermission.sql", "0037_AddPaymentRevisionsAndReceipts.sql",
            "0042_ArchiveExpenseCategories.sql", "0043_AllowFiveMinuteServiceDurations.sql", "0044_ArchiveClientSources.sql",
            "0045_EnableServiceArchive.sql", "0046_RemoveServiceDurationUpperLimit.sql", "0048_AddBalanceTransferPermission.sql",
            "0049_CreateBalanceTransfers.sql", "0050_CreateRoomsAndAudit.sql", "0051_CreateNotifications.sql",
            "0052_CreateVacations.sql", "0053_AddVacationNotifications.sql", "0054_CreateWorkingSchedules.sql",
            "0055_AddWorkingScheduleNotifications.sql", "0056_ExtendBalanceTransfers.sql",
            "0057_CreateCalendarMeetings.sql", "0058_FixCalendarParticipantValidation.sql",
            "0059_AddWorkingScheduleRequestNotifications.sql", "0060_CreateCalendarResults.sql",
            "0064_RecordCalendarEdits.sql", "0065_RecordCalendarDeletions.sql",
            "0066_ConsolidateCalendarEditAndDeletionHistory.sql", "0074_CreateCalendarSeries.sql",
            "0082_AddCalendarSeriesNotifications.sql", "0083_AddNotificationRetention.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await using var transaction = await database.BeginTransactionAsync(Token);
            await transaction.Query(sql).ExecuteAsync(Token);
            await transaction.CommitAsync(Token);
        }

        if (applyUpgrade)
        {
            await ApplyResultsUpgrade(database);
            await ApplyCorrectionsUpgrade(database);
            await ApplyTransferSourceSnapshotsUpgrade(database);
            if (applyUnifiedAudit)
                await ApplyUnifiedAuditUpgrade(database);
        }

        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,first_name,last_name,participates_in_scheduling)
            VALUES (@author,'superuser','Test','Author',true),(@staff,'teacher','Test','Teacher',true);
            INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES
                (@first,'Client','Alpha',clock_timestamp()),(@second,'Client','Beta',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation) VALUES
                (@lesson,'Lesson',60,false),(@consultation,'Consultation',60,true),(@source,'Source',60,false);
            INSERT INTO public.service_prices(service_id,effective_from,amount) VALUES
                (@lesson,'2000-01-01T00:00:00Z',2000),(@source,'2000-01-01T00:00:00Z',1500);
            INSERT INTO public.working_schedules(staff_id,schedule)
            VALUES (@staff,@schedule::jsonb),(@author,@schedule::jsonb);
            """).WithParameter("author", Author.Value).WithParameter("staff", Staff)
            .WithParameter("first", ClientA).WithParameter("second", ClientB).WithParameter("lesson", Lesson)
            .WithParameter("consultation", Consultation).WithParameter("source", SourceService)
            .WithParameter("schedule", ScheduleJson()).ExecuteAsync(Token);
        var protection = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        return new(database, dataSource, new CalendarResultsStore(database, protection), protection);
    }

    private static async Task<Guid> CreateMeeting(Database database, IReadOnlyList<Guid> clients, DateTimeOffset startsAt,
        Guid serviceId = default)
    {
        var command = new CreateCalendarAppointment(Guid.NewGuid(), clients,
            serviceId == Guid.Empty ? Lesson : serviceId, Staff, null, startsAt);
        var created = await new CalendarStore(database).CreateAsync(command, Author, Token);
        Assert.True(created.IsSuccess);
        return created.Value.Id;
    }

    private static SaveCalendarResults ResultCommand(Guid meeting, IReadOnlyList<CalendarParticipantResult> participants) =>
        new(Guid.NewGuid(), meeting, participants);

    private static DateTimeOffset FutureStart() => AtNoon(DateTimeOffset.UtcNow.AddDays(14));
    private static DateTimeOffset PastStart() => AtNoon(DateTimeOffset.UtcNow.AddDays(-14));
    private static DateTimeOffset AtNoon(DateTimeOffset value) =>
        new(value.Year, value.Month, value.Day, 12, 0, 0, TimeSpan.Zero);

    private static string ScheduleJson()
    {
        var days = Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, false,
            [new WorkingScheduleWindow("00:00", "23:59")])).ToArray();
        return JsonSerializer.Serialize(new WorkingScheduleDefinition(days, [], []),
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
    }

    private sealed record DatabaseSetup(Database Database, NpgsqlDataSource DataSource, CalendarResultsStore Store,
        PersonalDataProtector Protection) : IAsyncDisposable
    {
        public ClientDirectoryStore Directory => new(Database, new ClientDataProtection(Protection));

        public async ValueTask DisposeAsync()
        {
            Protection.Dispose();
            await DataSource.DisposeAsync();
        }
    }

    private sealed record ResultRow(Guid ClientId, string Status, decimal Amount, decimal DebtAmount);
    private sealed record ResultAmount(decimal Amount, decimal DebtAmount);
    private sealed record ResultAmountRow(string Status, decimal Amount, decimal DebtAmount);
    private sealed record ReplacementRow(Guid Id, string Status, decimal Amount, Guid CommandId);
    private sealed record AllocationRow(string Kind, Guid Id, decimal Amount);
}
