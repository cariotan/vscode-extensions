using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.Mvc.RazorPages;
using Microsoft.AspNetCore.Mvc.RazorPages.Infrastructure;
using System.Reflection;

public sealed class MvcRouteValidationHostedService(
	ILogger<MvcRouteValidationHostedService> logger,
	IHostEnvironment environment,
	IConfiguration configuration,
	IActionDescriptorCollectionProvider actionDescriptorCollectionProvider,
	IServiceProvider serviceProvider) : IHostedService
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

	private static readonly HashSet<string> KnownAspAttributes = new(StringComparer.OrdinalIgnoreCase)
	{
		"asp-action",
		"asp-controller",
		"asp-area",
		"asp-route",
		"asp-route-area",
		"asp-all-route-data",
		"asp-fragment",
		"asp-host",
		"asp-protocol",
		"asp-page",
		"asp-page-handler",
		"asp-for",
		"asp-items",
		"asp-format",
		"asp-validation-for",
		"asp-validation-summary",
		"asp-antiforgery",
		"asp-append-version",
		"asp-fallback-href",
		"asp-fallback-href-include",
		"asp-fallback-href-exclude",
		"asp-fallback-src",
		"asp-fallback-src-include",
		"asp-fallback-src-exclude",
		"asp-fallback-test",
		"asp-fallback-test-class",
		"asp-fallback-test-property",
		"asp-fallback-test-value",
		"asp-href-include",
		"asp-href-exclude",
		"asp-src-include",
		"asp-src-exclude",
		"asp-suppress-fallback-integrity",
		"asp-add-nonce",
		"asp-order",
		"asp-preserve-whitespace"
	};

	private static readonly string[] RouteTagHelperAttributes =
	[
		"asp-action",
		"asp-controller",
		"asp-area",
		"asp-route-area",
		"asp-page",
		"asp-page-handler"
	];

	private static readonly Regex NamespaceRegex = new(
		@"(?m)^\s*namespace\s+([A-Za-z_][\w\.]*)\s*(?:;|\{)",
		RegexOptions.Compiled);

	private static readonly Regex ClassDeclarationRegex = new(
		@"\b(?:public|internal|private|protected|sealed|abstract|partial|static|\s)+\bclass\s+([A-Za-z_]\w*)\b",
		RegexOptions.Compiled);

	private static readonly Regex CSharpRouteCallRegex = new(
		@"(?:(?:\bnew\s+(?<ctor>RedirectToActionResult))|(?<target>(?:\b(?:Url|Html)\s*\.\s*(?:ActionLink|Action|BeginForm)|(?:\b(?:RedirectToActionPermanentPreserveMethod|RedirectToActionPreserveMethod|RedirectToActionPermanent|RedirectToAction|CreatedAtAction|AcceptedAtAction|GetPathByAction|GetUriByAction)))))\s*\(",
		RegexOptions.Compiled);

	private static readonly Regex CSharpPageRouteCallRegex = new(
		@"(?:(?:\bnew\s+(?<ctor>RedirectToPageResult))|(?<target>(?:\bUrl\s*\.\s*(?:PageLink|Page)|(?:\b(?:RedirectToPagePermanentPreserveMethod|RedirectToPagePreserveMethod|RedirectToPagePermanent|RedirectToPage|GetPathByPage|GetUriByPage)))))\s*\(",
		RegexOptions.Compiled);

	private static readonly Regex RazorPageDirectiveRegex = new(
		@"(?m)^\s*@page\b",
		RegexOptions.Compiled);

	private static readonly Regex CSharpViewCallRegex = new(
		@"(?<!\bnew\s+)(?:(?:\b(?:this|base)\s*\.\s*)|(?<![.\w]))(?<target>PartialView|View)\s*\(",
		RegexOptions.Compiled);

	private static readonly Regex RouteValuesAreaPropertyRegex = new(
		@"(?<![\w@])area(?:\s*=\s*(?<val>[^,}]+)|\s*(?=[,}]|$))",
		RegexOptions.Compiled | RegexOptions.IgnoreCase);

	private static readonly Regex RazorModelDirectiveRegex = new(
		@"(?m)^\s*@model\s+(?<type>[^\r\n]+)",
		RegexOptions.Compiled);

	private static readonly Regex RazorLayoutAssignmentRegex = new(
		@"(?:(?:\bthis\s*\.\s*)|(?<![.\w]))Layout\s*=(?!=)\s*(?<expr>[^;\r\n]+?)\s*;",
		RegexOptions.Compiled);

	private static readonly Regex RazorTitleAssignmentRegex = new(
		@"(?:(?:\bthis\s*\.\s*)|(?<![.\w]))ViewData\s*\[\s*@?""Title""\s*\]\s*=(?!=)",
		RegexOptions.Compiled);

	private static readonly Regex RazorSectionDirectiveRegex = new(
		@"(?m)^\s*@section\s+(?<name>[A-Za-z_]\w*)\b",
		RegexOptions.Compiled);

	private static readonly Regex RazorRenderSectionRegex = new(
		@"\bRenderSection(?:Async)?\s*\(\s*@?""(?<name>[^""]+)""",
		RegexOptions.Compiled);

	private static readonly Regex RouteTemplateParameterRegex = new(
		@"\{(?<name>[A-Za-z_]\w*)(?:[=?:*][^}]*)?\}",
		RegexOptions.Compiled);

	private static readonly Regex ActionMethodDeclarationRegex = new(
		@"\b(?:public|internal|private|protected)\s+(?:(?:async|virtual|override|sealed|new)\s+)*(?:Task\s*<\s*)?(?:IActionResult|ActionResult|ViewResult|PartialViewResult)(?:\s*>)?\s+(?<name>[A-Za-z_]\w*)\s*\(",
		RegexOptions.Compiled);

	private readonly object _hotReloadLock = new();
	private CancellationTokenSource? _hotReloadCts;
	private bool _isStopped;

	public async Task StartAsync(CancellationToken cancellationToken)
	{
		await ValidateMvcRoutesAsync(cancellationToken);
		OnHotReloadApplied += HandleHotReloadApplied;
	}

	public Task StopAsync(CancellationToken cancellationToken)
	{
		OnHotReloadApplied -= HandleHotReloadApplied;
		lock(_hotReloadLock)
		{
			_isStopped = true;
			_hotReloadCts?.Cancel();
			_hotReloadCts?.Dispose();
			_hotReloadCts = null;
		}
		return Task.CompletedTask;
	}

	private void HandleHotReloadApplied()
	{
		if(configuration.GetStringOrThrow("RerunValidatorsOnHotReload") != "true")
		{
			ClearValidationError(nameof(MvcRouteValidationHostedService));
			return;
		}

		CancellationToken token;
		lock(_hotReloadLock)
		{
			if(_isStopped)
			{
				return;
			}

			_hotReloadCts?.Cancel();
			_hotReloadCts?.Dispose();
			_hotReloadCts = new CancellationTokenSource();
			token = _hotReloadCts.Token;
		}

		_ = Task.Run(async () =>
		{
			try
			{
				// Allow ASP.NET Core's own MetadataUpdateHandler to refresh action descriptors and debounce rapid saves.
				await Task.Delay(250, token);
				await ValidateMvcRoutesAsync(token);
				ClearValidationError(nameof(MvcRouteValidationHostedService));
			}
			catch(OperationCanceledException)
			{
				// Superseded by a newer hot reload or application shutdown.
			}
			catch(Exception ex)
			{
				const string title = "MVC ROUTE VALIDATION FAILED (Hot Reload)";
				WriteHotReloadErrorBanner(title, ex.Message);
				ReportValidationError(nameof(MvcRouteValidationHostedService), title, ex.Message);
			}
		}, token);
	}

	private static void WriteHotReloadErrorBanner(string title, string message)
	{
		const string red = "\x1b[31m";
		const string boldRed = "\x1b[1;31m";
		const string reset = "\x1b[0m";
		var border = new string('=', 72);

		Console.WriteLine(
			$"{Environment.NewLine}" +
			$"{boldRed}{border}{Environment.NewLine}" +
			$"  {title}{Environment.NewLine}" +
			$"{border}{reset}{Environment.NewLine}" +
			$"{red}{message}{reset}{Environment.NewLine}" +
			$"{boldRed}{border}{reset}{Environment.NewLine}");
	}

	private async Task ValidateMvcRoutesAsync(CancellationToken cancellationToken)
	{
		cancellationToken.ThrowIfCancellationRequested();

		var rootDirectory = FindProjectRoot(environment.ContentRootPath);
		if(rootDirectory is null)
		{
			throw new DirectoryNotFoundException(
				$"Could not find a .csproj file by searching upward from '{environment.ContentRootPath}'.");
		}

		var pageLoader = serviceProvider.GetService<PageLoader>();
		var catalog = await ActionCatalog.BuildAsync(actionDescriptorCollectionProvider, pageLoader, cancellationToken);
		var csFiles = EnumerateSourceFiles(rootDirectory, "*.cs").ToList();
		var cshtmlFiles = EnumerateSourceFiles(rootDirectory, "*.cshtml").ToList();
		var viewFiles = new HashSet<string>(
			cshtmlFiles.Select(f => Path.GetRelativePath(rootDirectory, f).Replace('\\', '/')),
			StringComparer.OrdinalIgnoreCase);
		var wwwrootFiles = CollectWwwrootFiles(rootDirectory);

		var colocatedControllers = BuildColocatedControllerMap(csFiles, catalog);
		var viewModels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
		var parsedRazorFiles = new List<ParsedRazorFile>(cshtmlFiles.Count);
		var viewStartLayouts = new Dictionary<string, LayoutAssignment>(StringComparer.OrdinalIgnoreCase);
		var renderedSectionsByFile = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
		var errors = new List<string>();
		int validatedCount = 0;

		foreach(var cshtmlFile in cshtmlFiles)
		{
			cancellationToken.ThrowIfCancellationRequested();
			var relativePath = Path.GetRelativePath(rootDirectory, cshtmlFile).Replace('\\', '/');
			var rawContent = File.ReadAllText(cshtmlFile);
			var strippedRazor = StripRazorAndHtmlComments(rawContent);
			bool hasPageDirective = RazorPageDirectiveRegex.IsMatch(strippedRazor);

			var modelMatch = RazorModelDirectiveRegex.Match(strippedRazor);
			if(modelMatch.Success)
			{
				var declaredModel = modelMatch.Groups["type"].Value.Trim();
				if(!string.IsNullOrEmpty(declaredModel))
				{
					viewModels[relativePath] = declaredModel;
				}
			}

			var viewContext = ResolveViewContext(cshtmlFile, relativePath, hasPageDirective, colocatedControllers, catalog);
			validatedCount += ValidateRazorTags(strippedRazor, relativePath, viewContext, catalog, viewFiles, wwwrootFiles, errors);

			var strippedCSharp = StripCSharpComments(strippedRazor);
			var layoutAssignment = ExtractLayoutAssignment(strippedCSharp);
			var renderedSections = ExtractRenderedSections(strippedCSharp);
			renderedSectionsByFile[relativePath] = renderedSections;

			if(Path.GetFileName(relativePath).Equals("_ViewStart.cshtml", StringComparison.OrdinalIgnoreCase) &&
				layoutAssignment.Kind != LayoutAssignmentKind.None)
			{
				var viewStartDir = Path.GetDirectoryName(relativePath)?.Replace('\\', '/') ?? "";
				viewStartLayouts[viewStartDir] = layoutAssignment;
			}

			parsedRazorFiles.Add(new ParsedRazorFile(relativePath, strippedRazor, viewContext, layoutAssignment));

			validatedCount += ValidateViewTitle(
				strippedCSharp,
				relativePath,
				errors);
			validatedCount += ValidateLayoutAssignments(
				strippedCSharp,
				relativePath,
				viewContext,
				viewFiles,
				errors);
			validatedCount += ValidateCSharpCalls(
				strippedCSharp,
				relativePath,
				isRazorFile: true,
				enclosingControllers: null,
				razorContext: viewContext,
				catalog,
				errors);
			validatedCount += ValidateCSharpPageCalls(
				strippedCSharp,
				relativePath,
				isRazorFile: true,
				enclosingControllers: null,
				enclosingPages: null,
				razorContext: viewContext,
				catalog,
				errors);
		}

		foreach(var razorFile in parsedRazorFiles)
		{
			cancellationToken.ThrowIfCancellationRequested();
			validatedCount += ValidateRazorSections(
				razorFile,
				viewFiles,
				viewStartLayouts,
				renderedSectionsByFile,
				errors);
		}

		foreach(var csFile in csFiles)
		{
			cancellationToken.ThrowIfCancellationRequested();
			if(string.Equals(Path.GetFileName(csFile), nameof(MvcRouteValidationHostedService) + ".cs", StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}

			var relativePath = Path.GetRelativePath(rootDirectory, csFile).Replace('\\', '/');
			var rawContent = File.ReadAllText(csFile);
			var strippedCSharp = StripCSharpComments(rawContent);
			var enclosingControllers = FindEnclosingControllers(strippedCSharp, catalog);
			var enclosingPages = FindEnclosingPageModels(strippedCSharp, catalog);

			validatedCount += ValidateCSharpCalls(
				strippedCSharp,
				relativePath,
				isRazorFile: false,
				enclosingControllers,
				razorContext: null,
				catalog,
				errors);

			validatedCount += ValidateCSharpPageCalls(
				strippedCSharp,
				relativePath,
				isRazorFile: false,
				enclosingControllers,
				enclosingPages,
				razorContext: null,
				catalog,
				errors);

			validatedCount += ValidateViewCalls(
				strippedCSharp,
				relativePath,
				enclosingControllers,
				viewFiles,
				viewModels,
				errors);
		}

		if(errors.Count > 0)
		{
			var message =
				$"Invalid MVC/Razor Pages references detected ({errors.Count}):" +
				Environment.NewLine +
				string.Join(Environment.NewLine, errors.Select(e => $"  - {e}"));

			throw new InvalidOperationException(message);
		}

		logger.Here().Info(
			"MVC/Razor Pages route validation passed: checked {ValidatedCount} literal references across {CsCount} .cs and {CshtmlCount} .cshtml files.",
			validatedCount,
			csFiles.Count,
			cshtmlFiles.Count);
	}

	private static Dictionary<string, ControllerIdentity> BuildColocatedControllerMap(
		List<string> csFiles,
		ActionCatalog catalog)
	{
		var map = new Dictionary<string, ControllerIdentity>(StringComparer.OrdinalIgnoreCase);

		foreach(var csFile in csFiles)
		{
			var directory = Path.GetDirectoryName(csFile);
			if(string.IsNullOrEmpty(directory))
			{
				continue;
			}

			// Only consider controllers located inside a Views folder (co-located with views).
			var normalizedDir = directory.Replace('\\', '/');
			if(!normalizedDir.Contains("/Views/", StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}

			var stripped = StripCSharpComments(File.ReadAllText(csFile));
			var controllers = FindEnclosingControllers(stripped, catalog);
			if(controllers.Count > 0)
			{
				map[Path.GetFullPath(directory)] = controllers[0].Identity;
			}
		}

		return map;
	}

	private static ViewContext ResolveViewContext(
		string fullPath,
		string relativePath,
		bool hasPageDirective,
		Dictionary<string, ControllerIdentity> colocatedControllers,
		ActionCatalog catalog)
	{
		if(catalog.TryGetPageByRelativePath(relativePath, out var pageIdentity))
		{
			return new ViewContext(pageIdentity.Area, null, pageIdentity.ViewEnginePath, IsRazorPage: true);
		}

		var directory = Path.GetDirectoryName(fullPath);
		if(!string.IsNullOrEmpty(directory) &&
			colocatedControllers.TryGetValue(Path.GetFullPath(directory), out var colocated))
		{
			return new ViewContext(colocated.Area, colocated.Controller);
		}

		var segments = relativePath.Split('/', StringSplitOptions.RemoveEmptyEntries);

		// Areas/<Area>/Pages/...
		if(segments.Length >= 3 &&
			segments[0].Equals("Areas", StringComparison.OrdinalIgnoreCase) &&
			segments[2].Equals("Pages", StringComparison.OrdinalIgnoreCase))
		{
			var area = segments[1];
			string? pagePath = hasPageDirective
				? BuildPagePathFromSegments(segments, 3)
				: null;
			return new ViewContext(area, null, pagePath, IsRazorPage: true);
		}

		// Pages/...
		if(segments.Length >= 2 &&
			segments[0].Equals("Pages", StringComparison.OrdinalIgnoreCase))
		{
			string? pagePath = hasPageDirective
				? BuildPagePathFromSegments(segments, 1)
				: null;
			return new ViewContext("", null, pagePath, IsRazorPage: true);
		}

		// Areas/<Area>/Views/<Controller>/...
		if(segments.Length >= 4 &&
			segments[0].Equals("Areas", StringComparison.OrdinalIgnoreCase) &&
			segments[2].Equals("Views", StringComparison.OrdinalIgnoreCase))
		{
			var area = segments[1];
			var folder = segments[3];
			var controller = folder.Equals("Shared", StringComparison.OrdinalIgnoreCase) || folder.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase)
				? null
				: folder;
			return new ViewContext(area, controller);
		}

		// Areas/<Area>/... (e.g. Areas/V2/Views/_ViewStart.cshtml)
		if(segments.Length >= 2 &&
			segments[0].Equals("Areas", StringComparison.OrdinalIgnoreCase))
		{
			return new ViewContext(segments[1], null);
		}

		// Views/<Controller>/...
		if(segments.Length >= 3 &&
			segments[0].Equals("Views", StringComparison.OrdinalIgnoreCase))
		{
			var folder = segments[1];
			var controller = folder.Equals("Shared", StringComparison.OrdinalIgnoreCase) || folder.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase)
				? null
				: folder;
			return new ViewContext("", controller);
		}

		return new ViewContext("", null, IsRazorPage: hasPageDirective);
	}

	private static string? BuildPagePathFromSegments(string[] segments, int startIndex)
	{
		if(startIndex >= segments.Length)
		{
			return null;
		}

		var pageSegments = segments[startIndex..].ToArray();
		var last = pageSegments[^1];
		if(last.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase))
		{
			pageSegments[^1] = last[..^".cshtml".Length];
		}

		return "/" + string.Join('/', pageSegments);
	}

	private static int ValidateRazorTags(
		string content,
		string relativePath,
		ViewContext viewContext,
		ActionCatalog catalog,
		HashSet<string> viewFiles,
		HashSet<string> wwwrootFiles,
		List<string> errors)
	{
		int validated = 0;
		int i = 0;
		int length = content.Length;
		var currentViewDir = Path.GetDirectoryName(relativePath)?.Replace('\\', '/');

		while(i < length)
		{
			if(content[i] != '<')
			{
				i++;
				continue;
			}

			// Skip closing tags, directives, comments, and non-tag '<' (e.g., C# comparisons).
			if(i + 1 >= length || !IsTagNameStart(content[i + 1]))
			{
				i++;
				continue;
			}

			int tagStart = i;
			i++;
			int nameStart = i;
			while(i < length && IsTagNameChar(content[i]))
			{
				i++;
			}

			var tagName = content[nameStart..i];
			var attributes = new List<HtmlAttribute>();

			while(i < length)
			{
				SkipWhitespace(content, ref i);
				if(i >= length)
				{
					break;
				}

				if(content[i] == '>')
				{
					i++;
					break;
				}

				if(content[i] == '/' && i + 1 < length && content[i + 1] == '>')
				{
					i += 2;
					break;
				}

				// If we encounter an unexpected '<', abort this tag parse (likely C# generic/comparison).
				if(content[i] == '<')
				{
					break;
				}

				int attrNameStart = i;
				while(i < length && !char.IsWhiteSpace(content[i]) && content[i] != '=' && content[i] != '>' && content[i] != '/' && content[i] != '<')
				{
					i++;
				}

				if(i == attrNameStart)
				{
					i++;
					continue;
				}

				var attrName = content[attrNameStart..i];
				int attrLine = GetLineNumber(content, attrNameStart);
				SkipWhitespace(content, ref i);

				string? attrValue = null;
				if(i < length && content[i] == '=')
				{
					i++;
					SkipWhitespace(content, ref i);

					if(i < length && (content[i] == '"' || content[i] == '\''))
					{
						char quote = content[i];
						i++;
						int valStart = i;
						while(i < length && content[i] != quote)
						{
							i++;
						}

						attrValue = content[valStart..Math.Min(i, length)];
						if(i < length && content[i] == quote)
						{
							i++;
						}
					}
					else
					{
						int valStart = i;
						while(i < length && !char.IsWhiteSpace(content[i]) && content[i] != '>' && content[i] != '/')
						{
							i++;
						}

						attrValue = content[valStart..i];
					}
				}

				attributes.Add(new HtmlAttribute(attrName, attrValue, attrLine));
			}

			// Skip <script> and <style> bodies so JS/CSS isn't parsed as HTML tags.
			if(tagName.Equals("script", StringComparison.OrdinalIgnoreCase) ||
				tagName.Equals("style", StringComparison.OrdinalIgnoreCase))
			{
				var closingTag = $"</{tagName}";
				int closeIdx = content.IndexOf(closingTag, i, StringComparison.OrdinalIgnoreCase);
				if(closeIdx >= 0)
				{
					int closeEnd = content.IndexOf('>', closeIdx);
					i = closeEnd >= 0 ? closeEnd + 1 : length;
				}
			}

			if(attributes.Count == 0)
			{
				continue;
			}

			// 1. Check for typos on asp-* attributes (e.g., asp-actions, asp-controllers).
			foreach(var attr in attributes)
			{
				if(TryDetectAspAttributeTypo(attr.Name, out var suggested))
				{
					errors.Add($"{relativePath}:{attr.Line}: Possible tag helper typo '{attr.Name}' on <{tagName}>. Did you mean '{suggested}'?");
				}
			}

			// 1b. Validate <partial name="..." /> tag helper.
			if(tagName.Equals("partial", StringComparison.OrdinalIgnoreCase))
			{
				var nameAttr = attributes.FirstOrDefault(a => a.Name.Equals("name", StringComparison.OrdinalIgnoreCase));
				var nameVal = ClassifyRazorAttributeValue(nameAttr?.Value);
				if(nameVal.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(nameVal.LiteralValue))
				{
					validated++;
					var partialName = nameVal.LiteralValue;
					var partialLine = nameAttr?.Line ?? GetLineNumber(content, tagStart);

					if(!PartialExists(partialName, viewContext, currentViewDir, viewFiles, out var searchedLocations))
					{
						var availablePartials = GetAvailablePartials(viewContext, currentViewDir, viewFiles);
						var availableHint = availablePartials.Count > 0
							? $" Available partials: [{string.Join(", ", availablePartials)}]."
							: "";

						errors.Add(
							$"{relativePath}:{partialLine}: <partial name=\"{partialName}\" /> — Partial view '{partialName}' was not found. " +
							$"Searched: [{string.Join(", ", searchedLocations)}].{availableHint}");
					}
				}
			}

			// 1c. Validate static asset paths (~/...) against wwwroot.
			foreach(var attr in attributes)
			{
				bool isStaticAssetAttr =
					(attr.Name.Equals("href", StringComparison.OrdinalIgnoreCase) && tagName.Equals("link", StringComparison.OrdinalIgnoreCase)) ||
					(attr.Name.Equals("src", StringComparison.OrdinalIgnoreCase) && !tagName.Equals("iframe", StringComparison.OrdinalIgnoreCase));

				if(!isStaticAssetAttr)
				{
					continue;
				}

				var assetVal = ClassifyRazorAttributeValue(attr.Value);
				if(assetVal.Kind != ValueKind.Literal ||
					string.IsNullOrWhiteSpace(assetVal.LiteralValue) ||
					!assetVal.LiteralValue.StartsWith("~/", StringComparison.Ordinal))
				{
					continue;
				}

				var assetPath = assetVal.LiteralValue[2..];
				int queryOrHashIdx = assetPath.IndexOfAny(['?', '#']);
				if(queryOrHashIdx >= 0)
				{
					assetPath = assetPath[..queryOrHashIdx];
				}

				assetPath = NormalizeRelativePath(assetPath);
				if(string.IsNullOrEmpty(assetPath))
				{
					continue;
				}

				validated++;
				if(!wwwrootFiles.Contains(assetPath))
				{
					errors.Add(
						$"{relativePath}:{attr.Line}: <{tagName} {attr.Name}=\"{assetVal.LiteralValue}\"> — Static asset 'wwwroot/{assetPath}' was not found.");
				}
			}

			// 2. Extract MVC and Razor Pages routing attributes.
			var actionAttr = attributes.FirstOrDefault(a => a.Name.Equals("asp-action", StringComparison.OrdinalIgnoreCase));
			var controllerAttr = attributes.FirstOrDefault(a => a.Name.Equals("asp-controller", StringComparison.OrdinalIgnoreCase));
			var pageAttr = attributes.FirstOrDefault(a => a.Name.Equals("asp-page", StringComparison.OrdinalIgnoreCase));
			var pageHandlerAttr = attributes.FirstOrDefault(a => a.Name.Equals("asp-page-handler", StringComparison.OrdinalIgnoreCase));
			var areaAttr = attributes.FirstOrDefault(a => a.Name.Equals("asp-area", StringComparison.OrdinalIgnoreCase))
				?? attributes.FirstOrDefault(a => a.Name.Equals("asp-route-area", StringComparison.OrdinalIgnoreCase));

			// 2a. Flag conflicting asp-page + asp-action/asp-controller combinations (throws at runtime in ASP.NET Core).
			if((pageAttr is not null || pageHandlerAttr is not null) &&
				(actionAttr is not null || controllerAttr is not null))
			{
				validated++;
				int conflictLine = pageAttr?.Line ?? pageHandlerAttr?.Line ?? GetLineNumber(content, tagStart);
				errors.Add(
					$"{relativePath}:{conflictLine}: <{tagName}> cannot combine Razor Page attributes ('asp-page'/'asp-page-handler') with MVC attributes ('asp-action'/'asp-controller').");
				continue;
			}

			var areaVal = ClassifyRazorAttributeValue(areaAttr?.Value);
			var areaTarget = areaVal.Kind switch
			{
				ValueKind.Missing => AreaTarget.Exact(viewContext.Area),
				ValueKind.Literal => AreaTarget.Exact(areaVal.LiteralValue!),
				_ => AreaTarget.Any()
			};

			// 2b. Validate Razor Pages routing attributes (asp-page / asp-page-handler).
			if(pageAttr is not null || pageHandlerAttr is not null)
			{
				var pageVal = ClassifyRazorAttributeValue(pageAttr?.Value);
				var handlerVal = ClassifyRazorAttributeValue(pageHandlerAttr?.Value);
				int pageLine = pageAttr?.Line ?? pageHandlerAttr?.Line ?? GetLineNumber(content, tagStart);

				string? resolvedPagePath = null;
				if(pageVal.Kind == ValueKind.Literal)
				{
					var ambientPageForRelative = !areaTarget.IsAny &&
						string.Equals(areaTarget.Name, viewContext.Area, StringComparison.OrdinalIgnoreCase)
							? viewContext.PagePath
							: null;
					resolvedPagePath = ResolvePagePath(pageVal.LiteralValue, ambientPageForRelative);
				}
				else if(pageVal.Kind == ValueKind.Missing)
				{
					if(!areaTarget.IsAny &&
						string.Equals(areaTarget.Name, viewContext.Area, StringComparison.OrdinalIgnoreCase))
					{
						resolvedPagePath = viewContext.PagePath;
					}
				}

				if(!string.IsNullOrEmpty(resolvedPagePath))
				{
					string? literalHandler = handlerVal.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(handlerVal.LiteralValue)
						? handlerVal.LiteralValue
						: null;

					var snippet = pageAttr is not null
						? $"<{tagName} asp-page=\"{pageAttr.Value}\">"
						: $"<{tagName} asp-page-handler=\"{pageHandlerAttr?.Value}\">";

					validated++;
					ValidatePageTarget(
						relativePath,
						pageLine,
						snippet,
						areaTarget,
						resolvedPagePath,
						literalHandler,
						catalog,
						errors);

					if(handlerVal.Kind != ValueKind.Skipped)
					{
						validated += ValidateAspPageRouteParameters(
							attributes,
							tagName,
							relativePath,
							areaTarget,
							resolvedPagePath,
							literalHandler,
							catalog,
							errors);
					}
				}

				continue;
			}

			if(actionAttr is null && controllerAttr is null)
			{
				continue;
			}

			var actionVal = ClassifyRazorAttributeValue(actionAttr?.Value);
			var controllerVal = ClassifyRazorAttributeValue(controllerAttr?.Value);

			ControllerTarget controllerTarget = controllerVal.Kind switch
			{
				ValueKind.Literal when !string.IsNullOrWhiteSpace(controllerVal.LiteralValue) => ControllerTarget.Exact(controllerVal.LiteralValue),
				ValueKind.Skipped => ControllerTarget.Skipped(),
				_ => viewContext.Controller is not null
					? ControllerTarget.Exact(viewContext.Controller)
					: ControllerTarget.AnyInArea()
			};

			int line = actionAttr?.Line ?? controllerAttr?.Line ?? GetLineNumber(content, tagStart);

			bool hasExplicitAction = actionVal.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(actionVal.LiteralValue);
			bool hasExplicitController = controllerVal.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(controllerVal.LiteralValue);
			var mvcAreaTarget = hasExplicitAction && hasExplicitController && areaVal.Kind == ValueKind.Missing
				? AreaTarget.Any()
				: areaTarget;

			if(hasExplicitAction)
			{
				if(controllerTarget.Kind == ControllerTargetKind.Skipped)
				{
					continue;
				}

				validated++;
				ValidateTarget(
					relativePath,
					line,
					$"<{tagName} asp-action=\"{actionVal.LiteralValue}\">",
					mvcAreaTarget,
					controllerTarget,
					actionVal.LiteralValue!,
					catalog,
					errors);

				// 3. Validate asp-route-<param> names against target action parameters.
				if(controllerTarget.Kind == ControllerTargetKind.Exact)
				{
					validated += ValidateAspRouteParameters(
						attributes,
						tagName,
						relativePath,
						mvcAreaTarget,
						controllerTarget.Name!,
						actionVal.LiteralValue!,
						catalog,
						errors);
				}
			}
			else if(controllerTarget.Kind == ControllerTargetKind.Exact && controllerVal.Kind == ValueKind.Literal)
			{
				// Controller-only literal (or action was skipped via nameof/dynamic): still validate the controller exists!
				validated++;
				ValidateControllerOnly(
					relativePath,
					line,
					$"<{tagName} asp-controller=\"{controllerTarget.Name}\">",
					areaTarget,
					controllerTarget.Name!,
					catalog,
					errors);
			}
		}

		return validated;
	}

	private static int ValidateAspRouteParameters(
		List<HtmlAttribute> attributes,
		string tagName,
		string relativePath,
		AreaTarget areaTarget,
		string controllerName,
		string actionName,
		ActionCatalog catalog,
		List<string> errors)
	{
		int validated = 0;

		foreach(var attr in attributes)
		{
			if(!attr.Name.StartsWith("asp-route-", StringComparison.OrdinalIgnoreCase) ||
				attr.Name.Equals("asp-route-area", StringComparison.OrdinalIgnoreCase) ||
				attr.Name.Equals("asp-route-areas", StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}

			var paramName = attr.Name["asp-route-".Length..];
			if(string.IsNullOrWhiteSpace(paramName))
			{
				continue;
			}

			if(areaTarget.IsAny)
			{
				var matchingAreas = catalog.GetAreasForController(controllerName)
					.Where(a => catalog.ActionExists(a, controllerName, actionName))
					.ToList();
				if(matchingAreas.Count == 0)
				{
					continue;
				}

				validated++;
				if(!matchingAreas.Any(a => catalog.ActionAcceptsRouteParameter(a, controllerName, actionName, paramName)))
				{
					var available = matchingAreas
						.SelectMany(a => catalog.GetActionParameters(a, controllerName, actionName))
						.Distinct(StringComparer.OrdinalIgnoreCase)
						.OrderBy(p => p, StringComparer.OrdinalIgnoreCase);
					errors.Add(
						$"{relativePath}:{attr.Line}: <{tagName} {attr.Name}=\"{attr.Value}\"> — Parameter '{paramName}' does not match any parameter on action '{actionName}' of controller '{controllerName}'. " +
						$"Available parameters: [{string.Join(", ", available)}].");
				}

				continue;
			}

			var areaName = areaTarget.Name!;
			if(!catalog.ActionExists(areaName, controllerName, actionName))
			{
				continue;
			}

			validated++;
			if(!catalog.ActionAcceptsRouteParameter(areaName, controllerName, actionName, paramName))
			{
				var available = catalog.GetActionParameters(areaName, controllerName, actionName)
					.OrderBy(p => p, StringComparer.OrdinalIgnoreCase);
				errors.Add(
					$"{relativePath}:{attr.Line}: <{tagName} {attr.Name}=\"{attr.Value}\"> — Parameter '{paramName}' does not match any parameter on action '{actionName}' of controller '{controllerName}' ({FormatArea(areaName)}). " +
					$"Available parameters: [{string.Join(", ", available)}].");
			}
		}

		return validated;
	}

	private static int ValidateAspPageRouteParameters(
		List<HtmlAttribute> attributes,
		string tagName,
		string relativePath,
		AreaTarget areaTarget,
		string pagePath,
		string? handlerName,
		ActionCatalog catalog,
		List<string> errors)
	{
		int validated = 0;

		foreach(var attr in attributes)
		{
			if(!attr.Name.StartsWith("asp-route-", StringComparison.OrdinalIgnoreCase) ||
				attr.Name.Equals("asp-route-area", StringComparison.OrdinalIgnoreCase) ||
				attr.Name.Equals("asp-route-areas", StringComparison.OrdinalIgnoreCase) ||
				attr.Name.Equals("asp-route-handler", StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}

			var paramName = attr.Name["asp-route-".Length..];
			if(string.IsNullOrWhiteSpace(paramName))
			{
				continue;
			}

			if(areaTarget.IsAny)
			{
				var matchingAreas = catalog.GetAreasForPage(pagePath)
					.Where(a => catalog.PageHasCompiledMetadata(a, pagePath))
					.ToList();
				if(matchingAreas.Count == 0)
				{
					continue;
				}

				validated++;
				if(!matchingAreas.Any(a => catalog.PageAcceptsRouteParameter(a, pagePath, handlerName, paramName)))
				{
					var available = matchingAreas
						.SelectMany(a => catalog.GetPageParameters(a, pagePath, handlerName))
						.Distinct(StringComparer.OrdinalIgnoreCase)
						.OrderBy(p => p, StringComparer.OrdinalIgnoreCase);
					var handlerDesc = string.IsNullOrEmpty(handlerName) ? "" : $" (handler '{handlerName}')";
					errors.Add(
						$"{relativePath}:{attr.Line}: <{tagName} {attr.Name}=\"{attr.Value}\"> — Parameter '{paramName}' does not match any route, handler, or bound parameter on Razor Page '{pagePath}'{handlerDesc}. " +
						$"Available parameters: [{string.Join(", ", available)}].");
				}

				continue;
			}

			var areaName = areaTarget.Name!;
			if(!catalog.PageExists(areaName, pagePath) || !catalog.PageHasCompiledMetadata(areaName, pagePath))
			{
				continue;
			}

			if(!string.IsNullOrEmpty(handlerName) && !catalog.PageHandlerExists(areaName, pagePath, handlerName))
			{
				continue;
			}

			validated++;
			if(!catalog.PageAcceptsRouteParameter(areaName, pagePath, handlerName, paramName))
			{
				var available = catalog.GetPageParameters(areaName, pagePath, handlerName)
					.OrderBy(p => p, StringComparer.OrdinalIgnoreCase);
				var handlerDesc = string.IsNullOrEmpty(handlerName) ? "" : $" (handler '{handlerName}')";
				errors.Add(
					$"{relativePath}:{attr.Line}: <{tagName} {attr.Name}=\"{attr.Value}\"> — Parameter '{paramName}' does not match any route, handler, or bound parameter on Razor Page '{pagePath}'{handlerDesc} ({FormatArea(areaName)}). " +
					$"Available parameters: [{string.Join(", ", available)}].");
			}
		}

		return validated;
	}

	private static LayoutAssignment ExtractLayoutAssignment(string strippedCSharp)
	{
		LayoutAssignment result = LayoutAssignment.None();

		foreach(Match match in RazorLayoutAssignmentRegex.Matches(strippedCSharp))
		{
			var expr = match.Groups["expr"].Value.Trim();
			if(IsExplicitNull(expr))
			{
				result = LayoutAssignment.Null();
				continue;
			}

			var layoutVal = ClassifyCSharpValue(expr);
			if(layoutVal.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(layoutVal.LiteralValue))
			{
				result = LayoutAssignment.Literal(layoutVal.LiteralValue);
			}
			else
			{
				result = LayoutAssignment.Dynamic();
			}
		}

		return result;
	}

	private static HashSet<string> ExtractRenderedSections(string strippedCSharp)
	{
		var sections = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
		foreach(Match match in RazorRenderSectionRegex.Matches(strippedCSharp))
		{
			var name = match.Groups["name"].Value.Trim();
			if(!string.IsNullOrEmpty(name))
			{
				sections.Add(name);
			}
		}
		return sections;
	}

	private static int ValidateRazorSections(
		ParsedRazorFile razorFile,
		HashSet<string> viewFiles,
		Dictionary<string, LayoutAssignment> viewStartLayouts,
		Dictionary<string, HashSet<string>> renderedSectionsByFile,
		List<string> errors)
	{
		var sectionMatches = RazorSectionDirectiveRegex.Matches(razorFile.StrippedRazor);
		if(sectionMatches.Count == 0)
		{
			return 0;
		}

		var currentViewDir = Path.GetDirectoryName(razorFile.RelativePath)?.Replace('\\', '/') ?? "";
		var effectiveLayout = razorFile.LayoutAssignment;

		if(effectiveLayout.Kind == LayoutAssignmentKind.None)
		{
			var fileName = Path.GetFileNameWithoutExtension(razorFile.RelativePath);
			bool isLayoutFile = !string.IsNullOrEmpty(fileName) &&
				fileName.StartsWith('_') &&
				fileName.EndsWith("Layout", StringComparison.OrdinalIgnoreCase);

			if(!isLayoutFile)
			{
				effectiveLayout = FindInheritedViewStartLayout(currentViewDir, viewStartLayouts);
			}
		}

		if(effectiveLayout.Kind == LayoutAssignmentKind.Dynamic || effectiveLayout.Kind == LayoutAssignmentKind.None)
		{
			return 0;
		}

		int validated = 0;

		if(effectiveLayout.Kind == LayoutAssignmentKind.Null)
		{
			foreach(Match match in sectionMatches)
			{
				validated++;
				var sectionName = match.Groups["name"].Value;
				int line = GetLineNumber(razorFile.StrippedRazor, match.Index);
				errors.Add(
					$"{razorFile.RelativePath}:{line}: @section {sectionName} — View sets Layout = null, so section '{sectionName}' will not be rendered.");
			}
			return validated;
		}

		if(!TryResolvePartialPath(
			effectiveLayout.LayoutName!,
			razorFile.ViewContext,
			currentViewDir,
			viewFiles,
			out _,
			out var resolvedLayoutPath) ||
			resolvedLayoutPath is null)
		{
			// Missing layout is already reported by ValidateLayoutAssignments.
			return 0;
		}

		renderedSectionsByFile.TryGetValue(resolvedLayoutPath, out var layoutSections);
		layoutSections ??= new HashSet<string>(StringComparer.OrdinalIgnoreCase);

		foreach(Match match in sectionMatches)
		{
			validated++;
			var sectionName = match.Groups["name"].Value;
			if(!layoutSections.Contains(sectionName))
			{
				int line = GetLineNumber(razorFile.StrippedRazor, match.Index);
				var available = layoutSections.OrderBy(s => s, StringComparer.OrdinalIgnoreCase);
				errors.Add(
					$"{razorFile.RelativePath}:{line}: @section {sectionName} — Section '{sectionName}' is not rendered by layout '{resolvedLayoutPath}'. " +
					$"Available sections: [{string.Join(", ", available)}].");
			}
		}

		return validated;
	}

	private static LayoutAssignment FindInheritedViewStartLayout(
		string startDir,
		Dictionary<string, LayoutAssignment> viewStartLayouts)
	{
		var current = NormalizeRelativePath(startDir);
		while(true)
		{
			if(viewStartLayouts.TryGetValue(current, out var assignment))
			{
				return assignment;
			}

			if(string.IsNullOrEmpty(current))
			{
				break;
			}

			int lastSlash = current.LastIndexOf('/');
			current = lastSlash >= 0 ? current[..lastSlash] : "";
		}

		return LayoutAssignment.None();
	}

	private static HashSet<string> CollectWwwrootFiles(string rootDirectory)
	{
		var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
		var wwwrootDir = Path.Combine(rootDirectory, "wwwroot");
		if(!Directory.Exists(wwwrootDir))
		{
			return files;
		}

		foreach(var file in Directory.EnumerateFiles(wwwrootDir, "*", SearchOption.AllDirectories))
		{
			var rel = Path.GetRelativePath(wwwrootDir, file).Replace('\\', '/');
			files.Add(rel);
		}

		return files;
	}

	private static int ValidateViewTitle(
		string content,
		string relativePath,
		List<string> errors)
	{
		if(!IsFullViewFile(relativePath))
		{
			return 0;
		}

		if(!RazorTitleAssignmentRegex.IsMatch(content))
		{
			errors.Add($"{relativePath}:1: View does not set ViewData[\"Title\"].");
		}

		return 1;
	}

	private static bool IsFullViewFile(string relativePath)
	{
		var fileName = Path.GetFileNameWithoutExtension(relativePath);
		if(string.IsNullOrEmpty(fileName) || fileName.StartsWith('_'))
		{
			return false;
		}

		var segments = relativePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
		for(int i = 0; i < segments.Length - 1; i++)
		{
			if(segments[i].Equals("EditorTemplates", StringComparison.OrdinalIgnoreCase) ||
				segments[i].Equals("DisplayTemplates", StringComparison.OrdinalIgnoreCase) ||
				segments[i].Equals("Components", StringComparison.OrdinalIgnoreCase))
			{
				return false;
			}
		}

		return true;
	}

	private static int ValidateLayoutAssignments(
		string content,
		string relativePath,
		ViewContext viewContext,
		HashSet<string> viewFiles,
		List<string> errors)
	{
		int validated = 0;
		var currentViewDir = Path.GetDirectoryName(relativePath)?.Replace('\\', '/');

		foreach(Match match in RazorLayoutAssignmentRegex.Matches(content))
		{
			var layoutVal = ClassifyCSharpValue(match.Groups["expr"].Value);
			if(layoutVal.Kind != ValueKind.Literal || string.IsNullOrWhiteSpace(layoutVal.LiteralValue))
			{
				continue;
			}

			validated++;
			var layoutName = layoutVal.LiteralValue;
			int line = GetLineNumber(content, match.Index);

			if(!PartialExists(layoutName, viewContext, currentViewDir, viewFiles, out var searchedLocations))
			{
				var availableLayouts = GetAvailableLayouts(viewContext, currentViewDir, viewFiles);
				var availableHint = availableLayouts.Count > 0
					? $" Available layouts: [{string.Join(", ", availableLayouts)}]."
					: "";

				errors.Add(
					$"{relativePath}:{line}: Layout = \"{layoutName}\" — Layout view '{layoutName}' was not found. " +
					$"Searched: [{string.Join(", ", searchedLocations)}].{availableHint}");
			}
		}

		return validated;
	}

	private static int ValidateCSharpCalls(
		string content,
		string relativePath,
		bool isRazorFile,
		List<EnclosingControllerSpan>? enclosingControllers,
		ViewContext? razorContext,
		ActionCatalog catalog,
		List<string> errors)
	{
		int validated = 0;

		foreach(Match match in CSharpRouteCallRegex.Matches(content))
		{
			var methodName = match.Groups["ctor"].Success
				? "RedirectToActionResult"
				: Regex.Replace(match.Groups["target"].Value, @"\s+", "");

			int openParenIndex = match.Index + match.Length - 1;
			if(!TryExtractArgumentList(content, openParenIndex, out var rawArgs))
			{
				continue;
			}

			if(rawArgs.Count == 0)
			{
				continue;
			}

			int line = GetLineNumber(content, match.Index);
			var enclosing = FindEnclosingControllerAt(enclosingControllers, match.Index);

			string? ambientArea = isRazorFile ? razorContext?.Area : enclosing?.Area;
			string? ambientController = isRazorFile ? razorContext?.Controller : enclosing?.Controller;

			var parsed = ParseCallArguments(methodName, rawArgs);
			if(parsed is null)
			{
				continue;
			}

			bool hasExplicitAction = parsed.Action.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(parsed.Action.LiteralValue);
			bool hasExplicitController = parsed.Controller.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(parsed.Controller.LiteralValue);

			var areaTarget = parsed.Area.Kind switch
			{
				ValueKind.Literal => AreaTarget.Exact(parsed.Area.LiteralValue!),
				ValueKind.Skipped => AreaTarget.Any(),
				_ when hasExplicitAction && hasExplicitController => AreaTarget.Any(),
				_ => ambientArea is not null ? AreaTarget.Exact(ambientArea) : AreaTarget.Any()
			};

			ControllerTarget controllerTarget = parsed.Controller.Kind switch
			{
				ValueKind.Literal when !string.IsNullOrWhiteSpace(parsed.Controller.LiteralValue) => ControllerTarget.Exact(parsed.Controller.LiteralValue),
				ValueKind.Skipped => ControllerTarget.Skipped(),
				_ => ambientController is not null
					? ControllerTarget.Exact(ambientController)
					: ControllerTarget.AnyInArea()
			};

			if(hasExplicitAction)
			{
				if(controllerTarget.Kind == ControllerTargetKind.Skipped)
				{
					continue;
				}

				validated++;
				ValidateTarget(
					relativePath,
					line,
					$"{methodName}(...)",
					areaTarget,
					controllerTarget,
					parsed.Action.LiteralValue!,
					catalog,
					errors);
			}
			else if(controllerTarget.Kind == ControllerTargetKind.Exact && parsed.Controller.Kind == ValueKind.Literal)
			{
				validated++;
				ValidateControllerOnly(
					relativePath,
					line,
					$"{methodName}(...)",
					areaTarget,
					controllerTarget.Name!,
					catalog,
					errors);
			}
		}

		return validated;
	}

	private static int ValidateCSharpPageCalls(
		string content,
		string relativePath,
		bool isRazorFile,
		List<EnclosingControllerSpan>? enclosingControllers,
		List<EnclosingPageSpan>? enclosingPages,
		ViewContext? razorContext,
		ActionCatalog catalog,
		List<string> errors)
	{
		int validated = 0;

		foreach(Match match in CSharpPageRouteCallRegex.Matches(content))
		{
			var methodName = match.Groups["ctor"].Success
				? "RedirectToPageResult"
				: Regex.Replace(match.Groups["target"].Value, @"\s+", "");

			int openParenIndex = match.Index + match.Length - 1;
			if(!TryExtractArgumentList(content, openParenIndex, out var rawArgs))
			{
				continue;
			}

			if(rawArgs.Count == 0)
			{
				continue;
			}

			var parsed = ParsePageCallArguments(methodName, rawArgs);
			if(parsed is null)
			{
				continue;
			}

			int line = GetLineNumber(content, match.Index);
			var enclosingPage = FindEnclosingPageAt(enclosingPages, match.Index);
			var enclosingController = FindEnclosingControllerAt(enclosingControllers, match.Index);

			string? ambientArea = isRazorFile
				? razorContext?.Area
				: enclosingPage?.Area ?? enclosingController?.Area;
			string? ambientPagePath = isRazorFile
				? razorContext?.PagePath
				: enclosingPage?.ViewEnginePath;

			var areaTarget = parsed.Area.Kind switch
			{
				ValueKind.Literal => AreaTarget.Exact(parsed.Area.LiteralValue!),
				ValueKind.Skipped => AreaTarget.Any(),
				_ => ambientArea is not null ? AreaTarget.Exact(ambientArea) : AreaTarget.Any()
			};

			string? resolvedPagePath = null;
			if(parsed.Page.Kind == ValueKind.Literal)
			{
				var ambientPageForRelative = !areaTarget.IsAny &&
					ambientArea is not null &&
					string.Equals(areaTarget.Name, ambientArea, StringComparison.OrdinalIgnoreCase)
						? ambientPagePath
						: null;
				resolvedPagePath = ResolvePagePath(parsed.Page.LiteralValue, ambientPageForRelative);
			}
			else if(parsed.Page.Kind == ValueKind.Missing)
			{
				if(!areaTarget.IsAny &&
					ambientArea is not null &&
					string.Equals(areaTarget.Name, ambientArea, StringComparison.OrdinalIgnoreCase))
				{
					resolvedPagePath = ambientPagePath;
				}
			}

			if(string.IsNullOrEmpty(resolvedPagePath))
			{
				continue;
			}

			string? literalHandler = parsed.Handler.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(parsed.Handler.LiteralValue)
				? parsed.Handler.LiteralValue
				: null;

			validated++;
			ValidatePageTarget(
				relativePath,
				line,
				$"{methodName}(...)",
				areaTarget,
				resolvedPagePath,
				literalHandler,
				catalog,
				errors);
		}

		return validated;
	}

	private static ParsedPageCall? ParsePageCallArguments(string methodName, List<string> rawArgs)
	{
		var args = rawArgs.Select(ParseNamedArgument).ToList();

		int pagePos;
		int handlerPos;
		int routeValuesPos;

		switch(methodName)
		{
			case "GetPathByPage":
			case "GetUriByPage":
				bool firstLooksLikeHttpContext = args.Count > 0 &&
					args[0].Name is null &&
					ClassifyCSharpValue(args[0].Expression).Kind == ValueKind.Skipped &&
					!args[0].Expression.Contains("nameof", StringComparison.Ordinal);
				pagePos = firstLooksLikeHttpContext ? 1 : 0;
				handlerPos = pagePos + 1;
				routeValuesPos = pagePos + 2;
				break;

			default:
				// RedirectToPage*, RedirectToPageResult, Url.Page, Url.PageLink
				pagePos = 0;
				handlerPos = 1;
				routeValuesPos = 2;
				break;
		}

		var pageArg = FindArgument(args, pagePos, "pageName", "page");
		var handlerArg = FindArgument(args, handlerPos, "pageHandler", "handler");
		var routeValuesArg = FindArgument(args, routeValuesPos, "routeValues", "values");

		// Handle RedirectToPage(new { id }) where 1st positional arg is routeValues, not pageName.
		if(pageArg is not null &&
			pageArg.Name is null &&
			IsLikelyRouteValuesOrObjectExpression(pageArg.Expression))
		{
			routeValuesArg ??= pageArg;
			pageArg = null;
		}

		// Handle RedirectToPage("/Index", new { id }) where 2nd positional arg is routeValues, not pageHandler.
		if(handlerArg is not null &&
			handlerArg.Name is null &&
			IsLikelyRouteValuesOrObjectExpression(handlerArg.Expression))
		{
			routeValuesArg ??= handlerArg;
			handlerArg = null;
		}

		var pageVal = pageArg is null ? ClassifiedValue.Missing() : ClassifyCSharpValue(pageArg.Expression);
		var handlerVal = handlerArg is null ? ClassifiedValue.Missing() : ClassifyCSharpValue(handlerArg.Expression);
		var areaVal = routeValuesArg is null ? ClassifiedValue.Missing() : ExtractAreaFromRouteValues(routeValuesArg.Expression);

		if(pageVal.Kind == ValueKind.Missing && handlerVal.Kind == ValueKind.Missing)
		{
			return null;
		}

		return new ParsedPageCall(pageVal, handlerVal, areaVal);
	}

	private static int ValidateViewCalls(
		string content,
		string relativePath,
		List<EnclosingControllerSpan> enclosingControllers,
		HashSet<string> viewFiles,
		Dictionary<string, string> viewModels,
		List<string> errors)
	{
		if(enclosingControllers.Count == 0)
		{
			return 0;
		}

		int validated = 0;
		var controllerDir = Path.GetDirectoryName(relativePath)?.Replace('\\', '/');

		foreach(Match match in CSharpViewCallRegex.Matches(content))
		{
			var enclosingSpan = FindEnclosingControllerSpanAt(enclosingControllers, match.Index);
			if(enclosingSpan is null)
			{
				continue;
			}

			var enclosing = enclosingSpan.Identity;
			int openParenIndex = match.Index + match.Length - 1;
			if(!TryExtractArgumentList(content, openParenIndex, out var rawArgs))
			{
				continue;
			}

			var methodName = match.Groups["target"].Value;
			int line = GetLineNumber(content, match.Index);
			var args = rawArgs.Select(ParseNamedArgument).ToList();

			string? viewName = null;
			bool viewNameIsExplicitLiteral = false;
			bool hasModel = false;

			if(args.Count == 0)
			{
				viewName = FindEnclosingActionName(content, enclosingSpan.Start, match.Index);
			}
			else if(args.Count == 1)
			{
				var arg = args[0];
				if(string.Equals(arg.Name, "model", StringComparison.Ordinal))
				{
					hasModel = !IsExplicitNull(arg.Expression);
					viewName = FindEnclosingActionName(content, enclosingSpan.Start, match.Index);
				}
				else if(string.Equals(arg.Name, "viewName", StringComparison.Ordinal))
				{
					var val = ClassifyCSharpValue(arg.Expression);
					if(val.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(val.LiteralValue))
					{
						viewName = val.LiteralValue;
						viewNameIsExplicitLiteral = true;
					}
				}
				else
				{
					var val = ClassifyCSharpValue(arg.Expression);
					if(val.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(val.LiteralValue))
					{
						viewName = val.LiteralValue;
						viewNameIsExplicitLiteral = true;
					}
					else if(IsExplicitNull(arg.Expression))
					{
						hasModel = false;
						viewName = FindEnclosingActionName(content, enclosingSpan.Start, match.Index);
					}
					else
					{
						hasModel = true;
						viewName = FindEnclosingActionName(content, enclosingSpan.Start, match.Index);
					}
				}
			}
			else
			{
				var viewNameArg = FindArgument(args, 0, "viewName");
				if(viewNameArg is not null)
				{
					var val = ClassifyCSharpValue(viewNameArg.Expression);
					if(val.Kind == ValueKind.Literal && !string.IsNullOrWhiteSpace(val.LiteralValue))
					{
						viewName = val.LiteralValue;
						viewNameIsExplicitLiteral = true;
					}
				}

				var modelArg = FindArgument(args, 1, "model");
				hasModel = modelArg is not null && !IsExplicitNull(modelArg.Expression);
			}

			if(string.IsNullOrWhiteSpace(viewName))
			{
				continue;
			}

			validated++;

			if(!ViewExists(viewName, enclosing, controllerDir, viewFiles, out var searchedLocations, out var resolvedViewPath))
			{
				if(viewNameIsExplicitLiteral)
				{
					var availableViews = GetAvailableViews(enclosing, controllerDir, viewFiles);
					var availableHint = availableViews.Count > 0
						? $" Available views: [{string.Join(", ", availableViews)}]."
						: "";

					errors.Add(
						$"{relativePath}:{line}: {methodName}(\"{viewName}\") — View '{viewName}' was not found for controller '{enclosing.Controller}' ({FormatArea(enclosing.Area)}). " +
						$"Searched: [{string.Join(", ", searchedLocations)}].{availableHint}");
				}

				continue;
			}

			if(!hasModel &&
				resolvedViewPath is not null &&
				viewModels.TryGetValue(resolvedViewPath, out var expectedModelType) &&
				!expectedModelType.EndsWith('?'))
			{
				var callDisplay = viewNameIsExplicitLiteral ? $"{methodName}(\"{viewName}\")" : $"{methodName}()";
				errors.Add(
					$"{relativePath}:{line}: {callDisplay} — View '{resolvedViewPath}' declares '@model {expectedModelType}', but no model was passed.");
			}
		}

		return validated;
	}

	private static bool IsExplicitNull(string expression)
	{
		var trimmed = expression.Trim();
		return trimmed.Equals("null", StringComparison.Ordinal) ||
			trimmed.Equals("default", StringComparison.Ordinal);
	}

	private static string? FindEnclosingActionName(string content, int controllerStart, int callIndex)
	{
		string? lastMethodName = null;
		foreach(Match m in ActionMethodDeclarationRegex.Matches(content, controllerStart))
		{
			if(m.Index > callIndex)
			{
				break;
			}

			lastMethodName = m.Groups["name"].Value;
		}

		return lastMethodName;
	}

	private static EnclosingControllerSpan? FindEnclosingControllerSpanAt(List<EnclosingControllerSpan>? spans, int index)
	{
		if(spans is null || spans.Count == 0)
		{
			return null;
		}

		EnclosingControllerSpan? best = null;
		foreach(var span in spans)
		{
			if(index >= span.Start && index <= span.End)
			{
				if(best is null || (span.End - span.Start) < (best.End - best.Start))
				{
					best = span;
				}
			}
		}

		return best;
	}

	private static bool PartialExists(
		string partialName,
		ViewContext viewContext,
		string? currentViewDir,
		HashSet<string> viewFiles,
		out List<string> searchedLocations)
	{
		return TryResolvePartialPath(partialName, viewContext, currentViewDir, viewFiles, out searchedLocations, out _);
	}

	private static bool TryResolvePartialPath(
		string partialName,
		ViewContext viewContext,
		string? currentViewDir,
		HashSet<string> viewFiles,
		out List<string> searchedLocations,
		out string? resolvedPath)
	{
		searchedLocations = [];
		resolvedPath = null;

		// Explicit app-relative or rooted path: ~/Views/..., /Views/..., or explicit .cshtml path.
		if(partialName.StartsWith("~/", StringComparison.Ordinal) ||
			partialName.StartsWith('/'))
		{
			var normalized = partialName.TrimStart('~').TrimStart('/').Replace('\\', '/');
			if(!normalized.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase))
			{
				normalized += ".cshtml";
			}

			searchedLocations.Add(normalized);
			if(viewFiles.Contains(normalized))
			{
				resolvedPath = normalized;
				return true;
			}
			return false;
		}

		var fileName = partialName.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase)
			? partialName
			: partialName + ".cshtml";

		var candidates = new List<string>();
		foreach(var dir in GetRazorSearchDirectories(viewContext, currentViewDir))
		{
			AddUnique(candidates, NormalizeRelativePath($"{dir}/{fileName}"));
		}

		searchedLocations.AddRange(candidates);
		resolvedPath = candidates.FirstOrDefault(viewFiles.Contains);
		return resolvedPath is not null;
	}

	private static List<string> GetRazorSearchDirectories(ViewContext viewContext, string? currentViewDir)
	{
		var dirs = new List<string>();

		if(!string.IsNullOrEmpty(currentViewDir))
		{
			AddUnique(dirs, NormalizeRelativePath(currentViewDir));
		}

		if(viewContext.IsRazorPage)
		{
			var pagesRoot = !string.IsNullOrEmpty(viewContext.Area)
				? NormalizeRelativePath($"Areas/{viewContext.Area}/Pages")
				: "Pages";

			// Razor Pages walks up parent directories from the current page folder to the Pages root.
			if(!string.IsNullOrEmpty(currentViewDir))
			{
				var cursor = NormalizeRelativePath(currentViewDir);
				while(!string.IsNullOrEmpty(cursor))
				{
					AddUnique(dirs, cursor);
					if(cursor.Equals(pagesRoot, StringComparison.OrdinalIgnoreCase))
					{
						break;
					}

					int lastSlash = cursor.LastIndexOf('/');
					if(lastSlash < 0)
					{
						break;
					}
					cursor = cursor[..lastSlash];
				}
			}

			if(!string.IsNullOrEmpty(viewContext.Area))
			{
				AddUnique(dirs, NormalizeRelativePath($"Areas/{viewContext.Area}/Pages/Shared"));
				AddUnique(dirs, NormalizeRelativePath($"Areas/{viewContext.Area}/Views/Shared"));
			}

			AddUnique(dirs, "Pages/Shared");
			AddUnique(dirs, "Views/Shared");
			return dirs;
		}

		if(!string.IsNullOrEmpty(viewContext.Area))
		{
			if(!string.IsNullOrEmpty(viewContext.Controller))
			{
				AddUnique(dirs, NormalizeRelativePath($"Areas/{viewContext.Area}/Views/{viewContext.Controller}"));
			}
			AddUnique(dirs, NormalizeRelativePath($"Areas/{viewContext.Area}/Views/Shared"));
			AddUnique(dirs, "Views/Shared");
		}
		else
		{
			if(!string.IsNullOrEmpty(viewContext.Controller))
			{
				AddUnique(dirs, NormalizeRelativePath($"Views/{viewContext.Controller}"));
			}
			AddUnique(dirs, "Views/Shared");
		}

		return dirs;
	}

	private static List<string> GetAvailableLayouts(
		ViewContext viewContext,
		string? currentViewDir,
		HashSet<string> viewFiles)
	{
		return GetAvailableByConvention(
			viewContext,
			currentViewDir,
			viewFiles,
			name => name.StartsWith('_') && name.EndsWith("Layout", StringComparison.OrdinalIgnoreCase));
	}

	private static List<string> GetAvailablePartials(
		ViewContext viewContext,
		string? currentViewDir,
		HashSet<string> viewFiles)
	{
		return GetAvailableByConvention(
			viewContext,
			currentViewDir,
			viewFiles,
			name => name.StartsWith('_') &&
				!name.EndsWith("Layout", StringComparison.OrdinalIgnoreCase) &&
				!name.Equals("_ViewStart", StringComparison.OrdinalIgnoreCase) &&
				!name.Equals("_ViewImports", StringComparison.OrdinalIgnoreCase));
	}

	private static List<string> GetAvailableByConvention(
		ViewContext viewContext,
		string? currentViewDir,
		HashSet<string> viewFiles,
		Func<string, bool> namePredicate)
	{
		var searchDirs = new HashSet<string>(
			GetRazorSearchDirectories(viewContext, currentViewDir),
			StringComparer.OrdinalIgnoreCase);

		return viewFiles
			.Where(v =>
			{
				var dir = Path.GetDirectoryName(v)?.Replace('\\', '/') ?? "";
				return searchDirs.Contains(dir);
			})
			.Select(Path.GetFileNameWithoutExtension)
			.Where(name => !string.IsNullOrEmpty(name) && namePredicate(name))
			.Select(name => name!)
			.Distinct(StringComparer.OrdinalIgnoreCase)
			.OrderBy(name => name, StringComparer.OrdinalIgnoreCase)
			.ToList();
	}

	private static void AddUnique(List<string> list, string item)
	{
		if(!list.Contains(item, StringComparer.OrdinalIgnoreCase))
		{
			list.Add(item);
		}
	}

	private static string NormalizeRelativePath(string path)
	{
		var parts = path.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries);
		var stack = new List<string>(parts.Length);
		foreach(var part in parts)
		{
			if(part == ".")
			{
				continue;
			}
			if(part == ".." && stack.Count > 0)
			{
				stack.RemoveAt(stack.Count - 1);
				continue;
			}
			stack.Add(part);
		}
		return string.Join('/', stack);
	}

	private static bool ViewExists(
		string viewName,
		ControllerIdentity enclosing,
		string? controllerDir,
		HashSet<string> viewFiles,
		out List<string> searchedLocations,
		out string? resolvedViewPath)
	{
		searchedLocations = [];
		resolvedViewPath = null;

		// Explicit path: ~/Views/..., /Areas/..., or explicit .cshtml path.
		if(viewName.StartsWith("~/", StringComparison.Ordinal) ||
			viewName.StartsWith('/') ||
			viewName.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase))
		{
			var normalized = viewName.TrimStart('~').TrimStart('/').Replace('\\', '/');
			if(!normalized.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase))
			{
				normalized += ".cshtml";
			}

			searchedLocations.Add(normalized);
			if(viewFiles.Contains(normalized))
			{
				resolvedViewPath = normalized;
				return true;
			}

			return false;
		}

		var candidates = new List<string>();
		if(!string.IsNullOrEmpty(enclosing.Area))
		{
			candidates.Add($"Areas/{enclosing.Area}/Views/{enclosing.Controller}/{viewName}.cshtml");
			candidates.Add($"Areas/{enclosing.Area}/Views/Shared/{viewName}.cshtml");
			candidates.Add($"Views/Shared/{viewName}.cshtml");
		}
		else
		{
			candidates.Add($"Views/{enclosing.Controller}/{viewName}.cshtml");
			candidates.Add($"Views/Shared/{viewName}.cshtml");
		}

		if(!string.IsNullOrEmpty(controllerDir))
		{
			var colocatedCandidate = $"{controllerDir}/{viewName}.cshtml";
			if(!candidates.Contains(colocatedCandidate, StringComparer.OrdinalIgnoreCase))
			{
				candidates.Insert(0, colocatedCandidate);
			}
		}

		searchedLocations.AddRange(candidates);
		resolvedViewPath = candidates.FirstOrDefault(viewFiles.Contains);
		return resolvedViewPath is not null;
	}

	private static List<string> GetAvailableViews(
		ControllerIdentity enclosing,
		string? controllerDir,
		HashSet<string> viewFiles)
	{
		var prefix = !string.IsNullOrEmpty(enclosing.Area)
			? $"Areas/{enclosing.Area}/Views/{enclosing.Controller}/"
			: $"Views/{enclosing.Controller}/";

		var prefixes = new List<string> { prefix };
		if(!string.IsNullOrEmpty(controllerDir))
		{
			var colocatedPrefix = controllerDir + "/";
			if(!prefixes.Contains(colocatedPrefix, StringComparer.OrdinalIgnoreCase))
			{
				prefixes.Add(colocatedPrefix);
			}
		}

		return viewFiles
			.Where(v => prefixes.Any(p => v.StartsWith(p, StringComparison.OrdinalIgnoreCase)))
			.Select(Path.GetFileNameWithoutExtension)
			.Where(name => !string.IsNullOrEmpty(name))
			.Select(name => name!)
			.Distinct(StringComparer.OrdinalIgnoreCase)
			.OrderBy(name => name, StringComparer.OrdinalIgnoreCase)
			.ToList();
	}

	private static ParsedCall? ParseCallArguments(string methodName, List<string> rawArgs)
	{
		var args = rawArgs.Select(ParseNamedArgument).ToList();

		// Determine positional slot mapping based on the MVC helper signature.
		int actionPos;
		int controllerPos;
		int routeValuesPos;

		switch(methodName)
		{
			case "Html.ActionLink":
				// Html.ActionLink(linkText, actionName, controllerName?, routeValues?, htmlAttributes?)
				actionPos = 1;
				controllerPos = 2;
				routeValuesPos = 3;
				break;

			case "GetPathByAction":
			case "GetUriByAction":
				// Overload with HttpContext as 1st arg vs without HttpContext.
				bool firstLooksLikeHttpContext = args.Count > 0 &&
					args[0].Name is null &&
					ClassifyCSharpValue(args[0].Expression).Kind == ValueKind.Skipped &&
					!args[0].Expression.Contains("nameof", StringComparison.Ordinal);
				actionPos = firstLooksLikeHttpContext ? 1 : 0;
				controllerPos = actionPos + 1;
				routeValuesPos = actionPos + 2;
				break;

			default:
				// RedirectToAction*, RedirectToActionResult, Url.Action*, Html.BeginForm, CreatedAtAction, AcceptedAtAction
				actionPos = 0;
				controllerPos = 1;
				routeValuesPos = 2;
				break;
		}

		var actionArg = FindArgument(args, actionPos, "actionName", "action");
		var controllerArg = FindArgument(args, controllerPos, "controllerName", "controller");
		var routeValuesArg = FindArgument(args, routeValuesPos, "routeValues", "values");

		// Handle 2-arg overloads like RedirectToAction("TwoFactor", new { returnUrl })
		// or CreatedAtAction("Get", model) where positional arg 2 is routeValues/value, not controllerName.
		if(controllerArg is not null &&
			controllerArg.Name is null &&
			IsLikelyRouteValuesOrObjectExpression(controllerArg.Expression))
		{
			routeValuesArg ??= controllerArg;
			controllerArg = null;
		}

		var actionVal = actionArg is null ? ClassifiedValue.Missing() : ClassifyCSharpValue(actionArg.Expression);
		var controllerVal = controllerArg is null ? ClassifiedValue.Missing() : ClassifyCSharpValue(controllerArg.Expression);
		var areaVal = routeValuesArg is null ? ClassifiedValue.Missing() : ExtractAreaFromRouteValues(routeValuesArg.Expression);

		if(actionVal.Kind == ValueKind.Missing && controllerVal.Kind == ValueKind.Missing)
		{
			return null;
		}

		return new ParsedCall(actionVal, controllerVal, areaVal);
	}

	private static NamedArgument? FindArgument(List<NamedArgument> args, int positionalIndex, params string[] names)
	{
		foreach(var arg in args)
		{
			if(arg.Name is not null && names.Any(n => arg.Name.Equals(n, StringComparison.Ordinal)))
			{
				return arg;
			}
		}

		if(positionalIndex >= 0 && positionalIndex < args.Count && args[positionalIndex].Name is null)
		{
			return args[positionalIndex];
		}

		return null;
	}

	private static bool IsLikelyRouteValuesOrObjectExpression(string expression)
	{
		var trimmed = expression.Trim();
		return trimmed.StartsWith("new ", StringComparison.Ordinal) ||
			trimmed.StartsWith("new{", StringComparison.Ordinal) ||
			trimmed.StartsWith("new(", StringComparison.Ordinal);
	}

	private static ClassifiedValue ExtractAreaFromRouteValues(string expression)
	{
		var trimmed = expression.Trim();
		if(trimmed.Equals("null", StringComparison.Ordinal))
		{
			return ClassifiedValue.Missing();
		}

		// Only inspect anonymous object initializers: new { ... }
		int braceStart = trimmed.IndexOf('{');
		int braceEnd = trimmed.LastIndexOf('}');
		if(braceStart < 0 || braceEnd <= braceStart)
		{
			// Dynamic routeValues object — might specify an area dynamically at runtime.
			return ClassifiedValue.Skipped();
		}

		var body = trimmed[(braceStart + 1)..braceEnd];
		var match = RouteValuesAreaPropertyRegex.Match(body);
		if(!match.Success)
		{
			// Anonymous object does NOT mention area -> preserves ambient area.
			return ClassifiedValue.Missing();
		}

		if(!match.Groups["val"].Success)
		{
			// Shorthand: new { area } -> dynamic area variable.
			return ClassifiedValue.Skipped();
		}

		var valExpr = match.Groups["val"].Value.Trim();
		if(valExpr.Equals("null", StringComparison.Ordinal) || valExpr.Equals("string.Empty", StringComparison.Ordinal))
		{
			return ClassifiedValue.Literal("");
		}

		return ClassifyCSharpValue(valExpr);
	}

	private static void ValidateTarget(
		string relativePath,
		int line,
		string snippet,
		AreaTarget areaTarget,
		ControllerTarget controllerTarget,
		string actionName,
		ActionCatalog catalog,
		List<string> errors)
	{
		if(controllerTarget.Kind == ControllerTargetKind.AnyInArea)
		{
			if(!catalog.ActionExistsInArea(areaTarget, actionName))
			{
				var areaDesc = areaTarget.IsAny ? "any area" : FormatArea(areaTarget.Name!);
				errors.Add($"{relativePath}:{line}: {snippet} — Action '{actionName}' does not exist on any controller in {areaDesc}.");
			}
			return;
		}

		var controllerName = controllerTarget.Name!;

		if(areaTarget.IsAny)
		{
			var matchingAreas = catalog.GetAreasForController(controllerName);
			if(matchingAreas.Count == 0)
			{
				errors.Add($"{relativePath}:{line}: {snippet} — Controller '{controllerName}' does not exist in any area.");
				return;
			}

			if(!matchingAreas.Any(a => catalog.ActionExists(a, controllerName, actionName)))
			{
				var available = matchingAreas
					.SelectMany(a => catalog.GetActions(a, controllerName).Select(act => string.IsNullOrEmpty(a) ? act : $"{a}:{act}"))
					.Distinct(StringComparer.OrdinalIgnoreCase)
					.OrderBy(x => x, StringComparer.OrdinalIgnoreCase);
				errors.Add($"{relativePath}:{line}: {snippet} — Action '{actionName}' does not exist on controller '{controllerName}' in any area. Available: [{string.Join(", ", available)}].");
			}
			return;
		}

		var areaName = areaTarget.Name!;
		if(!catalog.ControllerExists(areaName, controllerName))
		{
			var availableControllers = catalog.GetControllers(areaName).OrderBy(c => c, StringComparer.OrdinalIgnoreCase);
			errors.Add(
				$"{relativePath}:{line}: {snippet} — Controller '{controllerName}' does not exist in {FormatArea(areaName)}. " +
				$"Available controllers: [{string.Join(", ", availableControllers)}].");
			return;
		}

		if(!catalog.ActionExists(areaName, controllerName, actionName))
		{
			var availableActions = catalog.GetActions(areaName, controllerName).OrderBy(a => a, StringComparer.OrdinalIgnoreCase);
			errors.Add(
				$"{relativePath}:{line}: {snippet} — Action '{actionName}' does not exist on controller '{controllerName}' ({FormatArea(areaName)}). " +
				$"Available actions: [{string.Join(", ", availableActions)}].");
		}
	}

	private static void ValidateControllerOnly(
		string relativePath,
		int line,
		string snippet,
		AreaTarget areaTarget,
		string controllerName,
		ActionCatalog catalog,
		List<string> errors)
	{
		if(areaTarget.IsAny)
		{
			if(catalog.GetAreasForController(controllerName).Count == 0)
			{
				errors.Add($"{relativePath}:{line}: {snippet} — Controller '{controllerName}' does not exist in any area.");
			}
			return;
		}

		var areaName = areaTarget.Name!;
		if(!catalog.ControllerExists(areaName, controllerName))
		{
			var availableControllers = catalog.GetControllers(areaName).OrderBy(c => c, StringComparer.OrdinalIgnoreCase);
			errors.Add(
				$"{relativePath}:{line}: {snippet} — Controller '{controllerName}' does not exist in {FormatArea(areaName)}. " +
				$"Available controllers: [{string.Join(", ", availableControllers)}].");
		}
	}

	private static void ValidatePageTarget(
		string relativePath,
		int line,
		string snippet,
		AreaTarget areaTarget,
		string pagePath,
		string? handlerName,
		ActionCatalog catalog,
		List<string> errors)
	{
		if(areaTarget.IsAny)
		{
			var matchingAreas = catalog.GetAreasForPage(pagePath);
			if(matchingAreas.Count == 0)
			{
				errors.Add($"{relativePath}:{line}: {snippet} — Razor Page '{pagePath}' does not exist in any area.");
				return;
			}

			if(!string.IsNullOrEmpty(handlerName) &&
				!matchingAreas.Any(a => catalog.PageHandlerExists(a, pagePath, handlerName)))
			{
				var available = matchingAreas
					.SelectMany(a => catalog.GetPageHandlers(a, pagePath).Select(h => string.IsNullOrEmpty(a) ? h : $"{a}:{h}"))
					.Distinct(StringComparer.OrdinalIgnoreCase)
					.OrderBy(h => h, StringComparer.OrdinalIgnoreCase);
				errors.Add(
					$"{relativePath}:{line}: {snippet} — Handler '{handlerName}' does not exist on Razor Page '{pagePath}' in any area. " +
					$"Available handlers: [{string.Join(", ", available)}].");
			}
			return;
		}

		var areaName = areaTarget.Name!;
		if(!catalog.PageExists(areaName, pagePath))
		{
			var availablePages = catalog.GetPages(areaName).OrderBy(p => p, StringComparer.OrdinalIgnoreCase);
			errors.Add(
				$"{relativePath}:{line}: {snippet} — Razor Page '{pagePath}' does not exist in {FormatArea(areaName)}. " +
				$"Available pages: [{string.Join(", ", availablePages)}].");
			return;
		}

		if(!string.IsNullOrEmpty(handlerName) && !catalog.PageHandlerExists(areaName, pagePath, handlerName))
		{
			var availableHandlers = catalog.GetPageHandlers(areaName, pagePath).OrderBy(h => h, StringComparer.OrdinalIgnoreCase);
			errors.Add(
				$"{relativePath}:{line}: {snippet} — Handler '{handlerName}' does not exist on Razor Page '{pagePath}' ({FormatArea(areaName)}). " +
				$"Available handlers: [{string.Join(", ", availableHandlers)}].");
		}
	}

	private static string? ResolvePagePath(string? pageName, string? ambientPagePath)
	{
		if(string.IsNullOrWhiteSpace(pageName))
		{
			return string.IsNullOrWhiteSpace(ambientPagePath) ? null : NormalizePagePath(ambientPagePath);
		}

		var trimmed = pageName.Trim().Replace('\\', '/');
		if(trimmed.StartsWith('/'))
		{
			return NormalizePagePath(trimmed);
		}

		if(!string.IsNullOrWhiteSpace(ambientPagePath))
		{
			var normalizedAmbient = NormalizePagePath(ambientPagePath);
			int lastSlash = normalizedAmbient.LastIndexOf('/');
			var ambientDir = lastSlash > 0 ? normalizedAmbient[..lastSlash] : "";
			return NormalizePagePath($"{ambientDir}/{trimmed}");
		}

		return NormalizePagePath("/" + trimmed);
	}

	private static string NormalizePagePath(string? pagePath)
	{
		if(string.IsNullOrWhiteSpace(pagePath))
		{
			return "";
		}

		var normalized = NormalizeRelativePath(pagePath);
		return string.IsNullOrEmpty(normalized) ? "/" : "/" + normalized;
	}

	private static string FormatArea(string area)
	{
		return string.IsNullOrEmpty(area) ? "root (no area)" : $"Area '{area}'";
	}

	private static ClassifiedValue ClassifyRazorAttributeValue(string? value)
	{
		if(value is null)
		{
			return ClassifiedValue.Missing();
		}

		var trimmed = value.Trim();
		if(trimmed.Contains("nameof", StringComparison.Ordinal) || trimmed.Contains('@'))
		{
			return ClassifiedValue.Skipped();
		}

		return ClassifiedValue.Literal(trimmed);
	}

	private static ClassifiedValue ClassifyCSharpValue(string expression)
	{
		var trimmed = expression.Trim();
		if(trimmed.Length == 0 || trimmed.Equals("null", StringComparison.Ordinal) || trimmed.Equals("default", StringComparison.Ordinal))
		{
			return ClassifiedValue.Missing();
		}

		if(trimmed.Contains("nameof", StringComparison.Ordinal))
		{
			return ClassifiedValue.Skipped();
		}

		if(TryParseCSharpStringLiteral(trimmed, out var literal))
		{
			return ClassifiedValue.Literal(literal);
		}

		return ClassifiedValue.Skipped();
	}

	private static bool TryParseCSharpStringLiteral(string expr, out string value)
	{
		value = "";
		if(expr.Length < 2)
		{
			return false;
		}

		// Skip interpolated strings ($"...", $@"...", @$"").
		if(expr[0] == '$' || (expr.Length >= 2 && expr[0] == '@' && expr[1] == '$'))
		{
			return false;
		}

		// Verbatim string literal: @"..."
		if(expr.StartsWith("@\"", StringComparison.Ordinal) && expr.EndsWith('"') && expr.Length >= 3)
		{
			var inner = expr[2..^1];
			// Ensure no unescaped internal quotes (which would mean a concatenation expression).
			for(int i = 0; i < inner.Length; i++)
			{
				if(inner[i] == '"')
				{
					if(i + 1 < inner.Length && inner[i + 1] == '"')
					{
						i++;
					}
					else
					{
						return false;
					}
				}
			}

			value = inner.Replace("\"\"", "\"", StringComparison.Ordinal);
			return true;
		}

		// Regular string literal: "..."
		if(expr[0] == '"' && expr[^1] == '"')
		{
			var sb = new StringBuilder(expr.Length - 2);
			for(int i = 1; i < expr.Length - 1; i++)
			{
				char c = expr[i];
				if(c == '"')
				{
					// Unescaped quote in the middle -> e.g. "a" + "b", not a single literal.
					return false;
				}

				if(c == '\\' && i + 1 < expr.Length - 1)
				{
					i++;
					sb.Append(expr[i] switch
					{
						'"' => '"',
						'\\' => '\\',
						'n' => '\n',
						'r' => '\r',
						't' => '\t',
						var other => other
					});
				}
				else
				{
					sb.Append(c);
				}
			}

			value = sb.ToString();
			return true;
		}

		return false;
	}

	private static bool TryExtractArgumentList(string content, int openParenIndex, out List<string> arguments)
	{
		arguments = [];
		if(openParenIndex < 0 || openParenIndex >= content.Length || content[openParenIndex] != '(')
		{
			return false;
		}

		int depth = 0;
		int braceDepth = 0;
		int bracketDepth = 0;
		int argStart = openParenIndex + 1;
		int i = openParenIndex;

		while(i < content.Length)
		{
			char c = content[i];

			if(c == '"' || c == '\'')
			{
				SkipCSharpStringOrChar(content, ref i);
				continue;
			}

			if(c == '@' && i + 1 < content.Length && content[i + 1] == '"')
			{
				SkipVerbatimString(content, ref i);
				continue;
			}

			if(c == '(')
			{
				depth++;
			}
			else if(c == ')')
			{
				depth--;
				if(depth == 0)
				{
					var lastArg = content[argStart..i].Trim();
					if(lastArg.Length > 0)
					{
						arguments.Add(lastArg);
					}
					return true;
				}
			}
			else if(c == '{')
			{
				braceDepth++;
			}
			else if(c == '}')
			{
				braceDepth--;
			}
			else if(c == '[')
			{
				bracketDepth++;
			}
			else if(c == ']')
			{
				bracketDepth--;
			}
			else if(c == ',' && depth == 1 && braceDepth == 0 && bracketDepth == 0)
			{
				arguments.Add(content[argStart..i].Trim());
				argStart = i + 1;
			}

			i++;
		}

		return false;
	}

	private static NamedArgument ParseNamedArgument(string rawArg)
	{
		int colonIndex = FindTopLevelNamedArgColon(rawArg);
		if(colonIndex > 0)
		{
			var name = rawArg[..colonIndex].Trim();
			if(name.Length > 0 && name.All(c => char.IsLetterOrDigit(c) || c == '_'))
			{
				return new NamedArgument(name, rawArg[(colonIndex + 1)..].Trim());
			}
		}

		return new NamedArgument(null, rawArg.Trim());
	}

	private static int FindTopLevelNamedArgColon(string arg)
	{
		int depth = 0;
		for(int i = 0; i < arg.Length; i++)
		{
			char c = arg[i];
			if(c == '"' || c == '\'')
			{
				SkipCSharpStringOrChar(arg, ref i);
				i--;
				continue;
			}

			if(c is '(' or '{' or '[')
			{
				depth++;
			}
			else if(c is ')' or '}' or ']')
			{
				depth--;
			}
			else if(c == ':' && depth == 0)
			{
				// Ignore '::' namespace alias qualifier.
				if(i + 1 < arg.Length && arg[i + 1] == ':')
				{
					i++;
					continue;
				}
				return i;
			}
			else if(c == '?' && depth == 0)
			{
				// Ternary operator before colon -> not a named argument.
				return -1;
			}
		}

		return -1;
	}

	private static List<EnclosingControllerSpan> FindEnclosingControllers(string strippedCSharp, ActionCatalog catalog)
	{
		var spans = new List<EnclosingControllerSpan>();
		var nsMatch = NamespaceRegex.Match(strippedCSharp);
		var fileNamespace = nsMatch.Success ? nsMatch.Groups[1].Value : "";

		foreach(Match classMatch in ClassDeclarationRegex.Matches(strippedCSharp))
		{
			var className = classMatch.Groups[1].Value;
			if(!catalog.TryGetControllerByType(fileNamespace, className, out var identity))
			{
				continue;
			}

			int braceStart = FindClassBodyOpenBrace(strippedCSharp, classMatch.Index + classMatch.Length);
			if(braceStart < 0)
			{
				continue;
			}

			int braceEnd = FindMatchingCloseBrace(strippedCSharp, braceStart);
			if(braceEnd < 0)
			{
				continue;
			}

			spans.Add(new EnclosingControllerSpan(braceStart, braceEnd, identity));
		}

		return spans;
	}

	private static ControllerIdentity? FindEnclosingControllerAt(List<EnclosingControllerSpan>? spans, int offset)
	{
		if(spans is null || spans.Count == 0)
		{
			return null;
		}

		EnclosingControllerSpan? best = null;
		foreach(var span in spans)
		{
			if(offset >= span.Start && offset <= span.End)
			{
				if(best is null || (span.End - span.Start) < (best.End - best.Start))
				{
					best = span;
				}
			}
		}

		return best?.Identity;
	}

	private static List<EnclosingPageSpan> FindEnclosingPageModels(string strippedCSharp, ActionCatalog catalog)
	{
		var spans = new List<EnclosingPageSpan>();
		if(!catalog.HasPages)
		{
			return spans;
		}

		var nsMatch = NamespaceRegex.Match(strippedCSharp);
		var fileNamespace = nsMatch.Success ? nsMatch.Groups[1].Value : "";

		foreach(Match classMatch in ClassDeclarationRegex.Matches(strippedCSharp))
		{
			var className = classMatch.Groups[1].Value;
			if(!catalog.TryGetPageByType(fileNamespace, className, out var identity))
			{
				continue;
			}

			int braceStart = FindClassBodyOpenBrace(strippedCSharp, classMatch.Index + classMatch.Length);
			if(braceStart < 0)
			{
				continue;
			}

			int braceEnd = FindMatchingCloseBrace(strippedCSharp, braceStart);
			if(braceEnd < 0)
			{
				continue;
			}

			spans.Add(new EnclosingPageSpan(braceStart, braceEnd, identity));
		}

		return spans;
	}

	private static PageIdentity? FindEnclosingPageAt(List<EnclosingPageSpan>? spans, int offset)
	{
		if(spans is null || spans.Count == 0)
		{
			return null;
		}

		EnclosingPageSpan? best = null;
		foreach(var span in spans)
		{
			if(offset >= span.Start && offset <= span.End)
			{
				if(best is null || (span.End - span.Start) < (best.End - best.Start))
				{
					best = span;
				}
			}
		}

		return best?.Identity;
	}

	private static int FindClassBodyOpenBrace(string content, int startIndex)
	{
		int parenDepth = 0;
		for(int i = startIndex; i < content.Length; i++)
		{
			char c = content[i];
			if(c == '"' || c == '\'')
			{
				SkipCSharpStringOrChar(content, ref i);
				i--;
				continue;
			}

			if(c == '(')
			{
				parenDepth++;
			}
			else if(c == ')')
			{
				parenDepth--;
			}
			else if(c == '{' && parenDepth == 0)
			{
				return i;
			}
			else if(c == ';' && parenDepth == 0)
			{
				return -1;
			}
		}

		return -1;
	}

	private static int FindMatchingCloseBrace(string content, int openBraceIndex)
	{
		int depth = 0;
		for(int i = openBraceIndex; i < content.Length; i++)
		{
			char c = content[i];
			if(c == '"' || c == '\'')
			{
				SkipCSharpStringOrChar(content, ref i);
				i--;
				continue;
			}

			if(c == '@' && i + 1 < content.Length && content[i + 1] == '"')
			{
				SkipVerbatimString(content, ref i);
				i--;
				continue;
			}

			if(c == '{')
			{
				depth++;
			}
			else if(c == '}')
			{
				depth--;
				if(depth == 0)
				{
					return i;
				}
			}
		}

		return -1;
	}

	private static bool TryDetectAspAttributeTypo(string attributeName, out string suggested)
	{
		suggested = "";
		if(!attributeName.StartsWith("asp-", StringComparison.OrdinalIgnoreCase))
		{
			return false;
		}

		if(KnownAspAttributes.Contains(attributeName))
		{
			return false;
		}

		// Allow arbitrary asp-route-<param> except obvious typos of asp-route-area (like asp-route-areas).
		if(attributeName.StartsWith("asp-route-", StringComparison.OrdinalIgnoreCase))
		{
			if(attributeName.Equals("asp-route-areas", StringComparison.OrdinalIgnoreCase))
			{
				suggested = "asp-route-area";
				return true;
			}
			return false;
		}

		var lower = attributeName.ToLowerInvariant();
		foreach(var target in RouteTagHelperAttributes)
		{
			int maxDistance = target.Length >= 10 ? 2 : 1;
			if(ComputeLevenshteinDistance(lower, target) <= maxDistance)
			{
				suggested = target;
				return true;
			}
		}

		return false;
	}

	private static int ComputeLevenshteinDistance(string a, string b)
	{
		int[,] d = new int[a.Length + 1, b.Length + 1];
		for(int i = 0; i <= a.Length; i++) d[i, 0] = i;
		for(int j = 0; j <= b.Length; j++) d[0, j] = j;

		for(int i = 1; i <= a.Length; i++)
		{
			for(int j = 1; j <= b.Length; j++)
			{
				int cost = a[i - 1] == b[j - 1] ? 0 : 1;
				d[i, j] = Math.Min(
					Math.Min(d[i - 1, j] + 1, d[i, j - 1] + 1),
					d[i - 1, j - 1] + cost);
			}
		}

		return d[a.Length, b.Length];
	}

	private static string StripRazorAndHtmlComments(string content)
	{
		var chars = content.ToCharArray();
		int i = 0;

		while(i < chars.Length)
		{
			// Razor comment: @* ... *@
			if(chars[i] == '@' && i + 1 < chars.Length && chars[i + 1] == '*')
			{
				BlankChar(chars, i++);
				BlankChar(chars, i++);
				while(i < chars.Length)
				{
					if(chars[i] == '*' && i + 1 < chars.Length && chars[i + 1] == '@')
					{
						BlankChar(chars, i++);
						BlankChar(chars, i++);
						break;
					}
					BlankChar(chars, i++);
				}
				continue;
			}

			// HTML comment: <!-- ... -->
			if(chars[i] == '<' && i + 3 < chars.Length && chars[i + 1] == '!' && chars[i + 2] == '-' && chars[i + 3] == '-')
			{
				for(int k = 0; k < 4; k++) BlankChar(chars, i++);
				while(i < chars.Length)
				{
					if(chars[i] == '-' && i + 2 < chars.Length && chars[i + 1] == '-' && chars[i + 2] == '>')
					{
						for(int k = 0; k < 3; k++) BlankChar(chars, i++);
						break;
					}
					BlankChar(chars, i++);
				}
				continue;
			}

			i++;
		}

		return new string(chars);
	}

	private static string StripCSharpComments(string content)
	{
		var chars = content.ToCharArray();
		int i = 0;

		while(i < chars.Length)
		{
			// Verbatim string literal: @"..."
			if(chars[i] == '@' && i + 1 < chars.Length && chars[i + 1] == '"')
			{
				SkipVerbatimString(content, ref i);
				continue;
			}

			// Regular string or char literal
			if(chars[i] == '"' || chars[i] == '\'')
			{
				SkipCSharpStringOrChar(content, ref i);
				continue;
			}

			// Single-line comment: //...
			if(chars[i] == '/' && i + 1 < chars.Length && chars[i + 1] == '/')
			{
				while(i < chars.Length && chars[i] != '\n' && chars[i] != '\r')
				{
					chars[i++] = ' ';
				}
				continue;
			}

			// Multi-line comment: /* ... */
			if(chars[i] == '/' && i + 1 < chars.Length && chars[i + 1] == '*')
			{
				BlankChar(chars, i++);
				BlankChar(chars, i++);
				while(i < chars.Length)
				{
					if(chars[i] == '*' && i + 1 < chars.Length && chars[i + 1] == '/')
					{
						BlankChar(chars, i++);
						BlankChar(chars, i++);
						break;
					}
					BlankChar(chars, i++);
				}
				continue;
			}

			i++;
		}

		return new string(chars);
	}

	private static void BlankChar(char[] chars, int index)
	{
		if(chars[index] != '\n' && chars[index] != '\r')
		{
			chars[index] = ' ';
		}
	}

	private static void SkipCSharpStringOrChar(string content, ref int i)
	{
		char quote = content[i++];
		while(i < content.Length)
		{
			if(content[i] == '\\')
			{
				i += 2;
				continue;
			}

			if(content[i] == quote)
			{
				i++;
				return;
			}

			i++;
		}
	}

	private static void SkipVerbatimString(string content, ref int i)
	{
		i += 2; // Skip @"
		while(i < content.Length)
		{
			if(content[i] == '"')
			{
				if(i + 1 < content.Length && content[i + 1] == '"')
				{
					i += 2;
					continue;
				}
				i++;
				return;
			}
			i++;
		}
	}

	private static void SkipWhitespace(string content, ref int i)
	{
		while(i < content.Length && char.IsWhiteSpace(content[i]))
		{
			i++;
		}
	}

	private static bool IsTagNameStart(char c) => char.IsLetter(c);

	private static bool IsTagNameChar(char c) => char.IsLetterOrDigit(c) || c is '-' or '_' or ':';

	private static int GetLineNumber(string content, int index)
	{
		int line = 1;
		int limit = Math.Min(index, content.Length);
		for(int i = 0; i < limit; i++)
		{
			if(content[i] == '\n')
			{
				line++;
			}
		}
		return line;
	}

	private static IEnumerable<string> EnumerateSourceFiles(string rootDirectory, string searchPattern)
	{
		var pending = new Stack<string>();
		pending.Push(rootDirectory);

		while(pending.Count > 0)
		{
			var current = pending.Pop();

			foreach(var file in Directory.EnumerateFiles(current, searchPattern, SearchOption.TopDirectoryOnly))
			{
				yield return file;
			}

			foreach(var subDir in Directory.EnumerateDirectories(current))
			{
				var dirName = Path.GetFileName(subDir);
				if(!ExcludedDirectories.Contains(dirName))
				{
					pending.Push(subDir);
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

	private sealed record HtmlAttribute(string Name, string? Value, int Line);
	private sealed record NamedArgument(string? Name, string Expression);
	private sealed record ViewContext(string Area, string? Controller, string? PagePath = null, bool IsRazorPage = false);
	private sealed record ControllerIdentity(string Area, string Controller);
	private sealed record PageIdentity(string Area, string ViewEnginePath);
	private sealed record EnclosingControllerSpan(int Start, int End, ControllerIdentity Identity);
	private sealed record EnclosingPageSpan(int Start, int End, PageIdentity Identity);
	private sealed record ParsedCall(ClassifiedValue Action, ClassifiedValue Controller, ClassifiedValue Area);
	private sealed record ParsedPageCall(ClassifiedValue Page, ClassifiedValue Handler, ClassifiedValue Area);
	private sealed record ParsedRazorFile(string RelativePath, string StrippedRazor, ViewContext ViewContext, LayoutAssignment LayoutAssignment);

	private enum LayoutAssignmentKind
	{
		None,
		Literal,
		Null,
		Dynamic
	}

	private readonly record struct LayoutAssignment(LayoutAssignmentKind Kind, string? LayoutName)
	{
		public static LayoutAssignment None() => new(LayoutAssignmentKind.None, null);
		public static LayoutAssignment Null() => new(LayoutAssignmentKind.Null, null);
		public static LayoutAssignment Dynamic() => new(LayoutAssignmentKind.Dynamic, null);
		public static LayoutAssignment Literal(string layoutName) => new(LayoutAssignmentKind.Literal, layoutName);
	}

	private enum ValueKind
	{
		Missing,
		Literal,
		Skipped
	}

	private readonly record struct ClassifiedValue(ValueKind Kind, string? LiteralValue)
	{
		public static ClassifiedValue Missing() => new(ValueKind.Missing, null);
		public static ClassifiedValue Skipped() => new(ValueKind.Skipped, null);
		public static ClassifiedValue Literal(string value) => new(ValueKind.Literal, value);
	}

	private readonly record struct AreaTarget(bool IsAny, string? Name)
	{
		public static AreaTarget Any() => new(true, null);
		public static AreaTarget Exact(string area) => new(false, area);
	}

	private enum ControllerTargetKind
	{
		Exact,
		AnyInArea,
		Skipped
	}

	private readonly record struct ControllerTarget(ControllerTargetKind Kind, string? Name)
	{
		public static ControllerTarget Exact(string name) => new(ControllerTargetKind.Exact, name);
		public static ControllerTarget AnyInArea() => new(ControllerTargetKind.AnyInArea, null);
		public static ControllerTarget Skipped() => new(ControllerTargetKind.Skipped, null);
	}

	private sealed class ActionCatalog
	{
		private readonly Dictionary<string, Dictionary<string, HashSet<string>>> _areas = new(StringComparer.OrdinalIgnoreCase);
		private readonly Dictionary<(string Area, string Controller, string Action), ActionParameterSet> _actionParameters = new(new ActionKeyComparer());
		private readonly Dictionary<(string Namespace, string ClassName), ControllerIdentity> _byType = new(new NamespaceClassComparer());

		private readonly Dictionary<string, Dictionary<string, PageEntry>> _pagesByArea = new(StringComparer.OrdinalIgnoreCase);
		private readonly Dictionary<(string Namespace, string ClassName), PageIdentity> _pagesByType = new(new NamespaceClassComparer());
		private readonly Dictionary<string, PageIdentity> _pagesByRelativePath = new(StringComparer.OrdinalIgnoreCase);

		public static async Task<ActionCatalog> BuildAsync(
			IActionDescriptorCollectionProvider provider,
			PageLoader? pageLoader,
			CancellationToken cancellationToken)
		{
			var catalog = new ActionCatalog();

			foreach(var descriptor in provider.ActionDescriptors.Items.OfType<ControllerActionDescriptor>())
			{
				var area = descriptor.RouteValues.TryGetValue("area", out var areaValue) && !string.IsNullOrWhiteSpace(areaValue)
					? areaValue
					: "";
				var controller = descriptor.ControllerName;
				var action = descriptor.ActionName;

				if(!catalog._areas.TryGetValue(area, out var controllers))
				{
					controllers = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
					catalog._areas[area] = controllers;
				}

				if(!controllers.TryGetValue(controller, out var actions))
				{
					actions = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
					controllers[controller] = actions;
				}

				actions.Add(action);

				var actionKey = (area, controller, action);
				if(!catalog._actionParameters.TryGetValue(actionKey, out var paramSet))
				{
					paramSet = new ActionParameterSet();
					catalog._actionParameters[actionKey] = paramSet;
				}

				CollectActionParameters(descriptor, paramSet);

				var typeInfo = descriptor.ControllerTypeInfo;
				catalog._byType[(typeInfo.Namespace ?? "", typeInfo.Name)] = new ControllerIdentity(area, controller);
			}

			foreach(var pageDescriptor in provider.ActionDescriptors.Items.OfType<PageActionDescriptor>())
			{
				cancellationToken.ThrowIfCancellationRequested();

				var area = !string.IsNullOrWhiteSpace(pageDescriptor.AreaName)
					? pageDescriptor.AreaName
					: pageDescriptor.RouteValues.TryGetValue("area", out var areaValue) && !string.IsNullOrWhiteSpace(areaValue)
						? areaValue
						: "";
				var viewEnginePath = NormalizePagePath(pageDescriptor.ViewEnginePath);
				if(string.IsNullOrEmpty(viewEnginePath))
				{
					continue;
				}

				if(!catalog._pagesByArea.TryGetValue(area, out var pages))
				{
					pages = new Dictionary<string, PageEntry>(StringComparer.OrdinalIgnoreCase);
					catalog._pagesByArea[area] = pages;
				}

				if(!pages.TryGetValue(viewEnginePath, out var entry))
				{
					entry = new PageEntry();
					pages[viewEnginePath] = entry;
				}

				CollectRouteTemplateParameters(pageDescriptor.AttributeRouteInfo?.Template, entry.BaseParameters);

				if(!string.IsNullOrWhiteSpace(pageDescriptor.RelativePath))
				{
					var normalizedRelPath = NormalizeRelativePath(pageDescriptor.RelativePath.TrimStart('/'));
					if(!string.IsNullOrEmpty(normalizedRelPath))
					{
						catalog._pagesByRelativePath[normalizedRelPath] = new PageIdentity(area, viewEnginePath);
					}
				}

				CompiledPageActionDescriptor? compiled = pageDescriptor as CompiledPageActionDescriptor;
				if(compiled is null && pageLoader is not null)
				{
					compiled = await pageLoader.LoadAsync(pageDescriptor, EndpointMetadataCollection.Empty);
				}

				if(compiled is not null)
				{
					entry.HasCompiledMetadata = true;
					CollectCompiledPageMetadata(compiled, entry, area, viewEnginePath, catalog);
				}
			}

			return catalog;
		}

		private static void CollectCompiledPageMetadata(
			CompiledPageActionDescriptor compiled,
			PageEntry entry,
			string area,
			string viewEnginePath,
			ActionCatalog catalog)
		{
			var identity = new PageIdentity(area, viewEnginePath);

			if(compiled.ModelTypeInfo is not null)
			{
				catalog._pagesByType[(compiled.ModelTypeInfo.Namespace ?? "", compiled.ModelTypeInfo.Name)] = identity;
			}

			if(compiled.HandlerTypeInfo is not null)
			{
				catalog._pagesByType[(compiled.HandlerTypeInfo.Namespace ?? "", compiled.HandlerTypeInfo.Name)] = identity;
			}

			if(compiled.BoundProperties is not null)
			{
				foreach(var prop in compiled.BoundProperties)
				{
					CollectParameterDescriptor(prop, entry.BaseParameters);
				}
			}

			if(compiled.HandlerMethods is not null)
			{
				foreach(var handler in compiled.HandlerMethods)
				{
					var handlerName = handler.Name ?? "";
					if(!string.IsNullOrEmpty(handlerName))
					{
						entry.Handlers.Add(handlerName);
					}

					if(!entry.HandlerParameters.TryGetValue(handlerName, out var handlerParamSet))
					{
						handlerParamSet = new ActionParameterSet();
						entry.HandlerParameters[handlerName] = handlerParamSet;
					}

					if(handler.Parameters is not null)
					{
						foreach(var param in handler.Parameters)
						{
							CollectParameterDescriptor(param, handlerParamSet);
						}
					}
				}
			}
		}

		private static void CollectActionParameters(ControllerActionDescriptor descriptor, ActionParameterSet paramSet)
		{
			CollectRouteTemplateParameters(descriptor.AttributeRouteInfo?.Template, paramSet);

			foreach(var parameter in descriptor.Parameters)
			{
				CollectParameterDescriptor(parameter, paramSet);
			}
		}

		private static void CollectRouteTemplateParameters(string? template, ActionParameterSet paramSet)
		{
			if(string.IsNullOrWhiteSpace(template))
			{
				return;
			}

			foreach(Match match in RouteTemplateParameterRegex.Matches(template))
			{
				paramSet.Names.Add(match.Groups["name"].Value);
			}
		}

		private static void CollectParameterDescriptor(ParameterDescriptor parameter, ActionParameterSet paramSet)
		{
			if(parameter.BindingInfo?.BindingSource == BindingSource.Services ||
				parameter.ParameterType == typeof(CancellationToken))
			{
				return;
			}

			if(!string.IsNullOrWhiteSpace(parameter.Name))
			{
				paramSet.Names.Add(parameter.Name);
			}

			if(!string.IsNullOrWhiteSpace(parameter.BindingInfo?.BinderModelName))
			{
				paramSet.Names.Add(parameter.BindingInfo.BinderModelName);
			}

			var paramType = Nullable.GetUnderlyingType(parameter.ParameterType) ?? parameter.ParameterType;
			if(IsDictionaryType(paramType))
			{
				paramSet.AllowAny = true;
				return;
			}

			if(!IsSimpleType(paramType))
			{
				foreach(var prop in paramType.GetProperties(BindingFlags.Public | BindingFlags.Instance))
				{
					if(prop.CanWrite && prop.GetIndexParameters().Length == 0)
					{
						paramSet.Names.Add(prop.Name);
					}
				}
			}
		}

		private static bool IsSimpleType(Type type)
		{
			return type.IsPrimitive ||
				type.IsEnum ||
				type == typeof(string) ||
				type == typeof(decimal) ||
				type == typeof(DateTime) ||
				type == typeof(DateTimeOffset) ||
				type == typeof(TimeSpan) ||
				type == typeof(Guid) ||
				type == typeof(DateOnly) ||
				type == typeof(TimeOnly) ||
				type == typeof(Uri);
		}

		private static bool IsDictionaryType(Type type)
		{
			if(type.IsGenericType && type.GetGenericTypeDefinition() == typeof(Dictionary<,>))
			{
				return true;
			}

			return type.GetInterfaces().Any(i =>
				i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IDictionary<,>));
		}

		public bool ActionAcceptsRouteParameter(string area, string controller, string action, string paramName)
		{
			if(!_actionParameters.TryGetValue((area, controller, action), out var paramSet))
			{
				return false;
			}

			return paramSet.AllowAny || paramSet.Names.Contains(paramName);
		}

		public IEnumerable<string> GetActionParameters(string area, string controller, string action)
		{
			return _actionParameters.TryGetValue((area, controller, action), out var paramSet)
				? paramSet.Names
				: [];
		}

		public bool TryGetControllerByType(string ns, string className, out ControllerIdentity identity)
		{
			return _byType.TryGetValue((ns, className), out identity!);
		}

		public bool ControllerExists(string area, string controller)
		{
			return _areas.TryGetValue(area, out var controllers) && controllers.ContainsKey(controller);
		}

		public bool ActionExists(string area, string controller, string action)
		{
			return _areas.TryGetValue(area, out var controllers) &&
				controllers.TryGetValue(controller, out var actions) &&
				actions.Contains(action);
		}

		public bool ActionExistsInArea(AreaTarget areaTarget, string action)
		{
			if(areaTarget.IsAny)
			{
				return _areas.Values.Any(controllers => controllers.Values.Any(actions => actions.Contains(action)));
			}

			return _areas.TryGetValue(areaTarget.Name!, out var controllers) &&
				controllers.Values.Any(actions => actions.Contains(action));
		}

		public List<string> GetAreasForController(string controller)
		{
			return _areas
				.Where(kvp => kvp.Value.ContainsKey(controller))
				.Select(kvp => kvp.Key)
				.ToList();
		}

		public IEnumerable<string> GetControllers(string area)
		{
			return _areas.TryGetValue(area, out var controllers) ? controllers.Keys : [];
		}

		public IEnumerable<string> GetActions(string area, string controller)
		{
			return _areas.TryGetValue(area, out var controllers) && controllers.TryGetValue(controller, out var actions)
				? actions
				: [];
		}

		public bool HasPages => _pagesByArea.Values.Any(pages => pages.Count > 0);

		public bool TryGetPageByType(string ns, string className, out PageIdentity identity)
		{
			return _pagesByType.TryGetValue((ns, className), out identity!);
		}

		public bool TryGetPageByRelativePath(string relativePath, out PageIdentity identity)
		{
			return _pagesByRelativePath.TryGetValue(relativePath, out identity!);
		}

		public bool PageExists(string area, string pagePath)
		{
			return _pagesByArea.TryGetValue(area, out var pages) && pages.ContainsKey(pagePath);
		}

		public List<string> GetAreasForPage(string pagePath)
		{
			return _pagesByArea
				.Where(kvp => kvp.Value.ContainsKey(pagePath))
				.Select(kvp => kvp.Key)
				.ToList();
		}

		public IEnumerable<string> GetPages(string area)
		{
			return _pagesByArea.TryGetValue(area, out var pages) ? pages.Keys : [];
		}

		public bool PageHasCompiledMetadata(string area, string pagePath)
		{
			return _pagesByArea.TryGetValue(area, out var pages) &&
				pages.TryGetValue(pagePath, out var entry) &&
				entry.HasCompiledMetadata;
		}

		public bool PageHandlerExists(string area, string pagePath, string handlerName)
		{
			if(!_pagesByArea.TryGetValue(area, out var pages) ||
				!pages.TryGetValue(pagePath, out var entry))
			{
				return false;
			}

			return !entry.HasCompiledMetadata || entry.Handlers.Contains(handlerName);
		}

		public IEnumerable<string> GetPageHandlers(string area, string pagePath)
		{
			return _pagesByArea.TryGetValue(area, out var pages) && pages.TryGetValue(pagePath, out var entry)
				? entry.Handlers
				: [];
		}

		public bool PageAcceptsRouteParameter(string area, string pagePath, string? handlerName, string paramName)
		{
			if(!_pagesByArea.TryGetValue(area, out var pages) ||
				!pages.TryGetValue(pagePath, out var entry))
			{
				return false;
			}

			if(!entry.HasCompiledMetadata)
			{
				return true;
			}

			if(entry.BaseParameters.AllowAny || entry.BaseParameters.Names.Contains(paramName))
			{
				return true;
			}

			if(!string.IsNullOrEmpty(handlerName))
			{
				return entry.HandlerParameters.TryGetValue(handlerName, out var handlerParams) &&
					(handlerParams.AllowAny || handlerParams.Names.Contains(paramName));
			}

			if(entry.HandlerParameters.TryGetValue("", out var defaultParams) &&
				(defaultParams.AllowAny || defaultParams.Names.Contains(paramName)))
			{
				return true;
			}

			return false;
		}

		public IEnumerable<string> GetPageParameters(string area, string pagePath, string? handlerName)
		{
			if(!_pagesByArea.TryGetValue(area, out var pages) ||
				!pages.TryGetValue(pagePath, out var entry))
			{
				return [];
			}

			var names = new HashSet<string>(entry.BaseParameters.Names, StringComparer.OrdinalIgnoreCase);
			var key = handlerName ?? "";
			if(entry.HandlerParameters.TryGetValue(key, out var handlerParams))
			{
				names.UnionWith(handlerParams.Names);
			}

			return names;
		}

		private sealed class PageEntry
		{
			public bool HasCompiledMetadata { get; set; }
			public HashSet<string> Handlers { get; } = new(StringComparer.OrdinalIgnoreCase);
			public ActionParameterSet BaseParameters { get; } = new();
			public Dictionary<string, ActionParameterSet> HandlerParameters { get; } = new(StringComparer.OrdinalIgnoreCase);
		}

		private sealed class ActionParameterSet
		{
			public HashSet<string> Names { get; } = new(StringComparer.OrdinalIgnoreCase);
			public bool AllowAny { get; set; }
		}

		private sealed class ActionKeyComparer : IEqualityComparer<(string Area, string Controller, string Action)>
		{
			public bool Equals((string Area, string Controller, string Action) x, (string Area, string Controller, string Action) y)
			{
				return StringComparer.OrdinalIgnoreCase.Equals(x.Area, y.Area) &&
					StringComparer.OrdinalIgnoreCase.Equals(x.Controller, y.Controller) &&
					StringComparer.OrdinalIgnoreCase.Equals(x.Action, y.Action);
			}

			public int GetHashCode((string Area, string Controller, string Action) obj)
			{
				return HashCode.Combine(
					StringComparer.OrdinalIgnoreCase.GetHashCode(obj.Area),
					StringComparer.OrdinalIgnoreCase.GetHashCode(obj.Controller),
					StringComparer.OrdinalIgnoreCase.GetHashCode(obj.Action));
			}
		}

		private sealed class NamespaceClassComparer : IEqualityComparer<(string Namespace, string ClassName)>
		{
			public bool Equals((string Namespace, string ClassName) x, (string Namespace, string ClassName) y)
			{
				return string.Equals(x.Namespace, y.Namespace, StringComparison.Ordinal) &&
					string.Equals(x.ClassName, y.ClassName, StringComparison.Ordinal);
			}

			public int GetHashCode((string Namespace, string ClassName) obj)
			{
				return HashCode.Combine(
					StringComparer.Ordinal.GetHashCode(obj.Namespace),
					StringComparer.Ordinal.GetHashCode(obj.ClassName));
			}
		}
	}
}