using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Clients;

namespace MelodyTrack.Rewrite.Persistence.Vacations;

/// <summary>Reads only names and identifiers needed to select vacation subjects.</summary>
public sealed class VacationSubjectsStore(Database database) : IVacationSubjectsStore
{
    private const int PageSize = 50;

    /// <summary>Reads a bounded subject page after checking the actor's current permission and role.</summary>
    /// <param name="actorId">Authenticated staff identity.</param>
    /// <param name="query">Validated subject kind, optional search and page or exact identifier.</param>
    /// <param name="cancellationToken">Cancels database access.</param>
    /// <returns>Minimal subject names and IDs, or an authorization/validation error.</returns>
    public async Task<Result<VacationSubjectPage, ErrorList>> ReadAsync(StaffId actorId,
        VacationSubjectQuery query, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var identity = await tx.Query("""
            SELECT role::text AS "Role", is_blocked AS "Blocked", is_archived AS "Archived"
            FROM public.staff_access_state WHERE staff_id=@id FOR SHARE
            """).WithParameter("id", actorId.Value).GetSingleOrDefaultAsync<IdentityRow>(cancellationToken);
        if (identity is null || identity.Blocked || identity.Archived) return Forbidden();

        if (query.Kind == "client")
        {
            var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, actorId,
                StaffPermission.ClientAbsences, [DateTimeOffset.UtcNow], cancellationToken);
            if (permission.IsFailure) return permission.Error;
        }
        else if (query.Kind != "staff" || identity.Role != "superuser")
        {
            return Forbidden();
        }

        var candidates = query.Kind == "client"
            ? await ReadClientsAsync(tx, query, cancellationToken)
            : await ReadStaffAsync(tx, query, cancellationToken);
        var matched = ClientNameSearch.FindBestMatches(candidates, query.Id is null ? query.Q : null,
            row => [row.LastName, row.FirstName, row.MiddleName ?? ""], cancellationToken);
        var offset = query.Id is null ? (int)Math.Min((long)(query.Page - 1) * PageSize, matched.Length) : 0;
        var rows = matched.Skip(offset).Take(PageSize + 1).ToArray();
        var hasMore = query.Id is null && rows.Length > PageSize;
        IReadOnlyList<VacationSubjectOption> items = rows.Take(PageSize)
            .Select(row => new VacationSubjectOption(row.Id, row.Name)).ToArray();
        await tx.CommitAsync(cancellationToken);
        return Result.Success<VacationSubjectPage, ErrorList>(new(items, hasMore));
    }

    private static Task<IReadOnlyList<SubjectRow>> ReadClientsAsync(DatabaseTransaction tx,
        VacationSubjectQuery query, CancellationToken cancellationToken)
    {
        return tx.Query("""
            SELECT id AS "Id", btrim(concat_ws(' ', last_name, first_name, middle_name)) AS "Name",
                first_name AS "FirstName", last_name AS "LastName", middle_name AS "MiddleName"
            FROM public.clients
            WHERE (CAST(@id AS uuid) IS NULL OR id=CAST(@id AS uuid))
            ORDER BY lower(concat_ws(' ', last_name, first_name, middle_name)), id
            """)
            .WithParameter("id", query.Id)
            .GetAllAsync<SubjectRow>(cancellationToken);
    }

    private static Task<IReadOnlyList<SubjectRow>> ReadStaffAsync(DatabaseTransaction tx,
        VacationSubjectQuery query, CancellationToken cancellationToken)
    {
        return tx.Query("""
            SELECT s.staff_id AS "Id",
                COALESCE(NULLIF(btrim(concat_ws(' ', s.last_name, s.first_name)), ''), credential.login, '—') AS "Name",
                COALESCE(NULLIF(btrim(s.first_name), ''),
                    CASE WHEN NULLIF(btrim(s.last_name), '') IS NULL THEN credential.login END, '') AS "FirstName",
                COALESCE(s.last_name, '') AS "LastName", NULL::text AS "MiddleName"
            FROM public.staff_access_state s
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            WHERE (CAST(@id AS uuid) IS NULL OR s.staff_id=CAST(@id AS uuid))
            ORDER BY lower(COALESCE(NULLIF(btrim(concat_ws(' ', s.last_name, s.first_name)), ''), credential.login)), s.staff_id
            """)
            .WithParameter("id", query.Id)
            .GetAllAsync<SubjectRow>(cancellationToken);
    }

    private static ErrorList Forbidden() => ErrorList.Single(new ModelError.Forbidden());

    private sealed record IdentityRow(string Role, bool Blocked, bool Archived);
    private sealed class SubjectRow
    {
        public Guid Id { get; init; }
        public string Name { get; init; } = "";
        public string FirstName { get; init; } = "";
        public string LastName { get; init; } = "";
        public string? MiddleName { get; init; }
    }
}
