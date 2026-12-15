using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Vacations;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class VacationSubjectsTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Teacher = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000701"));
    private static readonly StaffId Superuser = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000702"));
    private static readonly StaffId BlockedSuperuser = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000703"));
    private static readonly Guid Client = Guid.Parse("019a2c63-8c00-7000-8000-000000000704");

    [Fact]
    public Task ClientSubjectsNeedClientAbsencesButNotClientsRead_AndSupportNullAndExactId()
        => WithStore(async (store, database) =>
        {
            await database.Query("""
                INSERT INTO public.clients(id,first_name,last_name,middle_name,created_at)
                VALUES (@id,'Synthetic','Client','Middle',TIMESTAMPTZ '2026-01-01 00:00:00+00')
                """).WithParameter("id", Client).ExecuteAsync(Token);
            await database.Query("""
                INSERT INTO public.staff_permission_override(staff_id,permission,allowed,data_scope,time_scope)
                VALUES (@staff,'clients_read',false,'available','any')
                """).WithParameter("staff", Teacher.Value).ExecuteAsync(Token);

            var page = await store.ReadAsync(Teacher, new("client", Page: 1), Token);
            var exact = await store.ReadAsync(Teacher, new("client", Q: "ignored", Page: 99, Id: Client), Token);

            Assert.True(page.IsSuccess);
            var listed = Assert.Single(page.Value.Items);
            Assert.Equal(Client, listed.Id);
            Assert.Equal("Client Synthetic Middle", listed.Name);
            Assert.False(page.Value.HasMore);
            Assert.True(exact.IsSuccess);
            Assert.Equal(listed, Assert.Single(exact.Value.Items));
            Assert.False(exact.Value.HasMore);
        });

    [Fact]
    public Task SubjectSearch_UsesSharedNamePartsAndYoNormalization()
        => WithStore(async (store, database) =>
        {
            await database.Query("""
                UPDATE public.staff_access_state SET first_name='Семён',last_name='Тестовый' WHERE staff_id=@teacher;
                INSERT INTO public.clients(id,first_name,last_name,middle_name,created_at)
                VALUES (@client,'Алёна','Тестовая','Петровна',TIMESTAMPTZ '2026-01-01 00:00:00+00')
                """).WithParameter("teacher", Teacher.Value).WithParameter("client", Client).ExecuteAsync(Token);

            var staff = await store.ReadAsync(Superuser, new("staff", Q: "семен тестовый"), Token);
            var clients = await store.ReadAsync(Teacher, new("client", Q: "петровна алена"), Token);

            Assert.True(staff.IsSuccess);
            Assert.Equal(Teacher.Value, Assert.Single(staff.Value.Items).Id);
            Assert.True(clients.IsSuccess);
            Assert.Equal(Client, Assert.Single(clients.Value.Items).Id);
        });

    [Fact]
    public Task StaffSubjectsRequireCurrentSuperuser_AndUseCurrentBlockedState()
        => WithStore(async (store, _) =>
        {
            var listed = await store.ReadAsync(Superuser, new("staff"), Token);
            var exact = await store.ReadAsync(Superuser, new("staff", Id: Teacher.Value), Token);
            var teacherDenied = await store.ReadAsync(Teacher, new("staff"), Token);
            var blockedDenied = await store.ReadAsync(BlockedSuperuser, new("staff"), Token);

            Assert.True(listed.IsSuccess);
            Assert.Contains(listed.Value.Items, item => item.Id == Teacher.Value && item.Name == "Teacher Synthetic");
            Assert.True(exact.IsSuccess);
            Assert.Equal(Teacher.Value, Assert.Single(exact.Value.Items).Id);
            Assert.True(teacherDenied.IsFailure);
            Assert.IsType<ModelError.Forbidden>(Assert.Single(teacherDenied.Error.Issues).Error);
            Assert.True(blockedDenied.IsFailure);
            Assert.IsType<ModelError.Forbidden>(Assert.Single(blockedDenied.Error.Issues).Error);
        });

    [Fact]
    public Task ClientSubjectsHonorCurrentClientAbsenceGrant()
        => WithStore(async (store, database) =>
        {
            await database.Query("""
                INSERT INTO public.staff_permission_override(staff_id,permission,allowed,data_scope,time_scope)
                VALUES (@staff,'client_absences',false,'available','any')
                """).WithParameter("staff", Teacher.Value).ExecuteAsync(Token);

            var denied = await store.ReadAsync(Teacher, new("client"), Token);

            Assert.True(denied.IsFailure);
            Assert.IsType<ModelError.Forbidden>(Assert.Single(denied.Error.Issues).Error);
        });

    private async Task WithStore(Func<VacationSubjectsStore, Database, Task> scenario)
    {
        var connectionString = await fixture.CreateDatabaseAsync(Token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql",
            "0010_CreateStaffAccessTokens.sql", "0011_CreateStaffCredentials.sql",
            "0022_CreateStaffProfiles.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role,first_name,last_name,is_blocked)
            VALUES (@teacher,'teacher','Synthetic','Teacher',false),
                   (@superuser,'superuser','Super','Synthetic',false),
                   (@blocked,'superuser','Blocked','Synthetic',true)
            """).WithParameter("teacher", Teacher.Value).WithParameter("superuser", Superuser.Value)
            .WithParameter("blocked", BlockedSuperuser.Value).ExecuteAsync(Token);

        await scenario(new VacationSubjectsStore(database), database);
    }
}
