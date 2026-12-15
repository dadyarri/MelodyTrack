namespace MelodyTrack.Rewrite.Init.Import;

// Reports deliberately exclude category names and source identifiers.
public sealed record ExpenseCategoryImportIssue(string Table, int RowNumber, string? Field, string Code);

public sealed class ExpenseCategoryImportReport
{
    public int SourceRows { get; internal set; }
    public int CategoriesInserted { get; internal set; }
    public int CategoriesMatched { get; internal set; }
    public List<ExpenseCategoryImportIssue> Issues { get; } = [];
    public bool Complete => Issues.Count == 0;
}
