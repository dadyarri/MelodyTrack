using System.Globalization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

/// <summary>Query parameters for the shared payment history.</summary>
public sealed class PaymentHistoryRequest
{
    /// <summary>Optional client-name search.</summary>
    [FromQuery(Name = "q")] public string? Q { get; init; }
    /// <summary>Optional client ID.</summary>
    [FromQuery(Name = "clientId")] public Guid? ClientId { get; init; }
    /// <summary>Optional service ID.</summary>
    [FromQuery(Name = "serviceId")] public Guid? ServiceId { get; init; }
    /// <summary>Inclusive Moscow start date in YYYY-MM-DD format.</summary>
    [FromQuery(Name = "from")] public string? From { get; init; }
    /// <summary>Inclusive Moscow end date in YYYY-MM-DD format.</summary>
    [FromQuery(Name = "to")] public string? To { get; init; }
    /// <summary>Comma-separated sort keys.</summary>
    [FromQuery(Name = "sort")] public string? Sort { get; init; }
    /// <summary>One-based page number.</summary>
    [FromQuery(Name = "page")] public int? Page { get; init; }
    /// <summary>Page size from 1 through 100.</summary>
    [FromQuery(Name = "pageSize")] public int? PageSize { get; init; }
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryRequest);
}

/// <summary>A payment history row response.</summary>
/// <param name="Id">Payment ID.</param><param name="ClientId">Owning client ID.</param><param name="ClientName">Current client name.</param>
/// <param name="ServiceId">Service ID.</param><param name="ServiceName">Current service name.</param><param name="Quantity">Known purchased quantity.</param>
/// <param name="UnitPrice">Known unit price.</param><param name="Amount">Recorded amount.</param><param name="PaidAt">Payment time in UTC.</param><param name="Comment">Decrypted comment after authorization.</param>
public sealed record PaymentHistoryEntryResponse(Guid Id, Guid ClientId, string ClientName, Guid ServiceId,
    string ServiceName, int? Quantity, decimal? UnitPrice, decimal Amount, DateTimeOffset PaidAt, string? Comment)
{
    public int Version { get; init; }
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryEntryResponse);
}
/// <summary>A page of payment history.</summary>
/// <param name="Items">Payments on the page.</param><param name="Page">One-based page number.</param><param name="PageSize">Requested page size.</param>
/// <param name="TotalCount">Filtered row count.</param><param name="TotalPages">Number of pages.</param>
public sealed record PaymentHistoryPageResponse(IReadOnlyList<PaymentHistoryEntryResponse> Items, int Page,
    int PageSize, int TotalCount, int TotalPages)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryPageResponse);
}
/// <summary>A service available in payment history filters.</summary>
/// <param name="Id">Service ID.</param><param name="Name">Current service name.</param>
public sealed record PaymentHistoryServiceResponse(Guid Id, string Name)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryServiceResponse);
}
/// <summary>Payment history filter options.</summary>
/// <param name="Services">Services used in payments.</param>
public sealed record PaymentHistoryOptionsResponse(IReadOnlyList<PaymentHistoryServiceResponse> Services)
{
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentHistoryOptionsResponse);
}
/// <summary>Maps endpoints for shared payment history.</summary>
public static class FinanceReadEndpoints
{
    /// <summary>Maps finance read endpoints.</summary>
    /// <param name="endpoints">Route builder.</param>
    /// <returns>The route builder.</returns>
    public static IEndpointRouteBuilder MapFinanceReadEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/api/payments", ReadPaymentsAsync).WithName("GetPaymentHistory")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.FinanceRead));
        endpoints.MapGet("/api/payments/options", ReadOptionsAsync).WithName("GetPaymentHistoryOptions")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.FinanceRead));
        return endpoints;
    }

    private static async Task<Results<Ok<PaymentHistoryPageResponse>, ProblemHttpResult>> ReadPaymentsAsync(
        [AsParameters] PaymentHistoryRequest request, HttpContext context, CurrentStaff current, FinanceReadService service,
        CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        if (!TryDate(request.From, out var from) || !TryDate(request.To, out var to)) return BadRequest("from/to");
        if (!TrySort(request.Sort, out var sort)) return BadRequest("sort");
        var result = await service.ReadPaymentsAsync(new(request.Q, request.ClientId, request.ServiceId, from, to,
            sort, request.Page ?? 1, request.PageSize ?? 10), current.Actor, cancellationToken);
        return result.ToHttpResult(value => TypedResults.Ok(new PaymentHistoryPageResponse(value.Items.Select(x =>
            new PaymentHistoryEntryResponse(x.Id, x.ClientId, x.ClientName, x.ServiceId, x.ServiceName, x.Quantity,
                x.UnitPrice, x.Amount, x.PaidAt, x.Comment) { Version = x.Version }).ToArray(), value.Page, value.PageSize, value.TotalCount, value.TotalPages)),
            issue => new ApiIssue(issue.Error.Code, "Проверьте параметры истории платежей.", issue.Field));
    }

    private static async Task<Results<Ok<PaymentHistoryOptionsResponse>, ProblemHttpResult>> ReadOptionsAsync(
        HttpContext context, CurrentStaff current, FinanceReadService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.ReadOptionsAsync(current.Actor, cancellationToken);
        return result.ToHttpResult(value => TypedResults.Ok(new PaymentHistoryOptionsResponse(value.Services.Select(x =>
            new PaymentHistoryServiceResponse(x.Id, x.Name)).ToArray())),
            issue => new ApiIssue(issue.Error.Code, "Не удалось прочитать услуги платежей.", issue.Field));
    }

    private static bool TryDate(string? value, out DateOnly? date)
    {
        date = null;
        if (value is null) return true;
        if (!DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed)) return false;
        date = parsed;
        return true;
    }
    private static bool TrySort(string? value, out IReadOnlyList<PaymentSort> sort)
    {
        if (value is null) { sort = [new(PaymentSortField.PaidAt, PaymentSortDirection.Descending)]; return true; }
        if (value.Length == 0) { sort = []; return true; }
        var list = new List<PaymentSort>();
        foreach (var item in value.Split(',', StringSplitOptions.TrimEntries))
        {
            var parts = item.Split(':', StringSplitOptions.TrimEntries);
            if (parts.Length != 2 || !Enum.TryParse<PaymentSortField>(parts[0], true, out var field) ||
                !new[] { "paidAt", "amount", "clientName", "serviceName" }.Contains(parts[0], StringComparer.OrdinalIgnoreCase) ||
                (parts[1] is not "asc" and not "desc")) { sort = []; return false; }
            var direction = parts[1] == "asc" ? PaymentSortDirection.Ascending : PaymentSortDirection.Descending;
            list.Add(new(field, direction));
        }
        sort = list;
        return list.Count > 0;
    }
    private static ProblemHttpResult BadRequest(string field) => TypedResults.Problem(new Microsoft.AspNetCore.Mvc.ProblemDetails
    { Status = 400, Title = "Ошибка проверки данных", Extensions = { ["errors"] = new[] { new ApiIssue("model.invalid_value", "Проверьте значение.", field) } } });
}
