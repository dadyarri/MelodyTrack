using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>Bounded pagination for a client's payment history.</summary>
/// <param name="Page">One-based page number.</param>
/// <param name="PageSize">Number of rows, from 1 through 100.</param>
public sealed record ClientPaymentsQuery(int Page = 1, int PageSize = 10)
{
    /// <summary>Validates pagination bounds.</summary>
    public UnitResult<ErrorList> Validate()
    {
        var errors = new ErrorListBuilder();
        if (Page < 1) errors.Add(new ModelError.InvalidValue(), "page");
        if (PageSize is < 1 or > 100) errors.Add(new ModelError.InvalidValue(), "pageSize");
        return errors.ToResult();
    }
}

/// <summary>A persisted payment row displayed in a client's history.</summary>
/// <param name="Id">Payment ID.</param>
/// <param name="ClientId">Owning client ID.</param>
/// <param name="ServiceId">Service ID.</param>
/// <param name="ServiceName">Current service name, including archived services.</param>
/// <param name="Quantity">Purchased quantity; null until missing legacy conditions have been reconstructed.</param>
/// <param name="UnitPrice">Recorded unit price; null until missing legacy conditions have been reconstructed.</param>
/// <param name="Amount">Recorded total amount.</param>
/// <param name="PaidAt">Payment time in UTC.</param>
/// <param name="Comment">Decrypted comment after authorization.</param>
public sealed record ClientPaymentEntry(
    Guid Id,
    Guid ClientId,
    Guid ServiceId,
    string ServiceName,
    int? Quantity,
    decimal? UnitPrice,
    decimal Amount,
    DateTimeOffset PaidAt,
    string? Comment)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(ClientPaymentEntry);
}

/// <summary>A page of persisted client payments with an explicit history completeness indicator.</summary>
/// <param name="Items">Payments on the requested page.</param>
/// <param name="Page">One-based page number.</param>
/// <param name="PageSize">Requested bounded page size.</param>
/// <param name="TotalCount">Number of persisted payment rows.</param>
/// <param name="TotalPages">Number of pages.</param>
/// <param name="HistoryIsComplete">Whether rewrite provenance proves the client's full history is represented.</param>
public sealed record ClientPaymentsPage(IReadOnlyList<ClientPaymentEntry> Items, int Page, int PageSize,
    int TotalCount, int TotalPages, bool HistoryIsComplete)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(ClientPaymentsPage);
}

/// <summary>An active service available for a payment at the selected price date.</summary>
/// <param name="Id">Service ID.</param>
/// <param name="Name">Current service name.</param>
/// <param name="UnitPrice">Known positive price at the selected date.</param>
public sealed record PaymentOption(Guid Id, string Name, decimal UnitPrice)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentOption);
}

/// <summary>Payment options quoted for a specific UTC payment time.</summary>
/// <param name="PaidAt">Normalized quote time in UTC.</param>
/// <param name="Services">Services with known positive prices for the quote time.</param>
public sealed record PaymentOptions(DateTimeOffset PaidAt, IReadOnlyList<PaymentOption> Services)
{
    /// <summary>Known service tariff periods for offline quoting.</summary>
    public IReadOnlyList<PaymentServicePrice> PriceHistory { get; init; } = [];
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentOptions);
}

/// <summary>A service tariff period available for offline payment quoting.</summary>
/// <param name="ServiceId">Service ID.</param><param name="ServiceName">Current service name.</param>
/// <param name="EffectiveFrom">Inclusive UTC start.</param><param name="Amount">Price until the next period.</param>
public sealed record PaymentServicePrice(Guid ServiceId, string ServiceName, DateTimeOffset EffectiveFrom, decimal Amount);

/// <summary>Persistence contract for reading client payment history and quote options.</summary>
public interface IClientPaymentsReadStore
{
    /// <summary>Reads a bounded page and proves whether the client's history is complete.</summary>
    /// <param name="clientId">Client whose payments are requested.</param>
    /// <param name="readerId">Staff member whose current finance-read permission is checked transactionally.</param>
    /// <param name="query">Validated pagination.</param>
    /// <param name="cancellationToken">Cancels pending storage operations.</param>
    /// <returns>The requested page or a safe domain error.</returns>
    Task<Result<ClientPaymentsPage, ErrorList>> ReadAsync(ClientId clientId, StaffId readerId,
        ClientPaymentsQuery query, CancellationToken cancellationToken);

    /// <summary>Reads active payment services at a date after checking current payment-record permission.</summary>
    /// <param name="clientId">Client for whom payment options are requested.</param>
    /// <param name="readerId">Staff member whose current payment-record permission is checked transactionally.</param>
    /// <param name="paidAt">Requested payment time, or null to use database time.</param>
    /// <param name="cancellationToken">Cancels pending storage operations.</param>
    /// <returns>Options and their normalized quote time, or a safe domain error.</returns>
    Task<Result<PaymentOptions, ErrorList>> ReadOptionsAsync(ClientId clientId, StaffId readerId,
        DateTimeOffset? paidAt, CancellationToken cancellationToken);

    /// <summary>Reads payment options without associating them with a client.</summary>
    /// <param name="readerId">Staff member whose current payment-record permission is checked transactionally.</param>
    /// <param name="paidAt">Requested payment time, or null to use database time.</param>
    /// <param name="cancellationToken">Cancels pending storage operations.</param>
    /// <returns>Options and their normalized quote time, or a safe domain error.</returns>
    Task<Result<PaymentOptions, ErrorList>> ReadCreateOptionsAsync(StaffId readerId,
        DateTimeOffset? paidAt, CancellationToken cancellationToken) =>
        Task.FromResult(Result.Failure<PaymentOptions, ErrorList>(ErrorList.Single(new ModelError.Forbidden())));
}

/// <summary>Authorizes and coordinates client payment-history and payment-option reads.</summary>
/// <param name="store">Persistence implementation for the reads.</param>
public sealed class ClientPaymentsReadService(IClientPaymentsReadStore store)
{
    /// <summary>Reads payment options after validating the actor and selected quote date.</summary>
    /// <param name="clientId">Client for whom options are requested.</param>
    /// <param name="paidAt">Optional payment time for pricing.</param>
    /// <param name="actor">Current staff actor.</param>
    /// <param name="cancellationToken">Cancels the operation before storage access.</param>
    /// <returns>Payment options or an operation error.</returns>
    public async Task<Result<PaymentOptions, OperationError>> ReadOptionsAsync(ClientId clientId,
        DateTimeOffset? paidAt, Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (clientId.Value == Guid.Empty || actor is not Actor.Staff { Permissions: { } permissions } staff
            || actor.Validate().IsFailure
            || permissions.For(StaffPermission.PaymentRecord) is not
                { Allowed: true, DataScope: PermissionDataScope.Available })
            return new OperationError.Forbidden();
        var result = await store.ReadOptionsAsync(clientId, staff.Id, paidAt, cancellationToken);
        if (result.IsSuccess) return result.Value;
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        return new OperationError.Conflict(result.Error);
    }

    /// <summary>Reads payment options for the standalone payment form.</summary>
    /// <param name="paidAt">Optional payment time for pricing.</param>
    /// <param name="actor">Current staff actor.</param>
    /// <param name="cancellationToken">Cancels the operation before storage access.</param>
    /// <returns>Payment options or an operation error.</returns>
    public async Task<Result<PaymentOptions, OperationError>> ReadCreateOptionsAsync(DateTimeOffset? paidAt,
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff { Permissions: { } permissions } staff
            || actor.Validate().IsFailure
            || permissions.For(StaffPermission.PaymentRecord) is not
                { Allowed: true, DataScope: PermissionDataScope.Available })
            return new OperationError.Forbidden();
        var result = await store.ReadCreateOptionsAsync(staff.Id, paidAt, cancellationToken);
        if (result.IsSuccess) return result.Value;
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        return new OperationError.Conflict(result.Error);
    }

    /// <summary>Reads one bounded page of a client's payment history.</summary>
    /// <param name="clientId">Client whose history is requested.</param>
    /// <param name="query">Pagination request.</param>
    /// <param name="actor">Current staff actor.</param>
    /// <param name="cancellationToken">Cancels the operation before storage access.</param>
    /// <returns>Payments page or an operation error.</returns>
    public async Task<Result<ClientPaymentsPage, OperationError>> ReadAsync(ClientId clientId,
        ClientPaymentsQuery query, Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (clientId.Value == Guid.Empty || actor is not Actor.Staff { Permissions: { } permissions } staff
            || actor.Validate().IsFailure
            || permissions.For(StaffPermission.FinanceRead) is not
                { Allowed: true, DataScope: PermissionDataScope.Available, TimeScope: PermissionTimeScope.Any })
            return new OperationError.Forbidden();

        var valid = query.Validate();
        if (valid.IsFailure) return new OperationError.Validation(valid.Error);
        var result = await store.ReadAsync(clientId, staff.Id, query, cancellationToken);
        if (result.IsSuccess) return result.Value;
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        return new OperationError.Conflict(result.Error);
    }
}
