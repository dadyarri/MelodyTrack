using System.Collections.Immutable;
using System.Net.Mail;
using System.Text.RegularExpressions;
using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Domain.Rules;

public static class ClientSourceRules
{
    public static Result<ClientSource, ErrorList> Create(ClientSourceId id, string? name)
    {
        var validName = Validation.Required("name", name);
        var validation = Validation.Collect(Validation.Identifier(id.Value), Validation.Check(validName));
        if (validation.IsFailure) return validation.Error;
        return new ClientSource(id, validName.Value);
    }

    public static Result<ClientSource, ErrorList> Rename(this ClientSource model, string? name)
    {
        var validName = Validation.Required("name", name);
        return validName.IsFailure ? validName.Error : model.Rename(validName.Value);
    }
}

public static class ContactKindRules
{
    public static Result<ContactKind, ErrorList> Create(ContactKindId id, string? name, ContactFormat format,
        bool isArchived = false, bool hasBeenUsed = false, ContactIcon? icon = null)
    {
        var validName = Validation.Required("name", name);
        var validation = new ErrorListBuilder()
            .Add(Validation.Identifier(id.Value))
            .Add(Validation.Check(validName))
            .AddIf(!Enum.IsDefined(format), new ModelError.InvalidValue(), "format")
            .AddIf(icon is { } suppliedIcon && !Enum.IsDefined(suppliedIcon), new ModelError.InvalidValue(), "icon")
            .ToResult();
        if (validation.IsFailure) return validation.Error;
        return new ContactKind(id, validName.Value, format, icon ?? ContactIconRules.Default(format))
            { IsArchived = isArchived, HasBeenUsed = hasBeenUsed };
    }

    public static ContactKind Archive(this ContactKind model) => model with { IsArchived = true };

    public static ContactKind Unarchive(this ContactKind model) => model with { IsArchived = false };

    public static bool CanDelete(bool hasBeenUsed) => !hasBeenUsed;

    public static Result<ContactKind, ErrorList> Rename(this ContactKind model, string? name)
    {
        var validName = Validation.Required("name", name);
        if (validName.IsFailure) return validName.Error;
        return model with { Name = validName.Value };
    }

    public static Result<ContactKind, ErrorList> ChangeFormat(this ContactKind model, bool hasBeenUsed, ContactFormat format)
    {
        if (!Enum.IsDefined(format)) return ErrorList.Single(new ModelError.InvalidValue(), "format");
        if (hasBeenUsed && format != model.Format) return ErrorList.Single(new ClientError.UsedContactFormat());
        var conversion = ContactConversionRules.IsCompatible(format, model.Conversion)
            ? model.Conversion : ContactConversionRules.Default(format);
        return model with { Format = format, Conversion = conversion };
    }

    public static Result<ContactKind, ErrorList> ChangeIcon(this ContactKind model, ContactIcon icon)
    {
        if (!Enum.IsDefined(icon)) return ErrorList.Single(new ModelError.InvalidValue(), "icon");
        return model with { Icon = icon };
    }

    public static Result<ContactKind, ErrorList> ChangeConversion(this ContactKind model, ContactConversion conversion)
    {
        if (!Enum.IsDefined(conversion) || !ContactConversionRules.IsCompatible(model.Format, conversion))
            return ErrorList.Single(new ModelError.InvalidValue(), "conversion");
        return model with { Conversion = conversion };
    }
}

public static class ClientContactRules
{
    public static Result<ClientContact, ErrorList> Create(ClientContactId id, ContactKind kind, string? value, string? comment, bool isPrimary)
    {
        value = value?.Trim() ?? "";
        var validation = Validate(id, kind, value, requireActiveKind: true, historical: false);
        if (validation.IsFailure) return validation.Error;
        value = NormalizeValue(kind, value);
        return new ClientContact(id, kind.Id, value, Validation.OptionalText(comment), isPrimary);
    }

    public static Result<ClientContact, ErrorList> Restore(ClientContactId id, ContactKind kind, string? value, string? comment, bool isPrimary)
    {
        var validation = Validate(id, kind, value?.Trim() ?? "", requireActiveKind: false, historical: true);
        if (validation.IsFailure) return validation.Error;
        return new ClientContact(id, kind.Id, value!, comment, isPrimary);
    }

    private static UnitResult<ErrorList> Validate(ClientContactId id, ContactKind kind, string value, bool requireActiveKind,
        bool historical)
    {
        var valid = IsCurrentValueValid(kind, value)
            || historical && IsLegacyValueValid(kind.Format, value);
        return Validation.Collect(Validation.Identifier(id.Value), Validation.Identifier(kind.Id.Value, "kindId"),
            requireActiveKind && kind.IsArchived ? UnitResult.Failure(ErrorList.Single(new ClientError.ContactKindArchived(), "kindId")) : UnitResult.Success<ErrorList>(),
            valid ? UnitResult.Success<ErrorList>() : UnitResult.Failure(ErrorList.Single(new ClientError.InvalidContactValue(), "value")));
    }

    private static bool IsLegacyValueValid(ContactFormat format, string value) => format switch
    {
        ContactFormat.Phone => !string.IsNullOrWhiteSpace(value) && value.Any(char.IsDigit)
            && value.All(character => char.IsDigit(character) || char.IsWhiteSpace(character) || "+()-.".Contains(character))
            && value.Count(character => character == '+') <= 1 && (!value.Contains('+') || value.StartsWith('+')),
        ContactFormat.Email => MailAddress.TryCreate(value, out _),
        ContactFormat.Link => Uri.IsWellFormedUriString(value, UriKind.Absolute),
        _ => false
    };

    private static bool IsCurrentValueValid(ContactKind kind, string value) => kind.Format switch
    {
        ContactFormat.Phone => IsPhoneNumber(value),
        ContactFormat.Email => MailAddress.TryCreate(value, out _),
        ContactFormat.Link => IsSafeHttpUrl(value) || IsSupportedLinkValue(kind.Conversion, value)
            || kind.Conversion == ContactConversion.Viber && IsViberLink(value),
        _ => false
    };

    private static string NormalizeValue(ContactKind kind, string value)
    {
        if (kind.Format == ContactFormat.Phone) return NormalizePhone(value);
        if (kind.Format == ContactFormat.Email) return new MailAddress(value).Address;
        if (IsSafeHttpUrl(value) || IsViberLink(value)) return value;
        if (value.StartsWith('@')) return kind.Conversion switch
        {
            ContactConversion.Telegram => "https://t.me/" + value[1..],
            ContactConversion.Vk => "https://vk.ru/" + value[1..],
            ContactConversion.Instagram => "https://instagram.com/" + value[1..],
            ContactConversion.Max => "https://max.ru/" + value[1..],
            _ => value
        };
        var phone = NormalizePhone(value);
        return kind.Conversion switch
        {
            ContactConversion.Telegram => "https://t.me/" + phone,
            ContactConversion.Whatsapp => "https://wa.me/" + phone[1..],
            ContactConversion.Viber => "viber://chat?number=" + Uri.EscapeDataString(phone),
            _ => value
        };
    }

    private static string NormalizePhone(string value)
    {
        var digits = new string(value.Where(character => character is >= '0' and <= '9').ToArray());
        return value.StartsWith('+') ? "+" + digits : "+7" + digits[1..];
    }

    private static bool IsViberLink(string value) => value.StartsWith("viber://chat?number=%2B", StringComparison.Ordinal)
        && IsPhoneNumber(Uri.UnescapeDataString(value[20..]));

    private static bool IsPhoneNumber(string value)
    {
        if (string.IsNullOrWhiteSpace(value)) return false;
        var digits = new System.Text.StringBuilder(value.Length);
        var index = 0;
        if (value[0] == '+') index++;
        for (; index < value.Length; index++)
        {
            var character = value[index];
            if (character is >= '0' and <= '9') digits.Append(character);
            else if (character is ' ' or '\t' or '\n' or '\r' or '\f' or '\v' or '(' or ')' or '.' or '-') continue;
            else return false;
        }

        if (digits.Length is < 1 or > 15) return false;
        if (value[0] == '+') return digits[0] != '0';
        return digits.Length == 11 && digits[0] == '8';
    }

    private static bool IsSafeHttpUrl(string value) => Uri.TryCreate(value, UriKind.Absolute, out var uri)
        && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)
        && Uri.IsWellFormedUriString(value, UriKind.Absolute);

    private static bool IsSupportedLinkValue(ContactConversion conversion, string value) => conversion switch
    {
        ContactConversion.Telegram => IsHandle(value, "^[A-Za-z0-9_]{1,32}$") || IsPhoneNumber(value),
        ContactConversion.Vk => IsHandle(value, "^[A-Za-z0-9_.]{1,64}$"),
        ContactConversion.Max => IsHandle(value, "^[A-Za-z0-9_]+$"),
        ContactConversion.Instagram => IsInstagramHandle(value),
        ContactConversion.Whatsapp or ContactConversion.Viber => IsPhoneNumber(value),
        _ => false
    };

    private static bool IsHandle(string value, string pattern) => value.Length > 1 && value[0] == '@'
        && Regex.IsMatch(value[1..], pattern, RegexOptions.CultureInvariant);

    private static bool IsInstagramHandle(string value)
    {
        if (value.Length < 2 || value[0] != '@') return false;
        var handle = value[1..];
        return !handle.Contains("..", StringComparison.Ordinal)
            && Regex.IsMatch(handle, "^[A-Za-z0-9_](?:[A-Za-z0-9_.]{0,28}[A-Za-z0-9_])?$", RegexOptions.CultureInvariant);
    }

    internal static ClientContact SetPrimary(this ClientContact model, bool primary) => model with { IsPrimary = primary };
}

public static class ClientRules
{
    private static UnitResult<ErrorList> ValidateContacts(ImmutableArray<ClientContact> contacts)
    {
        var errors = new ErrorListBuilder();
        if (contacts.Select(contact => contact.Id).Distinct().Count() != contacts.Length)
            errors.Add(new ClientError.DuplicateContact(), "contacts");
        foreach (var group in contacts.GroupBy(contact => contact.KindId))
        {
            if (group.Count(contact => contact.IsPrimary) != 1)
                errors.Add(new ClientError.PrimaryContactRequired(group.Key), "contacts");
        }
        return errors.ToResult();
    }

    public static Result<Client, ErrorList> Create(ClientId id, ClientProfile profile,
        IEnumerable<ClientContact> contacts, DateTimeOffset createdAt)
    {
        var values = contacts.ToImmutableArray();
        var validation = Validation.Collect(Validation.Identifier(id.Value), Validation.Identifier(profile.SourceId?.Value ?? Guid.Empty, "sourceId"), ValidateContacts(values));
        if (validation.IsFailure) return validation.Error;
        return new Client(id, profile, values) { CreatedAt = createdAt.ToUniversalTime() };
    }

    public static Result<Client, ErrorList> Restore(ClientId id, ClientProfile profile,
        IEnumerable<ClientContact> contacts,
        DateTimeOffset createdAt, bool isArchived)
    {
        var values = contacts.ToImmutableArray();
        var source = profile.SourceId is { } sourceId
            ? Validation.Identifier(sourceId.Value, "sourceId")
            : UnitResult.Success<ErrorList>();
        var validation = Validation.Collect(Validation.Identifier(id.Value), source, ValidateContacts(values));
        if (validation.IsFailure) return validation.Error;
        return new Client(id, profile, values)
        {
            CreatedAt = createdAt.ToUniversalTime(),
            IsArchived = isArchived
        };
    }

    public static Result<Client, ErrorList> UpdateProfile(this Client model, ClientProfile profile)
    {
        var validation = Validation.Identifier(profile.SourceId?.Value ?? Guid.Empty, "sourceId");
        if (validation.IsFailure) return validation.Error;
        if (!string.Equals(model.Profile.Notes, profile.Notes, StringComparison.Ordinal))
            return ErrorList.Single(new ModelError.InvalidState(), "notes");
        return model with { Profile = profile };
    }

    public static Client Unarchive(this Client model) => model with { IsArchived = false };

    public static Result<Client, ErrorList> Archive(this Client model, SchedulingUsage usage)
    {
        var validation = Validation.Archive(usage);
        if (validation.IsFailure) return validation.Error;
        return model with { IsArchived = true };
    }

    public static Result<Client, ErrorList> ReplaceContacts(this Client model, IEnumerable<ClientContact> contacts)
    {
        var values = contacts.ToImmutableArray();
        var validation = ValidateContacts(values);
        if (validation.IsFailure) return validation.Error;
        return model with { Contacts = values };
    }

    public static Result<Client, ErrorList> SelectPrimary(this Client model, ClientContactId contactId)
    {
        var selected = ImmutableArrayExtensions.FirstOrDefault(model.Contacts, contact => contact.Id == contactId);
        if (selected is null) return ErrorList.Single(new ClientError.UnknownContact());
        if (selected.IsPrimary) return model;

        var contacts = ImmutableArrayExtensions.Select(model.Contacts, contact => contact.KindId == selected.KindId
            ? contact.SetPrimary(contact.Id == contactId) : contact);
        return model.ReplaceContacts(contacts);
    }

    public static Result<Client, ErrorList> RemoveContact(this Client model, ClientContactId contactId, ClientContactId? replacementId)
    {
        var selected = ImmutableArrayExtensions.FirstOrDefault(model.Contacts, contact => contact.Id == contactId);
        if (selected is null) return ErrorList.Single(new ClientError.UnknownContact());

        var remaining = ImmutableArrayExtensions.Where(model.Contacts, contact => contact.Id != contactId).ToImmutableArray();
        var sameKind = ImmutableArrayExtensions.Where(remaining, contact => contact.KindId == selected.KindId).ToArray();
        if (!selected.IsPrimary || sameKind.Length == 0) return model.ReplaceContacts(remaining);

        var replacement = sameKind.FirstOrDefault(contact => contact.Id == replacementId);
        if (replacement is null) return ErrorList.Single(new ClientError.PrimaryContactRequired(selected.KindId), "contacts");

        var updated = ImmutableArrayExtensions.Select(remaining, contact => contact.KindId == selected.KindId
            ? contact.SetPrimary(contact.Id == replacement.Id) : contact);
        return model.ReplaceContacts(updated);
    }
}
