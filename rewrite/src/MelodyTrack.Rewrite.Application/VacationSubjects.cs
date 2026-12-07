using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>A minimal name and identifier used to select a vacation subject.</summary>
public sealed record VacationSubjectOption(Guid Id, string Name);

/// <summary>A page of subjects available for a vacation operation.</summary>
public sealed record VacationSubjectPage(IReadOnlyList<VacationSubjectOption> Items, bool HasMore);

/// <summary>Validated query for the minimal vacation subject picker.</summary>
public sealed record VacationSubjectQuery(string Kind, string? Q = null, int Page = 1, Guid? Id = null)
{
    public override string ToString() => nameof(VacationSubjectQuery);

    public UnitResult<ErrorList> Validate()
    {
        var errors = new ErrorListBuilder();
        if (Kind is not ("client" or "staff")) errors.Add(new ModelError.InvalidValue(), "kind");
        if (Q?.Length > 200) errors.Add(new ModelError.InvalidValue(), "q");
        if (Page < 1 || Page > int.MaxValue / 50) errors.Add(new ModelError.InvalidValue(), "page");
        if (Id == Guid.Empty) errors.Add(new IdentifierError.Empty(), "id");
        return errors.ToResult();
    }
}

public interface IVacationSubjectsStore
{
    Task<Result<VacationSubjectPage, ErrorList>> ReadAsync(StaffId actorId, VacationSubjectQuery query,
        CancellationToken cancellationToken);
}

/// <summary>Coordinates the subject picker query and maps persistence authorization failures.</summary>
public sealed class VacationSubjectsService(IVacationSubjectsStore store)
{
    public async Task<Result<VacationSubjectPage, OperationError>> ReadAsync(Actor actor,
        VacationSubjectQuery query, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var valid = query.Validate();
        if (valid.IsFailure) return new OperationError.Validation(valid.Error);

        var result = await store.ReadAsync(staff.Id, query with { Q = query.Q?.Trim() }, cancellationToken);
        if (result.IsSuccess) return Result.Success<VacationSubjectPage, OperationError>(result.Value);
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.InvalidValue or IdentifierError.Empty))
            return new OperationError.Validation(result.Error);
        return new OperationError.Conflict(result.Error);
    }
}
