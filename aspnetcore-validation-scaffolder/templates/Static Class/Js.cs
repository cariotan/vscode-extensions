using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.ModelBinding;

static partial class StaticMethods
{
#if !DEBUG
	public static void Js(object? @object)
	{
		// Do nothing in production
	}
#else
	static readonly JsonSerializerOptions jsonSerializerOptions = new()
	{
		WriteIndented = true
	};

	public static void Js(
		object? @object,
		[CallerArgumentExpression(nameof(@object))] string expression = "",
		[CallerFilePath] string filePath = "",
		[CallerLineNumber] int lineNumber = 0)
	{
		string? output;

		if(@object is null)
		{
			output = "null";
		}
		else if(@object is ModelStateDictionary modelState)
		{
			var errors = modelState
				.Where(x => x.Value?.Errors.Count > 0)
				.ToDictionary(
					kvp => kvp.Key,
					kvp => kvp.Value!.Errors.Select(e => string.IsNullOrEmpty(e.ErrorMessage) ? e.Exception?.Message : e.ErrorMessage).ToArray()
				);

			output = JsonSerializer.Serialize(errors, jsonSerializerOptions);
		}
		else if(@object is string or int or char or bool or double or float or decimal or long)
		{
			output = @object.ToString();
		}
		else
		{
			output = JsonSerializer.Serialize(@object, jsonSerializerOptions);
		}

		Console.WriteLine($"[{filePath}:{lineNumber}] [{expression}]: {output}");
	}
#endif
}
