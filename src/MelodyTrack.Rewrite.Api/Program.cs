using System.Reflection;
using MelodyTrack.Rewrite.Api;
using MelodyTrack.Rewrite.Api.RecurringWork;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Clients;
using MelodyTrack.Rewrite.Persistence.Finance;
using MelodyTrack.Rewrite.Persistence.Notifications;
using MelodyTrack.Rewrite.Persistence.Catalogues;
using MelodyTrack.Rewrite.Persistence.Vacations;
using MelodyTrack.Rewrite.Persistence.WorkingSchedules;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);
var isOpenApiGeneration = string.Equals(Assembly.GetEntryAssembly()?.GetName().Name,
    "GetDocument.Insider", StringComparison.Ordinal);
builder.Services.AddRewriteOpenApi();
builder.Services.AddRewriteExceptionHandling();
builder.Services.AddReleaseChangelog();
builder.Services.AddSingleton<NpgsqlDataSource>(services =>
{
    var configuration = services.GetRequiredService<IConfiguration>();
    var connectionString = configuration.GetConnectionString("Database");
    if (string.IsNullOrWhiteSpace(connectionString))
    {
        throw new InvalidOperationException("Не задана строка подключения ConnectionStrings:Database.");
    }

    return new NpgsqlDataSourceBuilder(connectionString).MapDomainEnums().Build();
});
builder.Services.AddDatabase();
if (!isOpenApiGeneration)
{
    builder.Services.AddRecurringWork(builder.Configuration);
    builder.Services.AddRecurringWorkHandler<StaffNotificationRetention>("staff-notification-retention",
        "0 0 3 1 * ?", TimeZoneInfo.FindSystemTimeZoneById("Europe/Moscow"), batchSize: 1000, maxBatches: 100);
    builder.Services.AddRecurringWorkHandler<CalendarSeriesRenewal>("calendar-series-renewal",
        "0 0 4 1 * ?", TimeZoneInfo.FindSystemTimeZoneById("Europe/Moscow"), batchSize: 1, maxBatches: 10000);
}

builder.Services.AddSingleton<IAuditReadStore, AuditReadStore>();
builder.Services.AddPersonalDataProtection(validateOnStart: !isOpenApiGeneration);
builder.Services.AddSingleton<IClientNotesStore, ClientNotesStore>();
builder.Services.AddSingleton<ClientNotesService>();
builder.Services.AddSingleton<IClientDirectoryStore, ClientDirectoryStore>();
builder.Services.AddSingleton<ClientDirectoryService>();
builder.Services.AddSingleton<IClientCardsStore, ClientCardsStore>();
builder.Services.AddSingleton<ClientCardsService>();
builder.Services.AddSingleton<IClientCataloguesStore, ClientCataloguesStore>();
builder.Services.AddSingleton<ClientCataloguesService>();
builder.Services.AddSingleton<IServicesCatalogueStore, ServicesCatalogueStore>();
builder.Services.AddSingleton<ServicesCatalogueService>();
builder.Services.AddSingleton<IExpenseCategoriesStore, ExpenseCategoriesStore>();
builder.Services.AddSingleton<ExpenseCategoriesService>();
builder.Services.AddSingleton<IRoomsStore, RoomsStore>();
builder.Services.AddSingleton<RoomsService>();
builder.Services.AddSingleton<IVacationsStore, VacationsStore>();
builder.Services.AddSingleton<VacationsService>();
builder.Services.AddSingleton<IVacationDirectoryStore, VacationsStore>();
builder.Services.AddSingleton<VacationDirectoryService>();
builder.Services.AddSingleton<IVacationSubjectsStore, VacationSubjectsStore>();
builder.Services.AddSingleton<VacationSubjectsService>();
builder.Services.AddSingleton<IWorkingSchedulesStore, WorkingSchedulesStore>();
builder.Services.AddSingleton<WorkingSchedulesService>();
builder.Services.AddSingleton<ICalendarStore, CalendarStore>();
builder.Services.AddSingleton<ICalendarEditor, CalendarStore>();
builder.Services.AddSingleton<CalendarEditor>();
builder.Services.AddSingleton<CalendarService>();
builder.Services.AddSingleton<ICalendarSeriesStore, CalendarSeriesStore>();
builder.Services.AddSingleton<CalendarSeriesService>();
builder.Services.AddSingleton<ICalendarResultsStore, CalendarResultsStore>();
builder.Services.AddSingleton<CalendarResultsService>();
builder.Services.AddSingleton<IStaffNotificationsStore, StaffNotificationsStore>();
builder.Services.AddSingleton<StaffNotificationsService>();
builder.Services.AddSingleton<NotificationPublisher>();
builder.Services.AddSingleton<StaffDirectoryStore>();
builder.Services.AddSingleton<IStaffDirectoryStore>(provider => provider.GetRequiredService<StaffDirectoryStore>());
builder.Services.AddSingleton<ICurrentStaffProfileName>(provider =>
    provider.GetRequiredService<StaffDirectoryStore>());
builder.Services.AddSingleton<StaffProfileProtection>();
builder.Services.AddSingleton<StaffDirectoryService>();
builder.Services.AddSingleton<IExpenseStore, ExpenseStore>();
builder.Services.AddSingleton<ExpenseService>();
builder.Services.AddSingleton<IPaymentCreationStore, PaymentCreationStore>();
builder.Services.AddSingleton<IBalanceTransferStore, BalanceTransferStore>();
builder.Services.AddSingleton<PaymentCreationService>();
builder.Services.AddSingleton<BalanceTransferService>();
builder.Services.AddSingleton<IPaymentMaintenanceStore, PaymentMaintenanceStore>();
builder.Services.AddSingleton<PaymentMaintenanceService>();
builder.Services.AddSingleton<IClientPaymentsReadStore, ClientPaymentsReadStore>();
builder.Services.AddSingleton<ClientPaymentsReadService>();
builder.Services.AddSingleton<IFinanceReadStore, FinanceReadStore>();
builder.Services.AddSingleton<FinanceReadService>();
builder.Services.AddCurrentStaffAccess();
builder.Services.AddBrowserAccess();
builder.Services.AddScoped<IStaffAccessTokenStore, StaffAccessTokenStore>();
builder.Services.AddStaffAuthentication();
builder.Services.AddSingleton<StaffPolicies>();
builder.Services.AddCredentialSecurity(validateOnStart: !isOpenApiGeneration);
builder.Services.AddStaffCredentialFlows();
builder.Services.AddScoped<IClientAuthenticationStore, ClientAuthenticationStore>();
builder.Services.AddClientAuthentication();
builder.Services.AddDataChangeEvents();
var app = builder.Build();

app.UseRewriteExceptionHandling();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.UseAuthentication();
app.UseAuthorization();
app.UseDataChangeEvents();
app.UseRateLimiter();
app.MapReleaseEndpoints();
app.MapAuditEndpoints();
app.MapStaffCredentialEndpoints();
app.MapClientAuthenticationEndpoints();
app.MapStaffSessionEndpoints();
app.MapStaffPoliciesEndpoints();
app.MapClientNotesEndpoints();
app.MapClientCardEndpoints();
app.MapClientCatalogueEndpoints();
app.MapServiceCatalogueEndpoints();
app.MapExpenseCategoryEndpoints();
app.MapRoomEndpoints();
app.MapVacationEndpoints();
app.MapWorkingScheduleEndpoints();
app.MapCalendarEndpoints();
app.MapNotificationEndpoints();
app.MapStaffDirectoryEndpoints();
app.MapClientDirectoryEndpoints();
app.MapExpensesEndpoints();
app.MapPaymentsEndpoints();
app.MapBalanceTransferEndpoints();
app.MapFinanceReadEndpoints();
app.MapDataChangeEvents();
app.Run();
