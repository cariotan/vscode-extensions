static partial class StaticMethods
{
	public static T Configuration_GetSection<T>(
		string key,
		IConfiguration configuration
	)
	{
		return configuration.GetSection(key).Get<T>() ?? throw new Exception($"Please set section {key} in appsettings.json");
	}
}