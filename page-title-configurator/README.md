# Page Title Configurator

Listens for edits in `.cshtml` and `.cs` files. When you type `Configuration.GetStringOrThrow("<Key>")` (e.g. `"PageTitles:AccountLogin"`, `"ErrorMessages:General Error"`, or any top-level/nested key like `"MyKey"` or `"Section:Key"`) and it is not yet configured in `appsettings.json` or `EnsureAppsettingConfigured.cs`, a notification pops up with a **Configure** button.

Clicking **Configure** opens an input box for the value and automatically:

1. Adds the key/value to `appsettings.json` (nesting colon-separated sections automatically, or adding top-level keys directly).
2. Adds `RequireString("<Key>");` to `EnsureAppsettingConfigured.cs` (if present in the project).