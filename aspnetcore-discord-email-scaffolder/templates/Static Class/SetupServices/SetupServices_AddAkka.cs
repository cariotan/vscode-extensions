using Akka.Configuration;

static partial class StaticMethods
{
	public static void SetupServices_AddAkka(WebApplicationBuilder builder)
	{
		builder.Services.AddAkka(nameof(ActorSystem), x =>
		{
			x.AddHocon(ConfigurationFactory.ParseString("""
				akka {
					log-dead-letters = off
					actor {
						ask-timeout = 5s
					}
				}
				"""), HoconAddMode.Prepend);

			x.WithActors((system, register, resolver) =>
			{
				var brain = system.ActorOf(resolver.Props<Brain>(), nameof(Brain));
				register.Register<Brain>(brain);
			});
		});
	}
}
