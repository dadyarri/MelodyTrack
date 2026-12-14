using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace MelodyTrack.Rewrite.Init.Import;

/// <summary>Runs all implemented import blocks in dependency order.</summary>
public static class ImportCommand
{
    internal static async Task CleanupAsync(NpgsqlConnection target, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var command = new NpgsqlCommand("""
            DROP TABLE IF EXISTS public.service_price_import_provenance, public.service_import_provenance, public.import_id_map;
            """, target);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>Preserves partial completion and stops on a failed block.</summary>
    public static async Task<int> RunAsync(IConfiguration configuration, NpgsqlConnection target,
        ILogger logger, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using (var command = new NpgsqlCommand("""
            SELECT to_regclass('public.service_import_provenance') IS NOT NULL
               AND to_regclass('public.service_price_import_provenance') IS NOT NULL
               AND to_regclass('public.import_id_map') IS NOT NULL;
            """, target))
        {
            if (await command.ExecuteScalarAsync(cancellationToken) is not true)
            {
                logger.LogError("Служебные таблицы импорта отсутствуют. Для повторного импорта используйте базу до очистки.");
                return 1;
            }
        }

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
