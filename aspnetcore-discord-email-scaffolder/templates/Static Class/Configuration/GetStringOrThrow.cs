static partial class StaticMethods
{
	public static string GetStringOrThrow(
		this IConfiguration configuration,
		string key
	)
	{
		return configuration[key] ?? throw new Exception($"Please set {key} in appsettings.json");
	}
}