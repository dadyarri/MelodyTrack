using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>Reads only the authenticated staff member's first name for their session.</summary>
public interface ICurrentStaffProfileName
{
    /// <summary>Reads the optional first name without exposing other profile fields.</summary>
    /// <param name="staffId">The authenticated staff account.</param>
    /// <param name="cancellationToken">Cancels the database read.</param>
    /// <returns>The configured first name, or null.</returns>
    Task<string?> GetFirstNameAsync(StaffId staffId, CancellationToken cancellationToken);
}

/// <summary>A staff contact with only fields needed by the staff directory.</summary>
/// <param name="Id">The stable contact identifier.</param>
/// <param name="KindId">The shared contact-kind identifier.</param>
/// <param name="KindName">The display name of the contact kind.</param>
/// <param name="Format">The contact format name.</param>
/// <param name="Value">The decrypted contact value.</param>
/// <param name="Comment">The optional decrypted comment.</param>
/// <param name="IsPrimary">Whether this is the primary contact of its kind.</param>
public sealed record StaffDirectoryContact(Guid Id, Guid KindId, string KindName, string Format,
    string Value, string? Comment, bool IsPrimary)
{
    public string Icon { get; init; } = "";
    public string Conversion { get; init; } = "";
    /// <summary>Returns a type-only diagnostic label without exposing contact data.</summary>
    public override string ToString() => nameof(StaffDirectoryContact);
}

/// <summary>One contact supplied when saving a staff profile.</summary>
/// <param name="Id">Stable contact identifier.</param>
/// <param name="KindId">Shared contact-kind identifier.</param>
/// <param name="Value">Contact value.</param>
/// <param name="Comment">Optional contact comment.</param>
/// <param name="IsPrimary">Whether this is the primary contact of its kind.</param>
public sealed record StaffContactInput(Guid Id, Guid KindId, string? Value, string? Comment, bool IsPrimary)
{
    /// <summary>Returns a type-only diagnostic label without exposing contact data.</summary>
    public override string ToString() => nameof(StaffContactInput);
}

/// <summary>Names and contacts editable for a staff account.</summary>
/// <param name="FirstName">Optional first name; null clears the value.</param>
/// <param name="LastName">Optional last name; null clears the value.</param>
/// <param name="Contacts">Complete replacement contact collection.</param>
/// <param name="Role">Optional role to save with the profile; null keeps the current role.</param>
public sealed record StaffProfileValues(string? FirstName, string? LastName, IReadOnlyList<StaffContactInput> Contacts,
    StaffRole? Role = null)
{
    /// <summary>Whether the staff account participates in scheduling.</summary>
    public bool ParticipatesInScheduling { get; init; }

    /// <summary>Whether the staff account is listed on the public landing page.</summary>
    public bool IsListedOnLanding { get; init; }

    /// <summary>Returns a type-only diagnostic label without exposing profile data.</summary>
    public override string ToString() => nameof(StaffProfileValues);
}

/// <summary>A staff account with only the fields needed by the staff directory.</summary>
/// <param name="Id">The staff account identifier.</param>
/// <param name="Login">The account login.</param>
/// <param name="Role">The lowercase account role.</param>
/// <param name="IsBlocked">Whether sign-in is blocked.</param>
/// <param name="IsArchived">Whether the account is archived.</param>
/// <param name="FirstName">Optional first name.</param>
/// <param name="LastName">Optional last name.</param>
/// <param name="Contacts">Current contacts.</param>
public sealed record StaffDirectoryEntry(Guid Id, string Login, string Role, bool IsBlocked, bool IsArchived,
    string? FirstName, string? LastName, IReadOnlyList<StaffDirectoryContact> Contacts)
{
    /// <summary>Whether the staff account participates in scheduling.</summary>
    public bool ParticipatesInScheduling { get; init; }

    /// <summary>Whether the staff account is listed on the public landing page.</summary>
    public bool IsListedOnLanding { get; init; }

    /// <summary>Returns a type-only diagnostic label without exposing account data.</summary>
    public override string ToString() => nameof(StaffDirectoryEntry);
}

/// <summary>Reads staff accounts for the staff directory.</summary>
public interface IStaffDirectoryStore
{
    /// <summary>Reads staff accounts and their current access state.</summary>
    /// <param name="cancellationToken">Cancels the database read.</param>
    /// <returns>Staff accounts ordered by normalized login.</returns>
    Task<IReadOnlyList<StaffDirectoryEntry>> ReadAsync(CancellationToken cancellationToken);

    /// <summary>Reads one staff member's own profile and contacts.</summary>
    Task<StaffDirectoryEntry?> ReadOwnAsync(StaffId staffId, CancellationToken cancellationToken);

    /// <summary>Reads contact-kind metadata needed to edit a staff member's own contacts.</summary>
    Task<IReadOnlyList<ContactKindEntry>> ReadOwnContactKindsAsync(CancellationToken cancellationToken);

    /// <summary>Atomically replaces a staff profile and its contacts and records a PII-free audit event.</summary>
    /// <param name="authorId">Superuser performing the change.</param>
    /// <param name="staffId">Account being edited.</param>
    /// <param name="values">Names and complete contact collection.</param>
    /// <param name="cancellationToken">Cancels the database transaction.</param>
    /// <returns>Success or validation/not-found errors.</returns>
    Task<UnitResult<ErrorList>> UpdateProfileAsync(StaffId authorId, StaffId staffId,
        StaffProfileValues values, CancellationToken cancellationToken);

    /// <summary>Atomically replaces only names and contacts for the authenticated staff member.</summary>
    Task<UnitResult<ErrorList>> UpdateOwnProfileAsync(StaffId staffId, StaffProfileValues values,
        CancellationToken cancellationToken);
}

/// <summary>Authorizes and coordinates staff directory reads.</summary>
public sealed class StaffDirectoryService(IStaffDirectoryStore store)
{
    /// <summary>Reads the current staff member's profile without directory access.</summary>
    public async Task<Result<StaffDirectoryEntry, OperationError>> ReadOwnAsync(Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || actor.Validate().IsFailure)
            return new OperationError.Forbidden();
        var profile = await store.ReadOwnAsync(staff.Id, cancellationToken);
        return profile is null ? new OperationError.NotFound() : Result.Success<StaffDirectoryEntry, OperationError>(profile);
    }

    /// <summary>Reads contact-kind options for the current staff member's profile editor.</summary>
    public async Task<Result<IReadOnlyList<ContactKindEntry>, OperationError>> ReadOwnContactKindsAsync(Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff || actor.Validate().IsFailure)
            return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<ContactKindEntry>, OperationError>(
            await store.ReadOwnContactKindsAsync(cancellationToken));
    }

    /// <summary>Updates only names and contacts belonging to the authenticated staff member.</summary>
    public async Task<UnitResult<OperationError>> UpdateOwnProfileAsync(Actor actor, StaffProfileValues values,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || actor.Validate().IsFailure)
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (values.Contacts is null || values.Contacts.Any(contact => contact is null || contact.Value is null))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), "contacts")));
        var selfOnlyValues = new StaffProfileValues(CleanName(values.FirstName), CleanName(values.LastName), values.Contacts);
        var result = await store.UpdateOwnProfileAsync(staff.Id, selfOnlyValues, cancellationToken);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        return UnitResult.Failure<OperationError>(result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)
            ? new OperationError.NotFound() : new OperationError.Validation(result.Error));
    }

    /// <summary>Reads the directory for a superuser with the staff management permission.</summary>
    /// <param name="actor">The current authenticated staff member.</param>
    /// <param name="cancellationToken">Cancels the read operation.</param>
    /// <returns>The directory entries or a forbidden result.</returns>
    public async Task<Result<IReadOnlyList<StaffDirectoryEntry>, OperationError>> ReadAsync(
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<StaffDirectoryEntry>, OperationError>(
            await store.ReadAsync(cancellationToken));
    }

    /// <summary>Updates names and contacts for a staff account, including the current superuser.</summary>
    /// <param name="actor">The authenticated editor.</param>
    /// <param name="staffId">Account being edited.</param>
    /// <param name="values">Names and complete contact collection.</param>
    /// <param name="cancellationToken">Cancels validation and persistence.</param>
    /// <returns>Success, forbidden, validation or not-found result.</returns>
    public async Task<UnitResult<OperationError>> UpdateProfileAsync(Actor actor, StaffId staffId,
        StaffProfileValues values, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || !CanManage(staff))
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (staffId.Value == Guid.Empty || values.Contacts is null || values.Contacts.Any(contact => contact is null || contact.Value is null))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), staffId.Value == Guid.Empty ? "staffId" : "contacts")));
        if (values.Role is { } role && !Enum.IsDefined(role))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), "role")));
        if (staffId == staff.Id && values.Role is not null)
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        var result = await store.UpdateProfileAsync(staff.Id, staffId,
            values with { FirstName = CleanName(values.FirstName), LastName = CleanName(values.LastName) }, cancellationToken);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        return UnitResult.Failure<OperationError>(result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)
            ? new OperationError.NotFound() : new OperationError.Validation(result.Error));
    }

    private static string? CleanName(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static bool CanManage(Actor actor) => actor.Validate().IsSuccess
        && actor.IsSuperuser()
        && actor.HasPermission(StaffPermission.StaffManage);
}
