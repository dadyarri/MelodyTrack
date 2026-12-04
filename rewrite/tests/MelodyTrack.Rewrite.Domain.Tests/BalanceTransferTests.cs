using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class BalanceTransferTests
{
    public static TheoryData<int, decimal> InvalidInputs => new()
    {
        { 0, 1500m },
        { 1, 0m },
        { 1, 1.005m },
        { int.MaxValue, decimal.MaxValue }
    };

    [Fact]
    public void CalculateAmount_UsesTargetPriceForSelectedQuantity()
    {
        var amount = Ok(BalanceTransferRules.CalculateAmount(2, 1500m));

        Assert.Equal(3000m, amount.Amount);
    }

    [Theory]
    [MemberData(nameof(InvalidInputs))]
    public void CalculateAmount_RejectsInvalidInputs(int quantity, decimal unitPrice)
    {
        AssertError(new ModelError.InvalidValue(), BalanceTransferRules.CalculateAmount(quantity, unitPrice));
    }

    [Fact]
    public void EnsureAvailable_AllowsExactBalance()
    {
        var amount = Ok(BalanceTransferRules.CalculateAmount(2, 1500m));

        Assert.True(BalanceTransferRules.EnsureAvailable(amount, 3000m).IsSuccess);
    }

    [Fact]
    public void EnsureAvailable_RejectsInsufficientBalance()
    {
        var amount = Ok(BalanceTransferRules.CalculateAmount(2, 1500m));
        var insufficient = BalanceTransferRules.EnsureAvailable(amount, 2999.99m);
        Assert.True(insufficient.IsFailure);
        Assert.Contains(insufficient.Error.Issues, issue => issue.Error is FinanceError.InsufficientBalance);
    }
}
