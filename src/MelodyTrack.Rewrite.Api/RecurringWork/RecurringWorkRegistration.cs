using System.Globalization;
using MelodyTrack.Rewrite.Persistence.RecurringWork;
using Quartz;
using Quartz.AspNetCore;

namespace MelodyTrack.Rewrite.Api.RecurringWork;

internal static class RecurringWorkRegistration
{
    internal static void AddRecurringWork(this IServiceCollection services, IConfiguration configuration)
    {
        var connectionString = configuration.GetConnectionString("Database");
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            throw new InvalidOperationException("Не задана строка подключения ConnectionStrings:Database.");
        }

        services.AddSingleton<RecurringWorkRunner>();
        services.Configure<QuartzOptions>(options =>
        {
            options.Scheduling.IgnoreDuplicates = true;
            options.Scheduling.OverWriteExistingData = false;
        });
        services.AddQuartz(quartz =>
        {
            quartz.SchedulerName = "MelodyTrack.Rewrite";
            quartz.SchedulerId = "AUTO";
            quartz.UseDefaultThreadPool(pool => pool.MaxConcurrency = 3);
            quartz.UsePersistentStore(store =>
            {
                store.UseProperties = true;
                store.UsePostgres(postgres =>
                {
                    postgres.ConnectionString = connectionString;
                    postgres.TablePrefix = "public.qrtz_";
                });
                store.UseSystemTextJsonSerializer();
                store.UseClustering();
            });
        });
        services.AddQuartzServer(options => options.WaitForJobsToComplete = true);
    }

    internal static void AddRecurringWorkHandler<THandler>(
        this IServiceCollection services,
        string workKey,
        string cronExpression,
        TimeZoneInfo timeZone,
        int batchSize,
        int maxBatches)
        where THandler : class, IRecurringWorkHandler
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(workKey);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(batchSize);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxBatches);

        services.AddScoped<THandler>();
        services.AddQuartz(quartz =>
        {
            var key = new JobKey(workKey, "recurring-work");
            quartz.AddJob<RecurringWorkJob<THandler>>(job => job
                .WithIdentity(key)
                .RequestRecovery()
                .UsingJobData(RecurringWorkJob<THandler>.BatchSizeKey, batchSize.ToString(CultureInfo.InvariantCulture))
                .UsingJobData(RecurringWorkJob<THandler>.MaxBatchesKey, maxBatches.ToString(CultureInfo.InvariantCulture)));
            quartz.AddTrigger(trigger => trigger
                .WithIdentity(workKey, "recurring-work")
                .ForJob(key)
                .WithCronSchedule(cronExpression, schedule => schedule
                    .InTimeZone(timeZone)
                    .WithMisfireHandlingInstructionFireAndProceed()));
        });
    }
}
