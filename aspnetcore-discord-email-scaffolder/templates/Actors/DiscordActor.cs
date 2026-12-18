public interface IDiscordCommand;

public record DiscordActor_Send(string Key, string Message) : IDiscordCommand;

public class DiscordActor : ReceiveActor
{
	readonly ILoggingAdapter logger = Context.GetLogger();

	public DiscordActor(IDiscordService sendDiscordService)
	{
		ReceiveAsync<DiscordActor_Send>(async msg =>
		{
			try
			{
				await sendDiscordService.SendAsync(msg.Key, msg.Message);
			}
			catch(Exception e)
			{
				logger.Here().Error("DiscordActor:Discord_Send exception:{0}", e.ToString());
			}
		});
	}
}