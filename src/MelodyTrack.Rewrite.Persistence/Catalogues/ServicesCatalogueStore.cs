using System.Security.Cryptography;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Persistence.Catalogues;

/// <summary>Persists service metadata, immutable price history, and command receipts.</summary>
public sealed class ServicesCatalogueStore(Database database) : IServicesCatalogueStore
{
    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> ArchiveAsync(ServiceCatalogueCommand command, long expectedRevision,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        await SchedulingLocks.AcquireAsync(tx, [("service", command.TargetId)], cancellationToken);
        var state = await tx.Query("""
            SELECT is_archived AS "IsArchived", revision AS "Revision"
            FROM public.services WHERE id=@id FOR UPDATE
            """).WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<ArchiveStateRow>(cancellationToken);
        if (state is null) return NotFound();
        if (state.Revision != expectedRevision || state.IsArchived) return Conflict();
        var hasFutureAppointments = await tx.Query("""
            SELECT EXISTS (
                SELECT 1 FROM public.calendar_visible_meetings meeting
                WHERE meeting.service_id=@id AND meeting.starts_at >= clock_timestamp()
                  AND EXISTS (SELECT 1 FROM public.calendar_meeting_participants participant
                      WHERE participant.meeting_id=meeting.id AND participant.status IN ('scheduled','completed'))
            )
            """).WithParameter("id", command.TargetId).GetSingleAsync<bool>(cancellationToken);
        if (hasFutureAppointments) return ErrorList.Single(new CatalogueError.FutureAppointmentsExist());
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("UPDATE public.services SET is_archived=true, revision=revision+1 WHERE id=@id")
            .WithParameter("id", command.TargetId).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> RestoreAsync(ServiceCatalogueCommand command, long expectedRevision,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        var state = await tx.Query("""
            SELECT is_archived AS "IsArchived", revision AS "Revision"
            FROM public.services WHERE id=@id FOR UPDATE
            """).WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<ArchiveStateRow>(cancellationToken);
        if (state is null) return NotFound();
        if (state.Revision != expectedRevision || !state.IsArchived) return Conflict();
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("UPDATE public.services SET is_archived=false, revision=revision+1 WHERE id=@id")
            .WithParameter("id", command.TargetId).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<ServiceCatalogueEntry>> ReadAsync(CancellationToken cancellationToken)
    {
        var rows = await database.Query("""
            SELECT service.id AS "Id", service.name AS "Name", service.public_name AS "PublicName",
                service.duration_minutes AS "DurationMinutes", service.is_consultation AS "IsConsultation",
                service.is_archived AS "IsArchived", service.revision AS "Revision",
                EXISTS (SELECT 1 FROM public.calendar_visible_meetings meeting
                    WHERE meeting.service_id=service.id AND meeting.starts_at >= clock_timestamp()
                      AND EXISTS (SELECT 1 FROM public.calendar_meeting_participants participant
                          WHERE participant.meeting_id=meeting.id AND participant.status IN ('scheduled','completed')))
                    AS "HasFutureAppointments",
                price.effective_from AS "EffectiveFrom", price.amount AS "Amount"
            FROM public.services service
            LEFT JOIN public.service_prices price ON price.service_id = service.id
            ORDER BY service.name, service.id, price.effective_from
            """).GetAllAsync<ServicePriceRow>(cancellationToken);
        return rows.GroupBy(row => row.Id).Select(group =>
        {
            var service = group.First();
            var prices = group.Where(row => row.EffectiveFrom.HasValue)
                .Select(row => new ServicePriceEntry(new DateTimeOffset(row.EffectiveFrom!.Value, TimeSpan.Zero), row.Amount!.Value)).ToArray();
            return new ServiceCatalogueEntry(service.Id, service.Name, service.PublicName, service.DurationMinutes,
                service.IsConsultation, service.IsArchived, service.Revision, prices)
            {
                CanArchive = !service.IsArchived && !service.HasFutureAppointments,
                ArchiveBlockedReason = service.HasFutureAppointments
                    ? "Сначала отмените будущие занятия этой услуги." : null
            };
        }).ToArray();
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> CreateAsync(ServiceCatalogueCommand command, string? name,
        string? publicName, LessonDuration duration, bool isConsultation, ServicePrice initialPrice,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        await LockTargetAsync(tx, command.TargetId, cancellationToken);
        var exists = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.services WHERE id=@id)")
            .WithParameter("id", command.TargetId).GetSingleAsync<bool>(cancellationToken);
        if (exists) return Conflict();
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("""
            INSERT INTO public.services(id,name,public_name,duration_minutes,is_consultation)
            VALUES (@id,@name,@publicName,@duration,@consultation)
            """).WithParameter("id", command.TargetId).WithParameter("name", name)
            .WithParameter("publicName", publicName).WithParameter("duration", duration.Minutes)
            .WithParameter("consultation", isConsultation).ExecuteAsync(cancellationToken);
        await InsertPriceAsync(tx, command.TargetId, initialPrice, cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> UpdateMetadataAsync(ServiceCatalogueCommand command,
        long expectedRevision, string? name, string? publicName, LessonDuration duration,
        bool? isConsultation,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        var service = await tx.Query("""
            SELECT id AS "Id", name AS "Name", duration_minutes AS "DurationMinutes",
                is_consultation AS "IsConsultation", revision AS "Revision"
            FROM public.services WHERE id=@id FOR UPDATE
            """).WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<ServiceRow>(cancellationToken);
        if (service is null) return NotFound();
        if (service.Revision != expectedRevision) return Conflict();
        var prices = await tx.Query("""
            SELECT effective_from AS "EffectiveFrom", amount AS "Amount"
            FROM public.service_prices WHERE service_id=@id ORDER BY effective_from
            """).WithParameter("id", command.TargetId).GetAllAsync<PriceRow>(cancellationToken);
        var restoredPrices = prices.Select(row => ServicePrice.Create(new DateTimeOffset(row.EffectiveFrom, TimeSpan.Zero), row.Amount))
            .Where(result => result.IsSuccess).Select(result => result.Value).ToArray();
        if (restoredPrices.Length != prices.Count) return InvalidState();
        var restored = ServiceRules.Restore(new ServiceId(service.Id), service.Name,
            LessonDuration.Create(service.DurationMinutes).Value, service.IsConsultation, restoredPrices);
        if (restored.IsFailure) return InvalidState();
        var metadata = restored.Value.UpdateMetadata(name, publicName, duration);
        if (metadata.IsFailure) return metadata.Error;
        var databaseNow = await tx.Query("SELECT clock_timestamp()")
            .GetSingleAsync<DateTime>(cancellationToken);
        var now = new DateTimeOffset(databaseNow, TimeSpan.Zero);
        var consultation = metadata.Value.SetConsultation(isConsultation ?? service.IsConsultation, now);
        if (consultation.IsFailure) return consultation.Error;
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("""
            UPDATE public.services SET name=@name, public_name=@publicName,
                duration_minutes=@duration, is_consultation=@consultation, revision=revision+1 WHERE id=@id
            """).WithParameter("id", command.TargetId).WithParameter("name", metadata.Value.Name)
            .WithParameter("publicName", publicName).WithParameter("duration", duration.Minutes)
            .WithParameter("consultation", consultation.Value.IsConsultation)
            .ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> SchedulePriceAsync(ServiceCatalogueCommand command,
        long expectedRevision, decimal amount, DateTimeOffset? effectiveFrom, DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        var service = await tx.Query("""
            SELECT id AS "Id", name AS "Name", duration_minutes AS "DurationMinutes",
                is_consultation AS "IsConsultation", revision AS "Revision"
            FROM public.services WHERE id=@id FOR UPDATE
            """).WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<ServiceRow>(cancellationToken);
        if (service is null) return NotFound();
        if (service.Revision != expectedRevision) return Conflict();
        var prices = await tx.Query("""
            SELECT effective_from AS "EffectiveFrom", amount AS "Amount"
            FROM public.service_prices WHERE service_id=@id ORDER BY effective_from
            """).WithParameter("id", command.TargetId).GetAllAsync<PriceRow>(cancellationToken);
        var restoredPrices = prices.Select(row => ServicePrice.Create(new DateTimeOffset(row.EffectiveFrom, TimeSpan.Zero), row.Amount))
            .Where(result => result.IsSuccess).Select(result => result.Value).ToArray();
        if (restoredPrices.Length != prices.Count) return InvalidState();
        var restored = ServiceRules.Restore(new ServiceId(service.Id), service.Name,
            LessonDuration.Create(service.DurationMinutes).Value, service.IsConsultation, restoredPrices);
        if (restored.IsFailure) return InvalidState();
        var normalizedNow = DatabaseTimestamp(now);
        var price = ServicePrice.Create(DatabaseTimestamp(effectiveFrom ?? normalizedNow), amount);
        if (price.IsFailure) return price.Error;
        var updated = restored.Value.SchedulePrice(normalizedNow, price.Value);
        if (updated.IsFailure) return updated.Error;
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await InsertPriceAsync(tx, command.TargetId, price.Value, cancellationToken);
        await tx.Query("UPDATE public.services SET revision=revision+1 WHERE id=@id")
            .WithParameter("id", command.TargetId).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static async Task<Result<bool, ErrorList>> ReplayAsync(DatabaseTransaction tx,
        ServiceCatalogueCommand command, CancellationToken cancellationToken)
    {
        await tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", "catalogue-command:" + command.Id.ToString("N"))
            .ExecuteAsync(cancellationToken);
        var prior = await tx.Query("""
            SELECT author_staff_id AS "AuthorId", operation AS "Operation", target_id AS "TargetId",
                request_fingerprint AS "Fingerprint"
            FROM public.catalogue_commands WHERE command_id=@id
            """).WithParameter("id", command.Id).GetSingleOrDefaultAsync<CommandRow>(cancellationToken);
        if (prior is null) return Result.Success<bool, ErrorList>(false);
        return prior.AuthorId == command.AuthorId.Value && prior.Operation == command.Operation
            && prior.TargetId == command.TargetId
            && (CryptographicOperations.FixedTimeEquals(prior.Fingerprint, command.Fingerprint)
                || (command.LegacyFingerprint is not null
                    && CryptographicOperations.FixedTimeEquals(prior.Fingerprint, command.LegacyFingerprint)))
            ? Result.Success<bool, ErrorList>(true)
            : ErrorList.Single(new ModelError.InvalidState(), "commandId");
    }

    private static Task InsertPriceAsync(DatabaseTransaction tx, Guid id, ServicePrice price,
        CancellationToken cancellationToken) => tx.Query("""
            INSERT INTO public.service_prices(service_id,effective_from,amount)
            VALUES (@id,@effectiveFrom,@amount)
            """).WithParameter("id", id).WithParameter("effectiveFrom", price.EffectiveFrom)
            .WithParameter("amount", price.Amount).ExecuteAsync(cancellationToken);

    private static Task SaveCommandAsync(DatabaseTransaction tx, ServiceCatalogueCommand command,
        CancellationToken cancellationToken) => tx.Query("""
            INSERT INTO public.catalogue_commands(command_id,author_staff_id,operation,target_id,request_fingerprint)
            VALUES (@command,@author,@operation,@target,@fingerprint)
            """).WithParameter("command", command.Id).WithParameter("author", command.AuthorId.Value)
            .WithParameter("operation", command.Operation).WithParameter("target", command.TargetId)
            .WithParameter("fingerprint", command.Fingerprint).ExecuteAsync(cancellationToken);

    private static Task LockTargetAsync(DatabaseTransaction tx, Guid id, CancellationToken cancellationToken) =>
        tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", "catalogue-target:service:" + id.ToString("N"))
            .ExecuteAsync(cancellationToken);

    private static DateTimeOffset DatabaseTimestamp(DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        return utc.AddTicks(-(utc.Ticks % 10));
    }

    private static UnitResult<ErrorList> NotFound() => UnitResult.Failure(ErrorList.Single(new ModelError.NotFound()));
    private static UnitResult<ErrorList> Conflict() => UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));
    private static UnitResult<ErrorList> InvalidState() => UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));

    private sealed record CommandRow(Guid AuthorId, string Operation, Guid TargetId, byte[] Fingerprint);
    private sealed record ArchiveStateRow(bool IsArchived, long Revision);
    private sealed record ServiceRow(Guid Id, string Name, int DurationMinutes, bool IsConsultation, long Revision);
    private sealed record PriceRow(DateTime EffectiveFrom, decimal Amount);
    private sealed record ServicePriceRow(Guid Id, string Name, string? PublicName, int DurationMinutes,
        bool IsConsultation, bool IsArchived, long Revision, bool HasFutureAppointments, DateTime? EffectiveFrom, decimal? Amount);
}
