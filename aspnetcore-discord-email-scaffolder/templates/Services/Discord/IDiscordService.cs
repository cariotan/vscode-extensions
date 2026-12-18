using System.Globalization;

public interface IDiscordService
{
	Task SendAsync(string key, string message, CancellationToken cancellationToken = default);
}

public class DiscordService(
	IConfiguration configuration,
	HttpClient httpClient,
	ILogger<DiscordService> logger,
	BaseEmailService baseEmailService
) : IDiscordService
{
	public async Task SendAsync(
		string key,
		string message,
		CancellationToken cancellationToken = default
	)
	{
		if(configuration.GetStringOrThrow("UseDiscord") == "false")
		{
			throw new Exception("Please set UseDiscord to true in appsettings.json");
		}

		try
		{
			var url = configuration.GetStringOrThrow(key);
			if(string.IsNullOrWhiteSpace(url))
			{
				throw new InvalidOperationException($"Discord webhook URL is not configured for key '{key}'.");
			}

			const int discordCharacterLimit = 2000;
			var chunks = SplitMessageIntoChunks(message, discordCharacterLimit);

			for(int i = 0; i < chunks.Count; i++)
			{
				string chunk = chunks[i];
				if(i == chunks.Count - 1)
				{
					chunk += "\n---------------------------";
				}

				var content = new { content = chunk };

				using var response = await httpClient.PostAsJsonAsync(url, content, cancellationToken);

				var data = await response.Content.ReadAsStringAsync(cancellationToken);

				if(!response.IsSuccessStatusCode)
				{
					throw new Exception($"Discord returned {(int)response.StatusCode}: {data}");
				}

				if(!response.Headers.TryGetValues("X-RateLimit-Remaining", out var remaining))
				{
					continue;
				}

				var remainingRequests = int.Parse(remaining.First());
				if(remainingRequests > 0)
				{
					continue;
				}

				if(response.Headers.TryGetValues("X-RateLimit-Reset-After", out var resetAfter))
				{
					var resetValue = resetAfter.First();
					logger.LogWarning("Discord rate limited, reset after {ResetAfter}", resetValue);

					var seconds = double.Parse(resetValue, CultureInfo.InvariantCulture);
					await Task.Delay((int)(seconds * 1000), cancellationToken);
				}
			}
		}
		catch(Exception ex) when(ex is not OperationCanceledException)
		{
			logger.LogError(ex, "Failed to send Discord message for key {Key}. Falling back to email.", key);
			await SendFallbackEmailAsync(key, message, ex, baseEmailService, configuration, cancellationToken);
		}
	}

	private static List<string> SplitMessageIntoChunks(string message, int maxChunkSize)
	{
		List<string> result = [];

		for(int i = 0; i < message.Length; i += maxChunkSize)
		{
			int length = Math.Min(maxChunkSize, message.Length - i);
			result.Add(message.Substring(i, length));
		}

		return result;
	}
}

public class TestDiscordService(
	ILogger<TestDiscordService> logger
) : IDiscordService
{
	public Task SendAsync(
		string key,
		string message,
		CancellationToken cancellationToken = default
	)
	{
		string logMessage =
		$"Test Discord Message Sent\n" +
		$"Key: {key}\n" +
		$"Message:\n{message}";

		logger.Here().Info(logMessage);

		return Task.CompletedTask;
	}
}

public class TestFallbackDiscordService(
	IConfiguration configuration,
	ILogger<TestFallbackDiscordService> logger,
	BaseEmailService baseEmailService
) : IDiscordService
{
	public async Task SendAsync(
		string key,
		string message,
		CancellationToken cancellationToken = default
	)
	{
		try
		{
			throw new Exception("Simulated Discord failure for testing email fallback.");
		}
		catch(Exception ex) when(ex is not OperationCanceledException)
		{
			string logMessage =
				$"Test Discord Message Failed (Falling Back to Email)\n" +
				$"Key: {key}\n" +
				$"Error: {ex.Message}\n" +
				$"Message:\n{message}";

			logger.Here().Info(logMessage);

			await SendFallbackEmailAsync(key, message, ex, baseEmailService, configuration, cancellationToken);
		}
	}
}

static partial class StaticMethods
{
	public static async Task SendFallbackEmailAsync(
		string key,
		string message,
		Exception discordException,
		BaseEmailService baseEmailService,
		IConfiguration configuration,
		CancellationToken cancellationToken
	)
	{
		var fromEmail = configuration.GetStringOrThrow("DefaultFromEmail");
		var toEmail = configuration.GetStringOrThrow("DefaultToAdminEmail");

		var subject = $"[Discord Fallback] Failed to send message ({key})";
		var body =
			$"Failed to send message to Discord.\n\n" +
			$"Key: {key}\n" +
			$"Error: {discordException.Message}\n\n" +
			$"Original Message:\n" +
			$"---------------------------\n" +
			$"{message}";

		await baseEmailService.Send(
			fromEmail: fromEmail,
			toEmail: toEmail,
			subject: subject,
			body: body,
			isHtml: false,
			cancellationToken: cancellationToken
		);
	}
}