static partial class StaticMethods
{
	public static void EnsureAppsettingConfigured(this IConfiguration configuration)
	{
		JsonObject missingConfig = new();

		void RequireObject(string key, JsonNode value)
		{
			string[] parts = key.Split(':');
			JsonObject current = missingConfig;

			for(int i = 0; i < parts.Length - 1; i++)
			{
				if(current[parts[i]] is not JsonObject next)
				{
					next = new JsonObject();
					current[parts[i]] = next;
				}

				current = next;
			}

			current[parts[^1]] = value;
		}

		void RequireString(string key)
		{
			try
			{
				configuration.GetStringOrThrow(key);
			}
			catch(Exception)
			{
				RequireObject(key, JsonValue.Create("")!);
			}
		}

		void RequireSection<T>(string key, JsonNode defaultValue)
		{
			try
			{
				configuration.GetSectionOrThrow<T>(key);
			}
			catch(Exception)
			{
				RequireObject(key, defaultValue);
			}
		}

		RequireString("AllowedHosts");
		RequireString("LogFolder");
		RequireString("RerunValidatorsOnHotReload");

		if(missingConfig.Count > 0)
		{
			string json = missingConfig.ToJsonString(new JsonSerializerOptions
			{
				WriteIndented = true
			});

			// Strip the outer { and } so it can be pasted directly inside an existing appsettings.json
			string innerJson = string.Join(
				Environment.NewLine,
				json.Split(Environment.NewLine)[1..^1]
			);

			throw new Exception(
				$"Missing configuration keys. Please copy the below to your appsettings.json:{Environment.NewLine}{Environment.NewLine}" +
				innerJson
			);
		}
	}
}