using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Domain.Rules;

public sealed record CalendarSettlementSource(string Kind, Guid Id, decimal AvailableAmount,
    decimal UnitPrice, DateTimeOffset AvailableAt);

public sealed record CalendarSettlementAllocation(string Kind, Guid Id, decimal Amount, decimal UnitPrice);

public sealed record CalendarSettlementPlan(decimal Amount, decimal DebtAmount,
    IReadOnlyList<CalendarSettlementAllocation> Allocations);

public sealed record CalendarBalanceCoverage(long CoveredAppointments, decimal Remainder, decimal TopUpAmount)
{
    public bool? UsesPreviousPrice { get; init; }
    public long? CurrentPriceAppointments { get; init; }
    public long? PreviousPriceAppointments { get; init; }
}

/// <summary>Applies the oldest available source tariff, then covers its price from sources in FIFO order.</summary>
public static class CalendarSettlementRules
{
    /// <summary>Counts fully funded appointments using the same oldest-source tariff as settlement.</summary>
    public static Result<CalendarBalanceCoverage, ErrorList> PreviewCoverage(decimal balance,
        IEnumerable<CalendarSettlementSource> availableSources, decimal? servicePrice = null)
    {
        if (balance <= 0)
            return servicePrice is > 0
                ? new CalendarBalanceCoverage(0, 0, servicePrice.Value - balance)
                {
                    UsesPreviousPrice = false, CurrentPriceAppointments = 0, PreviousPriceAppointments = 0
                }
                : ErrorList.Single(new FinanceError.MissingPrice());
        var sources = availableSources.Where(source => source.AvailableAmount > 0)
            .OrderBy(source => source.AvailableAt).ToArray();
        if (sources.Any(source => source.UnitPrice <= 0) || sources.Sum(source => source.AvailableAmount) != balance)
            return ErrorList.Single(new FinanceError.MissingPrice());
        if (sources.GroupBy(source => source.AvailableAt).Any(group => group.Count() > 1))
            return ErrorList.Single(new FinanceError.AmbiguousCoverage());

        long count = 0;
        long previousPriceCount = 0;
        bool? usesPreviousPrice = servicePrice is > 0 ? false : null;
        var remaining = balance;
        var index = 0;
        var lot = sources[0].AvailableAmount;
        while (remaining > 0 && index < sources.Length)
        {
            var price = sources[index].UnitPrice;
            if (servicePrice is > 0 && price != servicePrice.Value) usesPreviousPrice = true;
            var whole = decimal.Floor(lot / price);
            count += decimal.ToInt64(whole);
            if (servicePrice is > 0 && price != servicePrice.Value) previousPriceCount += decimal.ToInt64(whole);
            lot -= whole * price;
            remaining -= whole * price;
            if (lot == 0)
            {
                index++;
                if (index < sources.Length) lot = sources[index].AvailableAmount;
                continue;
            }
            if (remaining < price) break;
            var needed = price;
            while (needed > 0)
            {
                var used = decimal.Min(lot, needed);
                lot -= used;
                needed -= used;
                if (lot == 0)
                {
                    index++;
                    if (index < sources.Length) lot = sources[index].AvailableAmount;
                }
            }
            remaining -= price;
            count++;
            if (servicePrice is > 0 && price != servicePrice.Value) previousPriceCount++;
        }
        return new CalendarBalanceCoverage(count, remaining, remaining > 0 ? sources[index].UnitPrice - remaining : 0)
        {
            UsesPreviousPrice = usesPreviousPrice,
            CurrentPriceAppointments = servicePrice is > 0 ? count - previousPriceCount : null,
            PreviousPriceAppointments = servicePrice is > 0 ? previousPriceCount : null
        };
    }

    public static Result<CalendarSettlementPlan, ErrorList> Create(bool isConsultation, DateTimeOffset startsAt,
        decimal? servicePrice, IEnumerable<CalendarSettlementSource> availableSources)
    {
        if (isConsultation) return new CalendarSettlementPlan(0, 0, []);

        var candidates = availableSources.Where(source => source.AvailableAmount > 0).ToArray();
        var priceCandidates = candidates.Where(source => source.AvailableAt <= startsAt).ToArray();
        var oldestAvailableAt = priceCandidates.MinBy(source => source.AvailableAt)?.AvailableAt;
        if (oldestAvailableAt is { } oldestAt && priceCandidates.Count(source => source.AvailableAt == oldestAt) > 1)
            return ErrorList.Single(new FinanceError.AmbiguousCoverage());
        var sources = candidates.OrderBy(source => source.AvailableAt).ToArray();
        var oldest = priceCandidates.MinBy(source => source.AvailableAt);
        var unitPrice = oldest?.UnitPrice ?? servicePrice;
        if (unitPrice is not { } price || price <= 0)
            return ErrorList.Single(new FinanceError.MissingPrice());
        var money = Money.Create(price);
        if (money.IsFailure || money.Value.Amount != price)
            return ErrorList.Single(new ModelError.InvalidValue(), "unitPrice");

        var remaining = price;
        var allocations = new List<CalendarSettlementAllocation>();
        foreach (var source in sources)
        {
            if (remaining == 0) break;
            if (source.Id == Guid.Empty || source.Kind is not ("payment" or "transfer")
                || source.UnitPrice <= 0 || source.AvailableAmount < 0)
                return ErrorList.Single(new ModelError.InvalidState(), "source");
            var amount = decimal.Min(source.AvailableAmount, remaining);
            if (amount <= 0) continue;
            allocations.Add(new(source.Kind, source.Id, amount, source.UnitPrice));
            remaining -= amount;
        }

        return new CalendarSettlementPlan(price, remaining, allocations);
    }
}
