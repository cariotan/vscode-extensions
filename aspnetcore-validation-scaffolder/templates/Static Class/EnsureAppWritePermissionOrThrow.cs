static partial class StaticMethods
{
	public static void EnsureAppWritePermissionOrThrow(string folder)
	{
		try
		{
		var testFile = Path.Combine(folder, "test.txt");
		var file = File.Create(testFile);
		file.Close();
		File.Delete(testFile);
		}
		catch
		{
			Js("Failed to create test.txt inside of " + folder);
			throw;
		}
	}
}