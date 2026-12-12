using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Persistence.Finance;

internal sealed record CalendarSettlementApplication(decimal Amount, decimal DebtAmount);

/// <summary>Loads FIFO funding facts and persists one immutable participant settlement in the caller's transaction.</summary>
internal static class CalendarSettlementWriter
{
    public static async Task<Result<CalendarSettlementApplication, ErrorList>> ApplyAsync(DatabaseTransaction tx,
        Guid meetingId, Guid clientId, Guid serviceId, DateTimeOffset startsAt, bool isConsultation,
        DateTimeOffset now, Guid resultId, Guid commandId, string status, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (meetingId == Guid.Empty || clientId == Guid.Empty || serviceId == Guid.Empty || resultId == Guid.Empty
            || commandId == Guid.Empty || status is not ("completed" or "burned" or "cancelled")
            || startsAt.Offset != TimeSpan.Zero || now.Offset != TimeSpan.Zero)
            return Error(new ModelError.InvalidValue());

        var meeting = await tx.Query("""
            SELECT meeting.service_id AS "ServiceId",service.is_consultation AS "IsConsultation"
            FROM public.calendar_meetings meeting JOIN public.services service ON service.id=meeting.service_id
            WHERE meeting.id=@meetingId AND meeting.service_id=@serviceId AND meeting.starts_at=@startsAt
            """).WithParameter("meetingId", meetingId).WithParameter("serviceId", serviceId)
            .WithParameter("startsAt", startsAt).GetSingleOrDefaultAsync<MeetingRow>(cancellationToken);
        if (meeting is null) return Error(new ModelError.NotFound(), "meetingId");
        if (meeting.IsConsultation != isConsultation) return Error(new ModelError.InvalidState(), "serviceId");

        if (isConsultation || status == "cancelled")
        {
            await InsertResult(tx, meetingId, clientId, status, 0, 0, now, resultId, commandId, cancellationToken);
            return new CalendarSettlementApplication(0, 0);
        }

        var sourceRows = await FundingSourceReader.ReadAvailableAsync(tx, clientId, serviceId, now, cancellationToken);
        var sources = new List<CalendarSettlementSource>(sourceRows.Count);
        foreach (var row in sourceRows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (row.AvailableAmount <= 0) continue;
            if (row.UnitPrice is not { } price || price <= 0)
                return Error(new FinanceError.MissingPrice(), "sourceId");
            sources.Add(new CalendarSettlementSource(row.Kind, row.Id, row.AvailableAmount, price,
                Utc(row.AvailableAt)));
        }

        var fallbackPrice = await tx.Query("""
            SELECT amount FROM public.service_prices
            WHERE service_id=@serviceId AND effective_from<=@startsAt
            ORDER BY effective_from DESC LIMIT 1
            """).WithParameter("serviceId", serviceId).WithParameter("startsAt", startsAt)
            .GetSingleOrDefaultAsync<decimal?>(cancellationToken);
        var plan = CalendarSettlementRules.Create(false, startsAt, fallbackPrice, sources);
        if (plan.IsFailure) return plan.Error;

        await InsertResult(tx, meetingId, clientId, status, plan.Value.Amount, plan.Value.DebtAmount,
            now, resultId, commandId, cancellationToken);
        for (var index = 0; index < plan.Value.Allocations.Count; index++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var allocation = plan.Value.Allocations[index];
            await tx.Query("""
                INSERT INTO public.calendar_result_allocations(result_id,ordinal,source_kind,source_id,amount,unit_price)
                VALUES (@resultId,@ordinal,@kind,@sourceId,@amount,@unitPrice)
                """).WithParameter("resultId", resultId).WithParameter("ordinal", index)
                .WithParameter("kind", allocation.Kind).WithParameter("sourceId", allocation.Id)
                .WithParameter("amount", allocation.Amount).WithParameter("unitPrice", allocation.UnitPrice)
                .ExecuteAsync(cancellationToken);
        }
        return new CalendarSettlementApplication(plan.Value.Amount, plan.Value.DebtAmount);
    }

    private static Task InsertResult(DatabaseTransaction tx, Guid meetingId, Guid clientId, string status,
        decimal amount, decimal debtAmount, DateTimeOffset recordedAt, Guid resultId, Guid commandId,
        CancellationToken cancellationToken) => tx.Query("""
            INSERT INTO public.calendar_results(id,meeting_id,client_id,status,amount,debt_amount,recorded_at,command_id)
            VALUES (@id,@meetingId,@clientId,@status,@amount,@debtAmount,@recordedAt,@commandId)
            """).WithParameter("id", resultId).WithParameter("meetingId", meetingId)
            .WithParameter("clientId", clientId).WithParameter("status", status).WithParameter("amount", amount)
            .WithParameter("debtAmount", debtAmount).WithParameter("recordedAt", recordedAt)
            .WithParameter("commandId", commandId).ExecuteAsync(cancellationToken);

    private static DateTimeOffset Utc(DateTime value) => new(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);
    private static ErrorList Error(DomainError error, string? field = null) => ErrorList.Single(error, field);
    private sealed record MeetingRow(Guid ServiceId, bool IsConsultation);
}
