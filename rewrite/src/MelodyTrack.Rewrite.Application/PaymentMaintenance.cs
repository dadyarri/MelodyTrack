using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

public sealed record PaymentEditorItem(Guid Id, int Version, Guid ClientId, string ClientName,
    Guid ServiceId, string ServiceName, int? Quantity, decimal? UnitPrice, decimal Amount,
    DateTimeOffset PaidAt, string? Comment)
{
    public override string ToString() => nameof(PaymentEditorItem);
}
public sealed record PaymentEditorClientOption(Guid Id, string Name)
{
    public override string ToString() => nameof(PaymentEditorClientOption);
}
public sealed record PaymentEditorServiceOption(Guid Id, string Name);
public sealed record PaymentPriceQuote(Guid ServiceId, DateTimeOffset PaidAt, decimal? UnitPrice);
public sealed record PaymentEditOptions(PaymentEditorItem Payment,
    IReadOnlyList<PaymentEditorClientOption> ClientOptions, bool ClientOptionsHasMore,
    IReadOnlyList<PaymentEditorServiceOption> Services, PaymentPriceQuote? Quote)
{
    public IReadOnlyList<PaymentServicePrice> PriceHistory { get; init; } = [];
    public override string ToString() => nameof(PaymentEditOptions);
}
public sealed record PaymentCorrection(Guid ClientId, Guid ServiceId, int? Quantity,
    DateTimeOffset PaidAt, string? Comment, decimal? ExpectedUnitPrice)
{
    public override string ToString() => nameof(PaymentCorrection);
}
public sealed record PaymentMutationReceipt(Guid Id, int Version, decimal Amount, decimal? UnitPrice,
    int? Quantity, Guid ClientId, Guid ServiceId, DateTimeOffset PaidAt);

public interface IPaymentMaintenanceStore
{
    Task<Result<PaymentEditOptions, ErrorList>> ReadEditOptionsAsync(Guid paymentId, StaffId staffId,
        string? clientQuery, Guid? serviceId, DateTimeOffset? paidAt, CancellationToken cancellationToken);
    Task<Result<PaymentMutationReceipt, ErrorList>> CorrectAsync(Guid paymentId, Guid commandId,
        int expectedVersion, PaymentCorrection correction, StaffId staffId, CancellationToken cancellationToken);
    Task<Result<PaymentMutationReceipt, ErrorList>> DeleteAsync(Guid paymentId, Guid commandId,
        int expectedVersion, StaffId staffId, CancellationToken cancellationToken);
}

public sealed class PaymentMaintenanceService(IPaymentMaintenanceStore store)
{
    public async Task<Result<PaymentEditOptions, OperationError>> ReadEditOptionsAsync(Guid paymentId,
        string? clientQuery, Guid? serviceId, DateTimeOffset? paidAt, Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (paymentId == Guid.Empty || actor is not Actor.Staff { Permissions: { } permissions } staff
            || actor.Validate().IsFailure
            || permissions.For(StaffPermission.PaymentCorrect) is not { Allowed: true, DataScope: PermissionDataScope.Available }
            || permissions.For(StaffPermission.FinanceRead) is not
                { Allowed: true, DataScope: PermissionDataScope.Available, TimeScope: PermissionTimeScope.Any })
            return new OperationError.Forbidden();
        if (clientQuery?.Length > 100) return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "q"));
        if (serviceId == Guid.Empty) return new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty(), "serviceId"));
        var result = await store.ReadEditOptionsAsync(paymentId, staff.Id, clientQuery?.Trim(), serviceId,
            paidAt?.ToUniversalTime(), cancellationToken);
        return result.IsSuccess ? result.Value : Map(result.Error);
    }

    public async Task<Result<PaymentMutationReceipt, OperationError>> CorrectAsync(Guid paymentId, Guid commandId,
        int expectedVersion, PaymentCorrection correction, Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (paymentId == Guid.Empty || commandId == Guid.Empty || correction.ClientId == Guid.Empty || correction.ServiceId == Guid.Empty)
            return new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty()));
        if (expectedVersion < 1) return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "expectedVersion"));
        if (correction.Quantity is <= 0) return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "quantity"));
        if (actor is not Actor.Staff { Permissions: { } permissions } staff || actor.Validate().IsFailure
            || permissions.For(StaffPermission.PaymentCorrect) is not { Allowed: true, DataScope: PermissionDataScope.Available })
            return new OperationError.Forbidden();
        var result = await store.CorrectAsync(paymentId, commandId, expectedVersion,
            correction with { PaidAt = correction.PaidAt.ToUniversalTime(), Comment = correction.Comment?.Trim() }, staff.Id,
            cancellationToken);
        return result.IsSuccess ? result.Value : Map(result.Error);
    }

    public async Task<Result<PaymentMutationReceipt, OperationError>> DeleteAsync(Guid paymentId, Guid commandId,
        int expectedVersion, Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (paymentId == Guid.Empty || commandId == Guid.Empty)
            return new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty()));
        if (expectedVersion < 1) return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "expectedVersion"));
        if (actor is not Actor.Staff { Permissions: { } permissions } staff || actor.Validate().IsFailure
            || permissions.For(StaffPermission.PaymentDelete) is not { Allowed: true, DataScope: PermissionDataScope.Available })
            return new OperationError.Forbidden();
        var result = await store.DeleteAsync(paymentId, commandId, expectedVersion, staff.Id, cancellationToken);
        return result.IsSuccess ? result.Value : Map(result.Error);
    }

    private static OperationError Map(ErrorList errors)
    {
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        if (errors.Issues.Any(issue => issue.Error is ModelError.InvalidValue or IdentifierError.Empty
                or CatalogueError.Required)) return new OperationError.Validation(errors);
        return new OperationError.Conflict(errors);
    }
}
