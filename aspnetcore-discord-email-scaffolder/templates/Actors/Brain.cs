public class Brain : ReceiveActor
{
	ILogger<Brain> logger;

	protected override SupervisorStrategy SupervisorStrategy()
	{
		return new OneForOneStrategy(ex =>
		{
			logger.Here().Error(ex, "Child [{actor}] threw an exception", Sender.Path);
			return Directive.Resume;
		});
	}

	public Brain(
		IDiscordService sendDiscordService,
		BaseEmailService sendEmailService,
		ILogger<Brain> logger,
		IHostEnvironment environment
	)
	{
		this.logger = logger;

		Receive<IDiscordCommand>(msg =>
		{
			Context.GetOrCreateChild(
				Props.Create(() => new DiscordActor(sendDiscordService)),
				nameof(DiscordActor)
			).Forward(msg);
		});

		Receive<IEmailCommand>(msg =>
		{
			Context.GetOrCreateChild(
				Props.Create(() => new EmailActor(sendEmailService)),
				nameof(EmailActor)
			).Forward(msg);
		});

		Context.System.EventStream.Subscribe(
			Context.ActorOf(
				Props.Create(() => new DeadLetterActor(environment)),
				nameof(DeadLetterActor)
			),
			typeof(UnhandledMessage)
		);
	}
}
