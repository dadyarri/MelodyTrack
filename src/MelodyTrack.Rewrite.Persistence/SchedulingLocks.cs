namespace MelodyTrack.Rewrite.Persistence;

/// <summary>Advisory transaction locks shared by booking and availability-changing commands.</summary>
public static class SchedulingLocks
{
    // Availability edits may restore several series while holding their subject lock.
    // Take this lock before any scheduling resource or row locks.
    internal static Task AcquireAvailabilityGateAsync(DatabaseTransaction transaction, bool exclusive,
        CancellationToken cancellationToken) => transaction.Query(exclusive
            ? "SELECT pg_advisory_xact_lock(7348291, 1)"
            : "SELECT pg_advisory_xact_lock_shared(7348291, 1)").ExecuteAsync(cancellationToken);

    /// <summary>Acquires distinct resource locks in a consistent order until transaction completion.</summary>
    public static async Task AcquireAsync(DatabaseTransaction transaction,
        IEnumerable<(string Kind, Guid Id)> resources, CancellationToken cancellationToken)
    {
        await AcquireAvailabilityGateAsync(transaction, exclusive: false, cancellationToken);
        var keys = resources.Where(resource => resource.Id != Guid.Empty)
            .Select(resource => $"calendar:{resource.Kind}:{resource.Id:D}")
            .Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
        foreach (var key in keys)
            await transaction.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 7348291))")
                .WithParameter("key", key).ExecuteAsync(cancellationToken);
    }
}
