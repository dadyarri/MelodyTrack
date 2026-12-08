using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

public sealed record BalanceTransferCommand(Guid CommandId, Guid ClientId, Guid SourceServiceId,
    Guid TargetServiceId, int? Quantity, decimal? ExpectedUnitPrice, string? Comment, StaffId AuthorId,
    byte[] Fingerprint, Guid? TargetClientId = null, decimal? CustomAmount = null)
{
    public override string ToString() => nameof(BalanceTransferCommand);
}

public sealed record BalanceTransferSource(Guid ServiceId, string ServiceName, decimal Amount)
{
    public override string ToString() => nameof(BalanceTransferSource);
}
public sealed record BalanceTransferTarget(Guid ServiceId, string ServiceName, decimal UnitPrice)
{
    public override string ToString() => nameof(BalanceTransferTarget);
}
public sealed record BalanceTransferEntry(Guid Id, Guid ClientId, string SourceClientName, Guid SourceServiceId,
    string SourceServiceName, Guid TargetClientId, string TargetClientName, Guid TargetServiceId,
    string TargetServiceName, int? Quantity, decimal? UnitPrice, decimal? CustomAmount, decimal Amount,
    DateTimeOffset TransferredAt, string? Comment)
{
    public override string ToString() => nameof(BalanceTransferEntry);
}
public sealed record BalanceTransferOptions(IReadOnlyList<BalanceTransferSource> Sources,
    IReadOnlyList<BalanceTransferTarget> Targets, IReadOnlyList<BalanceTransferEntry> Transfers)
{
    public override string ToString() => nameof(BalanceTransferOptions);
}

public interface IBalanceTransferStore
{
    Task<Result<BalanceTransferOptions, ErrorList>> ReadOptionsAsync(Guid clientId, StaffId readerId, CancellationToken token);
    Task<Result<BalanceTransferEntry, ErrorList>> CreateAsync(BalanceTransferCommand command, CancellationToken token);
}

public sealed class BalanceTransferService(IBalanceTransferStore store)
{
    private static bool Has(Actor actor, StaffPermission permission, bool financeRead = false) =>
        actor is Actor.Staff { Permissions: { } permissions } && actor.Validate().IsSuccess
        && permissions.For(permission) is { Allowed: true, DataScope: PermissionDataScope.Available }
        && (!financeRead || permissions.For(StaffPermission.FinanceRead) is
            { Allowed: true, DataScope: PermissionDataScope.Available, TimeScope: PermissionTimeScope.Any });

    public async Task<Result<BalanceTransferOptions, OperationError>> ReadOptionsAsync(
        Guid clientId, Actor actor, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (clientId == Guid.Empty) return new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty(), "clientId"));
        if (!Has(actor, StaffPermission.BalanceTransfer, financeRead: true) || actor is not Actor.Staff staff)
            return new OperationError.Forbidden();
        var result = await store.ReadOptionsAsync(clientId, staff.Id, token);
        return result.IsSuccess ? result.Value : Map(result.Error);
    }

    public async Task<Result<BalanceTransferEntry, OperationError>> CreateAsync(Guid clientId,
        Guid commandId, Guid sourceServiceId, Guid targetServiceId, int? quantity,
        decimal? expectedUnitPrice, string? comment, Actor actor, CancellationToken token,
        Guid? targetClientId = null, decimal? customAmount = null)
    {
        token.ThrowIfCancellationRequested();
        var actualTargetClientId = targetClientId ?? clientId;
        if (clientId == Guid.Empty || commandId == Guid.Empty || sourceServiceId == Guid.Empty || targetServiceId == Guid.Empty
            || actualTargetClientId == Guid.Empty)
            return new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty()));
        var quantityMode = quantity is not null && expectedUnitPrice is not null && customAmount is null;
        var amountMode = quantity is null && expectedUnitPrice is null && customAmount is not null;
        if (!quantityMode && !amountMode)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "amount"));
        if (quantityMode)
        {
            if (quantity is not { } requestedQuantity || requestedQuantity <= 0
                || expectedUnitPrice is not { } requestedUnitPrice)
                return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "quantity"));
            var amount = BalanceTransferRules.CalculateAmount(requestedQuantity, requestedUnitPrice);
            if (amount.IsFailure) return new OperationError.Validation(amount.Error);
        }
        else if (customAmount is not { } requestedAmount || requestedAmount <= 0
            || requestedAmount > 999999999999.99m || decimal.Round(requestedAmount, 2) != requestedAmount)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "customAmount"));
        if (sourceServiceId == targetServiceId && actualTargetClientId == clientId)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "targetServiceId"));
        if (!Has(actor, StaffPermission.BalanceTransfer, financeRead: true) || actor is not Actor.Staff staff)
            return new OperationError.Forbidden();
        var normalizedComment = comment?.Trim();
        // Preserve the original JSON fingerprint for existing offline commands replayed after upgrade.
        var fingerprintPayload = actualTargetClientId == clientId && customAmount is null
            ? JsonSerializer.SerializeToUtf8Bytes(new { clientId, sourceServiceId, targetServiceId, quantity, expectedUnitPrice,
                comment = normalizedComment })
            : JsonSerializer.SerializeToUtf8Bytes(new { clientId, sourceServiceId, targetServiceId, quantity, expectedUnitPrice,
                targetClientId = actualTargetClientId, customAmount, comment = normalizedComment });
        var fingerprint = SHA256.HashData(fingerprintPayload);
        var command = new BalanceTransferCommand(commandId, clientId, sourceServiceId, targetServiceId,
            quantity, expectedUnitPrice, normalizedComment, staff.Id, fingerprint, actualTargetClientId, customAmount);
        var result = await store.CreateAsync(command, token);
        return result.IsSuccess ? result.Value : Map(result.Error);
    }

    private static OperationError Map(ErrorList errors)
    {
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        if (errors.Issues.Any(issue => issue.Error is ModelError.Duplicate or ModelError.InvalidState
            or FinanceError.PriceChanged or FinanceError.InsufficientBalance))
            return new OperationError.Conflict(errors);
        return new OperationError.Validation(errors);
    }
}
