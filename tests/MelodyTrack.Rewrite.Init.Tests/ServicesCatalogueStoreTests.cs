using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Init;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Catalogues;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ServicesCatalogueStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000501"));

    [Theory]
    [InlineData(5)]
    [InlineData(75)]
    [InlineData(120)]
    [InlineData(125)]
    [InlineData(40000)]
    [InlineData(2147483645)]
    public async Task Create_FiveMinuteDuration_PreservesDuration(int minutes)
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = new ServicesCatalogueStore(setup.Database);
        var id = Guid.CreateVersion7();
        var command = Command(Guid.CreateVersion7(), id, "service.create", $"duration-{minutes}");
        var price = ServicePrice.Create(new DateTimeOffset(2026, 11, 8, 12, 0, 0, TimeSpan.Zero), 1500m).Value;

        var result = await store.CreateAsync(command, "Piano", null,
            LessonDuration.Create(minutes).Value, false, price, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(minutes, Assert.Single(await store.ReadAsync(Token)).DurationMinutes);
    }

    [Fact]
    public async Task Read_PostgreSqlRowsWithAndWithoutPrices_PreservesMetadataAndUtcHistory()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var pricedId = Guid.CreateVersion7();
        var emptyId = Guid.CreateVersion7();
        await setup.Database.Query("""
            INSERT INTO public.services(id,name,public_name,duration_minutes,is_consultation,is_archived,revision)
                VALUES (@priced,'Piano','Public piano',45,false,true,3),
                       (@empty,'Consultation',NULL,90,true,false,1);
            INSERT INTO public.service_prices(service_id,effective_from,amount)
                VALUES (@priced,'2026-01-01 12:00:00.123456+03',100.25),
                       (@priced,'2026-02-01 12:00:00+03',150.50);
            """).WithParameter("priced", pricedId).WithParameter("empty", emptyId).ExecuteAsync(Token);

        var rows = await new ServicesCatalogueStore(setup.Database).ReadAsync(Token);

        var priced = Assert.Single(rows, row => row.Id == pricedId);
        Assert.Equal("Public piano", priced.PublicName);
        Assert.Equal(45, priced.DurationMinutes);
        Assert.True(priced.IsArchived);
        Assert.Equal(3L, priced.Revision);
        Assert.Equal(2, priced.Prices.Count);
        Assert.Equal(new DateTimeOffset(2026, 1, 1, 9, 0, 0, TimeSpan.Zero).AddTicks(1234560),
            priced.Prices[0].EffectiveFrom);
        Assert.Equal(TimeSpan.Zero, priced.Prices[0].EffectiveFrom.Offset);
        Assert.Equal(100.25m, priced.Prices[0].Amount);
        Assert.Equal(150.50m, priced.Prices[1].Amount);
        var empty = Assert.Single(rows, row => row.Id == emptyId);
        Assert.Equal(90, empty.DurationMinutes);
        Assert.Null(empty.PublicName);
        Assert.True(empty.IsConsultation);
        Assert.Empty(empty.Prices);
    }

    [Fact]
    public async Task Upgrade_AppliedServiceSchema_PreservesDataHistoryAndLegacyReplay()
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        await using var connection = await dataSource.OpenConnectionAsync(Token);
        await MigrationRunner.PrepareAsync(connection, Token);
        var steps = new List<Migration>();
        foreach (var name in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
            "0006_CreateExpenses.sql", "0008_CreateStaffPermissions.sql", "0019_TrackContactKindUse.sql",
            "0020_TrackExpenseCategoryUse.sql", "0022_CreateStaffProfiles.sql",
            "0023_CreateServicesCatalogue.sql", "0024_AddContactKindIcons.sql",
            "0025_AddContactKindConversions.sql", "0026_AddServiceCatalogueCommands.sql",
            "0046_RemoveServiceDurationUpperLimit.sql"
        })
        {
            var bytes = await File.ReadAllBytesAsync(Path.Combine(AppContext.BaseDirectory, "Schema", name), Token);
            var sql = Encoding.UTF8.GetString(bytes);
            if (name == "0023_CreateServicesCatalogue.sql")
                Assert.Equal("763CEBDC4CE4F364EC97CC969ED55FCEF1A418A8E02FB0D16EEB36C96644011F",
                    Convert.ToHexString(SHA256.HashData(bytes)));
            steps.Add(new(long.Parse(name[..4], System.Globalization.CultureInfo.InvariantCulture), name,
                Convert.ToHexString(SHA256.HashData(bytes)), context => SqlMigration.RunAsync(sql, context)));
        }
        foreach (var step in steps.Where(step => step.Version < 26))
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, Token);

        var database = new Database(dataSource);
        var id = Guid.Parse("019a2c63-8c00-7000-8000-000000000510");
        var commandId = Guid.Parse("019a2c63-8c00-7000-8000-000000000511");
        var at = new DateTimeOffset(2026, 11, 8, 12, 0, 0, TimeSpan.Zero);
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            operation = "create", targetId = id,
            request = new { name = "Piano", publicName = (string?)null, durationMinutes = 60,
                isConsultation = false, initialPrice = 100m }
        }));
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser');
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
                VALUES (@id,'Piano',60,false);
            INSERT INTO public.service_prices(service_id,effective_from,amount) VALUES (@id,@at,100);
            INSERT INTO public.service_catalogue_commands
                (command_id,author_staff_id,operation,target_id,request_fingerprint,occurred_at)
                VALUES (@command,@author,'create',@id,@fingerprint,@at);
            """).WithParameter("author", Author.Value).WithParameter("id", id)
            .WithParameter("command", commandId).WithParameter("fingerprint", fingerprint)
            .WithParameter("at", at).ExecuteAsync(Token);

        var pending = await MigrationHistory.GetPendingAsync(connection, steps, Token);
        Assert.Equal(new long[] { 26L, 46L }, pending.Select(step => step.Version));
        await MigrationRunner.ApplyAsync(connection, Assert.Single(pending, step => step.Version == 26),
            NullLogger.Instance, Token);
        var durationMigration = Assert.Single(await MigrationHistory.GetPendingAsync(connection, steps, Token));
        Assert.Equal(46L, durationMigration.Version);
        await MigrationRunner.ApplyAsync(connection, durationMigration, NullLogger.Instance, Token);
        await ApplyCalendarSchemaAsync(database);
        var service = new ServicesCatalogueService(new ServicesCatalogueStore(database), TimeProvider.System);
        var actor = new Actor.Staff(Author, StaffRole.Superuser, InitialPermissionPolicies.ForRole(StaffRole.Superuser));
        var replay = await service.CreateAsync(commandId, id, "Piano", null, 60, false, 100m, actor, Token);
        var changed = await service.CreateAsync(commandId, id, "Changed", null, 60, false, 100m, actor, Token);
        var entry = Assert.Single(await new ServicesCatalogueStore(database).ReadAsync(Token));

        Assert.True(replay.IsSuccess);
        Assert.True(changed.IsFailure);
        Assert.Equal("Piano", entry.Name);
        Assert.Equal(1L, entry.Revision);
        Assert.Equal(at, Assert.Single(entry.Prices).EffectiveFrom);
        Assert.Equal(100m, entry.Prices[0].Amount);
        Assert.Empty(await MigrationHistory.GetPendingAsync(connection, steps, Token));
        Assert.True(await database.Query("SELECT to_regclass('public.service_catalogue_commands') IS NULL")
            .GetSingleAsync<bool>(Token));
        var appliedAt = await database.Query("SELECT applied_at FROM public.catalogue_commands WHERE command_id=@id")
            .WithParameter("id", commandId).GetSingleAsync<DateTime>(Token);
        Assert.Equal(at, new DateTimeOffset(appliedAt, TimeSpan.Zero));
    }

    [Fact]
    public async Task Create_ValidService_StoresMetadataPriceAndReceiptAtomically()
    {
        var database = await CreateDatabaseAsync();
        await using var dataSource = database.DataSource;
        var store = new ServicesCatalogueStore(database.Database);
        var id = Guid.Parse("019a2c63-8c00-7000-8000-000000000502");
        var command = Command(Guid.Parse("019a2c63-8c00-7000-8000-000000000503"), id, "service.create", "create-service");
        var price = ServicePrice.Create(new DateTimeOffset(2026, 11, 8, 12, 0, 0, TimeSpan.Zero), 1500m).Value;

        var result = await store.CreateAsync(command, "Piano", "Piano for children",
            LessonDuration.Create(60).Value, false, price, Token);
        var replay = await store.CreateAsync(command, "Piano", "Piano for children",
            LessonDuration.Create(60).Value, false, price, Token);
        var entry = Assert.Single(await store.ReadAsync(Token));

        Assert.True(result.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.Equal("Piano", entry.Name);
        Assert.Equal("Piano for children", entry.PublicName);
        Assert.Equal(1L, entry.Revision);
        Assert.Equal(price.EffectiveFrom, Assert.Single(entry.Prices).EffectiveFrom);
        Assert.Equal(1500m, entry.Prices[0].Amount);
    }

    [Fact]
    public async Task SchedulePrice_FutureCommandReplayAfterEffectiveDate_DoesNotRevalidateOrDuplicate()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = new ServicesCatalogueStore(setup.Database);
        var id = Guid.Parse("019a2c63-8c00-7000-8000-000000000504");
        var create = Command(Guid.Parse("019a2c63-8c00-7000-8000-000000000505"), id, "service.create", "create-price-test");
        var now = new DateTimeOffset(2026, 11, 8, 12, 0, 0, TimeSpan.Zero);
        Assert.True((await store.CreateAsync(create, "Piano", null, LessonDuration.Create(60).Value,
            false, ServicePrice.Create(now, 100m).Value, Token)).IsSuccess);
        var scheduledAt = now.AddDays(2);
        var command = Command(Guid.Parse("019a2c63-8c00-7000-8000-000000000506"), id,
            "service.price", "future-price");

        var first = await store.SchedulePriceAsync(command, 1, 120m, scheduledAt, now, Token);
        var replay = await store.SchedulePriceAsync(command, 1, 120m, scheduledAt, scheduledAt.AddMinutes(1), Token);
        var changedReplay = await store.SchedulePriceAsync(command with
        {
            Fingerprint = SHA256.HashData(Encoding.UTF8.GetBytes("changed-payload"))
        }, 1, 125m, scheduledAt, scheduledAt.AddMinutes(1), Token);
        var staleWrite = await store.SchedulePriceAsync(Command(
            Guid.Parse("019a2c63-8c00-7000-8000-000000000509"), id, "service.price", "stale-write"),
            1, 130m, scheduledAt.AddDays(1), scheduledAt.AddMinutes(2), Token);
        var entry = Assert.Single(await store.ReadAsync(Token));

        Assert.True(first.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.True(changedReplay.IsFailure);
        Assert.True(staleWrite.IsFailure);
        Assert.Equal(2L, entry.Revision);
        Assert.Equal(2, entry.Prices.Count);
    }

    [Fact]
    public async Task Create_ReceiptAuthorMissing_RollsBackServiceAndInitialPrice()
    {
        var setup = await CreateDatabaseAsync(seedAuthor: false);
        await using var dataSource = setup.DataSource;
        var store = new ServicesCatalogueStore(setup.Database);
        var id = Guid.Parse("019a2c63-8c00-7000-8000-000000000507");
        var command = Command(Guid.Parse("019a2c63-8c00-7000-8000-000000000508"), id,
            "service.create", "atomic-create");

        await Assert.ThrowsAsync<PostgresException>(() => store.CreateAsync(command, "Piano", null,
            LessonDuration.Create(60).Value, false,
            ServicePrice.Create(DateTimeOffset.UnixEpoch, 100m).Value, Token));

        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.services")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.service_prices")
            .GetSingleAsync<long>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.catalogue_commands")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task UpdateMetadata_CurrentZeroPrice_ChangesConsultationAndPreservesHistoryOnReplay()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = new ServicesCatalogueStore(setup.Database);
        var id = Guid.CreateVersion7();
        var now = new DateTimeOffset(2020, 1, 2, 12, 0, 0, TimeSpan.Zero);
        var duration = LessonDuration.Create(60).Value;
        Assert.True((await store.CreateAsync(Command(Guid.CreateVersion7(), id, "service.create", "create"),
            "Piano", null, duration, false, ServicePrice.Create(now.AddDays(-1), 100m).Value, Token)).IsSuccess);
        var command = Command(Guid.CreateVersion7(), id, "service.metadata", "enable-consultation");
        Assert.True((await store.UpdateMetadataAsync(command, 1, "Piano", null, duration, true, Token)).IsFailure);
        Assert.True((await store.SchedulePriceAsync(Command(Guid.CreateVersion7(), id, "service.price", "zero"),
            1, 0m, null, now, Token)).IsSuccess);
        var before = Assert.Single(await store.ReadAsync(Token));

        var result = await store.UpdateMetadataAsync(command, 2, "Piano", null, duration, true, Token);
        var replay = await store.UpdateMetadataAsync(command, 2, "Piano", null, duration, true, Token);
        var entry = Assert.Single(await store.ReadAsync(Token));

        Assert.True(result.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.True(entry.IsConsultation);
        Assert.Equal(3L, entry.Revision);
        Assert.Equal(before.Prices, entry.Prices);
    }

    [Fact]
    public async Task Restore_ArchivedService_PreservesFactsAndReplaysWithoutSecondChange()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = new ServicesCatalogueStore(setup.Database);
        var id = Guid.CreateVersion7();
        Assert.True((await store.CreateAsync(Command(Guid.CreateVersion7(), id, "service.create", "create"),
            "Piano", "Public piano", LessonDuration.Create(45).Value, false,
            ServicePrice.Create(DateTimeOffset.UnixEpoch, 100m).Value, Token)).IsSuccess);
        await setup.Database.Query("UPDATE public.services SET is_archived=true WHERE id=@id")
            .WithParameter("id", id).ExecuteAsync(Token);
        var before = Assert.Single(await store.ReadAsync(Token));
        var command = Command(Guid.CreateVersion7(), id, "service.restore", "restore");

        var stale = await store.RestoreAsync(command, 2, Token);
        var first = await store.RestoreAsync(command, 1, Token);
        var replay = await store.RestoreAsync(command, 1, Token);
        var different = await store.RestoreAsync(command with
        {
            Fingerprint = SHA256.HashData(Encoding.UTF8.GetBytes("changed"))
        }, 1, Token);
        var active = await store.RestoreAsync(Command(Guid.CreateVersion7(), id, "service.restore", "active"), 2, Token);
        var after = Assert.Single(await store.ReadAsync(Token));

        Assert.True(stale.IsFailure);
        Assert.True(first.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.True(different.IsFailure);
        Assert.True(active.IsFailure);
        Assert.False(after.IsArchived);
        Assert.Equal(2L, after.Revision);
        Assert.Equal(before.Name, after.Name);
        Assert.Equal(before.PublicName, after.PublicName);
        Assert.Equal(before.DurationMinutes, after.DurationMinutes);
        Assert.Equal(before.IsConsultation, after.IsConsultation);
        Assert.Equal(before.Prices, after.Prices);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.catalogue_commands WHERE operation='service.restore'")
            .GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task Archive_ActiveService_UsesExpectedRevisionAndReplaysWithoutSecondChange()
    {
        var setup = await CreateDatabaseAsync();
        await using var dataSource = setup.DataSource;
        var store = new ServicesCatalogueStore(setup.Database);
        var id = Guid.CreateVersion7();
        Assert.True((await store.CreateAsync(Command(Guid.CreateVersion7(), id, "service.create", "create"),
            "Piano", "Public piano", LessonDuration.Create(45).Value, false,
            ServicePrice.Create(DateTimeOffset.UnixEpoch, 100m).Value, Token)).IsSuccess);
        var before = Assert.Single(await store.ReadAsync(Token));
        var command = Command(Guid.CreateVersion7(), id, "service.archive", "archive");

        var stale = await store.ArchiveAsync(command, 2, Token);
        var first = await store.ArchiveAsync(command, 1, Token);
        var replay = await store.ArchiveAsync(command, 1, Token);
        var different = await store.ArchiveAsync(command with
        {
            Fingerprint = SHA256.HashData(Encoding.UTF8.GetBytes("changed"))
        }, 1, Token);
        var archived = await store.ArchiveAsync(Command(Guid.CreateVersion7(), id, "service.archive", "again"), 2, Token);
        var after = Assert.Single(await store.ReadAsync(Token));

        Assert.True(stale.IsFailure);
        Assert.True(first.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.True(different.IsFailure);
        Assert.True(archived.IsFailure);
        Assert.True(after.IsArchived);
        Assert.Equal(2L, after.Revision);
        Assert.Equal(before.Name, after.Name);
        Assert.Equal(before.PublicName, after.PublicName);
        Assert.Equal(before.DurationMinutes, after.DurationMinutes);
        Assert.Equal(before.IsConsultation, after.IsConsultation);
        Assert.Equal(before.Prices, after.Prices);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.catalogue_commands WHERE operation='service.archive'")
            .GetSingleAsync<long>(Token));
    }

    private async Task<DatabaseSetup> CreateDatabaseAsync(bool seedAuthor = true)
    {
        var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
            "0006_CreateExpenses.sql", "0008_CreateStaffPermissions.sql", "0019_TrackContactKindUse.sql",
            "0020_TrackExpenseCategoryUse.sql",
            "0022_CreateStaffProfiles.sql", "0023_CreateServicesCatalogue.sql",
            "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql",
            "0026_AddServiceCatalogueCommands.sql", "0028_EnableServiceRestore.sql",
            "0042_ArchiveExpenseCategories.sql", "0043_AllowFiveMinuteServiceDurations.sql",
            "0044_ArchiveClientSources.sql", "0045_EnableServiceArchive.sql",
            "0046_RemoveServiceDurationUpperLimit.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await ApplyCalendarSchemaAsync(database);
        if (seedAuthor)
            await database.Query("INSERT INTO public.staff_access_state(staff_id,role) VALUES (@id,'superuser')")
                .WithParameter("id", Author.Value).ExecuteAsync(Token);
        return new(database, dataSource);
    }

    private static async Task ApplyCalendarSchemaAsync(Database database)
    {
        foreach (var migration in new[]
        {
            "0031_EnableStaffParticipation.sql", "0050_CreateRoomsAndAudit.sql",
            "0051_CreateNotifications.sql", "0052_CreateVacations.sql",
            "0053_AddVacationNotifications.sql", "0054_CreateWorkingSchedules.sql",
            "0055_AddWorkingScheduleNotifications.sql", "0057_CreateCalendarMeetings.sql",
            "0058_FixCalendarParticipantValidation.sql", "0065_RecordCalendarDeletions.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
    }

    private static ServiceCatalogueCommand Command(Guid id, Guid target, string operation, string payload) =>
        new(id, Author, operation, target, SHA256.HashData(Encoding.UTF8.GetBytes(payload)));

    private sealed record DatabaseSetup(Database Database, NpgsqlDataSource DataSource);
}
