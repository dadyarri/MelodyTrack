using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class CalendarSettlementRulesTests
{
    private static readonly DateTimeOffset StartsAt = new(2026, 12, 10, 10, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Create_MixedTariffUsesOldestSourcePriceAndConsumesSourcesFifo()
    {
        var old = Source("transfer", Guid.NewGuid(), 500m, 1500m, StartsAt.AddDays(-2));
        var next = Source("payment", Guid.NewGuid(), 2000m, 2000m, StartsAt.AddDays(-1));

        var result = CalendarSettlementRules.Create(false, StartsAt, 2500m, [next, old]);

        Assert.True(result.IsSuccess);
        Assert.Equal(1500m, result.Value.Amount);
        Assert.Equal(0m, result.Value.DebtAmount);
        Assert.Collection(result.Value.Allocations,
            allocation => { Assert.Equal(old.Id, allocation.Id); Assert.Equal(500m, allocation.Amount); },
            allocation => { Assert.Equal(next.Id, allocation.Id); Assert.Equal(1000m, allocation.Amount); });
    }

    [Fact]
    public void Create_ConsultationHasNoChargeOrAllocations()
    {
        var result = CalendarSettlementRules.Create(true, StartsAt, null,
            [Source("payment", Guid.NewGuid(), 1000m, 1000m, StartsAt.AddDays(-1))]);

        Assert.True(result.IsSuccess);
        Assert.Equal(0m, result.Value.Amount);
        Assert.Equal(0m, result.Value.DebtAmount);
        Assert.Empty(result.Value.Allocations);
    }

    [Fact]
    public void Create_NoAvailableFundsUsesCurrentServicePriceAndRecordsDebt()
    {
        var result = CalendarSettlementRules.Create(false, StartsAt, 1800m, []);

        Assert.True(result.IsSuccess);
        Assert.Equal(1800m, result.Value.Amount);
        Assert.Equal(1800m, result.Value.DebtAmount);
        Assert.Empty(result.Value.Allocations);
    }

    [Fact]
    public void Create_LatePaymentDoesNotSetMeetingTariff()
    {
        var late = Source("payment", Guid.NewGuid(), 2000m, 1000m, StartsAt.AddHours(1));

        var result = CalendarSettlementRules.Create(false, StartsAt, 1800m, [late]);

        Assert.True(result.IsSuccess);
        Assert.Equal(1800m, result.Value.Amount);
        Assert.Equal(0m, result.Value.DebtAmount);
        Assert.Collection(result.Value.Allocations,
            allocation => { Assert.Equal(late.Id, allocation.Id); Assert.Equal(1800m, allocation.Amount); });
    }

    private static CalendarSettlementSource Source(string kind, Guid id, decimal amount, decimal unitPrice,
        DateTimeOffset availableAt) => new(kind, id, amount, unitPrice, availableAt);

    [Theory]
    [InlineData(500, 2000, 1, 1000, 1000)]
    [InlineData(3000, 2000, 3, 0, 0)]
    [InlineData(500, 500, 0, 1000, 500)]
    [InlineData(1500, 1000, 1, 1000, 1000)]
    [InlineData(3000, 500, 2, 500, 1500)]
    public void PreviewCoverage_MixedTariffs_CountsWholeAppointmentsAndTopUpForNextTariff(decimal oldAmount,
        decimal newAmount, long expectedCount, decimal expectedRemainder, decimal expectedTopUp)
    {
        var result = CalendarSettlementRules.PreviewCoverage(oldAmount + newAmount,
            [Source("transfer", Guid.NewGuid(), oldAmount, 1500m, StartsAt.AddDays(-2)),
             Source("payment", Guid.NewGuid(), newAmount, 2000m, StartsAt.AddDays(-1))]);

        Assert.True(result.IsSuccess);
        Assert.Equal(expectedCount, result.Value.CoveredAppointments);
        Assert.Equal(expectedRemainder, result.Value.Remainder);
        Assert.Equal(expectedTopUp, result.Value.TopUpAmount);
    }

    [Theory]
    [InlineData(0, 1500)]
    [InlineData(-500, 2000)]
    public void PreviewCoverage_NoAvailableFunds_TopUpCoversDebtAndOneAppointment(decimal balance, decimal expectedTopUp)
    {
        var result = CalendarSettlementRules.PreviewCoverage(balance, [], 1500m);

        Assert.True(result.IsSuccess);
        Assert.Equal(0, result.Value.CoveredAppointments);
        Assert.Equal(expectedTopUp, result.Value.TopUpAmount);
    }

    [Fact]
    public void PreviewCoverage_MissingFunding_DoesNotInventAnAppointmentCount()
    {
        var result = CalendarSettlementRules.PreviewCoverage(2000m, []);

        Assert.True(result.IsFailure);
    }

    [Theory]
    [InlineData(2300, 2300, 2500, true)]
    [InlineData(2500, 2500, 2500, false)]
    [InlineData(500, 2300, 2500, true)]
    public void PreviewCoverage_MarksSavedTariffDifferingFromCurrentPrice(decimal amount, decimal savedPrice,
        decimal currentPrice, bool expected)
    {
        var result = CalendarSettlementRules.PreviewCoverage(amount,
            [Source("payment", Guid.NewGuid(), amount, savedPrice, StartsAt.AddDays(-1))], currentPrice);

        Assert.True(result.IsSuccess);
        Assert.Equal(expected, result.Value.UsesPreviousPrice);
    }

    [Theory]
    [InlineData(2300, 2500, 1, 1, 0)]
    [InlineData(4600, 5000, 2, 2, 0)]
    [InlineData(500, 2000, 1, 0, 2300)]
    [InlineData(500, 4500, 1, 1, 2300)]
    [InlineData(500, 500, 0, 0, 1300)]
    public void PreviewCoverage_MixedPrices_SplitsAppointmentsByAppliedTariff(decimal oldAmount, decimal newAmount,
        long expectedPrevious, long expectedCurrent, decimal expectedTopUp)
    {
        var result = CalendarSettlementRules.PreviewCoverage(oldAmount + newAmount,
            [Source("transfer", Guid.NewGuid(), oldAmount, 2300m, StartsAt.AddDays(-2)),
             Source("payment", Guid.NewGuid(), newAmount, 2500m, StartsAt.AddDays(-1))], 2500m);

        Assert.True(result.IsSuccess);
        Assert.Equal(expectedPrevious, result.Value.PreviousPriceAppointments);
        Assert.Equal(expectedCurrent, result.Value.CurrentPriceAppointments);
        Assert.Equal(expectedPrevious + expectedCurrent, result.Value.CoveredAppointments);
        Assert.Equal(expectedTopUp, result.Value.TopUpAmount);
    }

    [Fact]
    public void PreviewCoverage_UnknownCurrentPrice_DoesNotInventTariffSplit()
    {
        var result = CalendarSettlementRules.PreviewCoverage(2300m,
            [Source("payment", Guid.NewGuid(), 2300m, 2300m, StartsAt.AddDays(-1))]);

        Assert.True(result.IsSuccess);
        Assert.Equal(1, result.Value.CoveredAppointments);
        Assert.Null(result.Value.PreviousPriceAppointments);
        Assert.Null(result.Value.CurrentPriceAppointments);
    }
}
