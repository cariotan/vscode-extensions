using System.Reflection;

static partial class StaticMethods
{
	public static string Environment_GetProjectName() => Assembly.GetExecutingAssembly().GetName().Name!; // If this is null, I'll fire myself.
	public static string Environment_GetAssemblyName() => Environment_GetProjectName();
}