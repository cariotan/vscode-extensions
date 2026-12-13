static partial class StaticMethods
{
	public static string Configuration_GetString(
		string key,
		IConfiguration configuration,
		string? defaultValue = null
	)
	{
		if(defaultValue is null)
		{
			return configuration[key] ?? throw new Exception($"Please set {key} in appsettings.json");
		}
		else
		{
			return configuration[key] ?? defaultValue;
		}
	}
}