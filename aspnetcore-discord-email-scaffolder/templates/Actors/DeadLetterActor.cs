public class DeadLetterActor : ReceiveActor
{
	readonly ILoggingAdapter logger = Context.GetLogger();

	public DeadLetterActor(IHostEnvironment environment)
	{
		Receive<AllDeadLetters>(msg =>
		{
			logger.Here().Warning(
				"Dead letter received: \nType: {MessageType}\nMessage: {Message}\nSender: {Sender}\nRecipient: {Recipient}",
				msg.Message.GetType().Name,
				msg.Message,
				msg.Sender,
				msg.Recipient
			);
		});
	}
}