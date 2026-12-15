using System.Globalization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.HttpResults;

namespace MelodyTrack.Rewrite.Api;

public static class AuditEndpoints
{
    public static IEndpointRouteBuilder MapAuditEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/api/audit", ReadAsync).WithName("GetAuditEntries")
            .RequireAuthorization(new AuthorizationPolicyBuilder(StaffAuthentication.SchemeName)
                .RequireAuthenticatedUser().AddRequirements(new StaffAccessRequirement(
                    AllowedRoles: [StaffRole.Superuser])).Build())
            .ProducesProblem(400).Produces(401).Produces(403);
        return endpoints;
    }

    private static async Task<Results<Ok<AuditPageResponse>, ProblemHttpResult, ForbidHttpResult>> ReadAsync(
        string? from, string? to, string? module, string? action, int? page, int? pageSize,
        CurrentStaff staff, IAuditReadStore store, HttpContext context, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var currentPage = page ?? 1;
        var size = pageSize ?? 20;
        if (currentPage < 1 || size is < 1 or > 100
            || !TryBoundary(from, false, out var start) || !TryBoundary(to, true, out var end) || start >= end
            || module is not null && !AuditPresentation.Modules.Any(option => option.Code == module)
            || action is not null && !AuditPresentation.Actions.Any(option =>
                option.Code == action && (module is null || option.Module == module)))
            return TypedResults.Problem(statusCode: 400, title: "Проверьте период и фильтры журнала аудита.");

        var result = await store.ReadAsync(staff.Actor.Id, new(start, end, module, action, currentPage, size), cancellationToken);
        if (result is null) return TypedResults.Forbid();

        return TypedResults.Ok(new AuditPageResponse(result.Entries.Select(AuditPresentation.Describe).ToArray(),
            currentPage, size, result.Total, AuditPresentation.Modules, AuditPresentation.Actions));
    }

    private static bool TryBoundary(string? value, bool inclusiveEnd, out DateTimeOffset? boundary)
    {
        boundary = null;
        if (value is null) return true;
        if (!DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
            || inclusiveEnd && date == DateOnly.MaxValue) return false;
        var instant = SchoolTime.At(inclusiveEnd ? date.AddDays(1) : date, TimeOnly.MinValue);
        if (instant.IsFailure) return false;
        boundary = instant.Value;
        return true;
    }
}

public sealed record AuditPageResponse(IReadOnlyList<AuditEntryResponse> Items, int Page, int PageSize, long Total,
    IReadOnlyList<AuditModuleOption> Modules, IReadOnlyList<AuditActionOption> Actions);
public sealed record AuditModuleOption(string Code, string Label);
public sealed record AuditActionOption(string Code, string Label, string Module);
public sealed record AuditEntryResponse(string Id, string Module, string Action, DateTimeOffset RecordedAt, string Author,
    IReadOnlyList<AuditDetail> Details);
public sealed record AuditDetail(string Label, string? Before, string? After, string? Value);
