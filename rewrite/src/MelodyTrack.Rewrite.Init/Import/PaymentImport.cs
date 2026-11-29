using System.Data;
using System.Globalization;
using System.Text.RegularExpressions;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;

namespace MelodyTrack.Rewrite.Init.Import;

public static class PaymentImport
{
    private sealed record SourcePayment(byte[] Id, byte[] ClientId, byte[]? ServiceId, string? Amount,
        string? PaidAt, string Description, string? UnitPrice, long PriceCount, int Row);
    private sealed record Mapping(Guid Id, bool Existed);
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    private static readonly Regex Timestamp = new(@"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00$", RegexOptions.CultureInvariant | RegexOptions.Compiled);

    public static async Task<PaymentImportReport> RunAsync(NpgsqlConnection source, NpgsqlConnection target,
        PersonalDataProtector protector, CancellationToken cancellationToken)
    {
        await using var snapshot = await source.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        await Execute(source, snapshot, "SET TRANSACTION READ ONLY", cancellationToken);
        await Execute(source, snapshot, "SET LOCAL TIME ZONE 'UTC'", cancellationToken);
        await Execute(source, snapshot, "SET LOCAL DateStyle = 'ISO, YMD'", cancellationToken);
        var rows = await Read(source, snapshot, cancellationToken);
        var report = new PaymentImportReport { SourceRows = rows.Count };

        await using (var guard = new NpgsqlCommand("SELECT to_regclass('public.\"__EFMigrationsHistory\"') IS NOT NULL", target))
            if (await guard.ExecuteScalarAsync(cancellationToken) is true)
                throw new InvalidMigrationException("Импорт требует отдельной целевой базы.");

        await using var transaction = await target.BeginTransactionAsync(cancellationToken);
        await Execute(target, transaction, "SELECT pg_advisory_xact_lock(5572151795415338320)", cancellationToken);
        await Execute(target, transaction, "SET LOCAL TIME ZONE 'UTC'", cancellationToken);
        Guid? author = null;
        foreach (var payment in rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            // Production payments always have a service; skip null-service source rows without diagnostics.
            if (payment.ServiceId is null) continue;
            var before = report.Issues.Count;
            if (!ValidId(payment.Id)) report.Issues.Add(new("Payments", payment.Row, "Id", "invalid_identifier"));
            if (!ValidId(payment.ClientId)) report.Issues.Add(new("Payments", payment.Row, "ClientId", "invalid_identifier"));
            if (!ValidId(payment.ServiceId)) report.Issues.Add(new("Payments", payment.Row, "ServiceId", "invalid_identifier"));
            if (!TryAmount(payment.Amount, out var amount)) report.Issues.Add(new("Payments", payment.Row, "Amount", "invalid_amount"));
            else if (amount < 0) report.Issues.Add(new("Payments", payment.Row, "Amount", "negative_amount"));
            if (payment.PaidAt is null || !Timestamp.IsMatch(payment.PaidAt)
                || !DateTimeOffset.TryParse(payment.PaidAt, Invariant, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var paidAt)
                || paidAt == DateTimeOffset.MinValue || paidAt == DateTimeOffset.MaxValue)
            {
                paidAt = default;
                report.Issues.Add(new("Payments", payment.Row, "Date", "invalid_date"));
            }
            if (report.Issues.Count != before) continue;

            decimal unitPrice = 0;
            if (payment.PriceCount == 0)
                report.Issues.Add(new("Payments", payment.Row, "UnitPrice", "missing_price_at_payment_date"));
            else if (payment.PriceCount != 1)
                report.Issues.Add(new("Payments", payment.Row, "UnitPrice", "ambiguous_historical_price"));
            else if (!TryAmount(payment.UnitPrice, out unitPrice) || unitPrice < 0)
                report.Issues.Add(new("Payments", payment.Row, "UnitPrice", "invalid_historical_price"));
            else if (unitPrice == 0)
                report.Issues.Add(new("Payments", payment.Row, "UnitPrice", "zero_historical_price"));
            if (report.Issues.Count != before) continue;
            var quantity = RestoreQuantity(amount, unitPrice);
            if (quantity is null)
            {
                report.Issues.Add(new("Payments", payment.Row, "Quantity", "quantity_requires_manual_resolution"));
                continue;
            }

            await Execute(target, transaction, "SAVEPOINT import_payment", cancellationToken);
            var issueStart = report.Issues.Count;
            var idMap = await MapId(target, transaction, payment.Id, cancellationToken);
            var client = await LookupMap(target, transaction, "Clients", payment.ClientId, cancellationToken);
            var service = await LookupMap(target, transaction, "Services", payment.ServiceId, cancellationToken);
            if (client is null) report.Issues.Add(new("Payments", payment.Row, "ClientId", "unmapped_client"));
            else if (await Scalar(target, transaction, "SELECT 1 FROM public.clients WHERE id=$1", cancellationToken, client.Value) is null)
                report.Issues.Add(new("Payments", payment.Row, "ClientId", "target_client_missing"));
            if (service is null) report.Issues.Add(new("Payments", payment.Row, "ServiceId", "unmapped_service"));
            else if (service is not null && await Scalar(target, transaction, "SELECT 1 FROM public.services WHERE id=$1", cancellationToken, service.Value) is null)
                report.Issues.Add(new("Payments", payment.Row, "ServiceId", "target_service_missing"));

            var exists = await Scalar(target, transaction, "SELECT 1 FROM public.payments WHERE id=$1", cancellationToken, idMap.Id) is not null;
            if (idMap.Existed && !exists) report.Issues.Add(new("Payments", payment.Row, null, "mapped_target_payment_missing"));
            else if (!idMap.Existed && exists) report.Issues.Add(new("Payments", payment.Row, null, "target_payment_differs"));

            string protectedComment = protector.Protect(payment.Description, CommentContext(idMap.Id))!;
            if (report.Issues.Count == issueStart && exists)
            {
                if (!await Matches(target, transaction, idMap.Id, client!.Value, service, amount, paidAt,
                        quantity.Value, unitPrice, payment.Description, protector, cancellationToken))
                    report.Issues.Add(new("Payments", payment.Row, null, "target_payment_differs"));
                else
                    await Execute(target, transaction, """
                        UPDATE public.payments SET quantity=$2,unit_price=$3
                        WHERE id=$1 AND NOT is_deleted AND quantity IS NULL AND unit_price IS NULL
                            AND protected_request_fingerprint IS NULL
                        """, cancellationToken, idMap.Id, quantity.Value, unitPrice);
            }
            else if (report.Issues.Count == issueStart)
            {
                if (author is null)
                {
                    await using var command = Command(target, transaction,
                        "SELECT staff_id FROM public.staff_access_state WHERE role='superuser' AND NOT is_blocked AND NOT is_archived ORDER BY staff_id FOR SHARE");
                    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
                    if (await reader.ReadAsync(cancellationToken))
                    {
                        author = reader.GetGuid(0);
                        if (await reader.ReadAsync(cancellationToken)) author = Guid.Empty;
                    }
                }
                if (author is null || author.Value == Guid.Empty)
                    report.Issues.Add(new("Payments", 0, "Author", "active_superuser_count_invalid"));
                else
                {
                    await Execute(target, transaction, """
                        INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,
                            paid_at,recorded_at,protected_comment,protected_request_fingerprint)
                        VALUES ($1,$2,$3,$4,$8,$9,$5,$6,clock_timestamp(),$7,NULL)
                        """, cancellationToken, idMap.Id, client!.Value, service!.Value,
                        author.Value, amount, paidAt, protectedComment, quantity.Value, unitPrice);
                }
            }
            if (report.Issues.Count == issueStart)
            {
                if (exists) report.PaymentsMatched++; else report.PaymentsInserted++;
            }
            else await Execute(target, transaction, "ROLLBACK TO SAVEPOINT import_payment", cancellationToken);
            await Execute(target, transaction, "RELEASE SAVEPOINT import_payment", cancellationToken);
        }
        await transaction.CommitAsync(cancellationToken);
        await snapshot.RollbackAsync(cancellationToken);
        return report;
    }

    private static async Task<bool> Matches(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid id,
        Guid clientId, Guid? serviceId, decimal amount, DateTimeOffset paidAt, int quantity, decimal unitPrice, string description,
        PersonalDataProtector protector, CancellationToken token)
    {
        await using var command = Command(connection, transaction,
            "SELECT client_id,service_id,quantity,unit_price,author_staff_id,recorded_at,amount,paid_at,protected_comment,protected_request_fingerprint,is_deleted FROM public.payments WHERE id=$1 FOR UPDATE", id);
        await using var reader = await command.ExecuteReaderAsync(token);
        if (!await reader.ReadAsync(token) || reader.GetGuid(0) != clientId
            || reader.GetGuid(1) != serviceId
            || !(reader.IsDBNull(2) && reader.IsDBNull(3)
                || !reader.IsDBNull(2) && !reader.IsDBNull(3) && reader.GetInt32(2) == quantity && reader.GetDecimal(3) == unitPrice)
            || reader.IsDBNull(4) || reader.IsDBNull(5)
            || reader.GetDecimal(6) != amount || reader.GetFieldValue<DateTimeOffset>(7) != paidAt || !reader.IsDBNull(9)
            || reader.GetBoolean(10)) return false;
        try { return protector.Unprotect(reader.GetString(8), CommentContext(id)) == description; }
        catch (System.Security.Cryptography.CryptographicException) { return false; }
    }

    private static async Task<List<SourcePayment>> Read(NpgsqlConnection connection, NpgsqlTransaction transaction, CancellationToken token)
    {
        await using var command = Command(connection, transaction, """
            SELECT payment."Id", payment."ClientId", payment."ServiceId", payment."Amount"::text,
                CASE WHEN isfinite(payment."Date") AND payment."Date" > TIMESTAMPTZ '0001-01-01 00:00:00+00'
                    AND payment."Date" < TIMESTAMPTZ '9999-12-31 23:59:59.999999+00' THEN payment."Date"::text ELSE NULL END,
                payment."Description", price.amount, COALESCE(price.matches,0)
            FROM public."Payments" payment
            LEFT JOIN LATERAL (
                SELECT CASE WHEN isfinite("EffectiveDate")
                    AND "EffectiveDate" > TIMESTAMPTZ '0001-01-01 00:00:00+00'
                    AND "EffectiveDate" < TIMESTAMPTZ '9999-12-31 23:59:59.999999+00'
                    THEN "Price"::text ELSE NULL END AS amount,
                    count(*) OVER (PARTITION BY "EffectiveDate") AS matches
                FROM public."ServicePriceHistory"
                WHERE "ServiceId"=payment."ServiceId" AND "EffectiveDate"<=payment."Date"
                ORDER BY "EffectiveDate" DESC, "Id" DESC LIMIT 1
            ) price ON true
            ORDER BY payment."Id"
            """);
        await using var reader = await command.ExecuteReaderAsync(token);
        var result = new List<SourcePayment>();
        while (await reader.ReadAsync(token)) result.Add(new(reader.GetFieldValue<byte[]>(0), reader.GetFieldValue<byte[]>(1),
            reader.IsDBNull(2) ? null : reader.GetFieldValue<byte[]>(2), Text(reader, 3), Text(reader, 4), reader.GetString(5),
            Text(reader, 6), reader.GetInt64(7), result.Count + 1));
        return result;
    }

    private static async Task<Mapping> MapId(NpgsqlConnection c, NpgsqlTransaction t, byte[] id, CancellationToken token)
    {
        var existing = await Scalar(c, t, "SELECT target_id FROM public.import_id_map WHERE source_table='Payments' AND source_id=$1 AND part=''", token, id);
        if (existing is Guid mapped) return new(mapped, true);
        var created = Guid.CreateVersion7();
        await Execute(c, t, "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('Payments',$1,'',$2)", token, id, created);
        return new(created, false);
    }

    private static async Task<Guid?> LookupMap(NpgsqlConnection c, NpgsqlTransaction t, string table, byte[] id, CancellationToken token)
    {
        var mapped = await Scalar(c, t,
            "SELECT target_id FROM public.import_id_map WHERE source_table=$1 AND source_id=$2 AND part=''", token, table, id);
        return mapped is Guid targetId ? targetId : null;
    }

    private static bool ValidId(byte[] id)
    {
        return id.Length == 16 && id.Any(value => value != 0);
    }

    private static int? RestoreQuantity(decimal amount, decimal unitPrice)
    {
        if (amount <= 0 || amount % unitPrice != 0) return null;
        try
        {
            var quantity = amount / unitPrice;
            return quantity is >= 1 and <= int.MaxValue ? (int)quantity : null;
        }
        catch (OverflowException) { return null; }
    }

    private static string CommentContext(Guid id) => $"payments/{id:N}/comment";

    private static string? Text(NpgsqlDataReader reader, int ordinal)
    {
        return reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
    }

    private static async Task<object?> Scalar(NpgsqlConnection c, NpgsqlTransaction t, string sql, CancellationToken token, params object[] values)
    {
        await using var command = Command(c, t, sql, values);
        var value = await command.ExecuteScalarAsync(token);
        return value is null or DBNull ? null : value;
    }

    private static async Task Execute(NpgsqlConnection c, NpgsqlTransaction t, string sql, CancellationToken token, params object[] values)
    {
        await using var command = Command(c, t, sql, values);
        await command.ExecuteNonQueryAsync(token);
    }

    private static NpgsqlCommand Command(NpgsqlConnection c, NpgsqlTransaction t, string sql, params object[] values)
    {
        var command = new NpgsqlCommand(sql, c, t);
        foreach (var value in values)
        {
            if (value is DBNull) command.Parameters.Add(new NpgsqlParameter { Value = DBNull.Value, NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Unknown });
            else command.Parameters.AddWithValue(value);
        }
        return command;
    }

    private static bool TryAmount(string? text, out decimal amount)
    {
        amount = default;
        if (string.IsNullOrEmpty(text)) return false;
        var unsigned = text[0] is '-' or '+' ? text[1..] : text;
        var parts = unsigned.Split('.', StringSplitOptions.None);
        if (parts.Length is < 1 or > 2 || parts[0].Length == 0
            || parts[0].Any(ch => !char.IsAsciiDigit(ch))) return false;
        var fraction = parts.Length == 2 ? parts[1] : "";
        if (fraction.Any(ch => !char.IsAsciiDigit(ch))) return false;
        var significantFraction = fraction.TrimEnd('0');
        if (significantFraction.Length > 2) return false;
        var canonical = (text[0] == '-' ? "-" : "") + parts[0]
            + (significantFraction.Length == 0 ? "" : "." + significantFraction);
        if (!decimal.TryParse(canonical, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, Invariant, out amount)) return false;
        return Normalize(canonical) == Normalize(amount.ToString("0.############################", Invariant));
    }
    private static string Normalize(string value)
    {
        var negative = value[0] == '-';
        var body = negative ? value[1..] : value;
        var parts = body.Split('.');
        var integer = parts[0].TrimStart('0');
        if (integer.Length == 0) integer = "0";
        var fraction = parts.Length == 2 ? parts[1].TrimEnd('0') : "";
        if (integer == "0" && fraction.Length == 0) return "0";
        return (negative ? "-" : "") + integer + (fraction.Length == 0 ? "" : "." + fraction);
    }
}
