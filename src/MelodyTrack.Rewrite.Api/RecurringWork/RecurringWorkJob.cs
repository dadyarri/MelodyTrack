using System.Globalization;
using MelodyTrack.Rewrite.Persistence.RecurringWork;
using Quartz;

namespace MelodyTrack.Rewrite.Api.RecurringWork;

[DisallowConcurrentExecution]
internal sealed class RecurringWorkJob<THandler>(RecurringWorkRunner runner, THandler handler) : IJob
    where THandler : IRecurringWorkHandler
{
    internal const string BatchSizeKey = "batchSize";
    internal const string MaxBatchesKey = "maxBatches";

    public Task Execute(IJobExecutionContext context)
    {
        var job = context.JobDetail;
        return runner.RunAsync(
            job.Key.Name,
            handler,
            int.Parse(job.JobDataMap.GetString(BatchSizeKey)!, CultureInfo.InvariantCulture),
            int.Parse(job.JobDataMap.GetString(MaxBatchesKey)!, CultureInfo.InvariantCulture),
            context.CancellationToken);
    }
}
