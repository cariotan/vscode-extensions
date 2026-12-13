using System.Diagnostics;
using System.Reflection;
using Serilog;
using Serilog.Filters;
using Serilog.Events;

static partial class StaticMethods
{
	public static void SetupServices_AddSerilog(WebApplicationBuilder builder)
	{
		#if DEBUG
		string folder = $"""{builder.Environment.ContentRootPath}/.logs""";
		#else
		var logFolder = Configuration_GetString("LogFolder", builder.Configuration);
		string folder = $"""{logFolder}/{Environment_GetAssemblyName()}Logs""";
		#endif

		string cyan = "\x1b[36m";
		string reset = "\x1b[0m";

		if(builder.Environment.IsDevelopment())
		{
			Console.WriteLine($"\nUsing Serilog for logging. Ctrl+click {cyan}{folder}{reset} to open logs folder in VSCode.");
		}

		Directory.CreateDirectory(folder);
		
		// Ensure that the logs folder gave permission for the app to read and write files to it.
		EnsureAppWritePermissionOrThrow(folder);

		Log.Logger = new LoggerConfiguration()
		.Enrich.FromLogContext()
		.ReadFrom.Configuration(builder.Configuration)
		// 1. Main log file (Excluding Microsoft, System)
		.WriteTo.Logger(lc => lc
			.Filter.ByExcluding(ExcludeMainLogSources)
			.WriteTo.File(
				path: Path.Combine(folder, "main-.txt"),
				rollingInterval: RollingInterval.Day,
				fileSizeLimitBytes: 104857600,
				rollOnFileSizeLimit: true,
				outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss} [{SourceContext}] [{Level:u3}] [{RequestId}] [{TraceId}] {Message:lj}{NewLine}{Exception}\n"
			)
		)
		// 2. Microsoft & System specific log file (excluding EF Core Database Commands)
		.WriteTo.Logger(lc => lc
			.Filter.ByIncludingOnly(IncludeMicrosoftAndSystemLogs)
			.WriteTo.File(
				path: Path.Combine(folder, "microsoft-.txt"),
				rollingInterval: RollingInterval.Day,
				fileSizeLimitBytes: 104857600,
				rollOnFileSizeLimit: true,
				outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss} [{SourceContext}] [{Level:u3}] [{RequestId}] {Message:lj}{NewLine}{Exception}"
			)
		)
		// 3. Entity Framework Core Database Command specific log file
		.WriteTo.Logger(lc => lc
			.Filter.ByIncludingOnly(Matching.FromSource("Microsoft.EntityFrameworkCore.Database.Command"))
			.WriteTo.File(
				path: Path.Combine(folder, "ef-commands-.txt"),
				rollingInterval: RollingInterval.Day,
				fileSizeLimitBytes: 104857600,
				rollOnFileSizeLimit: true,
				outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss} [{SourceContext}] [{Level:u3}] [{RequestId}] {Message:lj}{NewLine}{Exception}\n"
			)
		)
		.CreateLogger();

		builder.Host.UseSerilog();
	}

	[DebuggerStepThrough]
	private static bool ExcludeMainLogSources(Serilog.Events.LogEvent x) =>
		Matching.FromSource("Microsoft")(x) ||
		Matching.FromSource("System")(x);

	[DebuggerStepThrough]
	private static bool IncludeMicrosoftAndSystemLogs(Serilog.Events.LogEvent evt) =>
		(Matching.FromSource("Microsoft")(evt) || Matching.FromSource("System")(evt)) &&
		!Matching.FromSource("Microsoft.EntityFrameworkCore.Database.Command")(evt);
}