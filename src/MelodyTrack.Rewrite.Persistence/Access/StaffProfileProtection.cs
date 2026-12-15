using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence.Access;

/// <summary>Protects staff contact values with staff-specific associated data.</summary>
/// <param name="protector">The configured personal-data protector.</param>
public sealed class StaffProfileProtection(PersonalDataProtector protector)
{
    /// <summary>Protects a contact value with the staff and contact identifiers as associated data.</summary>
    /// <param name="staffId">The owning staff account identifier.</param>
    /// <param name="contactId">The stable contact identifier.</param>
    /// <param name="value">The plaintext contact value.</param>
    /// <returns>The protected value.</returns>
    public string ProtectValue(Guid staffId, Guid contactId, string value) =>
        protector.Protect(value, Context(staffId, contactId) + "/value")!;

    /// <summary>Protects an optional contact comment.</summary>
    /// <param name="staffId">The owning staff account identifier.</param>
    /// <param name="contactId">The stable contact identifier.</param>
    /// <param name="comment">The optional plaintext comment.</param>
    /// <returns>The protected comment, or null.</returns>
    public string? ProtectComment(Guid staffId, Guid contactId, string? comment) =>
        protector.Protect(comment, Context(staffId, contactId) + "/comment");

    /// <summary>Unprotects a contact value in its staff/contact context.</summary>
    /// <param name="staffId">The owning staff account identifier.</param>
    /// <param name="contactId">The stable contact identifier.</param>
    /// <param name="value">The stored protected value.</param>
    /// <returns>The plaintext contact value.</returns>
    public string UnprotectValue(Guid staffId, Guid contactId, string value) =>
        protector.Unprotect(value, Context(staffId, contactId) + "/value")!;

    /// <summary>Unprotects an optional comment in its staff/contact context.</summary>
    /// <param name="staffId">The owning staff account identifier.</param>
    /// <param name="contactId">The stable contact identifier.</param>
    /// <param name="comment">The stored protected comment, or null.</param>
    /// <returns>The plaintext comment, or null.</returns>
    public string? UnprotectComment(Guid staffId, Guid contactId, string? comment) =>
        protector.Unprotect(comment, Context(staffId, contactId) + "/comment");

    private static string Context(Guid staffId, Guid contactId)
    {
        if (staffId == Guid.Empty || contactId == Guid.Empty)
            throw new ArgumentException("Требуются непустые идентификаторы сотрудника и контакта.");
        return $"staff/{staffId:N}/contacts/{contactId:N}";
    }
}
