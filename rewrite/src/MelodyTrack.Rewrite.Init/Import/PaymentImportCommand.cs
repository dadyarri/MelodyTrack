using MelodyTrack.Rewrite.Persistence.Security;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace MelodyTrack.Rewrite.Init.Import;

public static class PaymentImportCommand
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
        logger.LogInformation("Импорт платежей: проверка ключей защиты данных.");
        using var protector = new PersonalDataProtector(configuration["PersonalData:CurrentKeyVersion"] ?? "",
            configuration.GetSection("PersonalData:Keys").GetChildren()
                .ToDictionary(child => child.Key, child => child.Value ?? "", StringComparer.Ordinal));
        var settings = new NpgsqlConnectionStringBuilder(connectionString)
        {
            Pooling = false, Multiplexing = false, IncludeErrorDetail = false
        };
        settings.Options = (settings.Options + " -c default_transaction_read_only=on").Trim();
        await using var source = new NpgsqlConnection(settings.ConnectionString);
        logger.LogInformation("Импорт платежей: подключение к исходной базе (ConnectionStrings:OldDatabase, read-only).");
        await source.OpenAsync(cancellationToken);
        logger.LogInformation("Импорт платежей: чтение, сверка и перенос.");
        var report = await PaymentImport.RunAsync(source, target, protector, cancellationToken);
        logger.LogInformation("Импорт платежей: строк {SourceRows}, вставлено {PaymentsInserted}, совпало {PaymentsMatched}.",
            report.SourceRows, report.PaymentsInserted, report.PaymentsMatched);
        foreach (var group in report.Issues.GroupBy(issue => issue.Code))
            logger.LogWarning("Импорт требует ручного разбора: {IssueCode}, строк/полей: {IssueCount}.", group.Key, group.Count());
        return report.Complete ? 0 : 2;
    }
}
