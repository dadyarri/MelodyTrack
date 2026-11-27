namespace MelodyTrack.Rewrite.Init.Import;

public sealed record ServiceImportIssue(string Table, int RowNumber, string? Field, string Code);

public sealed class ServiceImportReport
{
    public int SourceRows { get; internal set; }
    public int PriceRows { get; internal set; }
    public int ServicesInserted { get; internal set; }
    public int ServicesMatched { get; internal set; }
    public int PricesInserted { get; internal set; }
    public int ConsultationZeroPricesAdded { get; internal set; }
    public List<ServiceImportIssue> Issues { get; } = [];
    public bool Complete => Issues.Count == 0;
}
