using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

public static class ScopeGetRequiredServiceValidator
{
	private static readonly HashSet<string> ExcludedDirectories = new(StringComparer.OrdinalIgnoreCase)
	{
		"bin",
		"obj",
		"Migrations",
		"node_modules",
		".git",
		".vs",
		"wwwroot"
	};

	// Matches scope.ServiceProvider.GetRequiredService<...>() or scope.ServiceProvider.GetRequiredService(typeof(...))
	private static readonly Regex GetRequiredServiceRegex = new(
		@"\bscope\s*\.\s*ServiceProvider\s*\.\s*GetRequiredService\s*(?<open><|\(\s*typeof\s*\()",
		RegexOptions.Compiled);

	private static readonly Dictionary<string, Type> BuiltInTypeAliases = new(StringComparer.Ordinal)
	{
		["bool"] = typeof(bool),
		["byte"] = typeof(byte),
		["sbyte"] = typeof(sbyte),
		["char"] = typeof(char),
		["decimal"] = typeof(decimal),
		["double"] = typeof(double),
		["float"] = typeof(float),
		["int"] = typeof(int),
		["uint"] = typeof(uint),
		["nint"] = typeof(nint),
		["nuint"] = typeof(nuint),
		["long"] = typeof(long),
		["ulong"] = typeof(ulong),
		["object"] = typeof(object),
		["short"] = typeof(short),
		["ushort"] = typeof(ushort),
		["string"] = typeof(string)
	};

	public static void Validate(IServiceCollection services, string? contentRootPath = null)
	{
		var startDirectory = string.IsNullOrWhiteSpace(contentRootPath)
			? Directory.GetCurrentDirectory()
			: contentRootPath;

		var rootDirectory = FindProjectRoot(startDirectory)
			?? throw new DirectoryNotFoundException(
				$"Could not find a .csproj file by searching upward from '{startDirectory}'.");

		var registeredExact = new Dictionary<Type, List<ServiceDescriptor>>();
		var registeredOpenGenerics = new Dictionary<Type, List<ServiceDescriptor>>();
		var registeredKeyed = new HashSet<(Type ServiceType, object? Key)>();
		var registeredKeyedOpenGenerics = new HashSet<(Type ServiceType, object? Key)>();

		foreach(var descriptor in services)
		{
			if(descriptor.IsKeyedService)
			{
				if(descriptor.ServiceType.IsGenericTypeDefinition)
				{
					registeredKeyedOpenGenerics.Add((descriptor.ServiceType, descriptor.ServiceKey));
				}
				else
				{
					registeredKeyed.Add((descriptor.ServiceType, descriptor.ServiceKey));
				}

				continue;
			}

			var targetMap = descriptor.ServiceType.IsGenericTypeDefinition
				? registeredOpenGenerics
				: registeredExact;

			if(!targetMap.TryGetValue(descriptor.ServiceType, out var list))
			{
				list = [];
				targetMap[descriptor.ServiceType] = list;
			}

			list.Add(descriptor);
		}

		var executingAssembly = Assembly.GetExecutingAssembly();
		var executingTypes = GetLoadableTypes(executingAssembly);
		var allLoadedTypes = GetAllLoadedTypes(executingAssembly, services);

		var missingDetails = new List<string>();
		var missingTypes = new HashSet<Type>();
		var queue = new Queue<(Type ServiceType, string Source)>();
		var visited = new HashSet<Type>();

		// 1. Scan all .cs files for scope.ServiceProvider.GetRequiredService usages
		foreach(var file in EnumerateCSharpFiles(rootDirectory))
		{
			var fileName = Path.GetFileName(file);
			if(string.Equals(fileName, $"{nameof(ScopeGetRequiredServiceValidator)}.cs", StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}

			var content = File.ReadAllText(file);
			var strippedContent = StripCommentsAndStrings(content);
			var relativePath = Path.GetRelativePath(rootDirectory, file);

			foreach(Match match in GetRequiredServiceRegex.Matches(strippedContent))
			{
				var isGenericCall = match.Groups["open"].Value == "<";
				var typeName = ExtractTypeName(strippedContent, match.Index + match.Length, isGenericCall);
				if(string.IsNullOrWhiteSpace(typeName))
				{
					continue;
				}

				var lineNumber = GetLineNumber(strippedContent, match.Index);
				var source = $"{relativePath}:{lineNumber}";

				var resolvedType = ResolveType(typeName, allLoadedTypes);
				if(resolvedType is null)
				{
					missingDetails.Add($"{typeName} (needed by {source})");
					continue;
				}

				queue.Enqueue((resolvedType, source));
			}
		}

		// 2. Walk the constructor dependency tree in memory
		while(queue.Count > 0)
		{
			var (serviceType, source) = queue.Dequeue();

			Type? implType;

			if(IsImplicitlyResolved(serviceType))
			{
				continue;
			}

			if(TryGetDescriptors(serviceType, registeredExact, registeredOpenGenerics, out var descriptors))
			{
				var descriptor = descriptors[^1];

				if(descriptor.ImplementationInstance is not null || descriptor.ImplementationFactory is not null)
				{
					continue;
				}

				if(descriptor.ImplementationType is null)
				{
					continue;
				}

				if(descriptor.ImplementationType.IsGenericTypeDefinition && serviceType.IsGenericType)
				{
					implType = descriptor.ImplementationType.MakeGenericType(serviceType.GetGenericArguments());
				}
				else
				{
					implType = descriptor.ImplementationType;
				}
			}
			else
			{
				missingDetails.Add($"{FormatTypeName(serviceType)} (needed by {source})");
				missingTypes.Add(serviceType);
				implType = serviceType;
			}

			if(!visited.Add(implType) || implType.IsInterface || implType.IsAbstract)
			{
				continue;
			}

			var selectedCtor = SelectConstructor(implType, registeredExact, registeredOpenGenerics, registeredKeyed, registeredKeyedOpenGenerics);
			if(selectedCtor is null)
			{
				continue;
			}

			foreach(var param in selectedCtor.GetParameters())
			{
				var keyedAttr = param.GetCustomAttribute<FromKeyedServicesAttribute>();
				if(keyedAttr is not null)
				{
					if(!IsKeyedRegistered(param.ParameterType, keyedAttr.Key, registeredKeyed, registeredKeyedOpenGenerics) && !param.HasDefaultValue)
					{
						missingDetails.Add($"{FormatTypeName(param.ParameterType)} [Key: {keyedAttr.Key}] (needed by {FormatTypeName(implType)})");
						missingTypes.Add(param.ParameterType);
					}

					continue;
				}

				if(param.HasDefaultValue && !IsRegistered(param.ParameterType, registeredExact, registeredOpenGenerics))
				{
					continue;
				}

				queue.Enqueue((param.ParameterType, FormatTypeName(implType)));
			}
		}

		if(missingDetails.Count > 0)
		{
			var registrationLines = missingTypes.Select(t =>
			{
				var formattedServiceType = FormatTypeName(t);

				// If it's an interface, try to find a single matching implementation in the assembly
				if(t.IsInterface)
				{
					var impl = executingTypes.FirstOrDefault(x => x is { IsClass: true, IsAbstract: false } && t.IsAssignableFrom(x));
					if(impl is not null)
					{
						return $"builder.Services.AddScoped<{formattedServiceType}, {FormatTypeName(impl)}>();";
					}
				}

				return $"builder.Services.AddScoped<{formattedServiceType}>();";
			});

			var message =
				$"Unregistered services detected via scope.ServiceProvider.GetRequiredService:\n\t- {string.Join("\n\t- ", missingDetails.Distinct())}";

			var registrationList = registrationLines.ToList();
			if(registrationList.Count > 0)
			{
				message += $"\n\nAdd the following to your Program.cs:\n\t{string.Join("\n\t", registrationList)}";
			}

			throw new InvalidOperationException(message);
		}
	}

	private static bool IsImplicitlyResolved(Type serviceType)
	{
		if(serviceType == typeof(IServiceProvider) ||
			serviceType == typeof(IServiceScopeFactory) ||
			serviceType == typeof(IServiceProviderIsService) ||
			serviceType == typeof(IKeyedServiceProvider) ||
			serviceType == typeof(IServiceProviderIsKeyedService))
		{
			return true;
		}

		if(serviceType.IsGenericType && serviceType.GetGenericTypeDefinition() == typeof(IEnumerable<>))
		{
			return true;
		}

		return false;
	}

	private static bool IsRegistered(
		Type serviceType,
		Dictionary<Type, List<ServiceDescriptor>> registeredExact,
		Dictionary<Type, List<ServiceDescriptor>> registeredOpenGenerics)
	{
		return IsImplicitlyResolved(serviceType) ||
			TryGetDescriptors(serviceType, registeredExact, registeredOpenGenerics, out _);
	}

	private static bool IsKeyedRegistered(
		Type serviceType,
		object? key,
		HashSet<(Type ServiceType, object? Key)> registeredKeyed,
		HashSet<(Type ServiceType, object? Key)> registeredKeyedOpenGenerics)
	{
		if(registeredKeyed.Contains((serviceType, key)))
		{
			return true;
		}

		if(serviceType.IsGenericType && registeredKeyedOpenGenerics.Contains((serviceType.GetGenericTypeDefinition(), key)))
		{
			return true;
		}

		return false;
	}

	private static bool TryGetDescriptors(
		Type serviceType,
		Dictionary<Type, List<ServiceDescriptor>> registeredExact,
		Dictionary<Type, List<ServiceDescriptor>> registeredOpenGenerics,
		out List<ServiceDescriptor> descriptors)
	{
		if(registeredExact.TryGetValue(serviceType, out descriptors!))
		{
			return true;
		}

		if(serviceType.IsGenericType && registeredOpenGenerics.TryGetValue(serviceType.GetGenericTypeDefinition(), out descriptors!))
		{
			return true;
		}

		descriptors = null!;
		return false;
	}

	private static ConstructorInfo? SelectConstructor(
		Type implType,
		Dictionary<Type, List<ServiceDescriptor>> registeredExact,
		Dictionary<Type, List<ServiceDescriptor>> registeredOpenGenerics,
		HashSet<(Type ServiceType, object? Key)> registeredKeyed,
		HashSet<(Type ServiceType, object? Key)> registeredKeyedOpenGenerics)
	{
		var constructors = implType.GetConstructors(BindingFlags.Public | BindingFlags.Instance);
		if(constructors.Length == 0)
		{
			return null;
		}

		if(constructors.Length == 1)
		{
			return constructors[0];
		}

		var attributedCtor = constructors.FirstOrDefault(c => c.GetCustomAttribute<ActivatorUtilitiesConstructorAttribute>() is not null);
		if(attributedCtor is not null)
		{
			return attributedCtor;
		}

		var orderedConstructors = constructors
			.OrderByDescending(c => c.GetParameters().Length)
			.ToList();

		foreach(var ctor in orderedConstructors)
		{
			var allSatisfied = ctor.GetParameters().All(p =>
			{
				if(p.HasDefaultValue)
				{
					return true;
				}

				var keyedAttr = p.GetCustomAttribute<FromKeyedServicesAttribute>();
				if(keyedAttr is not null)
				{
					return IsKeyedRegistered(p.ParameterType, keyedAttr.Key, registeredKeyed, registeredKeyedOpenGenerics);
				}

				return IsRegistered(p.ParameterType, registeredExact, registeredOpenGenerics);
			});

			if(allSatisfied)
			{
				return ctor;
			}
		}

		return orderedConstructors[0];
	}

	private static IEnumerable<string> EnumerateCSharpFiles(string rootDirectory)
	{
		var stack = new Stack<string>();
		stack.Push(rootDirectory);

		while(stack.Count > 0)
		{
			var currentDir = stack.Pop();

			foreach(var file in Directory.EnumerateFiles(currentDir, "*.cs", SearchOption.TopDirectoryOnly))
			{
				yield return file;
			}

			foreach(var subDir in Directory.EnumerateDirectories(currentDir))
			{
				var dirName = Path.GetFileName(subDir);
				if(!ExcludedDirectories.Contains(dirName))
				{
					stack.Push(subDir);
				}
			}
		}
	}

	private static string? FindProjectRoot(string startDirectory)
	{
		var directory = new DirectoryInfo(Path.GetFullPath(startDirectory));

		while(directory is not null)
		{
			if(directory.EnumerateFiles("*.csproj", SearchOption.TopDirectoryOnly).Any())
			{
				return directory.FullName;
			}

			directory = directory.Parent;
		}

		return null;
	}

	private static string StripCommentsAndStrings(string content)
	{
		var sb = new StringBuilder(content.Length);
		var i = 0;

		while(i < content.Length)
		{
			// Single-line comment
			if(i + 1 < content.Length && content[i] == '/' && content[i + 1] == '/')
			{
				while(i < content.Length && content[i] != '\n')
				{
					sb.Append(' ');
					i++;
				}

				continue;
			}

			// Multi-line comment
			if(i + 1 < content.Length && content[i] == '/' && content[i + 1] == '*')
			{
				sb.Append("  ");
				i += 2;
				while(i < content.Length)
				{
					if(i + 1 < content.Length && content[i] == '*' && content[i + 1] == '/')
					{
						sb.Append("  ");
						i += 2;
						break;
					}

					sb.Append(content[i] == '\n' ? '\n' : ' ');
					i++;
				}

				continue;
			}

			// Verbatim string literal @"..."
			if(i + 1 < content.Length && content[i] == '@' && content[i + 1] == '"')
			{
				sb.Append("  ");
				i += 2;
				while(i < content.Length)
				{
					if(content[i] == '"')
					{
						if(i + 1 < content.Length && content[i + 1] == '"')
						{
							sb.Append("  ");
							i += 2;
							continue;
						}

						sb.Append(' ');
						i++;
						break;
					}

					sb.Append(content[i] == '\n' ? '\n' : ' ');
					i++;
				}

				continue;
			}

			// Normal string literal "..."
			if(content[i] == '"')
			{
				sb.Append(' ');
				i++;
				while(i < content.Length)
				{
					if(content[i] == '\\' && i + 1 < content.Length)
					{
						sb.Append("  ");
						i += 2;
						continue;
					}

					if(content[i] == '"')
					{
						sb.Append(' ');
						i++;
						break;
					}

					sb.Append(content[i] == '\n' ? '\n' : ' ');
					i++;
				}

				continue;
			}

			sb.Append(content[i]);
			i++;
		}

		return sb.ToString();
	}

	private static string? ExtractTypeName(string content, int startIndex, bool isGenericCall)
	{
		var openChar = isGenericCall ? '<' : '(';
		var closeChar = isGenericCall ? '>' : ')';
		var depth = 1;
		var i = startIndex;

		while(i < content.Length && depth > 0)
		{
			if(content[i] == openChar)
			{
				depth++;
			}
			else if(content[i] == closeChar)
			{
				depth--;
				if(depth == 0)
				{
					return content[startIndex..i].Trim();
				}
			}

			i++;
		}

		return null;
	}

	private static int GetLineNumber(string content, int index)
	{
		var line = 1;
		for(var i = 0; i < index && i < content.Length; i++)
		{
			if(content[i] == '\n')
			{
				line++;
			}
		}

		return line;
	}

	private static Type[] GetLoadableTypes(Assembly assembly)
	{
		try
		{
			return assembly.GetTypes();
		}
		catch(ReflectionTypeLoadException ex)
		{
			return ex.Types.Where(t => t is not null).Cast<Type>().ToArray();
		}
	}

	private static List<Type> GetAllLoadedTypes(Assembly executingAssembly, IServiceCollection services)
	{
		var seen = new HashSet<Type>();
		var result = new List<Type>();

		void AddType(Type? type)
		{
			if(type is null)
			{
				return;
			}

			if(seen.Add(type))
			{
				result.Add(type);
			}

			if(type.IsGenericType && !type.IsGenericTypeDefinition)
			{
				var genericDef = type.GetGenericTypeDefinition();
				if(seen.Add(genericDef))
				{
					result.Add(genericDef);
				}
			}
		}

		foreach(var type in GetLoadableTypes(executingAssembly))
		{
			AddType(type);
		}

		foreach(var descriptor in services)
		{
			AddType(descriptor.ServiceType);
			if(!descriptor.IsKeyedService)
			{
				AddType(descriptor.ImplementationType);
			}
		}

		foreach(var assembly in AppDomain.CurrentDomain.GetAssemblies())
		{
			if(assembly == executingAssembly || assembly.IsDynamic)
			{
				continue;
			}

			foreach(var type in GetLoadableTypes(assembly))
			{
				AddType(type);
			}
		}

		return result;
	}

	private static Type? ResolveType(string rawTypeName, List<Type> allLoadedTypes)
	{
		var typeName = rawTypeName.Trim();
		if(typeName.StartsWith("global::", StringComparison.Ordinal))
		{
			typeName = typeName["global::".Length..];
		}

		if(BuiltInTypeAliases.TryGetValue(typeName, out var aliasType))
		{
			return aliasType;
		}

		var genericStart = typeName.IndexOf('<');
		if(genericStart >= 0 && typeName.EndsWith('>'))
		{
			var outerName = typeName[..genericStart].Trim();
			var innerArgsText = typeName[(genericStart + 1)..^1];
			var argStrings = SplitGenericArguments(innerArgsText);

			var resolvedArgs = new Type[argStrings.Count];
			for(var i = 0; i < argStrings.Count; i++)
			{
				var argType = ResolveType(argStrings[i], allLoadedTypes);
				if(argType is null)
				{
					return null;
				}

				resolvedArgs[i] = argType;
			}

			var genericDefName = $"{outerName}`{argStrings.Count}";
			var genericDef = FindSimpleType(genericDefName, allLoadedTypes, requireGenericDefinition: true);
			if(genericDef is null)
			{
				return null;
			}

			try
			{
				return genericDef.MakeGenericType(resolvedArgs);
			}
			catch
			{
				return null;
			}
		}

		return FindSimpleType(typeName, allLoadedTypes, requireGenericDefinition: false);
	}

	private static Type? FindSimpleType(string typeName, List<Type> allLoadedTypes, bool requireGenericDefinition)
	{
		var candidates = requireGenericDefinition
			? allLoadedTypes.Where(t => t.IsGenericTypeDefinition)
			: allLoadedTypes.Where(t => !t.IsGenericTypeDefinition);

		if(typeName.Contains('.'))
		{
			var normalizedNested = typeName.Replace('.', '+');
			return candidates.FirstOrDefault(t =>
				string.Equals(t.FullName, typeName, StringComparison.Ordinal) ||
				string.Equals(t.FullName, normalizedNested, StringComparison.Ordinal) ||
				(t.FullName is not null && t.FullName.EndsWith($".{typeName}", StringComparison.Ordinal)));
		}

		return candidates.FirstOrDefault(t => string.Equals(t.Name, typeName, StringComparison.Ordinal));
	}

	private static List<string> SplitGenericArguments(string argsText)
	{
		var args = new List<string>();
		var depth = 0;
		var start = 0;

		for(var i = 0; i < argsText.Length; i++)
		{
			switch(argsText[i])
			{
				case '<':
					depth++;
					break;
				case '>':
					depth--;
					break;
				case ',' when depth == 0:
					args.Add(argsText[start..i].Trim());
					start = i + 1;
					break;
			}
		}

		args.Add(argsText[start..].Trim());
		return args;
	}

	private static string FormatTypeName(Type type)
	{
		if(!type.IsGenericType)
		{
			return type.Name;
		}

		var backtickIndex = type.Name.IndexOf('`');
		var baseName = backtickIndex >= 0 ? type.Name[..backtickIndex] : type.Name;
		var genericArgs = string.Join(", ", type.GetGenericArguments().Select(FormatTypeName));
		return $"{baseName}<{genericArgs}>";
	}
}