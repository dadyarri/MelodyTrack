namespace MelodyTrack.Rewrite.Domain.Rules;

// Required by the immutable migration 0007 when upgrading an older database.
public static class MarketingCodeRules
{
    public static string Normalize(string code) => code.ToUpperInvariant();
}
