# ASP.NET Core MVC Action Navigator

A zero-dependency plain JavaScript VS Code extension that navigates from ASP.NET Core MVC action, controller, and view string literals in `.cs` and `.cshtml` files directly to the matching controller action method or Razor view file.

## Features

- **Non-overriding `F12` / `Ctrl+Click`**: Works natively alongside standard C# and Razor Go to Definition. When the cursor is not inside a recognized MVC string, the provider returns `undefined` so normal `F12` is completely unaffected.
- **Explicit Command**: Run **`MVC Navigator: Go to Action / View`** (`mvcNavigator.goToAction`) from the Command Palette, editor context menu, or bind it to your own shortcut.
- **Supported Razor Tag Helpers (`.cshtml`)**:
  - `asp-action='...'` → jumps to the action method on the resolved controller.
  - `asp-controller='...'` → jumps to `asp-action` if present on the same tag, otherwise to `Index` (falling back to the controller class).
  - `asp-page='...'` → jumps to the matching Razor Page `.cshtml` file (supports root-relative, relative, directory index, and area pages).
  - `asp-page-handler='...'` → jumps to the matching `On<Verb><Handler>[Async]` method on the page's `PageModel` (`.cshtml.cs`), using `<form>`/`<button>`/`<a>`/`method` to disambiguate HTTP verbs.
  - `<partial name='...' />` (and `fallback-name='...'`) → jumps to the matching partial view `.cshtml` file when the cursor is on the partial name or anywhere inside the `<partial ... />` tag (outside other attribute values like `model`/`for`).
  - `Layout = "_Layout"` (including `this.Layout = ...`, `Layout ??= ...`, app-relative, and relative paths) → jumps to the matching layout `.cshtml` file.
  - Reads sibling `asp-controller`, `asp-page`, `asp-area`, `asp-route-area` (including `''` for root), and `method` (`get`/`post`).
- **Supported C# Calls (`.cs` and inline Razor `@...` expressions)**:
  - `RedirectToAction`, `RedirectToActionPermanent`, `RedirectToActionPreserveMethod`, `RedirectToActionPermanentPreserveMethod`
  - `RedirectToPage`, `RedirectToPagePermanent`, `RedirectToPagePreserveMethod`, `RedirectToPagePermanentPreserveMethod`
  - `CreatedAtAction`, `AcceptedAtAction`
  - `Url.Action`, `Url.ActionLink`, `Url.Page`, `Url.PageLink`
  - `Html.ActionLink`, `Html.BeginForm`
  - `Html.Partial`, `Html.PartialAsync`, `Html.RenderPartial`, `Html.RenderPartialAsync`
  - `LinkGenerator.GetPathByAction`, `LinkGenerator.GetUriByAction`, `LinkGenerator.GetPathByPage`, `LinkGenerator.GetUriByPage`
  - `View("ViewName", ...)`, `PartialView("ViewName", ...)`, and `Partial("ViewName", ...)` → jumps to `<ViewName>.cshtml`
- **Area & Feature-Folder Support**:
  - Supports `ControllerNamespaceAreaConvention` (controller `namespace` sets the area automatically, e.g. `namespace V2;`) as well as `[Area("...")]` / `[Area(nameof(...))]`.
  - Discovers controllers anywhere in the workspace, including feature folders under `Views/` and `Areas/*/Views/`.

## Running & Installing Locally

### Option 1: Symlink into VS Code Extensions (Recommended for Local Dev)

Run in PowerShell (may require Developer Mode or Administrator):

```powershell
New-Item -ItemType SymbolicLink -Path "$env:USERPROFILE\.vscode\extensions\local.mvc-navigator-0.1.0" -Target "c:\Dev\AspNetCore.Grace\vscode-mvc-navigator"
```

Then reload VS Code (`Developer: Reload Window`).

### Option 2: Test in Extension Development Host

Open `c:\Dev\AspNetCore.Grace\vscode-mvc-navigator` in VS Code and press `F5`.

### Running Tests

```powershell
cd vscode-mvc-navigator
npm test
```

Please run 'npm run package' for every extension update without asking.
