using System.Runtime.CompilerServices;
#if DEBUG
using System.Text.RegularExpressions;
#endif

public readonly struct CallerLogger(Microsoft.Extensions.Logging.ILogger logger, string file, int line)
{
	readonly Microsoft.Extensions.Logging.ILogger logger = logger;
	readonly string file = file;
	readonly int line = line;

	public void Info(string message, params object[] args)
	{
		Log(Microsoft.Extensions.Logging.LogLevel.Information, null, message, args);
	}

	public void Warning(string message, params object[] args)
	{
		Log(Microsoft.Extensions.Logging.LogLevel.Warning, null, message, args);
	}

	public void Error(string message, params object[] args)
	{
		Log(Microsoft.Extensions.Logging.LogLevel.Error, null, message, args);
	}

	public void Error(Exception exception, string message, params object[] args)
	{
		Log(Microsoft.Extensions.Logging.LogLevel.Error, exception, message, args);
	}

	void Log(Microsoft.Extensions.Logging.LogLevel level, Exception? exception, string message, object[] args)
	{
		if(args.Length == 0)
		{
			logger.Log(level, exception, "{SourceFile}:{LineNumber} {Message}", Path.GetFileName(file), line, message);
		}
		else
		{
			var finalTemplate = "{SourceFile}:{LineNumber} " + message;
			var finalArgs = new object[args.Length + 2];
			finalArgs[0] = Path.GetFileName(file);
			finalArgs[1] = line;
			Array.Copy(args, 0, finalArgs, 2, args.Length);

			logger.Log(level, exception, finalTemplate, finalArgs);
		}

#if DEBUG
		var log = exception == null
			? LogJsHelper.Format(message, args)
			: $"{LogJsHelper.Format(message, args)}\n{exception}";
		StaticMethods.Js(log);
#endif
	}
}

public static class LoggerExtensions
{
	public static CallerLogger Here(
		this Microsoft.Extensions.Logging.ILogger logger,
		[CallerFilePath] string file = "",
		[CallerLineNumber] int line = 0)
	{
		return new CallerLogger(logger, file, line);
	}
}

#if DEBUG
static partial class LogJsHelper
{
	[GeneratedRegex(@"\{([^}]+)\}")]
	private static partial Regex PlaceholderRegex();

	public static string Format(string template, object[] args)
	{
		if(args == null || args.Length == 0)
		{
			return template;
		}

		int index = 0;
		return PlaceholderRegex().Replace(template, match =>
		{
			var token = match.Groups[1].Value;
			var colonIdx = token.IndexOf(':');
			var key = colonIdx >= 0 ? token[..colonIdx] : token;
			var format = colonIdx >= 0 ? token[(colonIdx + 1)..] : null;

			object? value;
			if(int.TryParse(key, out var pos) && pos >= 0 && pos < args.Length)
			{
				value = args[pos];
			}
			else if(index < args.Length)
			{
				value = args[index++];
			}
			else
			{
				return match.Value;
			}

			if(value is IFormattable formattable && format != null)
			{
				return formattable.ToString(format, null);
			}

			return value?.ToString() ?? "null";
		});
	}
}
#endif
