using System.Text;

namespace MelodyTrack.Rewrite.Persistence.Clients;

/// <summary>Общий поиск по частям ФИО с нормализацией и выбором ближайших совпадений.</summary>
internal static class ClientNameSearch
{
    internal static T[] FindBestMatches<T>(IReadOnlyList<T> rows, string? query,
        Func<T, string[]> nameParts, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (string.IsNullOrWhiteSpace(query) || rows.Count == 0) return rows.ToArray();
        var words = NormalizeWords(query);
        var maximumDistance = Math.Max(1, words.Sum(word => ToRunes(word).Length) / 4);
        var distances = new int[rows.Count];
        for (var index = 0; index < rows.Count; index++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            distances[index] = MatchName(nameParts(rows[index]), words, maximumDistance, cancellationToken);
        }
        var bestDistance = distances.Min();
        return bestDistance <= maximumDistance
            ? rows.Where((_, index) => distances[index] == bestDistance).ToArray()
            : [];
    }

    private static string[] NormalizeWords(string value) => value.ToLowerInvariant().Replace('ё', 'е')
        .Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);

    private static int MatchName(string[] nameParts, string[] words, int maximumDistance, CancellationToken token)
    {
        var names = nameParts.Select(value => string.Join(' ', NormalizeWords(value)))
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
}
