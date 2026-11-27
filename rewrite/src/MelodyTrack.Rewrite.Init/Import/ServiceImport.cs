using System.Data;
using System.Globalization;
using System.Text.RegularExpressions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Npgsql;

namespace MelodyTrack.Rewrite.Init.Import;

public static class ServiceImport
{
    private sealed record SourceService(byte[] Id, string? Name, string? PublicName, string? Description,
        bool IsConsultation, int Row);
    private sealed record SourcePrice(byte[] Id, byte[] ServiceId, string? EffectiveFrom, string? Amount, int Row);
    private sealed record Price(ServicePrice Model, byte[] SourceId, int Row);
    private sealed record MappedId(Guid Id, bool Existed);

    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    private static readonly Regex SourceTimestamp = new(
        @"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00$",
        RegexOptions.CultureInvariant | RegexOptions.Compiled);

    public static async Task<ServiceImportReport> RunAsync(NpgsqlConnection source, NpgsqlConnection target,
        CancellationToken cancellationToken)
    {
        await using var snapshot = await source.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        await Execute(source, snapshot, "SET TRANSACTION READ ONLY", cancellationToken);
        await Execute(source, snapshot, "SET LOCAL TIME ZONE 'UTC'", cancellationToken);
        await Execute(source, snapshot, "SET LOCAL DateStyle = 'ISO, YMD'", cancellationToken);
        var services = await ReadServices(source, snapshot, cancellationToken);
        var prices = await ReadPrices(source, snapshot, cancellationToken);
        var report = new ServiceImportReport { SourceRows = services.Count, PriceRows = prices.Count };
        var pricesByService = prices.GroupBy(price => Convert.ToHexString(price.ServiceId), StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.ToArray(), StringComparer.Ordinal);
        var knownServices = services.Select(service => Convert.ToHexString(service.Id)).ToHashSet(StringComparer.Ordinal);
        foreach (var price in prices.Where(price => !knownServices.Contains(Convert.ToHexString(price.ServiceId))))
            report.Issues.Add(new("ServicePriceHistory", price.Row, "ServiceId", "orphan_price"));

        await using (var guard = new NpgsqlCommand("SELECT to_regclass('public.\"__EFMigrationsHistory\"') IS NOT NULL", target))
            if (await guard.ExecuteScalarAsync(cancellationToken) is true)
                throw new InvalidMigrationException("Импорт требует отдельной целевой базы.");

        await using var transaction = await target.BeginTransactionAsync(cancellationToken);
        await Execute(target, transaction, "SELECT pg_advisory_xact_lock(5572151795415338320)", cancellationToken);
        await Execute(target, transaction, "SET LOCAL TIME ZONE 'UTC'", cancellationToken);

        foreach (var sourceService in services)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var issueStart = report.Issues.Count;
            var serviceKey = Convert.ToHexString(sourceService.Id);
            if (!ValidId(sourceService.Id))
                report.Issues.Add(new("Services", sourceService.Row, "Id", "invalid_identifier"));
            if (sourceService.Name is null)
                report.Issues.Add(new("Services", sourceService.Row, "Name", "invalid_name"));
            else if (string.IsNullOrWhiteSpace(sourceService.Name) || sourceService.Name != sourceService.Name.Trim())
                report.Issues.Add(new("Services", sourceService.Row, "Name", "name_requires_manual_resolution"));
            if (sourceService.PublicName is not null && (string.IsNullOrWhiteSpace(sourceService.PublicName)
                || sourceService.PublicName != sourceService.PublicName.Trim()))
                report.Issues.Add(new("Services", sourceService.Row, "PublicName", "public_name_requires_manual_resolution"));

            if (!pricesByService.TryGetValue(serviceKey, out var sourcePrices) || sourcePrices.Length == 0)
                report.Issues.Add(new("Services", sourceService.Row, "Prices", "missing_price_history"));

            var validPrices = new List<Price>();
            if (sourcePrices is not null)
            {
                var seenDates = new HashSet<DateTimeOffset>();
                foreach (var sourcePrice in sourcePrices)
                {
                    if (!ValidId(sourcePrice.Id))
                    {
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "Id", "invalid_identifier"));
                        continue;
                    }
                    if (sourcePrice.EffectiveFrom is null || !SourceTimestamp.IsMatch(sourcePrice.EffectiveFrom)
                        || !DateTimeOffset.TryParse(sourcePrice.EffectiveFrom, Invariant,
                            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var effectiveFrom))
                    {
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "EffectiveDate", "invalid_effective_date"));
                        continue;
                    }
                    if (effectiveFrom == DateTimeOffset.MinValue || effectiveFrom == DateTimeOffset.MaxValue)
                    {
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "EffectiveDate", "unsupported_effective_date"));
                        continue;
                    }
                    if (!seenDates.Add(effectiveFrom))
                    {
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "EffectiveDate", "duplicate_effective_date"));
                        continue;
                    }
                    if (!TryParseExactAmount(sourcePrice.Amount, out var amount))
                    {
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "Price", "invalid_price"));
                        continue;
                    }
                    if (amount < 0)
                    {
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "Price", "negative_price"));
                        continue;
                    }
                    if (decimal.Round(amount, 2) != amount)
                    {
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "Price", "price_precision_requires_manual_resolution"));
                        continue;
                    }
                    var model = ServicePrice.Create(effectiveFrom, amount);
                    if (model.IsFailure)
                        report.Issues.Add(new("ServicePriceHistory", sourcePrice.Row, "Price", "invalid_price"));
                    else validPrices.Add(new(model.Value, sourcePrice.Id, sourcePrice.Row));
                }
            }
            if (report.Issues.Count != issueStart) continue;
            var needsConsultationZero = sourceService.IsConsultation && validPrices.Any(price => price.Model.Amount != 0);

            var serviceId = new ServiceId(Guid.CreateVersion7());
            var duration = LessonDuration.Create(60).Value;
            var restored = ServiceRules.Restore(serviceId, sourceService.Name, duration, sourceService.IsConsultation,
                validPrices.Select(price => price.Model));
            if (restored.IsFailure)
            {
                report.Issues.Add(new("Services", sourceService.Row, null, "invalid_service_state"));
                continue;
            }

            await Execute(target, transaction, "SAVEPOINT import_service", cancellationToken);
            var previousIssues = report.Issues.Count;
            var serviceMapping = await MapId(target, transaction, "Services", sourceService.Id, cancellationToken);
            serviceId = new ServiceId(serviceMapping.Id);
            var exists = await Scalar(target, transaction, "SELECT 1 FROM public.services WHERE id=$1", cancellationToken, serviceId.Value) is not null;
            if (serviceMapping.Existed && !exists)
                report.Issues.Add(new("Services", sourceService.Row, null, "mapped_target_service_missing"));
            else if (!serviceMapping.Existed && exists)
                report.Issues.Add(new("Services", sourceService.Row, null, "target_service_differs"));
            else if (!exists)
            {
                await Execute(target, transaction, "INSERT INTO public.services(id,name,public_name,duration_minutes,is_consultation,is_archived) VALUES ($1,$2,$3,60,$4,false)",
                    cancellationToken, serviceId.Value, sourceService.Name!, Db(sourceService.PublicName), sourceService.IsConsultation && !needsConsultationZero);
                foreach (var price in validPrices)
                {
                    await Execute(target, transaction, "INSERT INTO public.service_prices(service_id,effective_from,amount) VALUES ($1,$2,$3)",
                        cancellationToken, serviceId.Value, price.Model.EffectiveFrom, price.Model.Amount);
                    var priceMapping = await MapId(target, transaction, "ServicePriceHistory", price.SourceId, cancellationToken);
                    if (priceMapping.Existed)
                        report.Issues.Add(new("ServicePriceHistory", price.Row, null, "mapped_target_price_conflict"));
                    else
                        await Execute(target, transaction, "INSERT INTO public.service_price_import_provenance(import_mapping_id,service_id,effective_from) VALUES ($1,$2,$3)",
                            cancellationToken, priceMapping.Id, serviceId.Value, price.Model.EffectiveFrom);
                }
                await Execute(target, transaction, "INSERT INTO public.service_import_provenance(service_id,description) VALUES ($1,$2)",
                    cancellationToken, serviceId.Value, Db(sourceService.Description));
                if (needsConsultationZero)
                {
                    await Execute(target, transaction, """
                        WITH import_time AS (SELECT clock_timestamp() AS instant),
                        candidate AS (
                            SELECT instant + n * INTERVAL '1 microsecond' AS effective_from
                            FROM import_time CROSS JOIN generate_series(0, $2::integer) n
                            WHERE NOT EXISTS (
                                SELECT 1 FROM public.service_prices
                                WHERE service_id=$1 AND effective_from=instant + n * INTERVAL '1 microsecond'
                            ) ORDER BY effective_from LIMIT 1
                        ), inserted AS (
                            INSERT INTO public.service_prices(service_id,effective_from,amount)
                            SELECT $1,effective_from,0 FROM candidate RETURNING effective_from
                        )
                        UPDATE public.service_import_provenance
                        SET consultation_zero_effective_from=(SELECT effective_from FROM inserted)
                        WHERE service_id=$1
                        """, cancellationToken, serviceId.Value, validPrices.Count);
                    // Restore paid history before enabling the consultation price constraint.
                    await Execute(target, transaction, "UPDATE public.services SET is_consultation=true WHERE id=$1",
                        cancellationToken, serviceId.Value);
                }
            }

            if (report.Issues.Count == previousIssues && !await Matches(target, transaction, sourceService, serviceId.Value, validPrices, cancellationToken))
                report.Issues.Add(new("Services", sourceService.Row, null, "target_service_differs"));

            if (report.Issues.Count == previousIssues)
            {
                if (exists) report.ServicesMatched++;
                else
                {
                    report.ServicesInserted++;
                    report.PricesInserted += validPrices.Count;
                    if (needsConsultationZero)
                    {
                        report.PricesInserted++;
                        report.ConsultationZeroPricesAdded++;
                    }
                }
            }
            else await Execute(target, transaction, "ROLLBACK TO SAVEPOINT import_service", cancellationToken);
            await Execute(target, transaction, "RELEASE SAVEPOINT import_service", cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        await snapshot.RollbackAsync(cancellationToken);
        return report;
    }

    private static async Task<bool> Matches(NpgsqlConnection connection, NpgsqlTransaction transaction,
        SourceService source, Guid serviceId, IReadOnlyCollection<Price> prices, CancellationToken token)
    {
        await using (var command = Command(connection, transaction,
            "SELECT name,public_name,duration_minutes,is_consultation,is_archived FROM public.services WHERE id=$1", serviceId))
        await using (var reader = await command.ExecuteReaderAsync(token))
        {
            if (!await reader.ReadAsync(token) || reader.GetString(0) != source.Name || Text(reader, 1) != source.PublicName
                || reader.GetInt16(2) != 60 || reader.GetBoolean(3) != source.IsConsultation || reader.GetBoolean(4)) return false;
        }
        await using (var descriptionCommand = Command(connection, transaction,
            "SELECT description FROM public.service_import_provenance WHERE service_id=$1", serviceId))
        await using (var descriptionReader = await descriptionCommand.ExecuteReaderAsync(token))
        {
            if (!await descriptionReader.ReadAsync(token) || Text(descriptionReader, 0) != source.Description) return false;
        }
        var expected = prices.ToDictionary(price => price.Model.EffectiveFrom, price => price);
        var needsConsultationZero = source.IsConsultation && prices.Any(price => price.Model.Amount != 0);
        var resolution = await Scalar(connection, transaction,
            "SELECT consultation_zero_effective_from FROM public.service_import_provenance WHERE service_id=$1", token, serviceId);
        var zeroEffectiveFrom = resolution is DateTime dateValue ? new DateTimeOffset(dateValue) : (DateTimeOffset?)null;
        if (needsConsultationZero != zeroEffectiveFrom.HasValue || zeroEffectiveFrom is { } zeroDate && expected.ContainsKey(zeroDate))
            return false;
        var count = 0;
        var zeroFound = false;
        await using (var commandPrices = Command(connection, transaction,
            "SELECT effective_from,amount FROM public.service_prices WHERE service_id=$1", serviceId))
        await using (var readerPrices = await commandPrices.ExecuteReaderAsync(token))
        {
            while (await readerPrices.ReadAsync(token))
            {
                var date = readerPrices.GetFieldValue<DateTimeOffset>(0);
                if (zeroEffectiveFrom == date)
                {
                    if (readerPrices.GetDecimal(1) != 0) return false;
                    zeroFound = true;
                    continue;
                }
                count++;
                if (!expected.TryGetValue(date, out var price) || readerPrices.GetDecimal(1) != price.Model.Amount) return false;
            }
        }
        if (count != expected.Count || zeroFound != needsConsultationZero) return false;
        foreach (var price in prices)
        {
            var map = await Scalar(connection, transaction,
                "SELECT target_id FROM public.import_id_map WHERE source_table='ServicePriceHistory' AND source_id=$1 AND part=''", token, price.SourceId);
            if (map is not Guid mapId) return false;
            var provenance = await Scalar(connection, transaction,
                "SELECT 1 FROM public.service_price_import_provenance WHERE import_mapping_id=$1 AND service_id=$2 AND effective_from=$3",
                token, mapId, serviceId, price.Model.EffectiveFrom);
            if (provenance is null) return false;
        }
        return true;
    }

    private static async Task<List<SourceService>> ReadServices(NpgsqlConnection connection, NpgsqlTransaction transaction, CancellationToken token)
    {
        await using var command = Command(connection, transaction,
            "SELECT \"Id\",\"Name\",\"PublicName\",\"Description\",\"IsConsultation\" FROM public.\"Services\" ORDER BY \"Id\"");
        await using var reader = await command.ExecuteReaderAsync(token);
        var rows = new List<SourceService>();
        while (await reader.ReadAsync(token)) rows.Add(new(reader.GetFieldValue<byte[]>(0), Text(reader, 1), Text(reader, 2), Text(reader, 3), reader.GetBoolean(4), rows.Count + 1));
        return rows;
    }

    private static async Task<List<SourcePrice>> ReadPrices(NpgsqlConnection connection, NpgsqlTransaction transaction, CancellationToken token)
    {
        await using var command = Command(connection, transaction, """
            SELECT "Id", "ServiceId",
                CASE WHEN isfinite("EffectiveDate")
                    AND "EffectiveDate" > TIMESTAMPTZ '0001-01-01 00:00:00+00'
                    AND "EffectiveDate" < TIMESTAMPTZ '9999-12-31 23:59:59.999999+00'
                    THEN "EffectiveDate"::text ELSE NULL END,
                "Price"::text
            FROM public."ServicePriceHistory" ORDER BY "ServiceId", "EffectiveDate", "Id"
            """);
        await using var reader = await command.ExecuteReaderAsync(token);
        var rows = new List<SourcePrice>();
        while (await reader.ReadAsync(token)) rows.Add(new(reader.GetFieldValue<byte[]>(0), reader.GetFieldValue<byte[]>(1), Text(reader, 2), Text(reader, 3), rows.Count + 1));
        return rows;
    }

    private static async Task<MappedId> MapId(NpgsqlConnection connection, NpgsqlTransaction transaction,
        string table, byte[] oldId, CancellationToken token)
    {
        var existing = await Scalar(connection, transaction,
            "SELECT target_id FROM public.import_id_map WHERE source_table=$1 AND source_id=$2 AND part=''", token, table, oldId);
        if (existing is Guid id) return new(id, true);
        var created = Guid.CreateVersion7();
        await Execute(connection, transaction,
            "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ($1,$2,'',$3)", token, table, oldId, created);
        return new(created, false);
    }

    private static bool ValidId(byte[] id) => id.Length == 16 && id.Any(value => value != 0);

    private static bool TryParseExactAmount(string? text, out decimal amount)
    {
        amount = default;
        if (string.IsNullOrEmpty(text)) return false;
        var unsigned = text[0] is '-' or '+' ? text[1..] : text;
        var parts = unsigned.Split('.', StringSplitOptions.None);
        if (parts.Length is < 1 or > 2 || parts[0].Length == 0 || parts[0].Any(character => !char.IsAsciiDigit(character))) return false;
        var fractional = parts.Length == 2 ? parts[1] : "";
        if (fractional.Any(character => !char.IsAsciiDigit(character))) return false;
        var significantFraction = fractional.TrimEnd('0');
        if (significantFraction.Length > 2) return false;
        var canonical = (text[0] == '-' ? "-" : "") + parts[0] + (significantFraction.Length == 0 ? "" : "." + significantFraction);
        if (!decimal.TryParse(canonical, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, Invariant, out amount))
            return false;
        return NormalizeDecimal(canonical) == NormalizeDecimal(amount.ToString("0.############################", Invariant));
    }

    private static string NormalizeDecimal(string value)
    {
        var negative = value[0] == '-';
        var unsigned = negative ? value[1..] : value;
        var parts = unsigned.Split('.', StringSplitOptions.None);
        var integer = parts[0].TrimStart('0');
        if (integer.Length == 0) integer = "0";
        var fraction = parts.Length == 2 ? parts[1].TrimEnd('0') : "";
        if (integer == "0" && fraction.Length == 0) return "0";
        return (negative ? "-" : "") + integer + (fraction.Length == 0 ? "" : "." + fraction);
    }
    private static string? Text(NpgsqlDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
    private static object Db(object? value) => value ?? DBNull.Value;

    private static async Task<object?> Scalar(NpgsqlConnection connection, NpgsqlTransaction transaction,
        string sql, CancellationToken token, params object[] values)
    {
        await using var command = Command(connection, transaction, sql, values);
        var value = await command.ExecuteScalarAsync(token);
        return value is null or DBNull ? null : value;
    }

    private static async Task Execute(NpgsqlConnection connection, NpgsqlTransaction transaction,
        string sql, CancellationToken token, params object[] values)
    {
        await using var command = Command(connection, transaction, sql, values);
        await command.ExecuteNonQueryAsync(token);
    }

    private static NpgsqlCommand Command(NpgsqlConnection connection, NpgsqlTransaction transaction,
        string sql, params object[] values)
    {
        var command = new NpgsqlCommand(sql, connection, transaction);
        foreach (var value in values)
        {
            if (value is DBNull) command.Parameters.Add(new NpgsqlParameter { Value = DBNull.Value, NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Unknown });
            else command.Parameters.AddWithValue(value);
        }
        return command;
    }
}
