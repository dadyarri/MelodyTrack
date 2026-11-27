using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using System.Text.Json.Serialization;

namespace MelodyTrack.Rewrite.Api;

/// <summary>HTTP endpoint for the staff directory.</summary>
public static class StaffDirectoryEndpoints
{
    public sealed record ProfileContactRequest(
        [property: JsonRequired] Guid Id,
        [property: JsonRequired] Guid KindId,
        [property: JsonRequired] string? Value,
        string? Comment,
        [property: JsonRequired] bool IsPrimary)
    {
        public override string ToString() => nameof(ProfileContactRequest);
    }

    public sealed record ProfileRequest(
        [property: JsonRequired] string? FirstName,
        [property: JsonRequired] string? LastName,
        [property: JsonRequired] IReadOnlyList<ProfileContactRequest?>? Contacts,
        string? Role = null,
        [property: JsonRequired] bool ParticipatesInScheduling = false)
    {
        public override string ToString() => nameof(ProfileRequest);
    }

    /// <summary>Maps the staff directory route.</summary>
    /// <param name="endpoints">The route builder to add the directory route to.</param>
    /// <returns>The route builder with the directory route mapped.</returns>
    public static IEndpointRouteBuilder MapStaffDirectoryEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/catalogues/users")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.StaffManage));
        group.MapGet("", ReadAsync).WithName("GetStaffDirectory")
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);
        group.MapPut("/{staffId:guid}/profile", UpdateProfileAsync).WithName("UpdateStaffProfile")
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound);
        return endpoints;
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> UpdateProfileAsync(
        Guid staffId, [FromBody] ProfileRequest request, CurrentStaff current,
        StaffDirectoryService service, CancellationToken cancellationToken)
    {
        if (request.Contacts is null || request.Contacts.Any(contact => contact is null))
            return TypedResults.Problem(statusCode: StatusCodes.Status400BadRequest, title: "Некорректный запрос.");
        StaffRole? role = request.Role switch
        {
            null => null,
            "superuser" => StaffRole.Superuser,
            "administrator" => StaffRole.Administrator,
            "teacher" => StaffRole.Teacher,
            _ => null
        };
        if (request.Role is not null && role is null)
            return TypedResults.Problem(statusCode: StatusCodes.Status400BadRequest, title: "Некорректный запрос.");
        var values = new StaffProfileValues(request.FirstName, request.LastName,
            request.Contacts.OfType<ProfileContactRequest>().Select(contact => new StaffContactInput(contact.Id, contact.KindId,
                contact.Value, contact.Comment, contact.IsPrimary)).ToArray(), role)
        { ParticipatesInScheduling = request.ParticipatesInScheduling };
        return (await service.UpdateProfileAsync(current.Actor, new StaffId(staffId), values, cancellationToken))
            .ToHttpResult(issue => new ApiIssue(issue.Error.Code, "Не удалось сохранить профиль сотрудника.", issue.Field));
    }

    private static async Task<Results<Ok<IReadOnlyList<StaffDirectoryEntry>>, ProblemHttpResult>> ReadAsync(
        HttpContext context, CurrentStaff current, StaffDirectoryService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadAsync(current.Actor, cancellationToken))
            .ToHttpResult(TypedResults.Ok, issue => new ApiIssue(issue.Error.Code, "Не удалось прочитать список сотрудников.", issue.Field));
    }
}
