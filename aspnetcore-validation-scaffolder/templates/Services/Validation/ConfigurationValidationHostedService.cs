using System.Text.RegularExpressions;

public sealed class ConfigurationValidationHostedService(
	ILogger<ConfigurationValidationHostedService> logger,
	IHostEnvironment environment,
	IConfiguration configuration) : IHostedService
{
	// Matches configuration calls like Configuration_GetString("Key", ...).
	private static readonly Regex ConfigurationGetValueRegex = new(
		@"Configuration_GetString\s*\(\s*""([^""]+)""\s*,\s*(?:[a-zA-Z_][\w]*\s*\.\s*)*(?i:configuration)\s*\)",
		RegexOptions.Compiled);

	// Matches configuration calls like Configuration_GetSection<T>("Key", ...).
	private static readonly Regex ConfigurationGetSectionHelperRegex = new(
		@"Configuration_GetSection\s*<[^()]+>\s*\(\s*""([^""]+)""\s*,\s*(?:[a-zA-Z_][\w]*\s*\.\s*)*(?i:configuration)\s*\)",
		RegexOptions.Compiled);

	// Matches any GetSection call, e.g., .GetSection("Key").
	private static readonly Regex ConfigurationGetSectionRegex = new(
		@"\.GetSection\s*\(\s*""([^""]+)""\s*\)",
		RegexOptions.Compiled);

	// Matches any GetValue call, e.g., .GetValue<T>("Key") or .GetValue("Key").
	private static readonly Regex ConfigurationGetValueMethodRegex = new(
		@"\.GetValue\s*(?:<[^>]+>\s*)?\(\s*""([^""]+)""",
		RegexOptions.Compiled);

	// Matches any GetConnectionString call, e.g., .GetConnectionString("Name").
	private static readonly Regex ConfigurationGetConnectionStringRegex = new(
		@"\.GetConnectionString\s*\(\s*""([^""]+)""\s*\)",
		RegexOptions.Compiled);

	private readonly object _hotReloadLock = new();
	private CancellationTokenSource? _hotReloadCts;
	private bool _isStopped;

	public Task StartAsync(CancellationToken cancellationToken)
	{
		ValidateConfigurationKeys(cancellationToken);
		StaticMethods.OnHotReloadApplied += HandleHotReloadApplied;
		return Task.CompletedTask;
	}

	public Task StopAsync(CancellationToken cancellationToken)
	{
		StaticMethods.OnHotReloadApplied -= HandleHotReloadApplied;
		lock(_hotReloadLock)
		{
			_isStopped = true;
			_hotReloadCts?.Cancel();
			_hotReloadCts?.Dispose();
			_hotReloadCts = null;
		}
		return Task.CompletedTask;
	}

	private void HandleHotReloadApplied()
	{
		if(Configuration_GetString("RerunValidatorsOnHotReload", configuration, "false") != "true")
		{
			StaticMethods.ClearValidationError(nameof(ConfigurationValidationHostedService));
			return;
		}

		CancellationToken token;
		lock(_hotReloadLock)
		{
			if(_isStopped)
			{
				return;
			}

			_hotReloadCts?.Cancel();
			_hotReloadCts?.Dispose();
			_hotReloadCts = new CancellationTokenSource();
			token = _hotReloadCts.Token;
		}

		_ = Task.Run(async () =>
		{
			try
			{
				// Debounce rapid saves and let hot reload finish applying.
				await Task.Delay(250, token);
				ValidateConfigurationKeys(token);
				StaticMethods.ClearValidationError(nameof(ConfigurationValidationHostedService));
			}
			catch(OperationCanceledException)
			{
				// Superseded by a newer hot reload or application shutdown.
			}
			catch(Exception ex)
			{
				const string title = "CONFIGURATION VALIDATION FAILED (Hot Reload)";
				WriteHotReloadErrorBanner(title, ex.Message);
				StaticMethods.ReportValidationError(nameof(ConfigurationValidationHostedService), title, ex.Message);
			}
		}, token);
	}

	private static void WriteHotReloadErrorBanner(string title, string message)
	{
		const string red = "\x1b[31m";
		const string boldRed = "\x1b[1;31m";
		const string reset = "\x1b[0m";
		var border = new string('=', 72);

		Console.WriteLine(
			$"{Environment.NewLine}" +
			$"{boldRed}{border}{Environment.NewLine}" +
			$"  {title}{Environment.NewLine}" +
			$"{border}{reset}{Environment.NewLine}" +
			$"{red}{message}{reset}{Environment.NewLine}" +
			$"{boldRed}{border}{reset}{Environment.NewLine}");
	}

	private void ValidateConfigurationKeys(CancellationToken cancellationToken)
	{
		cancellationToken.ThrowIfCancellationRequested();

		var assemblyName = Environment_GetProjectName();

		if(string.IsNullOrWhiteSpace(assemblyName))
		{
			throw new InvalidOperationException(
			"Environment_GetAssemblyName() returned an empty assembly name.");
		}

		// Search upwards until a directory containing a .csproj is found.
		var rootDirectory = FindProjectRoot(environment.ContentRootPath);

		if(rootDirectory is null)
		{
			throw new DirectoryNotFoundException(
			"Could not find a .csproj file by searching upward from " +
			$"'{environment.ContentRootPath}'.");
		}

		logger.LogInformation("Using project root: {RootDirectory}", rootDirectory);

		// Dynamically locate EnsureAppsettingConfigured.cs anywhere under the project root.
		var targetFilePath = Directory.EnumerateFiles(rootDirectory, "EnsureAppsettingConfigured.cs", SearchOption.AllDirectories)
			.FirstOrDefault();

		if(targetFilePath is null)
		{
			throw new FileNotFoundException(
			"Could not find 'EnsureAppsettingConfigured.cs' within the project directory.");
		}

		var targetFullPath = Path.GetFullPath(targetFilePath);

		// Ensure the located path contains the current assembly name.
		if(!targetFullPath.Contains(assemblyName, StringComparison.OrdinalIgnoreCase))
		{
			throw new InvalidOperationException(
			$"The target file path must contain the assembly name '{assemblyName}'. Invalid path: '{targetFullPath}'.");
		}

		if(!File.Exists(targetFullPath))
		{
			throw new FileNotFoundException(
			"The target configuration file could not be found.",
			targetFullPath);
		}

		logger.LogInformation("Using target file: {TargetFullPath}", targetFullPath);

		var configurationKeys = new HashSet<string>(StringComparer.Ordinal);

		// Scan every C# and Razor (.cshtml) file in the project directory and its subdirectories.
		var files = Directory.EnumerateFiles(rootDirectory, "*.cs", SearchOption.AllDirectories)
			.Concat(Directory.EnumerateFiles(rootDirectory, "*.cshtml", SearchOption.AllDirectories));

		foreach(var file in files)
		{
			cancellationToken.ThrowIfCancellationRequested();

			var fileName = Path.GetFileName(file);

			// Ignore the target file and ConfigurationValidationHostedService itself.
			if(string.Equals(Path.GetFullPath(file), targetFullPath, StringComparison.OrdinalIgnoreCase) ||
			string.Equals(fileName, "ConfigurationValidationHostedService.cs", StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}

			var content = File.ReadAllText(file);

			AddMatchedKeys(ConfigurationGetValueRegex, content, configurationKeys);
			AddMatchedKeys(ConfigurationGetSectionHelperRegex, content, configurationKeys);
			AddMatchedKeys(ConfigurationGetSectionRegex, content, configurationKeys);
			AddMatchedKeys(ConfigurationGetValueMethodRegex, content, configurationKeys);
			AddMatchedKeys(ConfigurationGetConnectionStringRegex, content, configurationKeys, "ConnectionStrings:");
		}

		logger.LogInformation("Found {Count} unique configuration keys.", configurationKeys.Count);

		var targetContent = File.ReadAllText(targetFullPath);

		// Collect all keys that are missing from the target file.
		var missingKeys = configurationKeys
			.Where(key => !IsKeyPresentInTarget(targetContent, key))
			.OrderBy(key => key, StringComparer.Ordinal)
			.ToList();

		// Throw one exception listing every missing key.
		if(missingKeys.Count > 0)
		{
			var message =
			$"The following configuration keys are missing from '{targetFullPath}':" +
			Environment.NewLine +
			string.Join(Environment.NewLine, missingKeys.Select(key => $"  {key}"));

			throw new InvalidOperationException(message);
		}

		logger.LogInformation(
			"All {Count} configuration keys are present in {TargetFile}.",
			configurationKeys.Count,
			targetFullPath);
	}

	private static bool IsKeyPresentInTarget(string targetContent, string key)
	{
		if(targetContent.Contains($"\"{key}\"", StringComparison.Ordinal))
		{
			return true;
		}

		const string connectionStringsPrefix = "ConnectionStrings:";
		if(key.StartsWith(connectionStringsPrefix, StringComparison.Ordinal))
		{
			var name = key[connectionStringsPrefix.Length..];
			if(targetContent.Contains($"GetConnectionString(\"{name}\")", StringComparison.Ordinal) ||
				targetContent.Contains($"RequireConnectionString(\"{name}\")", StringComparison.Ordinal))
			{
				return true;
			}
		}

		return false;
	}

	private static void AddMatchedKeys(Regex regex, string content, HashSet<string> configurationKeys, string keyPrefix = "")
	{
		foreach(Match match in regex.Matches(content))
		{
			configurationKeys.Add(keyPrefix + match.Groups[1].Value);
		}
	}

	private static string? FindProjectRoot(string startDirectory)
	{
		var directory = new DirectoryInfo(Path.GetFullPath(startDirectory));

		while(directory is not null)
		{
			if(directory.EnumerateFiles("*.csproj", SearchOption.TopDirectoryOnly).Any())
			{
				return directory.FullName;
			}

			directory = directory.Parent;
		}

		return null;
	}
}