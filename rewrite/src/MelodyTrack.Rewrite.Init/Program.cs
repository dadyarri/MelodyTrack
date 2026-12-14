using System.Diagnostics;
using MelodyTrack.Rewrite.Init.Import;
using MelodyTrack.Rewrite.Persistence;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace MelodyTrack.Rewrite.Init;

internal static class Program
{
    public static async Task<int> Main(string[] args)
    {
        try { return await RunAsync(args); }
        catch (Exception error)
        {
            Console.Error.WriteLine("Не удалось запустить или завершить инфраструктуру Init.\n{0}", InitDiagnostics.Format(error));
            return 1;
        }
    }

    private static async Task<int> RunAsync(string[] args)
    {
        var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings { Args = args, ContentRootPath = AppContext.BaseDirectory });
        builder.Logging.AddSimpleConsole(options =>
        {
            options.TimestampFormat = "yyyy-MM-dd HH:mm:ss.fff 'UTC' ";
            options.UseUtcTimestamp = true;
            options.IncludeScopes = true;
        });
        using var host = builder.Build();
        var logger = host.Services.GetRequiredService<ILoggerFactory>().CreateLogger("Init");
        var lifetime = host.Services.GetRequiredService<IHostApplicationLifetime>();
        var cancellationToken = lifetime.ApplicationStopping;
        var exitCode = 1;
        var elapsed = Stopwatch.StartNew();
        var stage = "Запуск host";
        using var runScope = logger.BeginScope("InitRun:{RunId}", Guid.NewGuid());
        try
        {
            logger.LogInformation("Init запущен.");
            await host.StartAsync(cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            stage = "Проверка конфигурации";
            logger.LogInformation("Этап: {Stage}.", stage);
            var importEnabled = builder.Configuration.GetValue<bool>("Import:Enabled");
            var importCleanup = builder.Configuration.GetValue<bool>("Import:Cleanup");
            var bootstrap = builder.Configuration.GetValue<bool>("Auth:Bootstrap");
            if (builder.Configuration.GetValue<bool>("Import:Clients")
                || builder.Configuration.GetValue<bool>("Import:ExpenseCategories"))
            {
                logger.LogError("Для импорта всех реализованных сущностей используйте Import:Enabled вместо отдельных флагов.");
            }
            else if (importCleanup && (importEnabled || bootstrap))
            {
                logger.LogError("Import:Cleanup нельзя сочетать с Import:Enabled или Auth:Bootstrap.");
            }
            else if (importEnabled && bootstrap)
            {
                logger.LogError("Import:Enabled нельзя сочетать с Auth:Bootstrap.");
            }
            else
            {
                var migrations = GeneratedMigrations.All;
                logger.LogInformation("Загружено миграций: {MigrationCount}.", migrations.Length);
                var connectionString = builder.Configuration.GetConnectionString("Database");
                if (string.IsNullOrWhiteSpace(connectionString))
                {
                    logger.LogError("Не задана строка подключения ConnectionStrings:Database.");
                }
                else
                {
                    var settings = new NpgsqlConnectionStringBuilder(connectionString)
                    {
                        Pooling = false, Multiplexing = false, IncludeErrorDetail = false, LogParameters = false
                    };
                    stage = "Подключение к целевой базе (ConnectionStrings:Database)";
                    logger.LogInformation("Этап: {Stage}.", stage);
                    await using var dataSource = NpgsqlDataSource.Create(settings.ConnectionString);
                    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
                    stage = "Проверка соединения с целевой базой";
                    logger.LogInformation("Этап: {Stage}.", stage);
                    await Database.CheckConnectionAsync(connection, cancellationToken);
                    stage = "Проверка целевой базы, блокировка Init и подготовка истории";
                    logger.LogInformation("Этап: {Stage}.", stage);
                    await MigrationRunner.PrepareAsync(connection, cancellationToken, createHistory: !importCleanup);
                    stage = "Сверка истории и контрольных сумм миграций";
                    logger.LogInformation("Этап: {Stage}.", stage);
                    var pending = await MigrationHistory.GetPendingAsync(connection, migrations, cancellationToken);
                    logger.LogInformation("История миграций проверена. Ожидают применения: {MigrationCount}.", pending.Length);
                    if (importCleanup && pending.Length > 0)
                        throw new InvalidMigrationException("Перед очисткой данных импорта примените ожидающие миграции обычным запуском Init.");

                    foreach (var migration in pending)
                    {
                        cancellationToken.ThrowIfCancellationRequested();
                        stage = $"Применение миграции {migration.Name}";
                        var migrationElapsed = Stopwatch.StartNew();
                        logger.LogInformation("Применяется миграция {MigrationName}.", migration.Name);
                        await MigrationRunner.ApplyAsync(connection, migration, logger, cancellationToken);
                        logger.LogInformation("Миграция {MigrationName} применена за {ElapsedMs} мс.", migration.Name, migrationElapsed.ElapsedMilliseconds);
                    }
                    logger.LogInformation("Подготовка схемы завершена. Применено миграций: {MigrationCount}.", pending.Length);
                    if (importCleanup)
                    {
                        stage = "Очистка служебных данных импорта";
                        logger.LogInformation("Этап: {Stage}.", stage);
                        await ImportCommand.CleanupAsync(connection, cancellationToken);
                        logger.LogInformation("Очистка служебных данных импорта завершена.");
                        exitCode = 0;
                    }
                    else if (bootstrap)
                    {
                        stage = "Создание или восстановление доступа суперпользователя";
                        logger.LogInformation("Этап: {Stage}.", stage);
                        exitCode = await AuthBootstrapCommand.RunAsync(builder.Configuration, new Database(dataSource), cancellationToken);
                    }
                    else if (importEnabled)
                    {
                        stage = "Импорт данных";
                        logger.LogInformation("Этап: {Stage}.", stage);
                        exitCode = await ImportCommand.RunAsync(builder.Configuration, connection, logger, cancellationToken);
                    }
                    else exitCode = 0;
                }
            }
        }
        catch (MigrationLockUnavailableException error)
        {
            logger.LogError("Другой Init уже выполняет инициализацию этой базы данных. Этап: {Stage}.\n{Diagnostics}",
                stage, InitDiagnostics.Format(error));
        }
        catch (InvalidMigrationException error)
        {
            logger.LogError("Ошибка миграций: {Reason}. Этап: {Stage}.\n{Diagnostics}",
                error.Message, stage, InitDiagnostics.Format(error));
        }
        catch (MigrationFailedException error)
        {
            logger.LogError("Ошибка миграции {MigrationName}. Этап: {Stage}.\n{Diagnostics}",
                error.MigrationName, stage, InitDiagnostics.Format(error));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            logger.LogInformation("Инициализация отменена.");
            exitCode = 130;
        }
        catch (Exception error)
        {
            logger.LogError("Не удалось выполнить Init. Этап: {Stage}.\n{Diagnostics}", stage, InitDiagnostics.Format(error));
        }
        finally
        {
            try { await host.StopAsync(); }
            catch (Exception error)
            {
                logger.LogError("Не удалось остановить host Init.\n{Diagnostics}", InitDiagnostics.Format(error));
                if (exitCode == 0) exitCode = 1;
            }
            logger.LogInformation("Init завершён с кодом {ExitCode} за {ElapsedMs} мс.", exitCode, elapsed.ElapsedMilliseconds);
        }
        return exitCode;
    }
}
