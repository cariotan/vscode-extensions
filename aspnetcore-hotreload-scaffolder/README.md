# ASP.NET Core Custom Hot Reload Scaffolder

Scaffolds custom WebSocket-based hot reload into an ASP.NET Core (`Microsoft.NET.Sdk.Web`) project, creating missing project files as needed:

- `Static Class/UseCustomHotReload.cs` (`MetadataUpdateHandler` + `FileSystemWatcher` for `wwwroot` `.js`/`.css` + `/ws-reload` WebSocket endpoint)
- `wwwroot/js/devonly/custom-hotreload.js` (reconnecting WebSocket client that reloads the page on signal)
- `<ProjectName>.csproj` (creates if missing; adds `CopyToPublishDirectory="Never"` for `wwwroot\js\devonly\**`)
- `Program.cs` (creates if missing; wires `app.UseCustomHotReload()` and `app.UseStaticFiles()`)
- `_Layout.cshtml`, `_ViewStart.cshtml`, `_ViewImports.cshtml` (injects the dev-only script tag or creates minimal Razor Pages / MVC layout files if missing)
- `Properties/launchSettings.json` (creates if missing with `ASPNETCORE_ENVIRONMENT=Development`)

Run **ASP.NET Core Custom Hot Reload: Add Custom Hot Reload to Project** from the Command Palette.
