static partial class StaticMethods
{
	public static void AddValidationDuringDevelopment(this WebApplicationBuilder builder)
	{
		if(builder.Environment.IsDevelopment())
		{
			builder.Services.AddHostedService<ConfigurationValidationHostedService>();
			builder.Services.AddHostedService<MvcRouteValidationHostedService>();
			builder.Services.ValidateFromServicesAttribute();
			builder.Services.ValidateScopeGetRequiredService(builder.Environment.ContentRootPath);
		}	
	}
}