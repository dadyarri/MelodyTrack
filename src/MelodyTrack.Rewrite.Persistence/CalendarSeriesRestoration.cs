using System.Data;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Persistence;

public sealed partial class CalendarSeriesStore
{
    internal static async Task RestoreAfterAvailabilityChangeAsync(DatabaseTransaction tx,
        Guid? staff, Guid? client, CancellationToken cancellationToken)
    {
        var series = await tx.Query("""
            SELECT s.id FROM public.calendar_series s
            WHERE s.ends_on IS NULL AND s.target_count IS NULL AND s.terminated_from IS NULL
              AND (s.staff_id=@staff OR @client IN (s.client_id,s.second_client_id))
              AND EXISTS (
                  SELECT 1 FROM public.calendar_series_availability_skips a
                  WHERE a.series_id=s.id AND a.restored_at IS NULL AND a.starts_at>clock_timestamp()
              )
            ORDER BY s.id
            """).WithParameter("staff", staff, DbType.Guid).WithParameter("client", client, DbType.Guid)
            .GetAllAsync<Guid>(cancellationToken);
        foreach (var id in series)
            await RenewAsync(tx, id, TimeProvider.System, cancellationToken, extendWindow: false);
    }

    internal static Task RestoreAfterVacationChangeAsync(DatabaseTransaction tx, VacationSubject subject,
        CancellationToken cancellationToken) => RestoreAfterAvailabilityChangeAsync(tx,
            subject is VacationSubject.Staff staff ? staff.Id.Value : null,
            subject is VacationSubject.Client client ? client.Id.Value : null,
            cancellationToken);
}
