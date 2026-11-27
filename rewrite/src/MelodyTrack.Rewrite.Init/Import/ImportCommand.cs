using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace MelodyTrack.Rewrite.Init.Import;

/// <summary>Runs all implemented import blocks in dependency order.</summary>
public static class ImportCommand
{
    /// <summary>Preserves partial completion and stops on a failed block.</summary>
    public static async Task<int> RunAsync(IConfiguration configuration, NpgsqlConnection target,
        ILogger logger, CancellationToken cancellationToken)
    {
        var clients = await ClientImportCommand.RunAsync(configuration, target, logger, cancellationToken);
        if (clients is not (0 or 2)) return clients;

        cancellationToken.ThrowIfCancellationRequested();
        var categories = await ExpenseCategoryImportCommand.RunAsync(configuration, target, logger, cancellationToken);
        if (categories is not (0 or 2)) return categories;

        cancellationToken.ThrowIfCancellationRequested();
        var services = await ServiceImportCommand.RunAsync(configuration, target, logger, cancellationToken);
        if (services is not (0 or 2)) return services;

        cancellationToken.ThrowIfCancellationRequested();
        var payments = await PaymentImportCommand.RunAsync(configuration, target, logger, cancellationToken);
        if (payments is not (0 or 2)) return payments;

        return clients == 2 || categories == 2 || services == 2 || payments == 2 ? 2 : 0;
    }
}
