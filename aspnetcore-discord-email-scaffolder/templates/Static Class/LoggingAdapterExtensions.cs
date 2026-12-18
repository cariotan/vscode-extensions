using Akka.Event;

public readonly struct CallerLoggingAdapter
{
	private readonly ILoggingAdapter logger;
	private readonly string file;
	private readonly int line;

	public CallerLoggingAdapter(ILoggingAdapter logger, string file, int line)
	{
		this.logger = logger;
		this.file = file;
		this.line = line;
	}

	public void Info(string message, params object[] args)
	{
		var prefix = $"{Path.GetFileName(file)}:{line} ";
		logger.Info(prefix + message, args);
#if DEBUG
		Js(LogJsHelper.Format(message, args));
#endif
	}

	public void Warning(string message, params object[] args)
	{
		var prefix = $"{Path.GetFileName(file)}:{line} ";
		logger.Warning(prefix + message, args);
#if DEBUG
		Js(LogJsHelper.Format(message, args));
#endif
	}

	public void Error(string message, params object[] args)
	{
		var prefix = $"{Path.GetFileName(file)}:{line} ";
		logger.Error(prefix + message, args);
#if DEBUG
		Js(LogJsHelper.Format(message, args));
#endif
	}

	public void Error(Exception cause, string message, params object[] args)
	{
		var prefix = $"{Path.GetFileName(file)}:{line} ";
		logger.Error(cause, prefix + message, args);
#if DEBUG
		Js($"{LogJsHelper.Format(message, args)}\n{cause}");
#endif
	}

	public void Debug(string message, params object[] args)
	{
		var prefix = $"{Path.GetFileName(file)}:{line} ";
		logger.Debug(prefix + message, args);
#if DEBUG
		Js(LogJsHelper.Format(message, args));
#endif
	}
}

public static class LoggingAdapterExtensions
{
	public static CallerLoggingAdapter Here(
		this ILoggingAdapter logger,
		[CallerFilePath] string file = "",
		[CallerLineNumber] int line = 0)
	{
		return new CallerLoggingAdapter(logger, file, line);
	}
}
