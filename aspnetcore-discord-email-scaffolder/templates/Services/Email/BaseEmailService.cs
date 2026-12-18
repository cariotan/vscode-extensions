using System.Net;
using System.Net.Mail;

public abstract class BaseEmailService(
	IConfiguration configuration,
	ILogger logger
	)
{
	protected IConfiguration configuration = configuration;

	public async Task Send(
		string fromEmail,
		string toEmail,
		string subject,
		string body,
		bool isHtml,
		CancellationToken cancellationToken = default
	)
	{
		if(
			string.IsNullOrWhiteSpace(fromEmail) ||
			string.IsNullOrWhiteSpace(toEmail) ||
			string.IsNullOrWhiteSpace(subject) ||
			string.IsNullOrWhiteSpace(body)
		)
		{
			logger.Here().Error("Email not sent due to missing required fields (From, To, Subject, or Body)");
			return;
		}

		await SendCore(
			fromEmail,
			toEmail,
			subject,
			body,
			isHtml,
			cancellationToken
		);

		return;
	}

	protected abstract Task SendCore(
		string fromEmail,
		string toEmail,
		string subject,
		string body,
		bool isHtml,
		CancellationToken cancellationToken
	);
}

public class SendGridEmailService(
	IHttpClientFactory httpClientFactory,
	IConfiguration configuration,
	ILogger<SendGridEmailService> logger
	) : BaseEmailService(configuration, logger)
{
	protected override async Task SendCore(
		string fromEmail,
		string toEmail,
		string subject,
		string body,
		bool isHtml,
		CancellationToken cancellationToken
	)
	{
		var apiKey = configuration.GetStringOrThrow("SendGrid:ApiKey");
		if(string.IsNullOrEmpty(apiKey))
		{
			throw new InvalidOperationException("SendGrid API key is not set in the environment variables.");
		}

		string contentType = isHtml ? "text/html" : "text/plain";

		var requestBody = new
		{
			personalizations = new[]
			{
				new
				{
					to = new[] { new { email = toEmail } },
					subject = subject
				}
			},
			from = new { email = fromEmail },
			content = new[]
			{
				new { type = contentType, value = body }
			}
		};

		var json = JsonConvert.SerializeObject(requestBody);
		var content = new StringContent(json, Encoding.UTF8, "application/json");

		using HttpRequestMessage request = new(HttpMethod.Post, "https://api.sendgrid.com/v3/mail/send")
		{
			Headers =
			{
				{ "Authorization", $"Bearer {apiKey}" }
			},
			Content = content
		};

		using var response = await httpClientFactory.CreateClient().SendAsync(request, cancellationToken);

		if(!response.IsSuccessStatusCode)
		{
			var errorContent = await response.Content.ReadAsStringAsync(cancellationToken);
			throw new HttpRequestException($"Failed to send email: {response.StatusCode}, {errorContent}");
		}
	}
}

public class PostalEmailService(
	IConfiguration configuration,
	ILogger<PostalEmailService> logger
	) : BaseEmailService(configuration, logger)
{
	protected override async Task SendCore(
		string fromEmail,
		string toEmail,
		string subject,
		string body,
		bool isHtml,
		CancellationToken cancellationToken
	)
	{
		string smtpServer = configuration.GetStringOrThrow("Postal:Url");
		int smtpPort = int.Parse(configuration.GetStringOrThrow("Postal:Port"));
		string username = configuration.GetStringOrThrow("Postal:Username");
		string password = configuration.GetStringOrThrow("Postal:Password");

		using var message = new MailMessage
		{
			From = new MailAddress(fromEmail),
			Subject = subject,
			Body = body,
			IsBodyHtml = isHtml
		};

		message.To.Add(new MailAddress(toEmail));

		using var smtp = new SmtpClient(smtpServer, smtpPort)
		{
			Credentials = new NetworkCredential(username, password)
		};

		await smtp.SendMailAsync(message, cancellationToken);
	}
}

public class TestEmailService(
	IConfiguration configuration,
	ILogger<TestEmailService> logger
) : BaseEmailService(configuration, logger)
{
	protected override Task SendCore(
			string fromEmail,
			string toEmail,
			string subject,
			string body,
			bool isHtml,
			CancellationToken cancellationToken
		)
	{
		logger.Here().Info(
			"Test Email Sent\n" +
			"From: {From}\n" +
			"To: {To}\n" +
			"Subject: {Subject}\n" +
			"IsHtml: {IsHtml}\n" +
			"Body:\n{Body}",
			fromEmail,
			toEmail,
			subject,
			isHtml,
			body
		);

		return Task.CompletedTask;
	}
}