using System.Globalization;
using System.Text;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;

namespace MelodyTrack.Rewrite.Persistence.Clients;

/// <summary>Читает список клиентов и доступные сотруднику финансовые остатки без заметок.</summary>
public sealed class ClientDirectoryStore(Database database, ClientDataProtection protection) : IClientDirectoryStore
{
    /// <summary>Фильтрует ФИО до подсчёта и пагинации в согласованном снимке.</summary>
    public async Task<ClientDirectoryPage> ReadAsync(ClientDirectoryQuery query, StaffId readerId,
        CancellationToken cancellationToken)
    {
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        await transaction.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").ExecuteAsync(cancellationToken);
        var canReadFinance = false;
        if (readerId.Value != Guid.Empty)
        {
            var now = await transaction.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(cancellationToken);
            canReadFinance = (await StaffPolicyStore.AuthorizeWriteAsync(transaction, readerId, StaffPermission.FinanceRead,
                [new DateTimeOffset(DateTime.SpecifyKind(now, DateTimeKind.Utc), TimeSpan.Zero)], cancellationToken,
                requiredDataScope: PermissionDataScope.Available, requiredTimeScope: PermissionTimeScope.Any)).IsSuccess;
        }
        var rows = await transaction.Query("""
            SELECT c.id AS "Id", c.first_name AS "FirstName", c.last_name AS "LastName", c.middle_name AS "MiddleName",
                   c.birthdate::text AS "Birthdate", c.source_id AS "SourceId", s.name AS "SourceName",
                   c.is_archived AS "IsArchived", c.created_at AS "CreatedAt"
            FROM public.clients c LEFT JOIN public.client_sources s ON s.id = c.source_id
            WHERE (@archive = 'all' OR c.is_archived = (@archive = 'archived'))
              AND (@sourceId IS NULL OR c.source_id = @sourceId)
              AND (NOT @withoutSource OR c.source_id IS NULL)
            """)
            .WithParameter("archive", query.Archive)
            .WithParameter("sourceId", query.SourceId, System.Data.DbType.Guid)
            .WithParameter("withoutSource", query.WithoutSource)
            .GetAllAsync<ClientRow>(cancellationToken);

        if (!string.IsNullOrWhiteSpace(query.Q) && rows.Count > 0)
        {
            var words = NormalizeWords(query.Q);
            var maximumDistance = Math.Max(1, words.Sum(word => ToRunes(word).Length) / 4);
            var distances = new Dictionary<Guid, int>(rows.Count);
            foreach (var row in rows)
            {
                cancellationToken.ThrowIfCancellationRequested();
                distances.Add(row.Id, MatchName(row, words, maximumDistance, cancellationToken));
            }
            var bestDistance = distances.Values.Min();
            rows = bestDistance <= maximumDistance
                ? rows.Where(row => distances[row.Id] == bestDistance).ToArray()
                : [];
        }
        var ordered = rows.ToArray();
        var sorts = query.ReadSorts().Value;
        cancellationToken.ThrowIfCancellationRequested();
        Array.Sort(ordered, (left, right) => Compare(left, right, sorts));
        cancellationToken.ThrowIfCancellationRequested();
        var total = ordered.Length;
        var pageRows = ordered.Skip((int)Math.Min((long)(query.Page - 1) * query.PageSize, total)).Take(query.PageSize).ToArray();
        IReadOnlyList<ContactRow> contactRows = pageRows.Length > 0
            ? await ReadContactsAsync(transaction, pageRows.Select(row => row.Id).ToArray(), cancellationToken)
            : [];
        var contacts = DecryptContacts(contactRows, cancellationToken);
        var balanceRows = canReadFinance && pageRows.Length > 0
            ? await transaction.Query("""
                SELECT p.client_id AS "ClientId", p.service_id AS "ServiceId", s.name AS "ServiceName",
                       sum(p.amount)::numeric AS "Amount"
                FROM public.payments p JOIN public.services s ON s.id=p.service_id
                WHERE p.client_id=ANY(@ids)
                GROUP BY p.client_id,p.service_id,s.name ORDER BY p.client_id,s.name,p.service_id
                """).WithParameter("ids", pageRows.Select(row => row.Id).ToArray()).GetAllAsync<ServiceBalanceRow>(cancellationToken)
            : [];
        var balances = balanceRows.GroupBy(row => row.ClientId).ToDictionary(group => group.Key,
            group => new ClientFinancialBalance(group.Sum(row => row.Amount),
                group.Select(row => new ServiceFinancialBalance(row.ServiceId, row.ServiceName, row.Amount)).ToArray()));
        var items = pageRows.Select(row => new ClientDirectoryEntry(row.Id, row.FirstName, row.LastName, row.MiddleName,
            row.Birthdate is { } birthdate ? DateOnly.ParseExact(birthdate, "yyyy-MM-dd", CultureInfo.InvariantCulture) : null,
            row.SourceId, row.SourceName, row.IsArchived, new DateTimeOffset(row.CreatedAt, TimeSpan.Zero),
            contacts.GetValueOrDefault(row.Id, []))
        {
            Balance = canReadFinance ? balances.GetValueOrDefault(row.Id) ?? new ClientFinancialBalance(0m, []) : null
        }).ToArray();
        await transaction.CommitAsync(cancellationToken);
        return new(items, query.Page, query.PageSize, total, (int)Math.Ceiling((double)total / query.PageSize));
    }

    /// <summary>Возвращает справочники фильтров, включая архивные виды исторических контактов.</summary>
    public async Task<ClientDirectoryOptions> ReadOptionsAsync(CancellationToken cancellationToken)
    {
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        await transaction.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY").ExecuteAsync(cancellationToken);
        var sources = await transaction.Query("SELECT id AS \"Id\", name AS \"Name\" FROM public.client_sources ORDER BY name, id")
            .GetAllAsync<ClientDirectorySource>(cancellationToken);
        var kinds = await transaction.Query("SELECT id AS \"Id\", name AS \"Name\", format::text AS \"Format\", icon::text AS \"Icon\", is_archived AS \"IsArchived\", conversion AS \"Conversion\" FROM public.contact_kinds ORDER BY name, id")
            .GetAllAsync<ContactKindRow>(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new(sources, kinds.Select(kind => new ClientDirectoryContactKind(kind.Id, kind.Name,
            kind.Format, kind.Icon, kind.IsArchived) { Conversion = kind.Conversion }).ToArray());
    }

    private static Task<IReadOnlyList<ContactRow>> ReadContactsAsync(DatabaseTransaction transaction, Guid[] ids,
        CancellationToken cancellationToken) => transaction.Query("""
            SELECT cc.id AS "Id", cc.client_id AS "ClientId", cc.kind_id AS "KindId", k.name AS "KindName",
                   k.format::text AS "Format", k.icon::text AS "Icon", k.conversion AS "Conversion", cc.protected_value AS "Value",
                   cc.protected_comment AS "Comment", cc.is_primary AS "IsPrimary"
            FROM public.client_contacts cc JOIN public.contact_kinds k ON k.id = cc.kind_id
            WHERE cc.client_id = ANY(@ids) ORDER BY k.name, k.id, cc.is_primary DESC, cc.id
            """).WithParameter("ids", ids).GetAllAsync<ContactRow>(cancellationToken);

    private Dictionary<Guid, ClientDirectoryContact[]> DecryptContacts(IReadOnlyList<ContactRow> rows, CancellationToken token)
    {
        var values = new Dictionary<Guid, List<ClientDirectoryContact>>();
        foreach (var row in rows)
        {
            token.ThrowIfCancellationRequested();
            var id = new ClientId(row.ClientId);
            var contactId = new ClientContactId(row.Id);
            if (!values.TryGetValue(row.ClientId, out var contacts)) values.Add(row.ClientId, contacts = []);
            contacts.Add(new ClientDirectoryContact(row.Id, row.KindId, row.KindName, row.Format, row.Icon,
                protection.UnprotectValue(id, contactId, row.Value), protection.UnprotectComment(id, contactId, row.Comment),
                row.IsPrimary) { Conversion = row.Conversion });
        }
        return values.ToDictionary(pair => pair.Key, pair => pair.Value.ToArray());
    }

    private static string[] NormalizeWords(string value) => value.ToLowerInvariant().Replace('ё', 'е')
        .Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);

    private static int MatchName(ClientRow row, string[] words, int maximumDistance, CancellationToken token)
    {
        var names = new[] { row.LastName, row.FirstName, row.MiddleName ?? string.Empty }
            .Select(value => string.Join(' ', NormalizeWords(value)))
            .Where(value => value.Length > 0).ToArray();
        if (words.Length > names.Length) return maximumDistance + 1;
        var distances = new int[words.Length, names.Length];
        for (var wordIndex = 0; wordIndex < words.Length; wordIndex++)
        {
            var word = ToRunes(words[wordIndex]);
            var limit = word.Length < 4 ? 0 : word.Length / 4;
            for (var nameIndex = 0; nameIndex < names.Length; nameIndex++)
                distances[wordIndex, nameIndex] = names[nameIndex].Contains(words[wordIndex], StringComparison.Ordinal)
                    ? 0
                    : PrefixDistance(ToRunes(names[nameIndex]), word, limit, token);
        }

        var used = new bool[names.Length];
        var best = maximumDistance + 1;
        Assign(0, 0);
        return best;

        void Assign(int wordIndex, int distance)
        {
            token.ThrowIfCancellationRequested();
            if (distance >= best) return;
            if (wordIndex == words.Length)
            {
                best = distance;
                return;
            }
            var wordLength = ToRunes(words[wordIndex]).Length;
            var limit = wordLength < 4 ? 0 : wordLength / 4;
            for (var nameIndex = 0; nameIndex < names.Length; nameIndex++)
            {
                if (used[nameIndex] || distances[wordIndex, nameIndex] > limit) continue;
                used[nameIndex] = true;
                Assign(wordIndex + 1, distance + distances[wordIndex, nameIndex]);
                used[nameIndex] = false;
            }
        }
    }

    private static Rune[] ToRunes(string value)
    {
        var runes = new List<Rune>();
        foreach (var rune in value.EnumerateRunes()) runes.Add(rune);
        return runes.ToArray();
    }

    private static int PrefixDistance(Rune[] name, Rune[] search, int maximumDistance, CancellationToken token)
    {
        if (name.Length < search.Length - maximumDistance) return maximumDistance + 1;

        var previous = new int[search.Length + 1];
        var current = new int[search.Length + 1];
        for (var searchIndex = 0; searchIndex <= search.Length; searchIndex++) previous[searchIndex] = searchIndex;
        var best = maximumDistance + 1;
        for (var nameIndex = 1; nameIndex <= Math.Min(name.Length, search.Length + maximumDistance); nameIndex++)
        {
            token.ThrowIfCancellationRequested();
            current[0] = nameIndex;
            var rowMinimum = current[0];
            for (var searchIndex = 1; searchIndex <= search.Length; searchIndex++)
            {
                current[searchIndex] = Math.Min(
                    Math.Min(previous[searchIndex] + 1, current[searchIndex - 1] + 1),
                    previous[searchIndex - 1] + (name[nameIndex - 1] == search[searchIndex - 1] ? 0 : 1));
                rowMinimum = Math.Min(rowMinimum, current[searchIndex]);
            }
            best = Math.Min(best, current[search.Length]);
            if (rowMinimum > maximumDistance) break;
            (previous, current) = (current, previous);
        }
        return best;
    }

    private static int Compare(ClientRow left, ClientRow right, IReadOnlyList<ClientDirectorySort> sorts)
    {
        var comparer = StringComparer.Create(CultureInfo.GetCultureInfo("ru-RU"), ignoreCase: true);
        foreach (var sort in sorts)
        {
            var direction = sort.Descending ? -1 : 1;
            int Nullable<T>(T? first, T? second, Func<T, T, int> compare) where T : class =>
                first is null ? second is null ? 0 : 1 : second is null ? -1 : direction * compare(first, second);
            var result = sort.Key switch
            {
                "status" => direction * left.IsArchived.CompareTo(right.IsArchived),
                "createdAt" => direction * left.CreatedAt.CompareTo(right.CreatedAt),
                "source" => Nullable(left.SourceName, right.SourceName, comparer.Compare),
                "birthdate" => Nullable(left.Birthdate, right.Birthdate, StringComparer.Ordinal.Compare),
                _ => direction * CompareName(left, right, comparer)
            };
            if (result != 0) return result;
        }
        return left.Id.CompareTo(right.Id);
    }

    private static int CompareName(ClientRow left, ClientRow right, StringComparer comparer)
    {
        var result = comparer.Compare(left.LastName, right.LastName);
        if (result == 0) result = comparer.Compare(left.FirstName, right.FirstName);
        return result == 0 ? comparer.Compare(left.MiddleName, right.MiddleName) : result;
    }

    private sealed record ClientRow(Guid Id, string FirstName, string LastName, string? MiddleName, string? Birthdate,
        Guid? SourceId, string? SourceName, bool IsArchived, DateTime CreatedAt)
    {
        public override string ToString() => nameof(ClientRow);
    }
    private sealed record ContactKindRow(Guid Id, string Name, string Format, string Icon, bool IsArchived, string Conversion);
    private sealed record ServiceBalanceRow(Guid ClientId, Guid ServiceId, string ServiceName, decimal Amount);

    private sealed record ContactRow(Guid Id, Guid ClientId, Guid KindId, string KindName, string Format, string Icon,
        string Conversion, string Value,
        string? Comment, bool IsPrimary)
    {
        public override string ToString() => nameof(ContactRow);
    }
}
