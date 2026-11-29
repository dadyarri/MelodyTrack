using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Api;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class PaymentReadingEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly DateTimeOffset Now = new(2026, 11, 9, 21, 1, 0, TimeSpan.Zero);
    private static readonly Guid Client = Guid.Parse("019a2c63-8c00-7000-8000-000000009101");
    private static string Path => $"/api/clients/{Client}/payments";
    private static Actor.Staff Administrator => new(StaffApiHost.Staff, StaffRole.Administrator,
        InitialPermissionPolicies.ForRole(StaffRole.Administrator));

    [Fact]
    public async Task Read_ListAndOptionsAreNoStoreAndUseBoundedContract()
    {
        var reader = new PaymentReader();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, paymentReader: reader);
        using var listRequest = Request(HttpMethod.Get, $"/api/clients/{Client}/financial-history?limit=3");

        using var listResponse = await host.Client.SendAsync(listRequest, Token);

        Assert.Equal(HttpStatusCode.OK, listResponse.StatusCode);
        Assert.True(listResponse.Headers.CacheControl!.NoStore);
        var list = await listResponse.Content.ReadFromJsonAsync<ClientPaymentsPage>(Token);
        Assert.NotNull(list);
        Assert.False(list.HistoryIsComplete);
        Assert.Equal((1, 3), (list.Page, list.PageSize));
        Assert.Equal((1, 3), (reader.LastQuery!.Page, reader.LastQuery.PageSize));

        using var optionsRequest = Request(HttpMethod.Get, Path + "/options");
        using var optionsResponse = await host.Client.SendAsync(optionsRequest, Token);
        Assert.Equal(HttpStatusCode.OK, optionsResponse.StatusCode);
        Assert.True(optionsResponse.Headers.CacheControl!.NoStore);
        var options = await optionsResponse.Content.ReadFromJsonAsync<PaymentOptions>(Token);
        Assert.NotNull(options);
        Assert.Equal(Now, options.PaidAt);
        Assert.Null(reader.LastOptionsPaidAt);
    }

    [Fact]
    public async Task Read_CreateOptionsUseRequestedDateWithoutClient()
    {
        var reader = new PaymentReader();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, now: Now, paymentReader: reader);
        using var request = Request(HttpMethod.Get, "/api/payments/create-options?paidAt=2026-11-08T12:00:00Z");

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        var options = await response.Content.ReadFromJsonAsync<PaymentOptions>(Token);
        Assert.NotNull(options);
        Assert.Equal(new DateTimeOffset(2026, 11, 8, 12, 0, 0, TimeSpan.Zero), options.PaidAt);
        Assert.Equal(options.PaidAt, reader.LastOptionsPaidAt);
        Assert.Equal(1, reader.Calls);
    }

    [Fact]
    public async Task Read_InvalidPaginationReturnsBadRequestWithoutCallingStore()
    {
        var reader = new PaymentReader();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, paymentReader: reader);
        using var request = Request(HttpMethod.Get, $"/api/clients/{Client}/financial-history?limit=101");

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(0, reader.Calls);
    }

    [Fact]
    public async Task Read_DefaultLimitRequestsLatestThreePayments()
    {
        var reader = new PaymentReader();
        await using var host = await StaffApiHost.StartAsync(Administrator, Token, paymentReader: reader);
        using var request = Request(HttpMethod.Get, $"/api/clients/{Client}/financial-history");

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal((1, 3), (reader.LastQuery!.Page, reader.LastQuery.PageSize));
    }

    private static HttpRequestMessage Request(HttpMethod method, string uri)
    {
        var request = new HttpRequestMessage(method, uri);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        return request;
    }

    private sealed class PaymentReader : IClientPaymentsReadStore
    {
        internal int Calls { get; private set; }
        internal ClientPaymentsQuery? LastQuery { get; private set; }
        internal DateTimeOffset? LastOptionsPaidAt { get; private set; }

        public Task<Result<PaymentOptions, ErrorList>> ReadCreateOptionsAsync(StaffId readerId,
            DateTimeOffset? paidAt, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Calls++;
            LastOptionsPaidAt = paidAt;
            return Task.FromResult(Result.Success<PaymentOptions, ErrorList>(new(paidAt ?? Now, [])));
        }

        public Task<Result<ClientPaymentsPage, ErrorList>> ReadAsync(ClientId clientId, StaffId readerId,
            ClientPaymentsQuery query, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Calls++;
            LastQuery = query;
            return Task.FromResult(Result.Success<ClientPaymentsPage, ErrorList>(new([], query.Page,
                query.PageSize, 0, 0, false)));
        }

        public Task<Result<PaymentOptions, ErrorList>> ReadOptionsAsync(ClientId clientId, StaffId readerId,
            DateTimeOffset? paidAt, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Calls++;
            LastOptionsPaidAt = paidAt;
            return Task.FromResult(Result.Success<PaymentOptions, ErrorList>(new(paidAt ?? Now, [])));
        }
    }
}
