using System.Net.Sockets;
using System.Security.Authentication;
using System.Text;
using Npgsql;

namespace MelodyTrack.Rewrite.Init;

// Exception.Message/ToString/Data and PostgreSQL Detail can contain credentials or row values.
// Keep the exception graph and call sites, but only allow diagnostic codes and fixed reasons.
internal static class InitDiagnostics
{
    internal static string Format(Exception error)
    {
        var output = new StringBuilder();
        Append(output, error, "exception");
        return output.ToString();
    }

    private static void Append(StringBuilder output, Exception error, string path)
    {
        output.Append(path).Append(": ").Append(error.GetType().FullName)
            .Append("; HResult=0x").Append(error.HResult.ToString("X8"));
        switch (error)
        {
            case PostgresException postgres:
                output.Append("; SQLSTATE=").Append(SafeSqlState(postgres.SqlState))
                    .Append("; ").Append(PostgresReason(postgres.SqlState))
                    .Append("; Position=").Append(postgres.Position);
                break;
            case NpgsqlException npgsql:
                output.Append("; ошибка обмена с PostgreSQL; IsTransient=").Append(npgsql.IsTransient);
                break;
            case SocketException socket:
                output.Append("; SocketError=").Append(socket.SocketErrorCode)
                    .Append("; NativeErrorCode=").Append(socket.NativeErrorCode);
                break;
            case TimeoutException:
                output.Append("; истекло время ожидания операции");
                break;
            case AuthenticationException:
                output.Append("; ошибка TLS/проверки сертификата");
                break;
            case OperationCanceledException:
                output.Append("; операция отменена");
                break;
        }
        output.AppendLine();
        if (error.StackTrace is { } stack) output.AppendLine(stack);
        if (error is AggregateException aggregate)
        {
            for (var index = 0; index < aggregate.InnerExceptions.Count; index++)
                Append(output, aggregate.InnerExceptions[index], $"{path}.inner[{index}]");
        }
        else if (error.InnerException is { } inner)
            Append(output, inner, $"{path}.inner");
    }

    private static string SafeSqlState(string value) =>
        value.Length == 5 && value.All(character => char.IsAsciiLetterUpper(character) || char.IsAsciiDigit(character))
            ? value : "unknown";

    private static string PostgresReason(string sqlState) => sqlState switch
    {
        "28P01" => "неверный пароль PostgreSQL",
        "28000" => "доступ к PostgreSQL отклонён (проверьте правила аутентификации)",
        "3D000" => "целевая база данных не существует",
        "42501" => "недостаточно прав PostgreSQL",
        "53300" => "исчерпан лимит подключений PostgreSQL",
        "57P03" => "PostgreSQL пока не принимает подключения",
        "57014" => "запрос отменён сервером или превышено время его выполнения",
        "08006" => "соединение с PostgreSQL потеряно",
        "42P01" => "таблица не существует",
        "42703" => "столбец не существует",
        "42710" => "объект уже существует",
        "42601" => "синтаксическая ошибка SQL",
        "23505" => "нарушено ограничение уникальности",
        "23503" => "нарушено ограничение внешнего ключа",
        "23502" => "нарушено ограничение NOT NULL",
        "23514" => "нарушено ограничение CHECK",
        _ => "ошибка PostgreSQL (причина определяется SQLSTATE)"
    };
}
