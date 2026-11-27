using System.Net.Sockets;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class InitDiagnosticsTests
{
    [Fact]
    public void Format_NestedConnectionFailure_PreservesNetworkCauseAndStackWithoutMessages()
    {
        var error = CaptureConnectionFailure();

        var output = InitDiagnostics.Format(error);

        Assert.Contains("Npgsql.NpgsqlException", output);
        Assert.Contains("System.Net.Sockets.SocketException", output);
        Assert.Contains("SocketError=ConnectionRefused", output);
        Assert.Contains(nameof(CaptureConnectionFailure), output);
        Assert.DoesNotContain("Password=secret", output);
        Assert.DoesNotContain("private-value", output);
    }

    [Fact]
    public void Format_PostgresFailure_PreservesSqlStateWithoutRowDetails()
    {
        var error = new PostgresException("private-row", "ERROR", "ERROR", "23505",
            detail: "private-detail", hint: "private-hint", tableName: "private-table");

        var output = InitDiagnostics.Format(error);

        Assert.Contains("SQLSTATE=23505", output);
        Assert.Contains("нарушено ограничение уникальности", output);
        Assert.DoesNotContain("private-", output);
    }

    [Fact]
    public void Format_AggregateFailure_ReportsEveryCauseWithoutAggregateMessage()
    {
        var error = new AggregateException("private-message",
            new TimeoutException("private-timeout"), new InvalidOperationException("private-state"));

        var output = InitDiagnostics.Format(error);

        Assert.Contains("exception.inner[0]: System.TimeoutException", output);
        Assert.Contains("exception.inner[1]: System.InvalidOperationException", output);
        Assert.DoesNotContain("private-", output);
    }

    private static Exception CaptureConnectionFailure()
    {
        try
        {
            var error = new NpgsqlException("Host=private;Password=secret",
                new SocketException((int)SocketError.ConnectionRefused));
            error.Data["private-value"] = "private-value";
            throw error;
        }
        catch (NpgsqlException error) { return error; }
    }
}
