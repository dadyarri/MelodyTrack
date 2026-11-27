using System.Net;
using System.Net.Http.Headers;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class FinanceReadEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static Actor.Staff Superuser => new(StaffApiHost.Staff, StaffRole.Superuser,
        InitialPermissionPolicies.ForRole(StaffRole.Superuser));
    private static Actor.Staff Teacher => new(StaffApiHost.Staff, StaffRole.Teacher,
        InitialPermissionPolicies.ForRole(StaffRole.Teacher));

    [Fact]
    public async Task PaymentHistory_ParsesSortAndDateFiltersAndIsNoStore()
    {
        var store = new Reader();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, financeReader: store);
        using var request = Request("/api/payments?q=Test&from=2026-01-01&to=2026-01-02&sort=amount:asc,clientName:desc&page=2&pageSize=5");

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal("Test", store.Query!.Query);
        Assert.Equal(new DateOnly(2026, 1, 1), store.Query.From);
        Assert.Equal(new DateOnly(2026, 1, 2), store.Query.To);
        Assert.Equal((2, 5), (store.Query.Page, store.Query.PageSize));
        Assert.Equal(new[] { PaymentSortField.Amount, PaymentSortField.ClientName }, store.Query.Sort.Select(x => x.Field).ToArray());
        Assert.Equal(new[] { PaymentSortDirection.Ascending, PaymentSortDirection.Descending }, store.Query.Sort.Select(x => x.Direction).ToArray());
    }

    [Theory]
    [InlineData("from=2026-02-30")]
    [InlineData("sort=unknown:asc")]
    [InlineData("page=0")]
    [InlineData("pageSize=101")]
    public async Task PaymentHistory_InvalidQueryReturnsBadRequestWithoutStoreRead(string query)
    {
        var store = new Reader();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, financeReader: store);
        using var request = Request("/api/payments?" + query);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal(0, store.Calls);
    }

    [Fact]
    public async Task ExplicitEmptySortAndBalanceOptionsAreNoStore()
    {
        var store = new Reader();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, financeReader: store);
        using var payments = Request("/api/payments?sort=");
        using var paymentResponse = await host.Client.SendAsync(payments, Token);
        Assert.Equal(HttpStatusCode.OK, paymentResponse.StatusCode);
        Assert.Empty(store.Query!.Sort);
        Assert.True(paymentResponse.Headers.CacheControl!.NoStore);

        using var options = Request("/api/payments/options");
        using var optionsResponse = await host.Client.SendAsync(options, Token);
        Assert.Equal(HttpStatusCode.OK, optionsResponse.StatusCode);
        Assert.True(optionsResponse.Headers.CacheControl!.NoStore);

        using var balances = Request("/api/clients/financial-balances?clientIds=019a2c63-8c00-7000-8000-000000009901");
        using var balancesResponse = await host.Client.SendAsync(balances, Token);
        Assert.Equal(HttpStatusCode.OK, balancesResponse.StatusCode);
        Assert.True(balancesResponse.Headers.CacheControl!.NoStore);
    }

    [Fact]
    public async Task FinanceReadEndpoint_RejectsActorWithoutGrant()
    {
        var store = new Reader();
        await using var host = await StaffApiHost.StartAsync(Teacher, Token, financeReader: store);
        using var request = Request("/api/payments/options");

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(0, store.Calls);
    }

    private static HttpRequestMessage Request(string path)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        return request;
    }

    private sealed class Reader : IFinanceReadStore
    {
        public int Calls { get; private set; }
        public PaymentHistoryQuery? Query { get; private set; }
        public Task<CSharpFunctionalExtensions.Result<PaymentHistoryPage, ErrorList>> ReadPaymentsAsync(PaymentHistoryQuery query, StaffId readerId, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested(); Calls++; Query = query;
            return Task.FromResult(CSharpFunctionalExtensions.Result.Success<PaymentHistoryPage, ErrorList>(new([], query.Page, query.PageSize, 0, 0)));
        }
        public Task<CSharpFunctionalExtensions.Result<PaymentHistoryOptions, ErrorList>> ReadOptionsAsync(StaffId readerId, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested(); Calls++;
            return Task.FromResult(CSharpFunctionalExtensions.Result.Success<PaymentHistoryOptions, ErrorList>(new([])));
        }
        public Task<CSharpFunctionalExtensions.Result<ClientBalancesResponse, ErrorList>> ReadBalancesAsync(IReadOnlyList<Guid> clientIds, StaffId readerId, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested(); Calls++;
            return Task.FromResult(CSharpFunctionalExtensions.Result.Success<ClientBalancesResponse, ErrorList>(new([])));
        }
    }
}
