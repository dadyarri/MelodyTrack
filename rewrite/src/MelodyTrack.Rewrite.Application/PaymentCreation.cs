using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application.Operations;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

public sealed record NewPaymentValues(ServiceId ServiceId, int Quantity, decimal ExpectedUnitPrice,
    DateTimeOffset? PaidAt, string? Comment)
{
    public override string ToString() => nameof(NewPaymentValues);
}

public sealed record PaymentCreationCommand(Guid Id, ClientId ClientId, StaffId AuthorId,
    NewPaymentValues Values, byte[] Fingerprint)
{
    public override string ToString() => nameof(PaymentCreationCommand);
}

/// <summary>A locked snapshot with explicit completeness; incomplete history must be rejected before using payment or settlement collections.</summary>
public sealed record PaymentCreationSnapshot(Service Service, bool ClientIsArchived, bool HistoryIsComplete,
    IReadOnlyList<Payment> Payments, IReadOnlyList<AppointmentSettlement> Settlements,
    DateTimeOffset Now, DateTimeOffset PaidAt);

/// <summary>Runs the decision and persists its result, author and repeat receipt in one transaction.</summary>
public interface IPaymentCreationStore
{
    Task<Result<Payment, ErrorList>> CreateAsync(PaymentCreationCommand command,
        Func<PaymentCreationSnapshot, Result<Payment, ErrorList>> decide, CancellationToken cancellationToken);
}

/// <summary>Creates ordinary payments only when the service history is complete and has no outstanding debt.</summary>
public sealed class PaymentCreationService(IPaymentCreationStore store, TimeProvider clock)
{
    public async Task<Result<Payment, OperationError>> CreateAsync(Guid commandId, ClientId clientId,
        NewPaymentValues values, Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var now = clock.GetUtcNow();
        if (actor.Validate().IsFailure || !actor.HasPermission(StaffPermission.PaymentRecord, recordAt: now, now: now))
            return new OperationError.Forbidden();
        if (commandId == Guid.Empty || clientId.Value == Guid.Empty || values.ServiceId.Value == Guid.Empty)
            return new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty()));
        if (values.Quantity <= 0)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "quantity"));
        var money = Money.Create(values.ExpectedUnitPrice);
        if (money.IsFailure) return new OperationError.Validation(money.Error);
        var normalized = values with { PaidAt = values.PaidAt?.ToUniversalTime() };
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { clientId, values = normalized }));
        var command = new PaymentCreationCommand(commandId, clientId, ((Actor.Staff)actor).Id, normalized, fingerprint);
        var result = await store.CreateAsync(command, snapshot => Decide(command, snapshot, actor), cancellationToken);
        return result.IsSuccess ? result.Value : MapError(result.Error);
    }

    private static Result<Payment, ErrorList> Decide(PaymentCreationCommand command, PaymentCreationSnapshot snapshot, Actor actor)
    {
        if (snapshot.Service.Id != command.Values.ServiceId)
            return ErrorList.Single(new ModelError.InvalidState(), "serviceId");
        if (snapshot.ClientIsArchived)
            return ErrorList.Single(new FinanceError.ClientArchived(), "clientId");
        if (!snapshot.HistoryIsComplete)
            return ErrorList.Single(new FinanceError.HistoryIncomplete(), "clientId");
        var validation = PaymentSnapshotRules.Validate(command.ClientId, snapshot.Service.Id, snapshot.Payments, snapshot.Settlements);
        if (validation.IsFailure) return validation.Error;
        var covered = snapshot.Payments.Where(payment => payment.ClientId == command.ClientId
                && payment.Conditions?.ServiceId == snapshot.Service.Id)
            .SelectMany(payment => payment.DebtCoverage).Select(coverage => coverage.SettlementId).ToHashSet();
        if (snapshot.Settlements.Any(settlement => settlement.ClientId == command.ClientId
            && settlement.ServiceId == snapshot.Service.Id && !settlement.IsReversed && !covered.Contains(settlement.Id)
            && settlement.Source is SettlementSource.Uncovered { Amount.Amount: > 0 }))
            return ErrorList.Single(new FinanceError.ExistingDebt(), "serviceId");
        if (snapshot.Service.PriceAt(snapshot.PaidAt) is { } price && price != command.Values.ExpectedUnitPrice)
            return ErrorList.Single(new FinanceError.PriceChanged(), "expectedUnitPrice");
        return PaymentOperations.Create(new(command.Id), command.ClientId, snapshot.Service, command.Values.Quantity,
            snapshot.PaidAt, snapshot.Now, command.Values.Comment, null, snapshot.Payments, snapshot.Settlements, actor);
    }

    private static OperationError MapError(ErrorList errors)
    {
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        if (errors.Issues.Any(issue => issue.Error is ModelError.InvalidState or ModelError.Duplicate
            or ModelError.DecisionRequired or FinanceError.HistoryIncomplete or FinanceError.ExistingDebt
            or FinanceError.PriceChanged or FinanceError.ClientArchived or FinanceError.InconsistentSettlement))
            return new OperationError.Conflict(errors);
        return new OperationError.Validation(errors);
    }
}
