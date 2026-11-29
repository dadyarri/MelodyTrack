using System.Security.Cryptography;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Clients;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ClientCataloguesStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000050"));
    private static readonly Guid Client = Guid.Parse("019a2c63-8c00-7000-8000-000000000051");
    private static readonly Guid Source = Guid.Parse("019a2c63-8c00-7000-8000-000000000052");
    private static readonly Guid Kind = Guid.Parse("019a2c63-8c00-7000-8000-000000000053");

    [Fact]
    public Task ReadContactKinds_ReturnsSelectedIconAndUpdateChecksExpectedIcon() => WithStore(async (store, database) =>
    {
        var initial = Assert.Single(await store.ReadContactKindsAsync(Token));
        Assert.Equal("phone", initial.Icon);
        var expected = new ContactKindExpectedState("Phone", "phone", false, "phone");

        var changed = await store.UpdateContactKindAsync(Command("contact-kind.update", Kind), expected,
            "Phone", ContactFormat.Phone, ContactIcon.Telegram, default(ContactConversion), Token);
        var stale = await store.UpdateContactKindAsync(Command("contact-kind.update", Kind), expected,
            "Mobile", ContactFormat.Phone, ContactIcon.Phone, default(ContactConversion), Token);

        Assert.True(changed.IsSuccess);
        Assert.True(stale.IsFailure);
        Assert.Equal("telegram", await database.Query("SELECT icon FROM public.contact_kinds WHERE id=@id")
            .WithParameter("id", Kind).GetSingleAsync<string>(Token));
    });

    [Fact]
    public Task DeleteContactKind_AfterLastContactWasRemoved_RemainsProtectedByStickyUsage() => WithStore(async (store, database) =>
    {
        await database.Query("INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,is_primary) VALUES (@id,@client,@kind,'+1 555 0100',true)")
            .WithParameter("id", Guid.NewGuid()).WithParameter("client", Client).WithParameter("kind", Kind).ExecuteAsync(Token);
        await database.Query("DELETE FROM public.client_contacts WHERE client_id=@client")
            .WithParameter("client", Client).ExecuteAsync(Token);
        var expected = new ContactKindExpectedState("Phone", "phone", false);

        var result = await store.DeleteContactKindAsync(Command("contact-kind.delete", Kind), expected, Token);

        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is CatalogueError.ContactKindInUse);
        Assert.True(await database.Query("SELECT has_been_used FROM public.contact_kinds WHERE id=@id")
            .WithParameter("id", Kind).GetSingleAsync<bool>(Token));
    });

    [Fact]
    public Task UpdateContactKind_UsedFormatChange_IsRejectedButRenameIsAllowed() => WithStore(async (store, database) =>
    {
        await database.Query("INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,is_primary) VALUES (@id,@client,@kind,'+1 555 0100',true)")
            .WithParameter("id", Guid.NewGuid()).WithParameter("client", Client).WithParameter("kind", Kind).ExecuteAsync(Token);
        var expected = new ContactKindExpectedState("Phone", "phone", false);

        var formatChange = await store.UpdateContactKindAsync(Command("contact-kind.update", Kind), expected, "Mobile", ContactFormat.Email, ContactIcon.Mail, default(ContactConversion), Token);
        var rename = await store.UpdateContactKindAsync(Command("contact-kind.update", Kind), expected, "Mobile", ContactFormat.Phone, ContactIcon.Phone, default(ContactConversion), Token);

        Assert.True(formatChange.IsFailure);
        Assert.Contains(formatChange.Error.Issues, issue => issue.Error is ClientError.UsedContactFormat);
        Assert.True(rename.IsSuccess);
        Assert.Equal("Mobile", await database.Query("SELECT name FROM public.contact_kinds WHERE id=@id").WithParameter("id", Kind).GetSingleAsync<string>(Token));
    });

    [Fact]
    public Task DeleteSource_UsedSource_ConflictsAndReplayDoesNotDeleteRecreatedSource() => WithStore(async (store, database) =>
    {
        var expectedName = "Referral";
        var first = await store.DeleteSourceAsync(Command("client-source.delete", Source), expectedName, Token);
        Assert.True(first.IsFailure);
        Assert.Contains(first.Error.Issues, issue => issue.Error is CatalogueError.SourceInUse);

        await database.Query("DELETE FROM public.clients WHERE id=@id").WithParameter("id", Client).ExecuteAsync(Token);
        var commandId = Guid.NewGuid();
        var delete = await store.DeleteSourceAsync(Command("client-source.delete", Source, commandId), expectedName, Token);
        Assert.True(delete.IsSuccess);
        Assert.True((await store.CreateSourceAsync(Command("client-source.create", Source), "Referral", Token)).IsSuccess);

        var replay = await store.DeleteSourceAsync(Command("client-source.delete", Source, commandId), expectedName, Token);

        Assert.True(replay.IsSuccess);
        Assert.Equal("Referral", await database.Query("SELECT name FROM public.client_sources WHERE id=@id")
            .WithParameter("id", Source).GetSingleAsync<string>(Token));
    });

    [Fact]
    public Task SetClientSourceArchived_UsedSource_PreservesHistoricalReferenceAndReplays() => WithStore(async (store, database) =>
    {
        var initial = Assert.Single(await store.ReadSourcesAsync(Token));
        Assert.True(initial.IsUsed);
        Assert.False(initial.IsArchived);
        var commandId = Guid.NewGuid();

        var archived = await store.SetClientSourceArchivedAsync(Command("client-source.archive", Source, commandId),
            "Referral", false, true, Token);
        var replay = await store.SetClientSourceArchivedAsync(Command("client-source.archive", Source, commandId),
            "Referral", false, true, Token);
        var source = Assert.Single(await store.ReadSourcesAsync(Token));

        Assert.True(archived.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.True(source.IsArchived);
        Assert.True(source.IsUsed);
        Assert.Equal(Source, await database.Query("SELECT source_id FROM public.clients WHERE id=@id")
            .WithParameter("id", Client).GetSingleAsync<Guid>(Token));
    });

    [Fact]
    public Task UpdateContactKind_StaleExpectedState_DoesNotOverwriteConcurrentRename()
        => WithStore(async (store, database) =>
        {
            var stale = new ContactKindExpectedState("Phone", "phone", false);
            Assert.True((await store.UpdateContactKindAsync(Command("contact-kind.update", Kind), stale, "Mobile", ContactFormat.Phone, ContactIcon.Phone, default(ContactConversion), Token)).IsSuccess);

            var result = await store.UpdateContactKindAsync(Command("contact-kind.update", Kind), stale, "Cell", ContactFormat.Phone, ContactIcon.Phone, default(ContactConversion), Token);

            Assert.True(result.IsFailure);
            Assert.Contains(result.Error.Issues, issue => issue.Error is ModelError.InvalidState);
            Assert.Equal("Mobile", await database.Query("SELECT name FROM public.contact_kinds WHERE id=@id").WithParameter("id", Kind).GetSingleAsync<string>(Token));
        });

    private async Task WithStore(Func<ClientCataloguesStore, Database, Task> scenario)
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[] { "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql", "0019_TrackContactKindUse.sql", "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql", "0044_ArchiveClientSources.sql" })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            DELETE FROM public.contact_kinds;
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser');
            INSERT INTO public.client_sources(id,name) VALUES (@source,'Referral');
            INSERT INTO public.contact_kinds(id,name,format,icon,conversion) VALUES (@kind,'Phone','phone','phone','phone');
            INSERT INTO public.clients(id,first_name,last_name,source_id,created_at) VALUES (@client,'Synthetic','Client',@source,CURRENT_TIMESTAMP)
            """).WithParameter("author", Author.Value).WithParameter("source", Source).WithParameter("kind", Kind)
            .WithParameter("client", Client).ExecuteAsync(Token);
        await scenario(new ClientCataloguesStore(database), database);
    }

    private static CatalogueCommand Command(string operation, Guid target, Guid? id = null) =>
        new(id ?? Guid.NewGuid(), Author, operation, target, SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(operation + target)));
}
