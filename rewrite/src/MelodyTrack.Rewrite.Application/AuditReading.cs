using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Application;

/// <summary>Filters the journal with an inclusive start and an exclusive end.</summary>
public sealed record AuditQuery(DateTimeOffset? From, DateTimeOffset? Until, string? Module, string? Action,
    int Page, int PageSize);

/// <summary>Contains the stored audit event and the author's current display name.</summary>
public sealed record AuditReadEntry(long Id, string Module, string Action, DateTimeOffset RecordedAt,
    string? AuthorName, string? SystemActor, string? Reason, string Changes,
    string? AssignmentNames = null, string? ParticipantName = null, string? TargetStaffName = null,
    string? SeriesSkipReasonCode = null);

/// <summary>Contains the requested page and the total number of filtered entries.</summary>
public sealed record AuditPage(IReadOnlyList<AuditReadEntry> Entries, long Total);

public interface IAuditReadStore
{
    /// <summary>Returns the requested page, or null if the reader lacks current superuser access.</summary>
    Task<AuditPage?> ReadAsync(StaffId reader, AuditQuery query, CancellationToken cancellationToken);
}
