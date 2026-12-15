using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

/// <summary>Request body for creating an expense category.</summary>
public sealed record CreateExpenseCategoryRequest(Guid CommandId, Guid Id, string? Name);

/// <summary>Request body for renaming an expense category with expected-state protection.</summary>
public sealed record UpdateExpenseCategoryRequest(Guid CommandId, string? ExpectedName, string? Name);

/// <summary>Request body for deleting an unused expense category.</summary>
public sealed record DeleteExpenseCategoryRequest(Guid CommandId, string? ExpectedName);

/// <summary>Request body for archiving or restoring an expense category with expected-state protection.</summary>
public sealed record ExpenseCategoryArchiveRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] string? ExpectedName,
    [property: JsonRequired] bool ExpectedIsArchived);

/// <summary>HTTP endpoints for expense category catalogue management.</summary>
public static class ExpenseCategoryEndpoints
{
    /// <summary>Maps the expense category catalogue routes.</summary>
    public static IEndpointRouteBuilder MapExpenseCategoryEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/catalogues/expense-categories")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.CataloguesManage));

        Describe(group.MapGet("", ReadAsync).WithName("GetExpenseCategories"));
        Describe(group.MapPost("", CreateAsync).WithName("CreateExpenseCategory"));
        Describe(group.MapPut("/{id:guid}", UpdateAsync).WithName("UpdateExpenseCategory"));
        Describe(group.MapDelete("/{id:guid}", DeleteAsync).WithName("DeleteExpenseCategory"));
        Describe(group.MapPost("/{id:guid}/archive", ArchiveAsync).WithName("ArchiveExpenseCategory"));
        Describe(group.MapPost("/{id:guid}/restore", RestoreAsync).WithName("RestoreExpenseCategory"));
        return endpoints;
    }

    private static void Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

    private static async Task<Results<Ok<IReadOnlyList<ExpenseCategoryEntry>>, ProblemHttpResult>> ReadAsync(
        HttpContext context, CurrentStaff current, ExpenseCategoriesService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadAsync(current.Actor, cancellationToken))
            .ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> CreateAsync(
        [FromBody] CreateExpenseCategoryRequest request, CurrentStaff current,
        ExpenseCategoriesService service, CancellationToken cancellationToken) =>
        (await service.CreateAsync(request.CommandId, request.Id, request.Name, current.Actor, cancellationToken))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> UpdateAsync(
        Guid id, [FromBody] UpdateExpenseCategoryRequest request, CurrentStaff current,
        ExpenseCategoriesService service, CancellationToken cancellationToken) =>
        (await service.RenameAsync(request.CommandId, id, request.ExpectedName, request.Name,
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> DeleteAsync(
        Guid id, [FromBody] DeleteExpenseCategoryRequest request, CurrentStaff current,
        ExpenseCategoriesService service, CancellationToken cancellationToken) =>
        (await service.DeleteAsync(request.CommandId, id, request.ExpectedName,
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> ArchiveAsync(
        Guid id, [FromBody] ExpenseCategoryArchiveRequest request, CurrentStaff current,
        ExpenseCategoriesService service, CancellationToken cancellationToken) =>
        (await service.SetArchivedAsync(request.CommandId, id, request.ExpectedName, request.ExpectedIsArchived,
            true, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> RestoreAsync(
        Guid id, [FromBody] ExpenseCategoryArchiveRequest request, CurrentStaff current,
        ExpenseCategoriesService service, CancellationToken cancellationToken) =>
        (await service.SetArchivedAsync(request.CommandId, id, request.ExpectedName, request.ExpectedIsArchived,
            false, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static ApiIssue MapIssue(DomainIssue issue) =>
        new(issue.Error.Code, "Проверьте данные категории расхода.", issue.Field);
}
