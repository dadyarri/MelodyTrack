using System.Text.Json.Serialization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

/// <summary>Creates a payment at the quoted service price; the server calculates the total.</summary>
public sealed record CreatePaymentRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] Guid ServiceId,
    [property: JsonRequired] int Quantity,
    [property: JsonRequired] decimal ExpectedUnitPrice,
    DateTimeOffset? PaidAt,
    string? Comment)
{
    public override string ToString() => nameof(CreatePaymentRequest);
}

/// <summary>Safe HTTP representation of a created payment.</summary>
/// <param name="Id">Payment ID.</param>
/// <param name="ClientId">Client ID.</param>
/// <param name="ServiceId">Service ID.</param>
/// <param name="Quantity">Purchased quantity.</param>
/// <param name="UnitPrice">Recorded unit price.</param>
/// <param name="Amount">Recorded total amount.</param>
/// <param name="PaidAt">Payment time in UTC.</param>
/// <param name="Comment">Payment comment.</param>
public sealed record CreatedPaymentResponse(Guid Id, Guid ClientId, Guid ServiceId, int Quantity,
    decimal UnitPrice, decimal Amount, DateTimeOffset PaidAt, string? Comment)
{
    public override string ToString() => nameof(CreatedPaymentResponse);
}

public sealed record CorrectPaymentRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] int ExpectedVersion,
    [property: JsonRequired] Guid ClientId,
    [property: JsonRequired] Guid ServiceId,
    [property: JsonRequired] int? Quantity,
    [property: JsonRequired] DateTimeOffset PaidAt,
    string? Comment,
    [property: JsonRequired] decimal? ExpectedUnitPrice)
{
    public override string ToString() => nameof(CorrectPaymentRequest);
}
public sealed record DeletePaymentRequest([property: JsonRequired] Guid CommandId,
    [property: JsonRequired] int ExpectedVersion)
{
    public override string ToString() => nameof(DeletePaymentRequest);
}

public sealed class PaymentEditOptionsRequest
{
    [FromQuery(Name = "q")] public string? Q { get; init; }
    [FromQuery(Name = "serviceId")] public Guid? ServiceId { get; init; }
    [FromQuery(Name = "paidAt")] public DateTimeOffset? PaidAt { get; init; }
    public override string ToString() => nameof(PaymentEditOptionsRequest);
}

/// <summary>Limit for the latest client financial history entries.</summary>
public sealed class ClientPaymentsRequest
{
    /// <summary>Entries per financial operation kind, from 1 through 100; defaults to 3.</summary>
    [FromQuery(Name = "limit")] public int? Limit { get; init; }
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(ClientPaymentsRequest);
}

/// <summary>Optional quote date for payment options.</summary>
public sealed class PaymentOptionsRequest
{
    /// <summary>Payment time used to select prices; defaults to database time.</summary>
    [FromQuery(Name = "paidAt")] public DateTimeOffset? PaidAt { get; init; }
    /// <summary>Returns a value-safe diagnostic label.</summary>
    public override string ToString() => nameof(PaymentOptionsRequest);
}

/// <summary>HTTP endpoints for creating and reading client payments.</summary>
public static class PaymentsEndpoints
{
    /// <summary>Maps payment creation, history, and quote-option endpoints.</summary>
    /// <param name="endpoints">Application route builder.</param>
    /// <returns>The same route builder for further endpoint mapping.</returns>
    public static IEndpointRouteBuilder MapPaymentsEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/api/clients/{clientId:guid}/payments", CreateAsync)
            .WithName("CreateClientPayment")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.PaymentRecord))
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);
        endpoints.MapGet("/api/clients/{clientId:guid}/financial-history", ReadFinancialHistoryAsync)
            .WithName("GetClientFinancialHistory")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.FinanceRead))
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound);
        endpoints.MapGet("/api/clients/{clientId:guid}/payments/options", ReadOptionsAsync)
            .WithName("GetClientPaymentOptions")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.PaymentRecord))
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);
        endpoints.MapGet("/api/payments/create-options", ReadCreateOptionsAsync)
            .WithName("GetPaymentCreateOptions")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.PaymentRecord))
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict);
        endpoints.MapGet("/api/payments/{paymentId:guid}/edit-options", ReadEditOptionsAsync)
            .WithName("GetPaymentEditOptions")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.PaymentCorrect))
            .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        endpoints.MapPut("/api/payments/{paymentId:guid}", CorrectAsync)
            .WithName("CorrectPayment")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.PaymentCorrect))
            .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden).ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);
        endpoints.MapDelete("/api/payments/{paymentId:guid}", DeleteAsync)
            .WithName("DeletePayment")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.PaymentDelete))
            .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden).ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);
        return endpoints;
    }

    private static async Task<Results<Ok<ClientPaymentsPage>, ProblemHttpResult>> ReadFinancialHistoryAsync(Guid clientId,
        [AsParameters] ClientPaymentsRequest request, HttpContext context, CurrentStaff current,
        ClientPaymentsReadService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.ReadAsync(new ClientId(clientId),
            new(1, request.Limit ?? 3), current.Actor, cancellationToken);
        return result.ToHttpResult(TypedResults.Ok, issue => new ApiIssue(issue.Error.Code,
            "Не удалось прочитать финансовую историю.", issue.Field == "pageSize" ? "limit" : issue.Field));
    }

    private static async Task<Results<Ok<PaymentOptions>, ProblemHttpResult>> ReadOptionsAsync(Guid clientId,
        [AsParameters] PaymentOptionsRequest request, HttpContext context, CurrentStaff current,
        ClientPaymentsReadService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.ReadOptionsAsync(new ClientId(clientId), request.PaidAt, current.Actor, cancellationToken);
        return result.ToHttpResult(TypedResults.Ok, issue => new ApiIssue(issue.Error.Code,
            issue.Error is FinanceError.ClientArchived ? "Сначала восстановите клиента из архива." : "Не удалось прочитать варианты оплаты.",
            issue.Field));
    }

    private static async Task<Results<Ok<PaymentOptions>, ProblemHttpResult>> ReadCreateOptionsAsync(
        [AsParameters] PaymentOptionsRequest request, HttpContext context, CurrentStaff current,
        ClientPaymentsReadService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.ReadCreateOptionsAsync(request.PaidAt, current.Actor, cancellationToken);
        return result.ToHttpResult(TypedResults.Ok, issue => new ApiIssue(issue.Error.Code,
            "Не удалось прочитать варианты оплаты.", issue.Field));
    }

    private static async Task<Results<Ok<CreatedPaymentResponse>, ProblemHttpResult>> CreateAsync(Guid clientId,
        [FromBody] CreatePaymentRequest request, HttpContext context, CurrentStaff current,
        PaymentCreationService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.CreateAsync(request.CommandId, new(clientId),
            new(new(request.ServiceId), request.Quantity, request.ExpectedUnitPrice, request.PaidAt, request.Comment),
            current.Actor, cancellationToken);
        return result.ToHttpResult(payment => TypedResults.Ok(new CreatedPaymentResponse(payment.Id.Value,
            payment.ClientId.Value, payment.Conditions!.ServiceId.Value, payment.Conditions.Quantity,
            payment.Conditions.UnitPrice.Amount, payment.Amount.Amount, payment.PaidAt, payment.Comment)), MapIssue);
    }

    private static async Task<Results<Ok<PaymentEditOptions>, ProblemHttpResult>> ReadEditOptionsAsync(Guid paymentId,
        [AsParameters] PaymentEditOptionsRequest request, HttpContext context, CurrentStaff current,
        PaymentMaintenanceService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadEditOptionsAsync(paymentId, request.Q, request.ServiceId, request.PaidAt,
            current.Actor, cancellationToken)).ToHttpResult(TypedResults.Ok, MapMaintenanceIssue);
    }

    private static async Task<Results<Ok<PaymentMutationReceipt>, ProblemHttpResult>> CorrectAsync(Guid paymentId,
        [FromBody] CorrectPaymentRequest request, HttpContext context, CurrentStaff current,
        PaymentMaintenanceService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.CorrectAsync(paymentId, request.CommandId, request.ExpectedVersion,
            new(request.ClientId, request.ServiceId, request.Quantity, request.PaidAt, request.Comment,
                request.ExpectedUnitPrice), current.Actor, cancellationToken)).ToHttpResult(TypedResults.Ok, MapMaintenanceIssue);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> DeleteAsync(Guid paymentId,
        [FromBody] DeletePaymentRequest request, HttpContext context, CurrentStaff current,
        PaymentMaintenanceService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.DeleteAsync(paymentId, request.CommandId, request.ExpectedVersion,
            current.Actor, cancellationToken);
        return result.ToHttpResult(_ => TypedResults.NoContent(), MapMaintenanceIssue);
    }

    private static ApiIssue MapMaintenanceIssue(DomainIssue issue) => new(issue.Error.Code, issue.Error switch
    {
        FinanceError.PriceChanged => "Цена услуги изменилась. Обновите варианты и повторите исправление.",
        FinanceError.MissingPrice => "Для выбранной даты нет цены услуги.",
        _ => "Не удалось исправить платёж."
    }, issue.Field);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code, issue.Error switch
    {
        FinanceError.ClientArchived => "Сначала восстановите клиента из архива.",
        FinanceError.ExistingDebt => "Оплата с погашением долга пока недоступна.",
        FinanceError.PriceChanged => "Цена услуги изменилась. Обновите сумму платежа.",
        FinanceError.MissingPrice => "Для выбранной даты нет цены услуги.",
        _ => "Не удалось внести платёж."
    }, issue.Field);
}
