using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace MelodyTrack.Rewrite.Init.Import;

public static class ServiceImportCommand
{
    public static async Task<int> RunAsync(IConfiguration configuration, NpgsqlConnection target,
        ILogger logger, CancellationToken cancellationToken)
    {
        var connectionString = configuration.GetConnectionString("OldDatabase");
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            logger.LogError("Не задана строка подключения ConnectionStrings:OldDatabase.");
            return 1;
        }

        var settings = new NpgsqlConnectionStringBuilder(connectionString)
        {
            Pooling = false,
            Multiplexing = false,
            IncludeErrorDetail = false
        };
        settings.Options = (settings.Options + " -c default_transaction_read_only=on").Trim();
        await using var source = new NpgsqlConnection(settings.ConnectionString);
        logger.LogInformation("Импорт услуг: подключение к исходной базе (ConnectionStrings:OldDatabase, read-only).");
        await source.OpenAsync(cancellationToken);

        logger.LogInformation("Импорт услуг: чтение, сверка и перенос.");
        var report = await ServiceImport.RunAsync(source, target, cancellationToken);
        logger.LogInformation("Импорт услуг: строк {SourceRows}, исторических цен {PriceRows}, вставлено услуг {ServicesInserted}, совпало услуг {ServicesMatched}, добавлено цен {PricesInserted}.",
            report.SourceRows, report.PriceRows, report.ServicesInserted, report.ServicesMatched, report.PricesInserted);
        logger.LogInformation("Импорт услуг: добавлено нулевых цен консультаций {ConsultationZeroPricesAdded}.",
            report.ConsultationZeroPricesAdded);
        foreach (var group in report.Issues.GroupBy(issue => issue.Code))
            logger.LogWarning("Импорт требует ручного разбора: {IssueCode}, строк/полей: {IssueCount}.", group.Key, group.Count());
        return report.Complete ? 0 : 2;
    }
}
