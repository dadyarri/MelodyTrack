using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>Filters and ordering for the shared payment history.</summary>
/// <param name="Query">Optional client full-name search.</param><param name="ClientId">Optional client filter.</param>
/// <param name="ServiceId">Optional service filter.</param><param name="From">Inclusive Moscow start date.</param>
/// <param name="To">Inclusive Moscow end date.</param><param name="Sort">Sort keys in priority order.</param>
/// <param name="Page">One-based page number.</param><param name="PageSize">Number of rows from 1 through 100.</param>
public sealed record PaymentHistoryQuery(string? Query, Guid? ClientId, Guid? ServiceId, DateOnly? From, DateOnly? To,
    IReadOnlyList<PaymentSort> Sort, int Page = 1, int PageSize = 10)
{
    /// <summary>Checks the bounded query values.</summary>
    public UnitResult<ErrorList> Validate()
    {
        var errors = new ErrorListBuilder();
        if (Query?.Length > 200) errors.Add(new ModelError.InvalidValue(), "q");
        if (ClientId == Guid.Empty) errors.Add(new ModelError.InvalidValue(), "clientId");
        if (ServiceId == Guid.Empty) errors.Add(new ModelError.InvalidValue(), "serviceId");
        if (From is { } from && To is { } to && from > to) errors.Add(new ModelError.InvalidValue(), "from");
        if (From is { } start && SchoolTime.At(start, TimeOnly.MinValue).IsFailure)
            errors.Add(new ModelError.InvalidValue(), "from");
        if (To is { } end && end != DateOnly.MaxValue && SchoolTime.At(end.AddDays(1), TimeOnly.MinValue).IsFailure)
            errors.Add(new ModelError.InvalidValue(), "to");
        if (Page < 1) errors.Add(new ModelError.InvalidValue(), "page");
        if (PageSize is < 1 or > 100) errors.Add(new ModelError.InvalidValue(), "pageSize");
        if (Sort.Any(item => !Enum.IsDefined(item.Field) || !Enum.IsDefined(item.Direction)))
            errors.Add(new ModelError.InvalidValue(), "sort");
        return errors.ToResult();
    }
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryQuery);
}

/// <summary>A sort key and direction.</summary>
/// <param name="Field">Payment field.</param><param name="Direction">Sort direction.</param>
public sealed record PaymentSort(PaymentSortField Field, PaymentSortDirection Direction);
/// <summary>Fields supported by payment history sorting.</summary>
public enum PaymentSortField
{
    /// <summary>Payment date.</summary>
    PaidAt,
    /// <summary>Payment amount.</summary>
    Amount,
    /// <summary>Client full name.</summary>
    ClientName,
    /// <summary>Service name.</summary>
    ServiceName
}
/// <summary>Sort direction.</summary>
public enum PaymentSortDirection
{
    /// <summary>Ascending order.</summary>
    Ascending,
    /// <summary>Descending order.</summary>
    Descending
}

/// <summary>A payment with current client and service names.</summary>
/// <param name="Id">Payment ID.</param><param name="ClientId">Owning client ID.</param><param name="ClientName">Current client name.</param>
/// <param name="ServiceId">Service ID.</param><param name="ServiceName">Current service name.</param><param name="Quantity">Known quantity.</param>
/// <param name="UnitPrice">Known unit price.</param><param name="Amount">Recorded payment amount.</param>
/// <param name="PaidAt">UTC payment time.</param><param name="Comment">Decrypted comment after authorization.</param>
public sealed record PaymentHistoryEntry(Guid Id, Guid ClientId, string ClientName, Guid ServiceId, string ServiceName,
    int? Quantity, decimal? UnitPrice, decimal Amount, DateTimeOffset PaidAt, string? Comment)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryEntry);
}
/// <summary>A page from the shared payment history.</summary>
/// <param name="Items">Payment rows on the page.</param><param name="Page">One-based page number.</param>
/// <param name="PageSize">Requested page size.</param><param name="TotalCount">Filtered row count.</param><param name="TotalPages">Number of pages.</param>
public sealed record PaymentHistoryPage(IReadOnlyList<PaymentHistoryEntry> Items, int Page, int PageSize,
    int TotalCount, int TotalPages)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryPage);
}
/// <summary>A service used by at least one payment.</summary>
/// <param name="Id">Service ID.</param><param name="Name">Current service name.</param>
public sealed record PaymentHistoryServiceOption(Guid Id, string Name);
/// <summary>Available payment history filter options.</summary>
/// <param name="Services">Services used in payments.</param>
public sealed record PaymentHistoryOptions(IReadOnlyList<PaymentHistoryServiceOption> Services);
/// <summary>Balance for one service.</summary>
/// <param name="ServiceId">Service ID.</param><param name="ServiceName">Current service name.</param><param name="Amount">Balance for this service.</param>
public sealed record ServiceFinancialBalance(Guid ServiceId, string ServiceName, decimal Amount);
/// <summary>Balance and completeness for one client.</summary>
/// <param name="ClientId">Client ID.</param><param name="Amount">Balance, or null when history is incomplete.</param>
/// <param name="HistoryIsComplete">Whether completeness is proven.</param><param name="Services">Per-service balances.</param>
public sealed record ClientFinancialBalance(Guid ClientId, decimal? Amount, bool HistoryIsComplete,
    IReadOnlyList<ServiceFinancialBalance> Services);
/// <summary>Balances for the requested existing clients.</summary>
/// <param name="Items">Existing requested clients.</param>
public sealed record ClientBalancesResponse(IReadOnlyList<ClientFinancialBalance> Items);

/// <summary>Persistence contract for authorized finance reads.</summary>
public interface IFinanceReadStore
{
    /// <summary>Reads the filtered and paged payment history.</summary>
    Task<Result<PaymentHistoryPage, ErrorList>> ReadPaymentsAsync(PaymentHistoryQuery query, StaffId readerId, CancellationToken cancellationToken);
    /// <summary>Reads services referenced by payments.</summary>
    Task<Result<PaymentHistoryOptions, ErrorList>> ReadOptionsAsync(StaffId readerId, CancellationToken cancellationToken);
    /// <summary>Reads balances for existing clients among the supplied IDs.</summary>
    Task<Result<ClientBalancesResponse, ErrorList>> ReadBalancesAsync(IReadOnlyList<Guid> clientIds, StaffId readerId, CancellationToken cancellationToken);
}

/// <summary>Validates actor permissions and coordinates shared finance reads.</summary>
public sealed class FinanceReadService(IFinanceReadStore store)
{
    private static bool CanRead(Actor actor) => actor is Actor.Staff { Permissions: { } p } staff &&
        staff.Validate().IsSuccess && p.For(StaffPermission.FinanceRead) is
            { Allowed: true, DataScope: PermissionDataScope.Available, TimeScope: PermissionTimeScope.Any };

    /// <summary>Reads payment history.</summary>
    public async Task<Result<PaymentHistoryPage, OperationError>> ReadPaymentsAsync(PaymentHistoryQuery query, Actor actor, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!CanRead(actor) || actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var valid = query.Validate();
        if (valid.IsFailure) return new OperationError.Validation(valid.Error);
        var result = await store.ReadPaymentsAsync(query, staff.Id, token);
        return result.IsSuccess ? result.Value : Error(result.Error);
    }
    /// <summary>Reads payment filter options.</summary>
    public async Task<Result<PaymentHistoryOptions, OperationError>> ReadOptionsAsync(Actor actor, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!CanRead(actor) || actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var result = await store.ReadOptionsAsync(staff.Id, token);
        return result.IsSuccess ? result.Value : Error(result.Error);
    }
    /// <summary>Reads up to 100 client balances.</summary>
    public async Task<Result<ClientBalancesResponse, OperationError>> ReadBalancesAsync(IReadOnlyList<Guid> ids, Actor actor, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!CanRead(actor) || actor is not Actor.Staff staff) return new OperationError.Forbidden();
        if (ids.Count is < 1 or > 100 || ids.Any(id => id == Guid.Empty) || ids.Distinct().Count() != ids.Count)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "clientIds"));
        var result = await store.ReadBalancesAsync(ids, staff.Id, token);
        return result.IsSuccess ? result.Value : Error(result.Error);
    }
    private static OperationError Error(ErrorList errors) => errors.Issues.Any(x => x.Error is ModelError.Forbidden)
        ? new OperationError.Forbidden() : new OperationError.Conflict(errors);
}
