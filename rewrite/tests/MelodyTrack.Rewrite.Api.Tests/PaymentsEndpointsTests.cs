using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Api;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class PaymentsEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly DateTimeOffset Now = new(2026, 11, 9, 21, 1, 0, TimeSpan.Zero);
    private static readonly ClientId Client = new(Guid.Parse("019a2c63-8c00-7000-8000-000000009001"));
    private static readonly ServiceId Service = new(Guid.Parse("019a2c63-8c00-7000-8000-000000009002"));
    private static string Path => $"/api/clients/{Client.Value}/payments";
    private static Actor.Staff Administrator => new(StaffApiHost.Staff, StaffRole.Administrator,
        InitialPermissionPolicies.ForRole(StaffRole.Administrator));
    private static CreatePaymentRequest Command() => new(Guid.CreateVersion7(), Service.Value, 3, 123.45m, null, "Оплата");

    [Fact]
    public async Task Create_AdministratorAfterMoscowMidnight_ReturnsCalculatedAmountAndUtcDate()
    {
        var store = new PaymentStore();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, payments: store);
        var command = Command();

        using var response = await host.SendAsync(HttpMethod.Post, Path, command, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        var payment = await response.Content.ReadFromJsonAsync<CreatedPaymentResponse>(Token);
        Assert.NotNull(payment);
        Assert.Equal(command.CommandId, payment.Id);
        Assert.Equal(Client.Value, payment.ClientId);
        Assert.Equal(Service.Value, payment.ServiceId);
        Assert.Equal(3, payment.Quantity);
        Assert.Equal(370.35m, payment.Amount);
        Assert.Equal(123.45m, payment.UnitPrice);
        Assert.Equal(Now, payment.PaidAt);
        Assert.Equal(StaffApiHost.Staff, store.Last!.AuthorId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Create_UnknownHistoryOrArchivedClient_ReturnsSafeConflict(bool archived)
    {
        var store = new PaymentStore { Archived = archived, Complete = archived };
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, payments: store);

        using var response = await host.SendAsync(HttpMethod.Post, Path, Command() with { Comment = "private comment" }, Token);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var body = await response.Content.ReadAsStringAsync(Token);
        Assert.Contains(archived ? "finance.client_archived" : "finance.history_incomplete", body);
        Assert.DoesNotContain("private comment", body);
        Assert.Contains("traceId", body);
        Assert.Equal(0, store.Writes);
    }

    [Fact]
    public async Task Create_PriceChanged_ReturnsConflictWithoutRecordingPayment()
    {
        var store = new PaymentStore();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, payments: store);

        using var response = await host.SendAsync(HttpMethod.Post, Path, Command() with { ExpectedUnitPrice = 100 }, Token);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Contains("finance.price_changed", await response.Content.ReadAsStringAsync(Token));
        Assert.Equal(0, store.Writes);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"commandId\":\"019a2c63-8c00-7000-8000-000000009010\",\"serviceId\":\"019a2c63-8c00-7000-8000-000000009002\",\"quantity\":3}")]
    [InlineData("{\"commandId\":\"019a2c63-8c00-7000-8000-000000009010\",\"serviceId\":\"019a2c63-8c00-7000-8000-000000009002\",\"quantity\":3,\"expectedUnitPrice\":123.45,\"amount\":1}")]
    public async Task Create_InvalidBody_DoesNotReachStore(string body)
    {
        var store = new PaymentStore();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, payments: store);
        using var request = new HttpRequestMessage(HttpMethod.Post, Path)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json")
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(0, store.Calls);
    }

    [Fact]
    public async Task Create_CurrentPermissionRevoked_RejectsBeforeReadingMalformedBody()
    {
        var store = new PaymentStore();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, payments: store);
        host.Access.Actor = Administrator with
        {
            Permissions = Administrator.Permissions! with
            {
                Grants = Administrator.Permissions!.Grants.SetItem(StaffPermission.PaymentRecord, PermissionGrant.Denied)
            }
        };
        using var request = new HttpRequestMessage(HttpMethod.Post, Path)
        {
            Content = new StringContent("invalid", Encoding.UTF8, "application/json")
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(0, store.Calls);
    }

    [Fact]
    public async Task Create_NoAuthentication_ReturnsUnauthorized()
    {
        var store = new PaymentStore();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, payments: store);

        using var response = await host.SendAsync(HttpMethod.Post, Path, Command(), Token, authenticated: false);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal(0, store.Calls);
    }

    private sealed class PaymentStore : IPaymentCreationStore
    {
        internal bool Archived { get; init; }
        internal bool Complete { get; init; } = true;
        internal int Calls { get; private set; }
        internal int Writes { get; private set; }
        internal PaymentCreationCommand? Last { get; private set; }

        public Task<Result<Payment, ErrorList>> CreateAsync(PaymentCreationCommand command,
            Func<PaymentCreationSnapshot, Result<Payment, ErrorList>> decide, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Calls++;
            Last = command;
            var service = ServiceRules.Create(Service, "Гитара", LessonDuration.Create(60).Value, false,
                ServicePrice.Create(Now.AddDays(-2), 123.45m).Value).Value;
            var result = decide(new(service, Archived, Complete, [], [], Now, command.Values.PaidAt ?? Now));
            if (result.IsSuccess) Writes++;
            return Task.FromResult(result);
        }
    }

}
