using CSharpFunctionalExtensions;
using System.Security.Cryptography;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Persistence.Clients;

/// <summary>Reads and updates client catalogues with transactional replay and usage protection.</summary>
/// <param name="database">The rewrite database connection provider.</param>
public sealed class ClientCataloguesStore(Database database) : IClientCataloguesStore
{
    /// <summary>Returns client sources with usage and archive state.</summary>
    /// <param name="cancellationToken">Cancels the database read.</param>
    public async Task<IReadOnlyList<ClientSourceEntry>> ReadSourcesAsync(CancellationToken cancellationToken) =>
        await database.Query("""
            SELECT source.id AS "Id", source.name AS "Name",
                EXISTS(SELECT 1 FROM public.clients client WHERE client.source_id=source.id) AS "IsUsed",
                source.is_archived AS "IsArchived"
            FROM public.client_sources source ORDER BY source.name, source.id
            """).GetAllAsync<ClientSourceEntry>(cancellationToken);

    /// <summary>Returns contact kinds, including their archival and historical-use state.</summary>
    /// <param name="cancellationToken">Cancels the database read.</param>
    public async Task<IReadOnlyList<ContactKindEntry>> ReadContactKindsAsync(CancellationToken cancellationToken)
    {
        var rows = await database.Query("""
            SELECT id AS "Id", name AS "Name", format::text AS "Format", is_archived AS "IsArchived",
                has_been_used AS "HasBeenUsed", icon::text AS "Icon", conversion AS "Conversion"
            FROM public.contact_kinds ORDER BY is_archived, name, id
            """).GetAllAsync<ContactKindEntry>(cancellationToken);
        return rows;
    }

    /// <summary>Creates a client source and records the command receipt atomically.</summary>
    /// <param name="command">The replay identity, author, target and request fingerprint.</param>
    /// <param name="name">The requested source name.</param>
    /// <param name="cancellationToken">Cancels database work.</param>
    public async Task<UnitResult<ErrorList>> CreateSourceAsync(CatalogueCommand command, string? name, CancellationToken cancellationToken)
    {
        var source = ClientSourceRules.Create(new ClientSourceId(command.TargetId), name);
        if (source.IsFailure) return source.Error;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        var id = command.TargetId;
        await LockTargetAsync(tx, "client-source:" + id.ToString("N"), cancellationToken);
        var exists = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.client_sources WHERE id=@id)")
            .WithParameter("id", id).GetSingleAsync<bool>(cancellationToken);
        if (exists) return Conflict();
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("INSERT INTO public.client_sources(id,name) VALUES (@id,@name)")
            .WithParameter("id", id).WithParameter("name", source.Value.Name).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Renames a source only when its current name matches the expected state.</summary>
    /// <param name="command">The replay identity, author, target and request fingerprint.</param>
    /// <param name="expectedName">The name observed by the caller before editing.</param>
    /// <param name="name">The requested replacement name.</param>
    /// <param name="cancellationToken">Cancels database work.</param>
    public async Task<UnitResult<ErrorList>> RenameSourceAsync(CatalogueCommand command, string? expectedName, string? name, CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        var id = command.TargetId;
        var current = await tx.Query("SELECT name FROM public.client_sources WHERE id=@id FOR UPDATE")
            .WithParameter("id", id).GetSingleOrDefaultAsync<string>(cancellationToken);
        if (current is null) return NotFound();
        if (!string.Equals(current, expectedName, StringComparison.Ordinal)) return Conflict();
        var source = ClientSourceRules.Create(new ClientSourceId(id), current);
        var renamed = source.Value.Rename(name);
        if (renamed.IsFailure) return renamed.Error;
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("UPDATE public.client_sources SET name=@name WHERE id=@id")
            .WithParameter("id", id).WithParameter("name", renamed.Value.Name).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Changes source archive state only when its expected name and state still match.</summary>
    public async Task<UnitResult<ErrorList>> SetClientSourceArchivedAsync(CatalogueCommand command, string? expectedName,
        bool expectedArchived, bool archived, CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        var row = await tx.Query("SELECT name AS \"Name\", is_archived AS \"IsArchived\" FROM public.client_sources WHERE id=@id FOR UPDATE")
            .WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<ClientSourceStateRow>(cancellationToken);
        if (row is null) return NotFound();
        if (!string.Equals(row.Name, expectedName, StringComparison.Ordinal) || row.IsArchived != expectedArchived)
            return Conflict();
        if (row.IsArchived != archived)
        {
            await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
            await tx.Query("UPDATE public.client_sources SET is_archived=@archived WHERE id=@id")
                .WithParameter("id", command.TargetId).WithParameter("archived", archived).ExecuteAsync(cancellationToken);
        }
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Deletes an unused source if the expected source name is still current.</summary>
    /// <param name="command">The replay identity, author, target and request fingerprint.</param>
    /// <param name="expectedName">The name observed by the caller before deletion.</param>
    /// <param name="cancellationToken">Cancels database work.</param>
    public async Task<UnitResult<ErrorList>> DeleteSourceAsync(CatalogueCommand command, string? expectedName, CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        var id = command.TargetId;
        var currentName = await tx.Query("SELECT name FROM public.client_sources WHERE id=@id FOR UPDATE")
            .WithParameter("id", id).GetSingleOrDefaultAsync<string>(cancellationToken);
        if (currentName is null) return NotFound();
        if (!string.Equals(currentName, expectedName, StringComparison.Ordinal)) return Conflict();
        var used = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.clients WHERE source_id=@id)")
            .WithParameter("id", id).GetSingleAsync<bool>(cancellationToken);
        if (used) return ErrorList.Single(new CatalogueError.SourceInUse());
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("DELETE FROM public.client_sources WHERE id=@id")
            .WithParameter("id", id).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Creates a contact kind and records the command receipt atomically.</summary>
    /// <param name="command">The replay identity, author, target and request fingerprint.</param>
    /// <param name="name">The requested kind name.</param>
    /// <param name="format">The kind's contact format.</param>
    /// <param name="icon">The kind's selected icon.</param>
    /// <param name="conversion"></param>
    /// <param name="cancellationToken">Cancels database work.</param>
    public async Task<UnitResult<ErrorList>> CreateContactKindAsync(CatalogueCommand command, string? name,
        ContactFormat format,
        ContactIcon icon,
        ContactConversion conversion,
        CancellationToken cancellationToken)
    {
        var id = command.TargetId;
        var kind = ContactKindRules.Create(new ContactKindId(id), name, format, icon: icon);
        if (kind.IsFailure) return kind.Error;
        var converted = kind.Value.ChangeConversion(conversion);
        if (converted.IsFailure) return converted.Error;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        await LockTargetAsync(tx, "contact-kind:" + id.ToString("N"), cancellationToken);
        var exists = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.contact_kinds WHERE id=@id)")
            .WithParameter("id", id).GetSingleAsync<bool>(cancellationToken);
        if (exists) return Conflict();
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("INSERT INTO public.contact_kinds(id,name,format,icon,conversion) VALUES (@id,@name,@format::public.contact_format,@icon::text,@conversion)")
            .WithParameter("id", id).WithParameter("name", kind.Value.Name).WithParameter("format", ToDatabaseFormat(format))
            .WithParameter("icon", ToDatabaseIcon(icon)).WithParameter("conversion", ContactConversionRules.ToKey(conversion))
            .ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Updates a contact kind only if its expected state is still current.</summary>
    /// <param name="command">The replay identity, author, target and request fingerprint.</param>
    /// <param name="expectedState">The kind state observed before editing.</param>
    /// <param name="name">The requested replacement name.</param>
    /// <param name="format">The requested contact format.</param>
    /// <param name="icon">The requested replacement icon.</param>
    /// <param name="conversion"></param>
    /// <param name="cancellationToken">Cancels database work.</param>
    public async Task<UnitResult<ErrorList>> UpdateContactKindAsync(CatalogueCommand command,
        ContactKindExpectedState expectedState, string? name, ContactFormat format,
        ContactIcon icon,
        ContactConversion conversion,
        CancellationToken cancellationToken)
    {
        var id = command.TargetId;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        var row = await ReadKindAsync(tx, id, lockRow: true, cancellationToken);
        if (row is null) return NotFound();
        if (!Matches(row, expectedState)) return Conflict();
        var kind = ContactKindRules.Create(new ContactKindId(id), row.Name, ReadFormat(row.Format), row.IsArchived, row.HasBeenUsed,
            ReadIcon(row.Icon));
        if (kind.IsFailure) return kind.Error;
        var renamed = kind.Value.Rename(name);
        if (renamed.IsFailure) return renamed.Error;
        var changed = renamed.Value.ChangeFormat(row.HasBeenUsed, format);
        if (changed.IsFailure) return changed.Error;
        var iconChanged = changed.Value.ChangeIcon(icon);
        if (iconChanged.IsFailure) return iconChanged.Error;
        var conversionChanged = iconChanged.Value.ChangeConversion(conversion);
        if (conversionChanged.IsFailure) return conversionChanged.Error;
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("UPDATE public.contact_kinds SET name=@name, format=@format::public.contact_format, icon=@icon::text, conversion=@conversion WHERE id=@id")
            .WithParameter("id", id).WithParameter("name", conversionChanged.Value.Name).WithParameter("format", ToDatabaseFormat(format))
            .WithParameter("icon", ToDatabaseIcon(icon)).WithParameter("conversion", ContactConversionRules.ToKey(conversion))
            .ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Archives or restores a contact kind if its current archive state matches the expectation.</summary>
    /// <param name="command">The replay identity, author, target and request fingerprint.</param>
    /// <param name="expectedArchived">The archive state observed before the request.</param>
    /// <param name="archived">Whether the kind should be archived after the operation.</param>
    /// <param name="cancellationToken">Cancels database work.</param>
    public async Task<UnitResult<ErrorList>> SetContactKindArchivedAsync(CatalogueCommand command, bool expectedArchived, bool archived,
        CancellationToken cancellationToken)
    {
        var id = command.TargetId;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        var row = await ReadKindAsync(tx, id, lockRow: true, cancellationToken);
        if (row is null) return NotFound();
        if (row.IsArchived != expectedArchived) return Conflict();
        if (row.IsArchived == archived)
        {
            await SaveCommandAsync(tx, command, cancellationToken);
            await tx.CommitAsync(cancellationToken);
            return UnitResult.Success<ErrorList>();
        }
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("UPDATE public.contact_kinds SET is_archived=@archived WHERE id=@id")
            .WithParameter("id", id).WithParameter("archived", archived).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Deletes a contact kind only when it has never been used and its state is current.</summary>
    /// <param name="command">The replay identity, author, target and request fingerprint.</param>
    /// <param name="expectedState">The kind state observed before deletion.</param>
    /// <param name="cancellationToken">Cancels database work.</param>
    public async Task<UnitResult<ErrorList>> DeleteContactKindAsync(CatalogueCommand command, ContactKindExpectedState expectedState, CancellationToken cancellationToken)
    {
        var id = command.TargetId;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        var row = await ReadKindAsync(tx, id, lockRow: true, cancellationToken);
        if (row is null) return NotFound();
        if (!Matches(row, expectedState)) return Conflict();
        if (row.HasBeenUsed) return ErrorList.Single(new CatalogueError.ContactKindInUse());
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("DELETE FROM public.contact_kinds WHERE id=@id")
            .WithParameter("id", id).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static Task<ContactKindRow?> ReadKindAsync(DatabaseTransaction tx, Guid id, bool lockRow,
        CancellationToken cancellationToken) => tx.Query($"""
            SELECT id AS "Id", name AS "Name", format::text AS "Format", is_archived AS "IsArchived",
                has_been_used AS "HasBeenUsed", icon::text AS "Icon", conversion AS "Conversion"
            FROM public.contact_kinds WHERE id=@id{(lockRow ? " FOR UPDATE" : "")}
            """).WithParameter("id", id).GetSingleOrDefaultAsync<ContactKindRow?>(cancellationToken);

    private static async Task<Result<bool, ErrorList>> ReplayAsync(DatabaseTransaction tx, CatalogueCommand command, CancellationToken token)
    {
        await tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 0))")
            .WithParameter("key", "catalogue-command:" + command.Id.ToString("N")).ExecuteAsync(token);
        var prior = await tx.Query("""
            SELECT author_staff_id AS "AuthorId", operation AS "Operation", target_id AS "TargetId", request_fingerprint AS "Fingerprint"
            FROM public.catalogue_commands WHERE command_id=@id
            """).WithParameter("id", command.Id).GetSingleOrDefaultAsync<CommandRow?>(token);
        if (prior is null) return Result.Success<bool, ErrorList>(false);
        if (prior.AuthorId != command.AuthorId.Value || prior.Operation != command.Operation || prior.TargetId != command.TargetId
            || !CryptographicOperations.FixedTimeEquals(prior.Fingerprint, command.Fingerprint))
            return ErrorList.Single(new ModelError.InvalidState(), "commandId");
        return Result.Success<bool, ErrorList>(true);
    }

    private static async Task SaveCommandAsync(DatabaseTransaction tx, CatalogueCommand command, CancellationToken token) =>
        await tx.Query("""
            INSERT INTO public.catalogue_commands(command_id,author_staff_id,operation,target_id,request_fingerprint)
            VALUES (@command,@author,@operation,@target,@fingerprint)
            """).WithParameter("command", command.Id).WithParameter("author", command.AuthorId.Value)
            .WithParameter("operation", command.Operation).WithParameter("target", command.TargetId)
            .WithParameter("fingerprint", command.Fingerprint).ExecuteAsync(token);

    private static Task LockTargetAsync(DatabaseTransaction tx, string key, CancellationToken token) =>
        tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 0))")
            .WithParameter("key", "catalogue-target:" + key).ExecuteAsync(token);

    private static string ToDatabaseFormat(ContactFormat format) => format switch
    {
        ContactFormat.Phone => "phone",
        ContactFormat.Email => "email",
        ContactFormat.Link => "link",
        _ => throw new ArgumentOutOfRangeException(nameof(format))
    };

    private static bool Matches(ContactKindRow row, ContactKindExpectedState expected) =>
        string.Equals(row.Name, expected.Name, StringComparison.Ordinal)
        && string.Equals(row.Format, expected.Format, StringComparison.Ordinal)
        && string.Equals(row.Icon, expected.Icon ?? ToDatabaseIcon(ContactIconRules.Default(ReadFormat(expected.Format))), StringComparison.Ordinal)
        && string.Equals(row.Conversion, expected.Conversion ?? ContactConversionRules.ToKey(ContactConversionRules.Default(ReadFormat(expected.Format))), StringComparison.Ordinal)
        && row.IsArchived == expected.IsArchived;

    private static ContactFormat ReadFormat(string value) => value switch
    {
        "phone" => ContactFormat.Phone,
        "email" => ContactFormat.Email,
        "link" => ContactFormat.Link,
        _ => throw new InvalidOperationException("Unknown contact format in database.")
    };

    private static string ToDatabaseIcon(ContactIcon icon) => icon switch
    {
        ContactIcon.Telegram => "telegram",
        ContactIcon.Vk => "vk",
        ContactIcon.Whatsapp => "whatsapp",
        ContactIcon.Instagram => "instagram",
        ContactIcon.Phone => "phone",
        ContactIcon.Mail => "mail",
        ContactIcon.Viber => "viber",
        ContactIcon.Link => "link",
        ContactIcon.Message => "message",
        ContactIcon.Max => "max",
        _ => throw new ArgumentOutOfRangeException(nameof(icon))
    };

    private static ContactIcon ReadIcon(string value) => value switch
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
        _ => throw new InvalidOperationException("Unknown contact icon in database.")
    };

    private static UnitResult<ErrorList> NotFound() =>
        UnitResult.Failure(ErrorList.Single(new ModelError.NotFound()));
    private static UnitResult<ErrorList> Conflict() =>
        UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));
    private sealed record ContactKindRow(Guid Id, string Name, string Format, bool IsArchived, bool HasBeenUsed, string Icon,
        string Conversion);
    private sealed record CommandRow(Guid AuthorId, string Operation, Guid TargetId, byte[] Fingerprint);
    private sealed record ClientSourceStateRow(string Name, bool IsArchived);
}
