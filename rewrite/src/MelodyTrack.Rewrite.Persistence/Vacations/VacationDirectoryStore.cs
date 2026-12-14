using System.Globalization;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Clients;

namespace MelodyTrack.Rewrite.Persistence.Vacations;

public sealed partial class VacationsStore
{
    /// <summary>Searches authorized vacation subjects with the shared name matcher before sorting and paging.</summary>
    public async Task<Result<VacationDirectoryPage<VacationDirectoryEntry>, ErrorList>> ReadVacationPageAsync(
        StaffId actorId, VacationDirectoryQuery query, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var valid = query.Validate(false);
        if (valid.IsFailure) return valid.Error;
        var now = DateTimeOffset.UtcNow;
        var subjectType = query.ClientId is null ? query.SubjectType : "client";
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        await tx.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").ExecuteAsync(cancellationToken);
        var actor = await ResolveActorAsync(tx, actorId, cancellationToken);
        if (actor.IsFailure) return actor.Error;
        if (subjectType == "client")
        {
            var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, actorId,
                StaffPermission.ClientAbsences, [now], cancellationToken);
            if (permission.IsFailure) return permission.Error;
        }
        var rows = await tx.Query("""
            SELECT v.id AS "Id", v.subject_type AS "SubjectType", v.client_id AS "ClientId", v.staff_id AS "StaffId",
                v.starts_at AS "StartsAt", v.ends_at AS "EndsAt", v.comment AS "Comment",
                v.is_deleted AS "IsDeleted", v.revision AS "Revision",
                COALESCE(c.first_name, NULLIF(btrim(s.first_name), ''),
                    CASE WHEN NULLIF(btrim(s.last_name), '') IS NULL THEN credential.login END, '') AS "FirstName",
                COALESCE(CASE WHEN v.subject_type='client' THEN c.last_name ELSE s.last_name END, '') AS "LastName",
                c.middle_name AS "MiddleName"
            FROM public.vacations v
            LEFT JOIN public.clients c ON c.id=v.client_id
            LEFT JOIN public.staff_access_state s ON s.staff_id=v.staff_id
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            WHERE ((@subjectType='client' AND v.subject_type='client' AND (CAST(@client AS uuid) IS NULL OR v.client_id=@client))
                OR (@subjectType='staff' AND CAST(@client AS uuid) IS NULL AND v.subject_type='staff' AND (@super OR v.staff_id=@actor)))
                AND (@state='all' OR (NOT v.is_deleted AND (
                    (@state='completed' AND v.ends_at<=@now)
                    OR (@state='ongoing' AND v.starts_at<=@now AND v.ends_at>@now)
                    OR (@state='upcoming' AND v.starts_at>@now))))
            """).WithParameter("client", query.ClientId, System.Data.DbType.Guid)
            .WithParameter("subjectType", subjectType).WithParameter("state", query.State).WithParameter("now", now)
            .WithParameter("super", actor.Value.Role == StaffRole.Superuser).WithParameter("actor", actorId.Value)
            .GetAllAsync<VacationRow>(cancellationToken);
        var matched = ClientNameSearch.FindBestMatches(rows, query.Q,
            row => [row.LastName, row.FirstName, row.MiddleName ?? ""], cancellationToken);
        var entries = new List<VacationDirectoryEntry>(matched.Length);
        foreach (var row in matched)
        {
            cancellationToken.ThrowIfCancellationRequested();
            entries.Add(new(MapVacation(row), Name(row.LastName, row.FirstName, row.MiddleName)));
        }
        var page = Page(entries, query, false, entry => entry.Vacation.Id.Value, (entry, key) => key switch
        {
            "name" => entry.Name,
            "state" => VacationState(entry.Vacation, now),
            "startsAt" => entry.Vacation.Period.StartsAt,
            "endsAt" => entry.Vacation.Period.EndsAt,
            "comment" => entry.Vacation.Comment ?? "",
            _ => throw new InvalidOperationException("Unknown validated vacation sort.")
        }, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return Result.Success<VacationDirectoryPage<VacationDirectoryEntry>, ErrorList>(page);
    }

    /// <summary>Reads a filtered page of own requests or all requests for the current superuser.</summary>
    public async Task<Result<VacationDirectoryPage<VacationRequestDirectoryEntry>, ErrorList>> ReadRequestPageAsync(
        StaffId actorId, VacationDirectoryQuery query, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var valid = query.Validate(true);
        if (valid.IsFailure) return valid.Error;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        await tx.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").ExecuteAsync(cancellationToken);
        var actor = await ResolveActorAsync(tx, actorId, cancellationToken);
        if (actor.IsFailure) return actor.Error;
        var permission = await StaffPolicyStore.AuthorizeWriteAsync(tx, actorId,
            StaffPermission.OwnAbsenceRequests, [DateTimeOffset.UtcNow], cancellationToken, subjectOwner: actorId);
        if (permission.IsFailure && actor.Value.Role != StaffRole.Superuser) return permission.Error;
        var rows = await tx.Query("""
            SELECT r.id AS "Id", r.staff_id AS "StaffId", r.target_vacation_id AS "TargetVacationId",
                r.starts_at AS "StartsAt", r.ends_at AS "EndsAt", r.comment AS "Comment", r.decision_comment AS "DecisionComment",
                r.state AS "State", r.deletes_target AS "IsDeletion", r.result_vacation_id AS "ResultVacationId", r.revision AS "Revision",
                COALESCE(NULLIF(btrim(s.first_name), ''),
                    CASE WHEN NULLIF(btrim(s.last_name), '') IS NULL THEN credential.login END, '') AS "FirstName",
                COALESCE(s.last_name, '') AS "LastName"
            FROM public.vacation_requests r JOIN public.staff_access_state s ON s.staff_id=r.staff_id
            LEFT JOIN public.staff_credentials credential ON credential.staff_id=s.staff_id
            WHERE (@super OR r.staff_id=@actor) AND (@state='all' OR r.state=@state)
            """).WithParameter("super", actor.Value.Role == StaffRole.Superuser).WithParameter("actor", actorId.Value)
            .WithParameter("state", query.State).GetAllAsync<RequestRow>(cancellationToken);
        var matched = ClientNameSearch.FindBestMatches(rows, query.Q,
            row => [row.LastName, row.FirstName], cancellationToken);
        var entries = new List<VacationRequestDirectoryEntry>(matched.Length);
        foreach (var row in matched)
        {
            cancellationToken.ThrowIfCancellationRequested();
            entries.Add(new(MapRequest(row), Name(row.LastName, row.FirstName)));
        }
        var page = Page(entries, query, true, entry => entry.Request.Id.Value, (entry, key) => key switch
        {
            "name" => entry.Name,
            "kind" => entry.Request.IsDeletion ? "Удаление отпуска" : entry.Request.TargetVacationId is not null ? "Изменение отпуска" : "Новый отпуск",
            "state" => entry.Request.State switch
            {
                VacationRequestState.Pending => "Ожидает", VacationRequestState.Approved => "Одобрена",
                VacationRequestState.Rejected => "Отклонена", VacationRequestState.Withdrawn => "Отозвана",
                _ => throw new InvalidOperationException("Unknown request state.")
            },
            "startsAt" => entry.Request.Period.StartsAt,
            "endsAt" => entry.Request.Period.EndsAt,
            "comment" => entry.Request.Comment,
            "decision" => entry.Request.DecisionComment ?? "",
            _ => throw new InvalidOperationException("Unknown validated request sort.")
        }, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return Result.Success<VacationDirectoryPage<VacationRequestDirectoryEntry>, ErrorList>(page);
    }

    private static string Name(params string?[] parts)
    {
        var name = string.Join(' ', parts.Where(part => !string.IsNullOrWhiteSpace(part)));
        return name.Length > 0 ? name : "—";
    }

    private static string VacationState(VacationEntry entry, DateTimeOffset now) => entry.IsDeleted ? "Удалён"
        : entry.Period.EndsAt <= now ? "Завершён"
        : entry.Period.StartsAt <= now ? "Идёт" : "Предстоит";

    private static VacationDirectoryPage<T> Page<T>(List<T> entries, VacationDirectoryQuery query, bool requests,
        Func<T, Guid> id, Func<T, string, IComparable> value, CancellationToken cancellationToken)
    {
        var sorts = query.ReadSorts(requests).Value;
        var comparer = StringComparer.Create(CultureInfo.GetCultureInfo("ru-RU"), ignoreCase: true);
        cancellationToken.ThrowIfCancellationRequested();
        entries.Sort((left, right) =>
        {
            foreach (var sort in sorts)
            {
                var a = value(left, sort.Key);
                var b = value(right, sort.Key);
                var comparison = a is string first && b is string second ? comparer.Compare(first, second) : a.CompareTo(b);
                if (comparison != 0) return sort.Descending ? -comparison : comparison;
            }
            return id(left).CompareTo(id(right));
        });
        cancellationToken.ThrowIfCancellationRequested();
        var total = entries.Count;
        var totalPages = (int)Math.Ceiling((double)total / query.PageSize);
        var page = Math.Min(query.Page, Math.Max(1, totalPages));
        return new(entries.Skip((int)Math.Min((long)(page - 1) * query.PageSize, total)).Take(query.PageSize).ToArray(),
            page, query.PageSize, total, totalPages);
    }
}
