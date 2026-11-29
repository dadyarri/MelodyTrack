using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace MelodyTrack.Rewrite.Application;

public sealed record ClientSourceEntry(Guid Id, string Name, bool IsUsed, bool IsArchived);
public sealed record ContactKindEntry
{
    public ContactKindEntry(Guid id, string name, string format, bool isArchived, bool hasBeenUsed, string icon)
        : this(id, name, format, isArchived, hasBeenUsed, icon,
            ContactConversionRules.ToKey(ContactConversionRules.Default(format switch
            {
                "phone" => ContactFormat.Phone,
                "email" => ContactFormat.Email,
                _ => ContactFormat.Link
            }))) { }

    public ContactKindEntry(Guid id, string name, string format, bool isArchived, bool hasBeenUsed,
        string icon, string conversion)
    {
        Id = id;
        Name = name;
        Format = format;
        IsArchived = isArchived;
        HasBeenUsed = hasBeenUsed;
        Icon = icon;
        Conversion = conversion;
    }

    public Guid Id { get; }
    public string Name { get; }
    public string Format { get; }
    public bool IsArchived { get; }
    public bool HasBeenUsed { get; }
    public string Icon { get; }
    public string Conversion { get; init; }
}

public sealed record ContactKindExpectedState(string Name, string Format, bool IsArchived, string? Icon = null)
{
    public string? Conversion { get; init; }
}
public sealed record CatalogueCommand(Guid Id, StaffId AuthorId, string Operation, Guid TargetId, byte[] Fingerprint)
{
    public override string ToString() => nameof(CatalogueCommand);
}

public interface IClientCataloguesStore
{
    Task<IReadOnlyList<ClientSourceEntry>> ReadSourcesAsync(CancellationToken cancellationToken);
    Task<IReadOnlyList<ContactKindEntry>> ReadContactKindsAsync(CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> CreateSourceAsync(CatalogueCommand command, string? name, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> RenameSourceAsync(CatalogueCommand command, string? expectedName, string? name, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> SetClientSourceArchivedAsync(CatalogueCommand command, string? expectedName,
        bool expectedArchived, bool archived, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> DeleteSourceAsync(CatalogueCommand command, string? expectedName, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> CreateContactKindAsync(CatalogueCommand command, string? name, ContactFormat format,
        ContactIcon icon, ContactConversion conversion, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> UpdateContactKindAsync(CatalogueCommand command, ContactKindExpectedState expectedState,
        string? name, ContactFormat format, ContactIcon icon, ContactConversion conversion,
        CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> SetContactKindArchivedAsync(CatalogueCommand command, bool expectedArchived, bool archived, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> DeleteContactKindAsync(CatalogueCommand command, ContactKindExpectedState expectedState, CancellationToken cancellationToken);
}

public sealed class ClientCataloguesService(IClientCataloguesStore store)
{
    public Task<Result<IReadOnlyList<ClientSourceEntry>, OperationError>> ReadSourcesAsync(Actor actor, CancellationToken cancellationToken) =>
        ReadAsync(store.ReadSourcesAsync, actor, cancellationToken);

    public Task<Result<IReadOnlyList<ContactKindEntry>, OperationError>> ReadContactKindsAsync(Actor actor, CancellationToken cancellationToken) =>
        ReadAsync(store.ReadContactKindsAsync, actor, cancellationToken);

    public Task<UnitResult<OperationError>> CreateSourceAsync(Guid commandId, Guid id, string? name,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "client-source.create", new { name }, actor,
            command => store.CreateSourceAsync(command, name, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> RenameSourceAsync(Guid commandId, Guid id, string? expectedName, string? name,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "client-source.rename", new { expectedName, name }, actor,
            command => store.RenameSourceAsync(command, expectedName, name, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> SetClientSourceArchivedAsync(Guid commandId, Guid id, string? expectedName,
        bool expectedArchived, bool archived, Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, archived ? "client-source.archive" : "client-source.restore",
            new { expectedName, expectedArchived, archived }, actor,
            command => store.SetClientSourceArchivedAsync(command, expectedName, expectedArchived, archived, cancellationToken),
            cancellationToken);

    public Task<UnitResult<OperationError>> DeleteSourceAsync(Guid commandId, Guid id, string? expectedName,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "client-source.delete", new { expectedName }, actor,
            command => store.DeleteSourceAsync(command, expectedName, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> CreateContactKindAsync(Guid commandId, Guid id, string? name,
        string? format,
        Actor actor, CancellationToken cancellationToken, string? icon = null, string? conversion = null) =>
        MutateAsync(commandId, id, "contact-kind.create", CreateRequest(name, format, icon, conversion), actor, async command =>
        {
            if (!TryFormat(format, out var parsed)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "format"));
            if (!TryIcon(icon, parsed, out var parsedIcon)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "icon"));
            if (!TryConversion(conversion, parsed, out var parsedConversion)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "conversion"));
            return await store.CreateContactKindAsync(command, name, parsed, parsedIcon, parsedConversion, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> UpdateContactKindAsync(Guid commandId, Guid id,
        ContactKindExpectedState? expectedState, string? name, string? format,
        Actor actor, CancellationToken cancellationToken, string? icon = null, string? conversion = null) =>
        MutateAsync(commandId, id, "contact-kind.update", UpdateRequest(expectedState, name, format, icon, conversion), actor, async command =>
        {
            if (!ValidExpected(expectedState)) return await InvalidState("expectedState");
            if (!TryFormat(format, out var parsed)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "format"));
            if (!TryIcon(icon, parsed, out var parsedIcon)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "icon"));
            if (!TryConversion(conversion, parsed, out var parsedConversion)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "conversion"));
            return await store.UpdateContactKindAsync(command, expectedState!, name, parsed, parsedIcon, parsedConversion, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> SetContactKindArchivedAsync(Guid commandId, Guid id, bool expectedArchived, bool archived,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, archived ? "contact-kind.archive" : "contact-kind.restore", new { expectedArchived, archived }, actor,
            command => store.SetContactKindArchivedAsync(command, expectedArchived, archived, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> DeleteContactKindAsync(Guid commandId, Guid id, ContactKindExpectedState? expectedState,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "contact-kind.delete", new { expectedState = ExpectedStateProjection(expectedState) }, actor, command =>
        {
            if (!ValidExpected(expectedState)) return Task.FromResult(UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "expectedState")));
            return store.DeleteContactKindAsync(command, expectedState!, cancellationToken);
        }, cancellationToken);

    private static async Task<Result<IReadOnlyList<T>, OperationError>> ReadAsync<T>(Func<CancellationToken, Task<IReadOnlyList<T>>> read,
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<T>, OperationError>(await read(cancellationToken));
    }

    private static async Task<UnitResult<OperationError>> MutateAsync<TRequest>(Guid commandId, Guid id, string operation,
        TRequest request, Actor actor, Func<CatalogueCommand, Task<UnitResult<ErrorList>>> mutation,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (commandId == Guid.Empty || id == Guid.Empty)
            return UnitResult.Failure<OperationError>(new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty())));
        var staff = (Actor.Staff)actor;
        var payload = JsonSerializer.SerializeToUtf8Bytes(new { operation, id, request });
        var command = new CatalogueCommand(commandId, staff.Id, operation, id, SHA256.HashData(payload));
        var result = await mutation(command);
        return result.IsSuccess ? UnitResult.Success<OperationError>() : UnitResult.Failure<OperationError>(ToOperationError(result.Error));
    }

    private static bool CanManage(Actor actor) => actor.Validate().IsSuccess && actor.IsSuperuser()
        && actor.HasPermission(StaffPermission.CataloguesManage);

    private static bool TryFormat(string? value, out ContactFormat format)
    {
        format = value switch
        {
            "phone" => ContactFormat.Phone,
            "email" => ContactFormat.Email,
            "link" => ContactFormat.Link,
            _ => (ContactFormat)(-1)
        };
        return Enum.IsDefined(format);
    }

    private static bool TryIcon(string? value, ContactFormat format, out ContactIcon icon)
    {
        icon = value switch
        {
            "telegram" => ContactIcon.Telegram,
            "vk" => ContactIcon.Vk,
            "whatsapp" => ContactIcon.Whatsapp,
            "instagram" => ContactIcon.Instagram,
            "phone" => ContactIcon.Phone,
            "mail" => ContactIcon.Mail,
            "viber" => ContactIcon.Viber,
            "link" => ContactIcon.Link,
            "message" => ContactIcon.Message,
            "max" => ContactIcon.Max,
            null => ContactIconRules.Default(format),
            _ => (ContactIcon)(-1)
        };
        return Enum.IsDefined(icon);
    }

    private static bool TryConversion(string? value, ContactFormat format, out ContactConversion conversion)
    {
        conversion = value is null ? ContactConversionRules.Default(format)
            : ContactConversionRules.TryParse(value, out var parsed) ? parsed : (ContactConversion)(-1);
        return Enum.IsDefined(conversion) && ContactConversionRules.IsCompatible(format, conversion);
    }

    private static object CreateRequest(string? name, string? format, string? icon, string? conversion)
    {
        if (IsDefaultIcon(icon, format) && IsDefaultConversion(conversion, format))
            return new { name, format };
        if (IsDefaultIcon(icon, format)) return new { name, format, conversion };
        if (IsDefaultConversion(conversion, format)) return new { name, format, icon };
        return new { name, format, icon, conversion };
    }

    private static object UpdateRequest(ContactKindExpectedState? expectedState, string? name, string? format,
        string? icon, string? conversion)
    {
        var state = ExpectedStateProjection(expectedState);
        if (IsDefaultIcon(icon, format) && IsDefaultConversion(conversion, format)) return new { expectedState = state, name, format };
        if (IsDefaultIcon(icon, format)) return new { expectedState = state, name, format, conversion };
        if (IsDefaultConversion(conversion, format)) return new { expectedState = state, name, format, icon };
        return new { expectedState = state, name, format, icon, conversion };
    }

    private static object? ExpectedStateProjection(ContactKindExpectedState? expectedState) => expectedState is null
        ? null
        : IsDefaultIcon(expectedState.Icon, expectedState.Format) && IsDefaultConversion(expectedState.Conversion, expectedState.Format)
            ? new { expectedState.Name, expectedState.Format, expectedState.IsArchived }
            : IsDefaultIcon(expectedState.Icon, expectedState.Format)
                ? new { expectedState.Name, expectedState.Format, expectedState.IsArchived, expectedState.Conversion }
                : IsDefaultConversion(expectedState.Conversion, expectedState.Format)
                    ? new { expectedState.Name, expectedState.Format, expectedState.IsArchived, expectedState.Icon }
                    : new { expectedState.Name, expectedState.Format, expectedState.IsArchived, expectedState.Icon, expectedState.Conversion };

    private static bool IsDefaultIcon(string? icon, string? format) => TryFormat(format, out var parsedFormat)
        && TryIcon(icon, parsedFormat, out var parsedIcon) && parsedIcon == ContactIconRules.Default(parsedFormat);

    private static bool IsDefaultConversion(string? conversion, string? format) => TryFormat(format, out var parsedFormat)
        && TryConversion(conversion, parsedFormat, out var parsed) && parsed == ContactConversionRules.Default(parsedFormat);

    private static bool ValidExpected(ContactKindExpectedState? expected) => expected is not null
        && !string.IsNullOrWhiteSpace(expected.Name) && TryFormat(expected.Format, out _)
        && (expected.Icon is null || TryIcon(expected.Icon, ContactFormat.Link, out _))
        && TryExpectedConversion(expected);

    private static bool TryExpectedConversion(ContactKindExpectedState expected) => TryFormat(expected.Format, out var format)
        && TryConversion(expected.Conversion, format, out _);

    private static Task<UnitResult<ErrorList>> InvalidState(string field) =>
        Task.FromResult(UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), field)));

    private static OperationError ToOperationError(ErrorList errors)
    {
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        if (errors.Issues.Any(issue => issue.Error is ModelError.InvalidState or CatalogueError.SourceInUse
            or CatalogueError.ContactKindInUse or ClientError.UsedContactFormat)) return new OperationError.Conflict(errors);
        return new OperationError.Validation(errors);
    }
}
