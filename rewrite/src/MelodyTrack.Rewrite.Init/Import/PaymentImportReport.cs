namespace MelodyTrack.Rewrite.Init.Import;

public sealed record PaymentImportIssue(string Table, int RowNumber, string? Field, string Code);

public sealed class PaymentImportReport
{
    public int SourceRows { get; internal set; }
    public int PaymentsInserted { get; internal set; }
    public int PaymentsMatched { get; internal set; }
    public List<PaymentImportIssue> Issues { get; } = [];
    public bool Complete => Issues.Count == 0;
}
