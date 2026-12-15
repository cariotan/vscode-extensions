static partial class StaticMethods
{
	public static T GetSectionOrThrow<T>(
		this IConfiguration configuration,
		string key
	)
	{
		return configuration.GetSection(key).Get<T>() ?? throw new Exception($"Please set section {key} in appsettings.json");
	}
}