using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Clients;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class StaffDirectoryStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Migrate_ExistingSchedulingParticipation_DisablesLandingAndPreservesScheduling()
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
            "0008_CreateStaffPermissions.sql", "0031_EnableStaffParticipation.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,participates_in_scheduling)
            VALUES (@id,'teacher',true)
            """).WithParameter("id", Guid.NewGuid()).ExecuteAsync(Token);

        var split = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema",
            "0047_SeparateStaffLandingVisibility.sql"), Token);
        await database.Query(split).ExecuteAsync(Token);

        Assert.True(await database.Query("SELECT participates_in_scheduling AND NOT is_listed_on_landing FROM public.staff_access_state")
            .GetSingleAsync<bool>(Token));
    }

    [Fact]
    public async Task Read_AccountsWithCredentials_IncludesAccessStatesAndMapsDirectoryFields()
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql",
            "0010_CreateStaffAccessTokens.sql", "0011_CreateStaffCredentials.sql", "0019_TrackContactKindUse.sql",
            "0022_CreateStaffProfiles.sql", "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql",
            "0031_EnableStaffParticipation.sql", "0047_SeparateStaffLandingVisibility.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }

        var activeId = Guid.Parse("019a2c63-8c00-7000-8000-000000000201");
        var blockedId = Guid.Parse("019a2c63-8c00-7000-8000-000000000202");
        var archivedId = Guid.Parse("019a2c63-8c00-7000-8000-000000000203");
        var pendingId = Guid.Parse("019a2c63-8c00-7000-8000-000000000204");
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,is_blocked,is_archived) VALUES
                (@active,'administrator',false,false),
                (@blocked,'teacher',true,false),
                (@archived,'superuser',false,true),
                (@pending,'teacher',false,false);
            INSERT INTO public.staff_credentials(staff_id,login,normalized_login) VALUES
                (@active,'Alpha.User','alpha.user'),
                (@blocked,'blocked.user','blocked.user'),
                (@archived,'archived.user','archived.user');
            """).WithParameter("active", activeId).WithParameter("blocked", blockedId)
            .WithParameter("archived", archivedId).WithParameter("pending", pendingId)
            .ExecuteAsync(Token);

        using var personalDataProtector = new PersonalDataProtector("test", new Dictionary<string, string>
        {
            ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
        });
        var entries = await new StaffDirectoryStore(database, new StaffProfileProtection(personalDataProtector)).ReadAsync(Token);

        Assert.Collection(entries,
            entry => Assert.Equal(new StaffDirectoryEntry(activeId, "Alpha.User", "administrator", false, false, null, null, [])
            {
                ParticipatesInScheduling = false
            }, entry),
            entry => Assert.Equal(new StaffDirectoryEntry(archivedId, "archived.user", "superuser", false, true, null, null, []), entry),
            entry => Assert.Equal(new StaffDirectoryEntry(blockedId, "blocked.user", "teacher", true, false, null, null, []), entry));
        Assert.DoesNotContain(entries, entry => entry.Id == pendingId);
    }

    [Fact]
    public async Task UpdateProfile_ValidNamesAndContacts_RoundTripsProtectedValuesAndMarksKindUsed()
    {
        var setup = await CreateProfileDatabaseAsync(Token);
        await using var dataSource = setup.DataSource;
        using var protector = setup.Protector;
        var store = new StaffDirectoryStore(setup.Database, new StaffProfileProtection(protector));
        var contactId = Guid.Parse("019a2c63-8c00-7000-8000-000000000401");

        var result = await store.UpdateProfileAsync(ProfileAuthor, ProfileTarget,
            new StaffProfileValues("Ada", "Lovelace",
                [new(contactId, ProfileKind, "ada@example.test", "Work", true)])
            { ParticipatesInScheduling = true, IsListedOnLanding = false }, Token);

        Assert.True(result.IsSuccess);
        var row = await setup.Database.Query("SELECT protected_value AS \"Value\" FROM public.staff_contacts WHERE id=@id")
            .WithParameter("id", contactId).GetSingleAsync<ProtectedValueRow>(Token);
        Assert.NotEqual("ada@example.test", row.Value);
        Assert.True(await setup.Database.Query("SELECT has_been_used FROM public.contact_kinds WHERE id=@id")
            .WithParameter("id", ProfileKind).GetSingleAsync<bool>(Token));
        var kindChange = await new ClientCataloguesStore(setup.Database).UpdateContactKindAsync(
            new CatalogueCommand(Guid.NewGuid(), ProfileAuthor, "contact-kind.update", ProfileKind, new byte[32]),
            new ContactKindExpectedState("Email", "email", false), "Email", ContactFormat.Phone, default(ContactIcon), default(ContactConversion), Token);
        Assert.True(kindChange.IsFailure);
        Assert.Equal("email", await setup.Database.Query("SELECT format::text FROM public.contact_kinds WHERE id=@id")
            .WithParameter("id", ProfileKind).GetSingleAsync<string>(Token));
        var entry = Assert.Single(await store.ReadAsync(Token), item => item.Id == ProfileTarget.Value);
        Assert.Equal("Ada", entry.FirstName);
        Assert.Equal("Lovelace", entry.LastName);
        Assert.True(entry.ParticipatesInScheduling);
        Assert.False(entry.IsListedOnLanding);

        var contact = Assert.Single(entry.Contacts);
        Assert.Equal("ada@example.test", contact.Value);
        Assert.Equal("Work", contact.Comment);
        Assert.True(contact.IsPrimary);
    }

    [Fact]
    public async Task UpdateProfile_LandingOnly_DoesNotEnableScheduling()
    {
        var setup = await CreateProfileDatabaseAsync(Token);
        await using var dataSource = setup.DataSource;
        using var protector = setup.Protector;
        var store = new StaffDirectoryStore(setup.Database, new StaffProfileProtection(protector));

        var saved = await store.UpdateProfileAsync(ProfileAuthor, ProfileTarget,
            new StaffProfileValues("Ada", "Lovelace", Array.Empty<StaffContactInput>())
            { ParticipatesInScheduling = false, IsListedOnLanding = true }, Token);

        Assert.True(saved.IsSuccess);
        var changed = Assert.Single(await store.ReadAsync(Token), item => item.Id == ProfileTarget.Value);
        Assert.False(changed.ParticipatesInScheduling);
        Assert.True(changed.IsListedOnLanding);
    }

    [Fact]
    public async Task UpdateProfile_RoleChange_UpdatesAccessAndWritesSecurityAudit()
    {
        var setup = await CreateProfileDatabaseAsync(Token);
        await using var dataSource = setup.DataSource;
        using var protector = setup.Protector;
        var store = new StaffDirectoryStore(setup.Database, new StaffProfileProtection(protector));

        var result = await store.UpdateProfileAsync(ProfileAuthor, ProfileTarget,
            new StaffProfileValues("Ada", "Lovelace", [], StaffRole.Administrator), Token);

        Assert.True(result.IsSuccess);
        Assert.Equal("administrator", await setup.Database.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", ProfileTarget.Value).GetSingleAsync<string>(Token));
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.staff_security_events WHERE author_staff_id=@author AND target_staff_id=@target AND operation='AccountAccessChanged'")
            .WithParameter("author", ProfileAuthor.Value).WithParameter("target", ProfileTarget.Value).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task UpdateProfile_InvalidPrimarySelection_LeavesExistingProfileUnchanged()
    {
        var setup = await CreateProfileDatabaseAsync(Token);
        await using var dataSource = setup.DataSource;
        using var protector = setup.Protector;
        var store = new StaffDirectoryStore(setup.Database, new StaffProfileProtection(protector));
        var contactId = Guid.Parse("019a2c63-8c00-7000-8000-000000000402");
        Assert.True((await store.UpdateProfileAsync(ProfileAuthor, ProfileTarget,
            new StaffProfileValues("Ada", "Lovelace", [new(contactId, ProfileKind, "ada@example.test", null, true)]), Token)).IsSuccess);

        var result = await store.UpdateProfileAsync(ProfileAuthor, ProfileTarget,
            new StaffProfileValues("Grace", "Hopper", [new(contactId, ProfileKind, "grace@example.test", null, false)],
                StaffRole.Administrator), Token);

        Assert.True(result.IsFailure);
        var entry = Assert.Single(await store.ReadAsync(Token), item => item.Id == ProfileTarget.Value);
        Assert.Equal("Ada", entry.FirstName);
        Assert.Equal("Lovelace", entry.LastName);
        Assert.Equal("ada@example.test", Assert.Single(entry.Contacts).Value);
        Assert.Equal("teacher", await setup.Database.Query("SELECT role::text FROM public.staff_access_state WHERE staff_id=@id")
            .WithParameter("id", ProfileTarget.Value).GetSingleAsync<string>(Token));
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.staff_security_events WHERE target_staff_id=@target AND operation='AccountAccessChanged'")
            .WithParameter("target", ProfileTarget.Value).GetSingleAsync<long>(Token));
    }

    [Fact]
    public async Task UpdateProfile_ForeignContactId_IsRejectedWithoutChangingTarget()
    {
        var setup = await CreateProfileDatabaseAsync(Token);
        await using var dataSource = setup.DataSource;
        using var protector = setup.Protector;
        var store = new StaffDirectoryStore(setup.Database, new StaffProfileProtection(protector));
        var contactId = Guid.Parse("019a2c63-8c00-7000-8000-000000000403");
        Assert.True((await store.UpdateProfileAsync(ProfileAuthor, ProfileOther,
            new StaffProfileValues("Other", "Staff", [new(contactId, ProfileKind, "other@example.test", null, true)]), Token)).IsSuccess);

        var result = await store.UpdateProfileAsync(ProfileAuthor, ProfileTarget,
            new StaffProfileValues("Should", "NotSave", [new(contactId, ProfileKind, "target@example.test", null, true)]), Token);

        Assert.True(result.IsFailure);
        var entry = Assert.Single(await store.ReadAsync(Token), item => item.Id == ProfileTarget.Value);
        Assert.Null(entry.FirstName);
        Assert.Empty(entry.Contacts);
    }

    [Fact]
    public async Task UpdateProfile_SocialUsername_StoresLinkAndReadsIndependentIcon()
    {
        var setup = await CreateProfileDatabaseAsync(Token);
        await using var dataSource = setup.DataSource;
        using var protector = setup.Protector;
        await setup.Database.Query("UPDATE public.contact_kinds SET format='link',conversion='telegram',icon='phone' WHERE id=@id")
            .WithParameter("id", ProfileKind).ExecuteAsync(Token);
        var store = new StaffDirectoryStore(setup.Database, new StaffProfileProtection(protector));

        var result = await store.UpdateProfileAsync(ProfileAuthor, ProfileTarget,
            new StaffProfileValues("Test", "Staff", [new(Guid.NewGuid(), ProfileKind, "@someone", null, true)]), Token);

        Assert.True(result.IsSuccess);
        var staff = Assert.Single(await store.ReadAsync(Token), item => item.Id == ProfileTarget.Value);
        var contact = Assert.Single(staff.Contacts);
        Assert.Equal("https://t.me/someone", contact.Value);
        Assert.Equal("phone", contact.Icon);
        Assert.Equal("telegram", contact.Conversion);
    }

    private static readonly StaffId ProfileAuthor = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000411"));
    private static readonly StaffId ProfileTarget = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000412"));
    private static readonly StaffId ProfileOther = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000413"));
    private static readonly Guid ProfileKind = Guid.Parse("019a2c63-8c00-7000-8000-000000000414");

    private async Task<ProfileDatabase> CreateProfileDatabaseAsync(CancellationToken cancellationToken)
    {
        var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(cancellationToken));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql", "0010_CreateStaffAccessTokens.sql",
            "0011_CreateStaffCredentials.sql", "0019_TrackContactKindUse.sql", "0022_CreateStaffProfiles.sql",
            "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql", "0031_EnableStaffParticipation.sql",
            "0047_SeparateStaffLandingVisibility.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), cancellationToken);
            await database.Query(sql).ExecuteAsync(cancellationToken);
        }
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES
                (@author,'superuser'), (@target,'teacher'), (@other,'teacher');
            INSERT INTO public.staff_credentials(staff_id,login,normalized_login) VALUES
                (@author,'profile.author','profile.author'),
                (@target,'profile.target','profile.target'),
                (@other,'profile.other','profile.other');
            INSERT INTO public.contact_kinds(id,name,format,icon,conversion) VALUES (@kind,'Email','email','mail','email');
            """).WithParameter("author", ProfileAuthor.Value).WithParameter("target", ProfileTarget.Value)
            .WithParameter("other", ProfileOther.Value).WithParameter("kind", ProfileKind).ExecuteAsync(cancellationToken);
        var protector = new PersonalDataProtector("test", new Dictionary<string, string>
        {
            ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
        });
        return new ProfileDatabase(dataSource, database, protector);
    }

    private sealed record ProtectedValueRow(string Value);
    private sealed record ProfileDatabase(NpgsqlDataSource DataSource, Database Database, PersonalDataProtector Protector);
}
