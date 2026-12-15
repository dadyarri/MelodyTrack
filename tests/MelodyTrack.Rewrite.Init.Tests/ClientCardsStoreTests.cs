using System.Security.Cryptography;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Clients;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ClientCardsStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000009001"));
    private static readonly Guid Source = Guid.Parse("019a2c63-8c00-7000-8000-000000009002");
    private static readonly Guid FirstPhoneKind = Guid.Parse("019a2c63-8c00-7000-8000-000000009003");
    private static readonly Guid SecondPhoneKind = Guid.Parse("019a2c63-8c00-7000-8000-000000009004");
    private static readonly DateTimeOffset Now = new(2026, 11, 8, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public Task ReadAsync_OwnScope_HidesClientWithoutMeetingWithReader() => WithStore(async (store, database, _) =>
    {
        var ownClient = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009080"));
        var otherClient = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009081"));
        var ownMeeting = Guid.Parse("019a2c63-8c00-7000-8000-000000009082");
        var otherMeeting = Guid.Parse("019a2c63-8c00-7000-8000-000000009083");
        await database.Query("""
            INSERT INTO public.clients(id,first_name,last_name,source_id,created_at) VALUES
                (@own,'Own','Client',@source,@at),(@other,'Other','Client',@source,@at);
            INSERT INTO public.calendar_meetings(id,staff_id) VALUES (@ownMeeting,@reader),(@otherMeeting,@otherReader);
            INSERT INTO public.calendar_meeting_participants(meeting_id,client_id) VALUES
                (@ownMeeting,@own),(@otherMeeting,@other)
            """).WithParameter("own", ownClient.Value).WithParameter("other", otherClient.Value)
            .WithParameter("source", Source).WithParameter("at", Now).WithParameter("ownMeeting", ownMeeting)
            .WithParameter("otherMeeting", otherMeeting).WithParameter("reader", Author.Value)
            .WithParameter("otherReader", Guid.Parse("019a2c63-8c00-7000-8000-000000009084")).ExecuteAsync(Token);

        var own = await store.ReadAsync(ownClient, Token, Author, true);
        var other = await store.ReadAsync(otherClient, Token, Author, true);

        Assert.True(own.IsSuccess);
        Assert.Equal(ownClient.Value, own.Value.Id);
        Assert.True(other.IsFailure);
        Assert.Contains(other.Error.Issues, issue => issue.Error is ModelError.NotFound);
    });

    [Fact]
    public Task CreateAsync_CrossKindDuplicateWarnsAndReplayDoesNotWriteAgain() => WithStore(async (store, database, protection) =>
    {
        var existingId = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009010"));
        await database.Query("""
            INSERT INTO public.clients(id,first_name,last_name,source_id,created_at) VALUES (@id,'Existing','Client',@source,@at);
            INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,is_primary)
            VALUES (@contact,@id,@kind,@value,true)
            """).WithParameter("id", existingId.Value).WithParameter("source", Source).WithParameter("at", Now)
            .WithParameter("contact", Guid.Parse("019a2c63-8c00-7000-8000-000000009011"))
            .WithParameter("kind", FirstPhoneKind)
            .WithParameter("value", protection.ProtectValue(existingId, new(Guid.Parse("019a2c63-8c00-7000-8000-000000009011")), "+7 (912) 345-67-89"))
            .ExecuteAsync(Token);
        var clientId = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009012"));
        var values = new ClientCardValues("New", "Client", null, null, Source,
            [new(Guid.Parse("019a2c63-8c00-7000-8000-000000009013"), SecondPhoneKind, "8 912 345 67 89", null, true)]);
        var fingerprint = SHA256.HashData("synthetic-request"u8);
        var commandId = Guid.Parse("019a2c63-8c00-7000-8000-000000009014");

        var created = await store.CreateAsync(commandId, Author, clientId, values, fingerprint, Now, Token);

        Assert.True(created.IsSuccess);
        Assert.True(created.Value.HasDuplicateContacts);
        Assert.Equal(clientId.Value, created.Value.Client!.Id);
        Assert.Equal("whatsapp", Assert.Single(created.Value.Client.Contacts).Icon);
        Assert.Equal(2, await database.Query("SELECT count(*) FROM public.clients").GetSingleAsync<long>(Token));
        await database.Query("DELETE FROM public.clients WHERE id=@id").WithParameter("id", existingId.Value).ExecuteAsync(Token);
        var replayed = await store.CreateAsync(commandId, Author, clientId, values, fingerprint, Now, Token);

        Assert.True(replayed.IsSuccess);
        Assert.True(replayed.Value.HasDuplicateContacts);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.clients").GetSingleAsync<long>(Token));
        var storedFingerprint = await database.Query("SELECT protected_request_fingerprint FROM public.client_card_commands WHERE command_id=@id")
            .WithParameter("id", commandId).GetSingleAsync<string>(Token);
        Assert.DoesNotContain(Convert.ToHexString(fingerprint), storedFingerprint, StringComparison.OrdinalIgnoreCase);
    });

    [Fact]
    public Task ArchivedSource_CannotBeAssignedButExistingCardCanKeepIt() => WithStore(async (store, database, _) =>
    {
        var clientId = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009070"));
        await database.Query("INSERT INTO public.clients(id,first_name,last_name,source_id,created_at) VALUES (@id,'Existing','Client',@source,@at)")
            .WithParameter("id", clientId.Value).WithParameter("source", Source).WithParameter("at", Now).ExecuteAsync(Token);
        await database.Query("UPDATE public.client_sources SET is_archived=true WHERE id=@id")
            .WithParameter("id", Source).ExecuteAsync(Token);
        var original = new ClientCardValues("Existing", "Client", null, null, Source, []);

        var updated = await store.UpdateAsync(Guid.NewGuid(), Author, clientId, new(original), original,
            SHA256.HashData("keep-archived-source"u8), Now, Token);
        var created = await store.CreateAsync(Guid.NewGuid(), Author,
            new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009071")), original,
            SHA256.HashData("assign-archived-source"u8), Now, Token);

        Assert.True(updated.IsSuccess);
        Assert.True(created.IsFailure);
        Assert.Contains(created.Error.Issues, issue => issue.Error is ClientError.SourceArchived);
        var directInsert = await Assert.ThrowsAsync<PostgresException>(() => database.Query("""
            INSERT INTO public.clients(id,first_name,last_name,source_id,created_at)
            VALUES ('019a2c63-8c00-7000-8000-000000009072','Direct','Insert',@source,@at)
            """).WithParameter("source", Source).WithParameter("at", Now).ExecuteAsync(Token));
        Assert.Equal("ck_clients_active_source", directInsert.ConstraintName);
        Assert.Equal(Source, await database.Query("SELECT source_id FROM public.clients WHERE id=@id")
            .WithParameter("id", clientId.Value).GetSingleAsync<Guid>(Token));
    });

    [Fact]
    public Task RestoreAsync_ArchivedImportedCard_LeavesRevokedAuthenticationHistoryRevoked() => WithStore(async (store, database, _) =>
    {
        var clientId = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009020"));
        var linkHash = new string('A', 64);
        var sessionId = Guid.Parse("019a2c63-8c00-7000-8000-000000009022");
        await database.Query("INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@id,'Imported','Client',@at)")
            .WithParameter("id", clientId.Value).WithParameter("at", Now).ExecuteAsync(Token);
        await database.Query("INSERT INTO public.client_access_links(link_hash,client_id,issued_by,issued_at) VALUES (@hash,@client,@author,@at)")
            .WithParameter("hash", linkHash).WithParameter("client", clientId.Value).WithParameter("author", Author.Value).WithParameter("at", Now).ExecuteAsync(Token);
        await database.Query("INSERT INTO public.client_access_sessions(id,link_hash,refresh_hash,created_at) VALUES (@session,@hash,@refresh,@at)")
            .WithParameter("session", sessionId).WithParameter("hash", linkHash).WithParameter("refresh", new string('B', 64)).WithParameter("at", Now).ExecuteAsync(Token);
        await database.Query("UPDATE public.clients SET is_archived=true WHERE id=@client").WithParameter("client", clientId.Value).ExecuteAsync(Token);
        var command = Guid.Parse("019a2c63-8c00-7000-8000-000000009021");

        var restored = await store.RestoreAsync(command, Author, clientId, SHA256.HashData("restore"u8), Now, Token);

        Assert.True(restored.IsSuccess);
        Assert.False(await database.Query("SELECT is_archived FROM public.clients WHERE id=@id").WithParameter("id", clientId.Value).GetSingleAsync<bool>(Token));
        Assert.True(await database.Query("SELECT revoked_at IS NOT NULL FROM public.client_access_links WHERE link_hash=@hash")
            .WithParameter("hash", linkHash).GetSingleAsync<bool>(Token));
        Assert.True(await database.Query("SELECT revoked_at IS NOT NULL FROM public.client_access_sessions WHERE id=@id")
            .WithParameter("id", sessionId).GetSingleAsync<bool>(Token));
        Assert.Equal("restore", await database.Query("SELECT operation FROM public.client_card_commands WHERE command_id=@id").WithParameter("id", command).GetSingleAsync<string>(Token));
    });

    [Fact]
    public Task UpdateAsync_UnchangedLegacyContact_PreservesRawTextAndAllowsCommentEdit() => WithStore(async (store, database, protection) =>
    {
        var clientId = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009030"));
        var contactId = Guid.Parse("019a2c63-8c00-7000-8000-000000009031");
        await database.Query("INSERT INTO public.clients(id,first_name,last_name,source_id,created_at) VALUES (@id,'Old','Client',@source,@at)")
            .WithParameter("id", clientId.Value).WithParameter("source", Source).WithParameter("at", Now).ExecuteAsync(Token);
        await database.Query("UPDATE public.contact_kinds SET is_archived=true WHERE id=@id").WithParameter("id", FirstPhoneKind).ExecuteAsync(Token);
        await database.Query("""
            INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,protected_comment,is_primary)
            VALUES (@contact,@client,@kind,@value,@comment,true)
            """).WithParameter("contact", contactId).WithParameter("client", clientId.Value).WithParameter("kind", FirstPhoneKind)
            .WithParameter("value", protection.ProtectValue(clientId, new(contactId), " historical invalid "))
            .WithParameter("comment", protection.ProtectComment(clientId, new(contactId), " original ")).ExecuteAsync(Token);
        var original = new ClientCardValues("Old", "Client", null, null, Source,
            [new(contactId, FirstPhoneKind, " historical invalid ", " original ", true)]);
        var changed = original with { FirstName = "Updated", Contacts = [new(contactId, FirstPhoneKind, " historical invalid ", " updated ", true)] };

        var result = await store.UpdateAsync(Guid.Parse("019a2c63-8c00-7000-8000-000000009032"), Author, clientId,
            new(original), changed, SHA256.HashData("update-raw"u8), Now, Token);
        var saved = await store.ReadAsync(clientId, Token, new StaffId(), false);

        Assert.True(result.IsSuccess);
        Assert.True(saved.IsSuccess);
        Assert.Equal(" historical invalid ", saved.Value.Contacts.Single().Value);
        Assert.Equal(" updated ", saved.Value.Contacts.Single().Comment);
    });

    [Fact]
    public Task UpdateAsync_StaleExpectedState_LeavesCardUnchanged() => WithStore(async (store, database, _) =>
    {
        var clientId = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009040"));
        await database.Query("INSERT INTO public.clients(id,first_name,last_name,source_id,created_at) VALUES (@id,'Current','Client',@source,@at)")
            .WithParameter("id", clientId.Value).WithParameter("source", Source).WithParameter("at", Now).ExecuteAsync(Token);
        var expected = new ClientCardValues("Stale", "Client", null, null, Source, []);
        var attempted = expected with { FirstName = "Overwritten" };

        var result = await store.UpdateAsync(Guid.Parse("019a2c63-8c00-7000-8000-000000009041"), Author, clientId,
            new(expected), attempted, SHA256.HashData("stale-update"u8), Now, Token);
        var saved = await store.ReadAsync(clientId, Token, new StaffId(), false);

        Assert.True(result.IsFailure);
        Assert.True(saved.IsSuccess);
        Assert.Equal("Current", saved.Value.FirstName);
    });

    [Fact]
    public Task CreateAsync_KindFormatChangesBeforeValidation_UsesLockedLatestFormat() => WithStore(async (store, database, _) =>
    {
        await using var changeKind = await database.BeginTransactionAsync(Token);
        await changeKind.Query("SELECT id FROM public.contact_kinds WHERE id=@id FOR UPDATE")
            .WithParameter("id", FirstPhoneKind).GetSingleAsync<Guid>(Token);
        await changeKind.Query("UPDATE public.contact_kinds SET format='email', conversion='email' WHERE id=@id")
            .WithParameter("id", FirstPhoneKind).ExecuteAsync(Token);
        var lockerPid = await changeKind.Query("SELECT pg_backend_pid()").GetSingleAsync<int>(Token);
        var clientId = new ClientId(Guid.Parse("019a2c63-8c00-7000-8000-000000009050"));
        var values = new ClientCardValues("New", "Client", null, null, Source,
            [new(Guid.Parse("019a2c63-8c00-7000-8000-000000009051"), FirstPhoneKind, "+1 555 0100", null, true)]);
        var pending = store.CreateAsync(Guid.NewGuid(), Author, clientId, values, SHA256.HashData("locked-format"u8), Now, Token);
        var writerPid = await WaitForBlockedAsync(database, lockerPid);

        await changeKind.CommitAsync(Token);
        var result = await pending;

        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is ClientError.InvalidContactValue);
        Assert.False(await database.Query("SELECT EXISTS(SELECT 1 FROM public.clients WHERE id=@id)")
            .WithParameter("id", clientId.Value).GetSingleAsync<bool>(Token));
        Assert.NotEqual(lockerPid, writerPid);
    });

    private async Task WithStore(Func<ClientCardsStore, Database, ClientDataProtection, Task> scenario)
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        await database.Query("""
            CREATE TABLE public.calendar_meetings(id uuid PRIMARY KEY, staff_id uuid NOT NULL);
            CREATE VIEW public.calendar_visible_meetings AS SELECT * FROM public.calendar_meetings;
            CREATE TABLE public.calendar_meeting_participants(meeting_id uuid NOT NULL, client_id uuid NOT NULL);
            """).ExecuteAsync(Token);
        foreach (var migration in new[] { "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql", "0010_CreateStaffAccessTokens.sql", "0011_CreateStaffCredentials.sql", "0012_CreateClientAccessSessions.sql", "0016_CreateClientCardCommands.sql", "0019_TrackContactKindUse.sql", "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql", "0044_ArchiveClientSources.sql" })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        using var protector = new PersonalDataProtector("test", new Dictionary<string, string>
        {
            ["test"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
        });
        var protection = new ClientDataProtection(protector);
        await database.Query("INSERT INTO public.staff_access_state(staff_id,role) VALUES (@id,'superuser')")
            .WithParameter("id", Author.Value).ExecuteAsync(Token);
        await database.Query("INSERT INTO public.client_sources(id,name) VALUES (@id,'Reference')")
            .WithParameter("id", Source).ExecuteAsync(Token);
        await database.Query("""
            DELETE FROM public.contact_kinds;
            INSERT INTO public.contact_kinds(id,name,format,icon,conversion) VALUES (@first,'Phone','phone','phone','phone'),(@second,'Mobile','phone','whatsapp','phone')
            """).WithParameter("first", FirstPhoneKind).WithParameter("second", SecondPhoneKind).ExecuteAsync(Token);
        await scenario(new ClientCardsStore(database, protection), database, protection);
    }

    private static async Task<int> WaitForBlockedAsync(Database database, int blockingPid)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        while (true)
        {
            var waitingPid = await database.Query("""
                SELECT pid FROM pg_stat_activity
                WHERE datname=current_database() AND @blockingPid=ANY(pg_blocking_pids(pid)) ORDER BY pid LIMIT 1
                """).WithParameter("blockingPid", blockingPid).GetSingleOrDefaultAsync<int?>(timeout.Token);
            if (waitingPid is { } pid) return pid;
            await Task.Delay(TimeSpan.FromMilliseconds(10), timeout.Token);
        }
    }
}
