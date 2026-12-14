using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Persistence.Access;

/// <summary>Reads and atomically updates staff directory profiles.</summary>
/// <param name="database">The rewrite database connection provider.</param>
/// <param name="protection">The staff contact data protector.</param>
public sealed class StaffDirectoryStore(Database database, StaffProfileProtection protection) : IStaffDirectoryStore, ICurrentStaffProfileName
{
    /// <inheritdoc />
    public Task<string?> GetFirstNameAsync(StaffId staffId, CancellationToken cancellationToken) =>
        database.Query("SELECT first_name FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", staffId.Value).GetSingleOrDefaultAsync<string>(cancellationToken);

    /// <inheritdoc />
    public async Task<IReadOnlyList<StaffDirectoryEntry>> ReadAsync(CancellationToken cancellationToken)
    {
        var accounts = await database.Query("""
            SELECT state.staff_id AS "Id", credential.login AS "Login", state.role::text AS "Role",
                   state.is_blocked AS "IsBlocked", state.is_archived AS "IsArchived",
                   state.first_name AS "FirstName", state.last_name AS "LastName",
                   state.participates_in_scheduling AS "ParticipatesInScheduling",
                   state.is_listed_on_landing AS "IsListedOnLanding"
            FROM public.staff_access_state state
            JOIN public.staff_credentials credential ON credential.staff_id = state.staff_id
            ORDER BY credential.normalized_login, state.staff_id
            """).GetAllAsync<AccountRow>(cancellationToken);
        var contacts = await database.Query("""
            SELECT contact.staff_id AS "StaffId", contact.id AS "Id", contact.kind_id AS "KindId",
                   kind.name AS "KindName", kind.format::text AS "Format", kind.icon::text AS "Icon",
                   kind.conversion AS "Conversion",
                   contact.protected_value AS "Value", contact.protected_comment AS "Comment",
                   contact.is_primary AS "IsPrimary"
            FROM public.staff_contacts contact
            JOIN public.contact_kinds kind ON kind.id = contact.kind_id
            JOIN public.staff_access_state state ON state.staff_id = contact.staff_id
            ORDER BY contact.staff_id, kind.name, contact.id
            """).GetAllAsync<ContactRow>(cancellationToken);
        var byStaff = contacts.GroupBy(contact => contact.StaffId).ToDictionary(group => group.Key,
            group => (IReadOnlyList<StaffDirectoryContact>)group.Select(contact => new StaffDirectoryContact(
                contact.Id, contact.KindId, contact.KindName, contact.Format,
                protection.UnprotectValue(contact.StaffId, contact.Id, contact.Value),
                protection.UnprotectComment(contact.StaffId, contact.Id, contact.Comment), contact.IsPrimary)
                { Icon = contact.Icon, Conversion = contact.Conversion }).ToArray());
        return accounts.Select(account => new StaffDirectoryEntry(account.Id, account.Login, account.Role,
            account.IsBlocked, account.IsArchived, account.FirstName, account.LastName,
            byStaff.GetValueOrDefault(account.Id) ?? Array.Empty<StaffDirectoryContact>())
            { ParticipatesInScheduling = account.ParticipatesInScheduling, IsListedOnLanding = account.IsListedOnLanding }).ToArray();
    }

    /// <inheritdoc />
    public async Task<StaffDirectoryEntry?> ReadOwnAsync(StaffId staffId, CancellationToken cancellationToken)
    {
        var account = await database.Query("""
            SELECT state.staff_id AS "Id", credential.login AS "Login", state.role::text AS "Role",
                   state.is_blocked AS "IsBlocked", state.is_archived AS "IsArchived",
                   state.first_name AS "FirstName", state.last_name AS "LastName",
                   state.participates_in_scheduling AS "ParticipatesInScheduling",
                   state.is_listed_on_landing AS "IsListedOnLanding"
            FROM public.staff_access_state state
            JOIN public.staff_credentials credential ON credential.staff_id = state.staff_id
            WHERE state.staff_id=@id
            """).WithParameter("id", staffId.Value).GetSingleOrDefaultAsync<AccountRow>(cancellationToken);
        if (account is null) return null;
        var contacts = await database.Query("""
            SELECT contact.staff_id AS "StaffId", contact.id AS "Id", contact.kind_id AS "KindId",
                   kind.name AS "KindName", kind.format::text AS "Format", kind.icon::text AS "Icon",
                   kind.conversion AS "Conversion", contact.protected_value AS "Value",
                   contact.protected_comment AS "Comment", contact.is_primary AS "IsPrimary"
            FROM public.staff_contacts contact
            JOIN public.contact_kinds kind ON kind.id=contact.kind_id
            WHERE contact.staff_id=@id
            ORDER BY kind.name, contact.id
            """).WithParameter("id", staffId.Value).GetAllAsync<ContactRow>(cancellationToken);
        return new StaffDirectoryEntry(account.Id, account.Login, account.Role, account.IsBlocked, account.IsArchived,
            account.FirstName, account.LastName, contacts.Select(contact => new StaffDirectoryContact(contact.Id,
                contact.KindId, contact.KindName, contact.Format,
                protection.UnprotectValue(contact.StaffId, contact.Id, contact.Value),
                protection.UnprotectComment(contact.StaffId, contact.Id, contact.Comment), contact.IsPrimary)
            { Icon = contact.Icon, Conversion = contact.Conversion }).ToArray())
        { ParticipatesInScheduling = account.ParticipatesInScheduling, IsListedOnLanding = account.IsListedOnLanding };
    }

    /// <inheritdoc />
    public Task<IReadOnlyList<ContactKindEntry>> ReadOwnContactKindsAsync(CancellationToken cancellationToken) =>
        database.Query("""
            SELECT id AS "Id", name AS "Name", format::text AS "Format", is_archived AS "IsArchived",
                   has_been_used AS "HasBeenUsed", icon::text AS "Icon", conversion AS "Conversion"
            FROM public.contact_kinds ORDER BY name, id
            """).GetAllAsync<ContactKindEntry>(cancellationToken);

    /// <inheritdoc />
    public async Task<CSharpFunctionalExtensions.UnitResult<ErrorList>> UpdateProfileAsync(
        StaffId authorId, StaffId staffId, StaffProfileValues values, CancellationToken cancellationToken)
        => await UpdateProfileCoreAsync(authorId, staffId, values, true, cancellationToken);

    /// <inheritdoc />
    public Task<CSharpFunctionalExtensions.UnitResult<ErrorList>> UpdateOwnProfileAsync(
        StaffId staffId, StaffProfileValues values, CancellationToken cancellationToken) =>
        UpdateProfileCoreAsync(staffId, staffId, values, false, cancellationToken);

    private async Task<CSharpFunctionalExtensions.UnitResult<ErrorList>> UpdateProfileCoreAsync(
        StaffId authorId, StaffId staffId, StaffProfileValues values, bool updateAccessFields,
        CancellationToken cancellationToken)
    {
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        await SchedulingLocks.AcquireAsync(transaction, [("staff", staffId.Value)], cancellationToken);
        var currentProfile = await transaction.Query("""
            SELECT role::text AS "Role", first_name AS "FirstName", last_name AS "LastName",
                participates_in_scheduling AS "ParticipatesInScheduling", is_listed_on_landing AS "IsListedOnLanding"
            FROM public.staff_access_state WHERE staff_id=@id FOR UPDATE
            """).WithParameter("id", staffId.Value).GetSingleOrDefaultAsync<ProfileRow>(cancellationToken);
        if (currentProfile is null) return ErrorList.Single(new ModelError.NotFound(), "staffId");
        var calendarStorageAvailable = await transaction.Query(
            "SELECT to_regclass('public.calendar_meetings') IS NOT NULL")
            .GetSingleAsync<bool>(cancellationToken);
        if (updateAccessFields && !values.ParticipatesInScheduling && calendarStorageAvailable
            && await transaction.Query("""
                SELECT EXISTS(SELECT 1 FROM public.calendar_visible_meetings m
                  WHERE m.staff_id=@staff AND m.starts_at >= clock_timestamp()
                    AND EXISTS (SELECT 1 FROM public.calendar_meeting_participants p
                      WHERE p.meeting_id=m.id AND p.status IN ('scheduled','completed')))
                """).WithParameter("staff", staffId.Value).GetSingleAsync<bool>(cancellationToken))
            return ErrorList.Single(new CatalogueError.FutureAppointmentsExist(), "participatesInScheduling");

        var ids = values.Contacts.Select(contact => contact.Id).ToArray();
        if (ids.Any(id => id == Guid.Empty) || ids.Distinct().Count() != ids.Length)
            return ErrorList.Single(new ClientError.DuplicateContact(), "contacts");
        foreach (var id in ids.Order())
            await LockAsync(transaction, "staff-contact:" + id.ToString("N"), cancellationToken);
        var current = await transaction.Query("""
            SELECT id AS "Id", kind_id AS "KindId", protected_value AS "ProtectedValue",
                protected_comment AS "ProtectedComment", is_primary AS "IsPrimary"
            FROM public.staff_contacts WHERE staff_id=@id FOR UPDATE
            """).WithParameter("id", staffId.Value).GetAllAsync<ExistingContactRow>(cancellationToken);
        var currentById = current.ToDictionary(contact => contact.Id);
        var normalizedValues = new Dictionary<Guid, string>();
        var kindIds = values.Contacts.Select(contact => contact.KindId).Distinct().Order().ToArray();
        if (kindIds.Length > 0)
            await transaction.Query("SELECT id FROM public.contact_kinds WHERE id=ANY(@ids) ORDER BY id FOR UPDATE")
                .WithParameter("ids", kindIds).GetAllAsync<Guid>(cancellationToken);

        foreach (var contact in values.Contacts)
        {
            var claimed = await transaction.Query("SELECT EXISTS(SELECT 1 FROM public.staff_contacts WHERE id=@id AND staff_id<>@staff)")
                .WithParameter("id", contact.Id).WithParameter("staff", staffId.Value).GetSingleAsync<bool>(cancellationToken);
            if (claimed) return ErrorList.Single(new ModelError.InvalidState(), "contacts.id");

            var kind = await transaction.Query("""
                SELECT id AS "Id", name AS "Name", format::text AS "Format", is_archived AS "IsArchived", has_been_used AS "HasBeenUsed",
                       conversion AS "Conversion"
                FROM public.contact_kinds WHERE id=@id
                """).WithParameter("id", contact.KindId).GetSingleOrDefaultAsync<KindRow>(cancellationToken);
            if (kind is null) return ErrorList.Single(new ModelError.InvalidValue(), "contacts.kindId");
            var format = kind.Format switch
            {
                "phone" => ContactFormat.Phone, "email" => ContactFormat.Email, "link" => ContactFormat.Link,
                _ => (ContactFormat)(-1)
            };
            var contactKind = ContactKindRules.Create(new ContactKindId(kind.Id), kind.Name, format,
                kind.IsArchived, kind.HasBeenUsed);
            if (contactKind.IsFailure) return ErrorList.Single(new ModelError.InvalidValue(), "contacts.kindId");

            var prior = currentById.GetValueOrDefault(contact.Id);
            var priorValue = prior is null ? null : protection.UnprotectValue(staffId.Value, contact.Id, prior.ProtectedValue);
            var normalizedValue = contact.Value?.Trim() ?? "";
            if (prior is not null && prior.KindId == contact.KindId && priorValue == normalizedValue) continue;
            if (!ContactConversionRules.TryParse(kind.Conversion, out var conversion))
                return ErrorList.Single(new ModelError.InvalidValue(), "contacts.kindId");
            var convertedKind = contactKind.Value.ChangeConversion(conversion);
            if (convertedKind.IsFailure) return ErrorList.Single(new ModelError.InvalidValue(), "contacts.kindId");
            var isPreservedArchived = kind.IsArchived && prior is not null && prior.KindId == contact.KindId && priorValue == normalizedValue;
            var valid = isPreservedArchived
                ? ClientContactRules.Restore(new ClientContactId(contact.Id), convertedKind.Value, normalizedValue, contact.Comment, contact.IsPrimary)
                : ClientContactRules.Create(new ClientContactId(contact.Id), convertedKind.Value, normalizedValue, contact.Comment, contact.IsPrimary);
            if (valid.IsFailure) return valid.Error;
            normalizedValues[contact.Id] = valid.Value.Value;
        }
        foreach (var group in values.Contacts.GroupBy(contact => contact.KindId))
            if (group.Count(contact => contact.IsPrimary) != 1)
                return ErrorList.Single(new ClientError.PrimaryContactRequired(new ContactKindId(group.Key)), "contacts");

        if (updateAccessFields)
            await transaction.Query("""
                UPDATE public.staff_access_state
                SET first_name=@first,last_name=@last,role=COALESCE(CAST(@role AS public.staff_access_role),role),
                    participates_in_scheduling=@participates,is_listed_on_landing=@landing
                WHERE staff_id=@id
                """)
                .WithParameter("first", values.FirstName?.Trim()).WithParameter("last", values.LastName?.Trim())
                .WithParameter("role", values.Role?.ToString().ToLowerInvariant(), System.Data.DbType.String)
                .WithParameter("participates", values.ParticipatesInScheduling)
                .WithParameter("landing", values.IsListedOnLanding)
                .WithParameter("id", staffId.Value).ExecuteAsync(cancellationToken);
        else
            await transaction.Query("""
                UPDATE public.staff_access_state SET first_name=@first,last_name=@last WHERE staff_id=@id
                """)
                .WithParameter("first", values.FirstName?.Trim()).WithParameter("last", values.LastName?.Trim())
                .WithParameter("id", staffId.Value).ExecuteAsync(cancellationToken);
        var auditFields = new Dictionary<string, object>();
        if (currentProfile.FirstName != values.FirstName?.Trim() || currentProfile.LastName != values.LastName?.Trim())
            auditFields["nameChanged"] = true;
        if (updateAccessFields && currentProfile.ParticipatesInScheduling != values.ParticipatesInScheduling)
            auditFields["participatesInScheduling"] = new { before = currentProfile.ParticipatesInScheduling, after = values.ParticipatesInScheduling };
        if (updateAccessFields && currentProfile.IsListedOnLanding != values.IsListedOnLanding)
            auditFields["isListedOnLanding"] = new { before = currentProfile.IsListedOnLanding, after = values.IsListedOnLanding };
        if (updateAccessFields && values.Role is { } newRole && !string.Equals(currentProfile.Role, newRole.ToString(), StringComparison.OrdinalIgnoreCase))
        {
            auditFields["staffRole"] = new { before = currentProfile.Role, after = newRole.ToString().ToLowerInvariant() };
            await transaction.Query("""
                INSERT INTO public.staff_security_events(id,author_staff_id,target_staff_id,operation,session_id,occurred_at)
                VALUES (@id,@author,@target,'AccountAccessChanged',NULL,CURRENT_TIMESTAMP)
                """).WithParameter("id", Guid.CreateVersion7()).WithParameter("author", authorId.Value)
                .WithParameter("target", staffId.Value).ExecuteAsync(cancellationToken);
        }
        if (current.Count != values.Contacts.Count || values.Contacts.Any(contact =>
            !currentById.TryGetValue(contact.Id, out var prior) || prior.KindId != contact.KindId
            || prior.IsPrimary != contact.IsPrimary
            || protection.UnprotectValue(staffId.Value, contact.Id, prior.ProtectedValue)
                != normalizedValues.GetValueOrDefault(contact.Id, contact.Value!.Trim())
            || protection.UnprotectComment(staffId.Value, contact.Id, prior.ProtectedComment)
                != (string.IsNullOrWhiteSpace(contact.Comment) ? null : contact.Comment.Trim())))
            auditFields["contactsChanged"] = true;
        await transaction.Query("DELETE FROM public.staff_contacts WHERE staff_id=@id")
            .WithParameter("id", staffId.Value).ExecuteAsync(cancellationToken);
        foreach (var contact in values.Contacts)
            await transaction.Query("""
                INSERT INTO public.staff_contacts(id,staff_id,kind_id,protected_value,protected_comment,is_primary)
                VALUES (@id,@staff,@kind,@value,@comment,@primary)
                """).WithParameter("id", contact.Id).WithParameter("staff", staffId.Value)
                .WithParameter("kind", contact.KindId)
                .WithParameter("value", protection.ProtectValue(staffId.Value, contact.Id,
                    normalizedValues.GetValueOrDefault(contact.Id, contact.Value!.Trim())))
                .WithParameter("comment", protection.ProtectComment(staffId.Value, contact.Id, string.IsNullOrWhiteSpace(contact.Comment) ? null : contact.Comment.Trim()))
                .WithParameter("primary", contact.IsPrimary).ExecuteAsync(cancellationToken);
        await AuditContext.SetChangedFieldsAsync(transaction, auditFields, cancellationToken);
        await transaction.Query("""
            INSERT INTO public.staff_profile_changes(command_id,author_staff_id,target_staff_id)
            VALUES (@command,@author,@target)
            """).WithParameter("command", Guid.NewGuid()).WithParameter("author", authorId.Value)
            .WithParameter("target", staffId.Value).ExecuteAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return CSharpFunctionalExtensions.UnitResult.Success<ErrorList>();
    }

    private sealed record AccountRow(Guid Id, string Login, string Role, bool IsBlocked, bool IsArchived, string? FirstName, string? LastName, bool ParticipatesInScheduling, bool IsListedOnLanding);
    private sealed record ContactRow(Guid StaffId, Guid Id, Guid KindId, string KindName, string Format, string Icon,
        string Conversion, string Value, string? Comment, bool IsPrimary);
    private sealed record ExistingContactRow(Guid Id, Guid KindId, string ProtectedValue, string? ProtectedComment, bool IsPrimary);
    private sealed record ProfileRow(string Role, string? FirstName, string? LastName,
        bool ParticipatesInScheduling, bool IsListedOnLanding);
    private sealed record KindRow(Guid Id, string Name, string Format, bool IsArchived, bool HasBeenUsed, string Conversion);

    private static async Task LockAsync(DatabaseTransaction transaction, string key, CancellationToken cancellationToken) =>
        await transaction.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", key).ExecuteAsync(cancellationToken);
}
