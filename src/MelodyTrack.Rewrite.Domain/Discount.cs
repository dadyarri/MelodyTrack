using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Domain;

public closed record Discount
{
    public sealed record Percentage : Discount
    {
        private Percentage(decimal value) => Value = value;
        public decimal Value { get; }
        public static Result<Percentage, ErrorList> Create(decimal value) => value <= 0 || value > 100
            ? ErrorList.Single(new ModelError.InvalidValue(), "percentage") : new Percentage(value);
    }

    public sealed record Fixed(Money Amount) : Discount;
}
