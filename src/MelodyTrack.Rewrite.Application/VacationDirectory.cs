using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>Server-controlled name search, ordered columns and paging for vacation lists.</summary>
public sealed record VacationDirectoryQuery(string? Q = null, string Sort = "startsAt:desc",
    int Page = 1, int PageSize = 20, string State = "all", Guid? ClientId = null, string SubjectType = "staff")
{
    public override string ToString() => nameof(VacationDirectoryQuery);

    public UnitResult<ErrorList> Validate(bool requests)
    {
        var errors = new ErrorListBuilder();
        if (Q?.Length > 200) errors.Add(new ModelError.InvalidValue(), "q");
        if (Page < 1) errors.Add(new ModelError.InvalidValue(), "page");
        if (PageSize is < 1 or > 100) errors.Add(new ModelError.InvalidValue(), "pageSize");
        if (ClientId == Guid.Empty || requests && ClientId is not null)
            errors.Add(new ModelError.InvalidValue(), "clientId");
        if (requests)
        {
            if (SubjectType != "staff" || State is not ("all" or "pending" or "approved" or "rejected" or "withdrawn"))
                errors.Add(new ModelError.InvalidValue(), "state");
        }
        else if (State is not ("all" or "completed" or "ongoing" or "upcoming")
            || SubjectType is not ("staff" or "client"))
            errors.Add(new ModelError.InvalidValue(), "state");
        if (ReadSorts(requests).IsFailure) errors.Add(new ModelError.InvalidValue(), "sort");
        return errors.ToResult();
    }

    public Result<IReadOnlyList<VacationDirectorySort>, ErrorList> ReadSorts(bool requests)
    {
        if (string.IsNullOrWhiteSpace(Sort)) return Result.Success<IReadOnlyList<VacationDirectorySort>, ErrorList>([]);
        var sorts = new List<VacationDirectorySort>();
        var keys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var part in Sort.Split(','))
        {
            var pair = part.Split(':');
            if (pair.Length != 2 || pair[1] is not ("asc" or "desc") || !keys.Add(pair[0])
                || pair[0] is not ("name" or "state" or "startsAt" or "endsAt" or "comment")
                    && !(requests && pair[0] is ("kind" or "decision")))
                return ErrorList.Single(new ModelError.InvalidValue(), "sort");
            sorts.Add(new(pair[0], pair[1] == "desc"));
        }
        return sorts;
    }
}

public sealed record VacationDirectorySort(string Key, bool Descending);
public sealed record VacationDirectoryEntry(VacationEntry Vacation, string Name)
{
    public override string ToString() => nameof(VacationDirectoryEntry);
}
public sealed record VacationRequestDirectoryEntry(VacationRequestEntry Request, string Name)
{
    public override string ToString() => nameof(VacationRequestDirectoryEntry);
}
public sealed record VacationDirectoryPage<T>(IReadOnlyList<T> Items, int Page, int PageSize, int TotalCount, int TotalPages)
{
    public override string ToString() => nameof(VacationDirectoryPage<T>);
}

/// <summary>Reads only the requested page after checking current authorization.</summary>
public interface IVacationDirectoryStore
{
    Task<Result<VacationDirectoryPage<VacationDirectoryEntry>, ErrorList>> ReadVacationPageAsync(
        StaffId actorId, VacationDirectoryQuery query, CancellationToken cancellationToken);
    Task<Result<VacationDirectoryPage<VacationRequestDirectoryEntry>, ErrorList>> ReadRequestPageAsync(
        StaffId actorId, VacationDirectoryQuery query, CancellationToken cancellationToken);
}

/// <summary>Validates list queries without widening the vacation read permissions.</summary>
public sealed class VacationDirectoryService(IVacationDirectoryStore store)
{
    public Task<Result<VacationDirectoryPage<VacationDirectoryEntry>, OperationError>> ReadVacationsAsync(
        Actor actor, VacationDirectoryQuery query, CancellationToken cancellationToken) =>
        ReadAsync(actor, query, false, store.ReadVacationPageAsync, cancellationToken);

    public Task<Result<VacationDirectoryPage<VacationRequestDirectoryEntry>, OperationError>> ReadRequestsAsync(
        Actor actor, VacationDirectoryQuery query, CancellationToken cancellationToken) =>
        ReadAsync(actor, query, true, store.ReadRequestPageAsync, cancellationToken);

    private static async Task<Result<VacationDirectoryPage<T>, OperationError>> ReadAsync<T>(Actor actor,
        VacationDirectoryQuery query, bool requests,
        Func<StaffId, VacationDirectoryQuery, CancellationToken, Task<Result<VacationDirectoryPage<T>, ErrorList>>> read,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var valid = query.Validate(requests);
        if (valid.IsFailure) return new OperationError.Validation(valid.Error);
        var result = await read(staff.Id, query, cancellationToken);
        if (result.IsSuccess) return Result.Success<VacationDirectoryPage<T>, OperationError>(result.Value);
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        return new OperationError.Validation(result.Error);
    }
}
