using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class ClientContactTests
{
    private static ContactKind Kind(ContactFormat format) => Ok(ContactKindRules.Create(new(Guid(21)), "Контакт", format));
    [Theory]
    [InlineData("+44 20 1234 5678", "+442012345678")]
    [InlineData("+1 (202) 555-0100", "+12025550100")]
    [InlineData("+7 999 123-45-67", "+79991234567")]
    [InlineData("8 (900) 123-45-67", "+79001234567")]
    public void Create_FormattedPhone_StoresInternationalNumber(string value, string expected) => Assert.Equal(expected, Ok(ClientContactRules.Create(new(Guid(20)), Kind(ContactFormat.Phone), value, null, true)).Value);

    [Theory]
    [InlineData(ContactConversion.Telegram, "@someone", "https://t.me/someone")]
    [InlineData(ContactConversion.Telegram, "8 (900) 123-45-67", "https://t.me/+79001234567")]
    [InlineData(ContactConversion.Vk, "@id123", "https://vk.ru/id123")]
    [InlineData(ContactConversion.Max, "@someone_bot", "https://max.ru/someone_bot")]
    [InlineData(ContactConversion.Instagram, "@some.one", "https://instagram.com/some.one")]
    [InlineData(ContactConversion.Whatsapp, "+44 20 1234 5678", "https://wa.me/442012345678")]
    [InlineData(ContactConversion.Viber, "+7 900 123-45-67", "viber://chat?number=%2B79001234567")]
    public void Create_SocialShorthand_StoresLink(ContactConversion conversion, string input, string expected)
    {
        var kind = Ok(Kind(ContactFormat.Link).ChangeConversion(conversion));

        var contact = Ok(ClientContactRules.Create(new(Guid(20)), kind, input, null, true));

        Assert.Equal(expected, contact.Value);
        Assert.True(ClientContactRules.Create(new(Guid(20)), kind, expected, null, true).IsSuccess);
    }
    [Theory]
    [InlineData("+79001234567")]
    [InlineData("@someone/other")]
    [InlineData("@someone?x=1")]
    [InlineData("@")]
    [InlineData("@some one")]
    public void Create_MaxWithInvalidShorthand_RejectsValue(string value)
    {
        var kind = Ok(Kind(ContactFormat.Link).ChangeConversion(ContactConversion.Max));

        AssertError(new ClientError.InvalidContactValue(), ClientContactRules.Create(new(Guid(20)), kind, value, null, true));
    }

    [Fact]
    public void Create_PhoneWithMisplacedPlus_RejectsValue() => AssertError(new ClientError.InvalidContactValue(), ClientContactRules.Create(new(Guid(20)), PhoneKind, "123+456", null, true));
    [Fact]
    public void Create_EmailFormat_RejectsInvalidAddress() => AssertError(new ClientError.InvalidContactValue(), ClientContactRules.Create(new(Guid(20)), Kind(ContactFormat.Email), "not an address", null, true));
    [Theory]
    [InlineData("/profile")]
    [InlineData("profile")]
    [InlineData("C:\\contacts\\profile")]
    public void Create_LinkFormat_RejectsPathsWithoutExplicitUriScheme(string value) => AssertError(new ClientError.InvalidContactValue(), ClientContactRules.Create(new(Guid(20)), Kind(ContactFormat.Link), value, null, true));
    [Fact]
    public void Create_ArchivedKind_RejectsNewContact() => AssertError(new ClientError.ContactKindArchived(), ClientContactRules.Create(new(Guid(20)), PhoneKind.Archive(), "+1 2025550100", null, true));
    [Fact]
    public void Create_EmailAndLink_AcceptsValidValues()
    {
        Assert.True(ClientContactRules.Create(new(Guid(20)), Kind(ContactFormat.Email), "test@example.com", null, true).IsSuccess);
        Assert.True(ClientContactRules.Create(new(Guid(20)), Kind(ContactFormat.Link), "https://example.com/profile", null, true).IsSuccess);
    }
}
