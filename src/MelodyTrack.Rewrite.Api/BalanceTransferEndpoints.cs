using System.Text.Json.Serialization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;

namespace MelodyTrack.Rewrite.Api;

public sealed record CreateBalanceTransferRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] Guid SourceServiceId,
    [property: JsonRequired] Guid TargetServiceId,
    int? Quantity,
    decimal? ExpectedUnitPrice,
    string? Comment,
    Guid? TargetClientId = null,
    decimal? CustomAmount = null)
{
    public override string ToString() => nameof(CreateBalanceTransferRequest);
}

public sealed record BalanceTransferSourceResponse(Guid ServiceId, string ServiceName, decimal Amount)
{
    public override string ToString() => nameof(BalanceTransferSourceResponse);
}
public sealed record BalanceTransferTargetResponse(Guid ServiceId, string ServiceName, decimal UnitPrice)
{
    public override string ToString() => nameof(BalanceTransferTargetResponse);
}
public sealed record BalanceTransferEntryResponse(Guid Id, Guid ClientId, string SourceClientName,
    Guid SourceServiceId, string SourceServiceName, Guid TargetClientId, string TargetClientName,
    Guid TargetServiceId, string TargetServiceName, int? Quantity, decimal? UnitPrice,
    decimal? CustomAmount, decimal Amount, DateTimeOffset TransferredAt, string? Comment)
{
    public override string ToString() => nameof(BalanceTransferEntryResponse);
}
public sealed record BalanceTransferOptionsResponse(IReadOnlyList<BalanceTransferSourceResponse> Sources,
    IReadOnlyList<BalanceTransferTargetResponse> Targets, IReadOnlyList<BalanceTransferEntryResponse> Transfers)
{
    public override string ToString() => nameof(BalanceTransferOptionsResponse);
}

public static class BalanceTransferEndpoints
{
    public static IEndpointRouteBuilder MapBalanceTransferEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/api/clients/{clientId:guid}/balance-transfers/options", ReadOptionsAsync)
            .WithName("GetClientBalanceTransferOptions")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.BalanceTransfer))
            .ProducesProblem(StatusCodes.Status401Unauthorized).ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        endpoints.MapPost("/api/clients/{clientId:guid}/balance-transfers", CreateAsync)
            .WithName("CreateClientBalanceTransfer")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.BalanceTransfer))
            .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden).ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);
        return endpoints;
    }

    private static async Task<Results<Ok<BalanceTransferOptionsResponse>, ProblemHttpResult>> ReadOptionsAsync(
        Guid clientId, HttpContext context, CurrentStaff current, BalanceTransferService service,
        CancellationToken token)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.ReadOptionsAsync(clientId, current.Actor, token);
        return result.ToHttpResult(value => TypedResults.Ok(new BalanceTransferOptionsResponse(
            value.Sources.Select(item => new BalanceTransferSourceResponse(item.ServiceId,item.ServiceName,item.Amount)).ToArray(),
            value.Targets.Select(item => new BalanceTransferTargetResponse(item.ServiceId,item.ServiceName,item.UnitPrice)).ToArray(),
            value.Transfers.Select(ToResponse).ToArray())), MapIssue);
    }

    private static async Task<Results<Ok<BalanceTransferEntryResponse>, ProblemHttpResult>> CreateAsync(
        Guid clientId, CreateBalanceTransferRequest request, HttpContext context, CurrentStaff current,
        BalanceTransferService service, CancellationToken token)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.CreateAsync(clientId, request.CommandId, request.SourceServiceId,
            request.TargetServiceId, request.Quantity, request.ExpectedUnitPrice, request.Comment,
            current.Actor, token, request.TargetClientId, request.CustomAmount);
        return result.ToHttpResult(value => TypedResults.Ok(ToResponse(value)), MapIssue);
    }

    private static BalanceTransferEntryResponse ToResponse(BalanceTransferEntry item) => new(item.Id,item.ClientId,
        item.SourceClientName,item.SourceServiceId,item.SourceServiceName,item.TargetClientId,item.TargetClientName,
        item.TargetServiceId,item.TargetServiceName,item.Quantity,item.UnitPrice,item.CustomAmount,item.Amount,
        item.TransferredAt,item.Comment);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code,
        "Перенос баланса не выполнен. Проверьте права и актуальные данные.", issue.Field);
}
