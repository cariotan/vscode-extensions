public interface IEmailCommand;
public record EmailAddress(string Email);

public record EmailActor_Send(EmailAddress From, EmailAddress To, string Subject, string Body, bool IsHtml) : IEmailCommand;

public class EmailActor : ReceiveActor
{
	public EmailActor(BaseEmailService sendEmailService)
	{
		ReceiveAsync<EmailActor_Send>(msg =>
			sendEmailService.Send(
				msg.From.Email,
				msg.To.Email,
				msg.Subject,
				msg.Body,
				msg.IsHtml
			)
		);
	}
}