using System.Reflection;
using Microsoft.AspNetCore.Mvc.RazorPages;

public static class ReflectionFromServicesValidator
{
	public static void ValidateFromServicesAttribute(this IServiceCollection services)
	{
		// Map ServiceType -> ImplementationType directly as actual C# Types
		var registeredTypes = new Dictionary<Type, Type>();
		foreach(var s in services)
		{
			registeredTypes[s.ServiceType] = s.ImplementationType ?? s.ServiceType;
		}

		var assembly = Assembly.GetExecutingAssembly();
		var allTypes = assembly.GetTypes();
		var targetTypes = allTypes
			.Where(t => typeof(ControllerBase).IsAssignableFrom(t) || typeof(PageModel).IsAssignableFrom(t));

		var missingDetails = new List<string>();
		var missingTypes = new HashSet<Type>();
		var queue = new Queue<(Type ServiceType, string Source)>();
		var visited = new HashSet<Type>();

		// 1. Find all [FromServices] parameters and properties across all controllers and Razor Page models in memory
		foreach(var targetType in targetTypes)
		{
			foreach(var method in targetType.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly))
			{
				foreach(var param in method.GetParameters())
				{
					if(param.GetCustomAttribute<FromServicesAttribute>() != null)
					{
						queue.Enqueue((param.ParameterType, $"{targetType.Name}.{method.Name}"));
					}
				}
			}

			foreach(var prop in targetType.GetProperties(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly))
			{
				if(prop.GetCustomAttribute<FromServicesAttribute>() != null)
				{
					queue.Enqueue((prop.PropertyType, $"{targetType.Name}.{prop.Name}"));
				}
			}
		}

		// 2. Walk the constructor tree in memory (works for primary & normal constructors automatically!)
		while(queue.Count > 0)
		{
			var (serviceType, source) = queue.Dequeue();

			if(!registeredTypes.TryGetValue(serviceType, out var implType))
			{
				missingDetails.Add($"{serviceType.Name} (needed by {source})");
				missingTypes.Add(serviceType);
				implType = serviceType;
			}

			if(!visited.Add(implType) || implType.IsInterface)
			{
				continue;
			}

			foreach(var ctor in implType.GetConstructors())
			{
				foreach(var param in ctor.GetParameters())
				{
					if(param.ParameterType.Name.EndsWith("Service"))
					{
						queue.Enqueue((param.ParameterType, implType.Name));
					}
				}
			}
		}

		if(missingDetails.Count > 0)
		{
			var registrationLines = missingTypes.Select(t =>
			{
				// If it's an interface, try to find a single matching implementation in the assembly
				if(t.IsInterface)
				{
					var impl = allTypes.FirstOrDefault(x => x is { IsClass: true, IsAbstract: false } && t.IsAssignableFrom(x));
					if(impl != null)
					{
						return $"builder.Services.AddScoped<{t.Name}, {impl.Name}>();";
					}
				}

				return $"builder.Services.AddScoped<{t.Name}>();";
			});

			throw new InvalidOperationException(
				$"Unregistered services detected:\n\t- {string.Join("\n\t- ", missingDetails.Distinct())}\n\n" +
				$"Add the following to your Program.cs:\n\t{string.Join("\n\t", registrationLines)}"
			);
		}
	}
}