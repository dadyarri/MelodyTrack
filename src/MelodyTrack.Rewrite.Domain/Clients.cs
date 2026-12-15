using System.Collections.Immutable;
using System.Net.Mail;
using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Domain;

public sealed record PersonName
{
    private PersonName(string first, string last, string? middle) { First = first; Last = last; Middle = middle; }
    public string First { get; }
    public string Last { get; }
    public string? Middle { get; }

    public static Result<PersonName, ErrorList> Create(string? first, string? last, string? middle)
    {
        var validFirst = Validation.Required("firstName", first);
        var validLast = Validation.Required("lastName", last);
        var validation = Validation.Collect(Validation.Check(validFirst), Validation.Check(validLast));
        if (validation.IsFailure) return validation.Error;
        return new PersonName(validFirst.Value, validLast.Value, Validation.OptionalText(middle));
    }
}

public sealed record ClientSource
{
    internal ClientSource(ClientSourceId id, string name) { Id = id; Name = name; }

    public ClientSourceId Id { get; }

    public string Name { get; internal init; }

    internal ClientSource Rename(string name) => this with { Name = name };
}

public enum ContactFormat { Phone, Email, Link }

public enum ContactConversion { Phone, Email, Link, Telegram, Vk, Whatsapp, Instagram, Viber, Max }

public enum ContactIcon { Telegram, Vk, Whatsapp, Instagram, Phone, Mail, Viber, Link, Message, Max }

public static class ContactIconRules
{
    public static ContactIcon Default(ContactFormat format) => format switch
    {
        ContactFormat.Phone => ContactIcon.Phone,
        ContactFormat.Email => ContactIcon.Mail,
        ContactFormat.Link => ContactIcon.Link,
        _ => throw new ArgumentOutOfRangeException(nameof(format))
    };
}

public static class ContactConversionRules
{
    public static ContactConversion Default(ContactFormat format) => format switch
    {
        ContactFormat.Phone => ContactConversion.Phone,
        ContactFormat.Email => ContactConversion.Email,
        ContactFormat.Link => ContactConversion.Link,
        _ => throw new ArgumentOutOfRangeException(nameof(format))
    };

    public static bool IsCompatible(ContactFormat format, ContactConversion conversion) => format switch
    {
        ContactFormat.Phone => conversion is ContactConversion.Phone or ContactConversion.Telegram
            or ContactConversion.Whatsapp or ContactConversion.Viber,
        ContactFormat.Email => conversion == ContactConversion.Email,
        ContactFormat.Link => conversion is ContactConversion.Link or ContactConversion.Telegram
            or ContactConversion.Vk or ContactConversion.Whatsapp or ContactConversion.Instagram
            or ContactConversion.Viber or ContactConversion.Max,
        _ => false
    };

    public static string ToKey(ContactConversion conversion) => conversion switch
    {
        ContactConversion.Phone => "phone",
        ContactConversion.Email => "email",
        ContactConversion.Link => "link",
        ContactConversion.Telegram => "telegram",
        ContactConversion.Vk => "vk",
        ContactConversion.Whatsapp => "whatsapp",
        ContactConversion.Instagram => "instagram",
        ContactConversion.Viber => "viber",
        ContactConversion.Max => "max",
        _ => throw new ArgumentOutOfRangeException(nameof(conversion))
    };

    public static bool TryParse(string? value, out ContactConversion conversion)
    {
        conversion = value switch
        {
            "phone" => ContactConversion.Phone,
            "email" => ContactConversion.Email,
            "link" => ContactConversion.Link,
            "telegram" => ContactConversion.Telegram,
            "vk" => ContactConversion.Vk,
            "whatsapp" => ContactConversion.Whatsapp,
            "instagram" => ContactConversion.Instagram,
            "viber" => ContactConversion.Viber,
            "max" => ContactConversion.Max,
            _ => (ContactConversion)(-1)
        };
        return Enum.IsDefined(conversion);
    }
}

public sealed record ContactKind
{
    internal ContactKind(ContactKindId id, string name, ContactFormat format, ContactIcon icon)
    { Id = id; Name = name; Format = format; Icon = icon; Conversion = ContactConversionRules.Default(format); }

    public ContactKindId Id { get; }

    public string Name { get; internal init; }

    public ContactFormat Format { get; internal init; }

    public ContactIcon Icon { get; internal init; }

    public ContactConversion Conversion { get; internal init; }

    public bool IsArchived { get; internal init; }

    public bool HasBeenUsed { get; internal init; }
}

public sealed record ClientContact
{
    internal ClientContact(ClientContactId id, ContactKindId kindId, string value, string? comment, bool primary)
    {
        Id = id; KindId = kindId; Value = value; Comment = comment; IsPrimary = primary;
    }

    public ClientContactId Id { get; }

    public ContactKindId KindId { get; }

    public string Value { get; }

    public string? Comment { get; }

    public bool IsPrimary { get; internal init; }
}

public sealed record ClientProfile(PersonName Name, DateOnly? Birthdate, ClientSourceId? SourceId, string? Notes);

public sealed record Client
{
    internal Client(ClientId id, ClientProfile profile, ImmutableArray<ClientContact> contacts) { Id = id; Profile = profile; Contacts = contacts; }

    public ClientId Id { get; }

    public DateTimeOffset CreatedAt { get; internal init; }

    public ClientProfile Profile { get; internal init; }

    public ImmutableArray<ClientContact> Contacts { get; internal init; }

    public bool IsArchived { get; internal init; }
}
