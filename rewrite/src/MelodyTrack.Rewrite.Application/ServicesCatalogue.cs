using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

public sealed record ServicePriceEntry(DateTimeOffset EffectiveFrom, decimal Amount);

public sealed record ServiceCatalogueEntry(Guid Id, string Name, string? PublicName, int DurationMinutes,
    bool IsConsultation, bool IsArchived, long Revision, IReadOnlyList<ServicePriceEntry> Prices)
{
    public bool CanArchive { get; init; } = !IsArchived;
    public string? ArchiveBlockedReason { get; init; }
}

public sealed record ServiceCatalogueCommand(Guid Id, StaffId AuthorId, string Operation,
    Guid TargetId, byte[] Fingerprint)
{
    public byte[]? LegacyFingerprint { get; init; }

    public override string ToString() => nameof(ServiceCatalogueCommand);
}

public interface IServicesCatalogueStore
{
    Task<IReadOnlyList<ServiceCatalogueEntry>> ReadAsync(CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> CreateAsync(ServiceCatalogueCommand command, string? name, string? publicName,
        LessonDuration duration, bool isConsultation, ServicePrice initialPrice, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> UpdateMetadataAsync(ServiceCatalogueCommand command, long expectedRevision,
        string? name, string? publicName, LessonDuration duration, bool? isConsultation,
        CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> SchedulePriceAsync(ServiceCatalogueCommand command, long expectedRevision,
        decimal amount, DateTimeOffset? effectiveFrom, DateTimeOffset now, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> ArchiveAsync(ServiceCatalogueCommand command, long expectedRevision,
        CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> RestoreAsync(ServiceCatalogueCommand command, long expectedRevision,
        CancellationToken cancellationToken);
}

/// <summary>Authorizes and coordinates the supported service catalogue operations.</summary>
public sealed class ServicesCatalogueService(IServicesCatalogueStore store, TimeProvider timeProvider)
{
    public Task<UnitResult<OperationError>> ArchiveAsync(Guid commandId, Guid id, long expectedRevision,
        Actor actor, CancellationToken cancellationToken) => MutateAsync(commandId, id, "service.archive",
        new { expectedRevision }, actor, command => expectedRevision <= 0
            ? Task.FromResult(UnitResult.Failure(ErrorList.Single(new ModelError.InvalidValue(), "expectedRevision")))
            : store.ArchiveAsync(command, expectedRevision, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> RestoreAsync(Guid commandId, Guid id, long expectedRevision,
        Actor actor, CancellationToken cancellationToken) => MutateAsync(commandId, id, "service.restore",
        new { expectedRevision }, actor, command => expectedRevision <= 0
            ? Task.FromResult(UnitResult.Failure(ErrorList.Single(new ModelError.InvalidValue(), "expectedRevision")))
            : store.RestoreAsync(command, expectedRevision, cancellationToken), cancellationToken);

    public async Task<Result<IReadOnlyList<ServiceCatalogueEntry>, OperationError>> ReadAsync(
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<ServiceCatalogueEntry>, OperationError>(
            await store.ReadAsync(cancellationToken));
    }

    public Task<UnitResult<OperationError>> CreateAsync(Guid commandId, Guid id, string? name,
        string? publicName, int durationMinutes, bool isConsultation, decimal initialPrice,
        Actor actor, CancellationToken cancellationToken) => MutateAsync(commandId, id, "service.create",
        new { name, publicName, durationMinutes, isConsultation, initialPrice }, actor, async command =>
        {
            if (durationMinutes > 775)
                return ErrorList.Single(new SchedulingError.InvalidLessonDuration(durationMinutes));
            var duration = LessonDuration.Create(durationMinutes);
            if (duration.IsFailure) return duration.Error;
            var price = ServicePrice.Create(DatabaseTimestamp(timeProvider.GetUtcNow()), initialPrice);
            if (price.IsFailure) return price.Error;
            var service = ServiceRules.Create(new ServiceId(id), name, duration.Value, isConsultation, price.Value);
            if (service.IsFailure) return service.Error;
            var metadata = service.Value.UpdateMetadata(name, publicName, duration.Value);
            if (metadata.IsFailure) return metadata.Error;
            return await store.CreateAsync(command, metadata.Value.Name, NormalizePublicName(publicName),
                duration.Value, isConsultation, price.Value, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> UpdateMetadataAsync(Guid commandId, Guid id,
        long expectedRevision, string? name, string? publicName, int durationMinutes,
        bool? isConsultation,
        Actor actor, CancellationToken cancellationToken) => MutateAsync(commandId, id, "service.metadata",
        isConsultation.HasValue
            ? (object)new { expectedRevision, name, publicName, durationMinutes, isConsultation }
            : new { expectedRevision, name, publicName, durationMinutes }, actor, async command =>
        {
            if (expectedRevision <= 0)
                return ErrorList.Single(new ModelError.InvalidValue(), "expectedRevision");
            if (durationMinutes > 775)
                return ErrorList.Single(new SchedulingError.InvalidLessonDuration(durationMinutes));
            var duration = LessonDuration.Create(durationMinutes);
            if (duration.IsFailure) return duration.Error;
            var initialPrice = ServicePrice.Create(timeProvider.GetUtcNow(), 0).Value;
            var validation = ServiceRules.Create(new ServiceId(id), name, duration.Value, false, initialPrice);
            if (validation.IsFailure) return validation.Error;
            var metadata = validation.Value.UpdateMetadata(name, publicName, duration.Value);
            if (metadata.IsFailure) return metadata.Error;
            return await store.UpdateMetadataAsync(command, expectedRevision, metadata.Value.Name,
                NormalizePublicName(publicName), duration.Value, isConsultation, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> SchedulePriceAsync(Guid commandId, Guid id,
        long expectedRevision, decimal amount, DateTimeOffset? effectiveFrom,
        Actor actor, CancellationToken cancellationToken) => MutateAsync(commandId, id, "service.price",
        new { expectedRevision, amount, effectiveFrom }, actor, async command =>
        {
            if (expectedRevision <= 0)
                return ErrorList.Single(new ModelError.InvalidValue(), "expectedRevision");
            return await store.SchedulePriceAsync(command, expectedRevision, amount, effectiveFrom,
                timeProvider.GetUtcNow(), cancellationToken);
        }, cancellationToken);

    private static string? NormalizePublicName(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static DateTimeOffset DatabaseTimestamp(DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        return utc.AddTicks(-(utc.Ticks % 10));
    }

    private async Task<UnitResult<OperationError>> MutateAsync<TRequest>(Guid commandId, Guid targetId,
        string operation, TRequest request, Actor actor,
        Func<ServiceCatalogueCommand, Task<UnitResult<ErrorList>>> mutation,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (commandId == Guid.Empty || targetId == Guid.Empty)
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new IdentifierError.Empty())));
        var staff = (Actor.Staff)actor;
        var payload = JsonSerializer.SerializeToUtf8Bytes(new { operation, targetId, request });
        // Receipts written before the common catalogue journal hashed unprefixed operation names.
        var legacyPayload = JsonSerializer.SerializeToUtf8Bytes(new
        {
            operation = operation["service.".Length..], targetId, request
        });
        var command = new ServiceCatalogueCommand(commandId, staff.Id, operation, targetId,
            SHA256.HashData(payload)) { LegacyFingerprint = SHA256.HashData(legacyPayload) };
        var result = await mutation(command);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        var errors = result.Error;
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden))
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound))
            return UnitResult.Failure<OperationError>(new OperationError.NotFound());
        if (errors.Issues.Any(issue => issue.Error is ModelError.InvalidState or ModelError.Duplicate
            or CatalogueError.DuplicatePriceDate))
            return UnitResult.Failure<OperationError>(new OperationError.Conflict(errors));
        return UnitResult.Failure<OperationError>(new OperationError.Validation(errors));
    }

    private static bool CanManage(Actor actor) => actor.Validate().IsSuccess
        && actor.IsSuperuser()
        && actor.HasPermission(StaffPermission.CataloguesManage);
}
