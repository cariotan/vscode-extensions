const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const IGNORED_DIRS = new Set(['bin', 'obj', '.git', '.vs', 'node_modules', 'wwwroot']);

const VALIDATION_FILES = [
	'Services/Validation/ConfigurationValidationHostedService.cs',
	'Services/Validation/MvcRouteValidationHostedService.cs',
	'Services/Validation/ReflectionFromServicesValidator.cs',
	'Services/Validation/ScopeGetRequiredServiceValidator.cs'
];

const HELPER_FILES = [
	'Filters/SelectAttribute.cs',
	'Static Class/AddSerilog.cs',
	'Static Class/AddValidationDuringDevelopment.cs',
	'Static Class/EnsureAppsettingConfigured.cs',
	'Static Class/EnsureAppWritePermissionOrThrow.cs',
	'Static Class/LoggerExtensions.cs',
	'Static Class/Js.cs',
	'Static Class/UseCustomHotReload.cs',
	'Static Class/Configuration/GetStringOrThrow.cs',
	'Static Class/Configuration/GetSectionOrThrow.cs'
];

const OBJECT_EDITOR_TEMPLATE_REL_PATH = 'Shared/EditorTemplates/Object.cshtml';

const ASSET_FILES = [
	'.editorconfig',
	'Directory.Build.targets',
	'wwwroot/js/devonly/custom-hotreload.js',
	'wwwroot/js/devonly/error-banner.js',
	'wwwroot/js/devonly/strict.js',
	'wwwroot/js/devonly/ids.js',
	'wwwroot/js/strict-ids.js'
];

const DEV_ONLY_CONTENT_UPDATES = [
	'wwwroot\\js\\devonly\\**'
];

const SERILOG_PACKAGES = [
	{ include: 'Serilog.AspNetCore', version: '11.0.1' },
	{ include: 'Serilog.Settings.Configuration', version: '11.0.1' },
	{ include: 'Serilog.Sinks.File', version: '8.0.0' }
];

/**
 * Checks whether a .csproj file uses the Microsoft.NET.Sdk.Web SDK.
 * Supports both <Project Sdk="Microsoft.NET.Sdk.Web"> and <Sdk Name="Microsoft.NET.Sdk.Web" />.
 * @param {string} csprojContent
 * @returns {boolean}
 */
function isWebSdkCsproj(csprojContent) {
	if (!csprojContent || typeof csprojContent !== 'string') {
		return false;
	}

	const projectSdkRegex = /<Project\b[^>]*\bSdk\s*=\s*["']Microsoft\.NET\.Sdk\.Web(?:\/[^"']*)?["']/i;
	const sdkElementRegex = /<Sdk\b[^>]*\bName\s*=\s*["']Microsoft\.NET\.Sdk\.Web["']/i;
	return projectSdkRegex.test(csprojContent) || sdkElementRegex.test(csprojContent);
}

/**
 * Collects all existing .cs filenames (lowercase) under projectDir, skipping build/vendor folders.
 * @param {string} projectDir
 * @returns {Promise<Set<string>>}
 */
async function collectExistingCsFileNames(projectDir) {
	/** @type {Set<string>} */
	const names = new Set();
	/** @type {string[]} */
	const stack = [projectDir];

	while (stack.length > 0) {
		const current = stack.pop();
		let entries;
		try {
			entries = await fs.promises.readdir(current, { withFileTypes: true });
		} catch {
			continue;
		}

		for (const entry of entries) {
			if (entry.isDirectory()) {
				if (!IGNORED_DIRS.has(entry.name.toLowerCase())) {
					stack.push(path.join(current, entry.name));
				}
			} else if (entry.isFile() && entry.name.toLowerCase().endsWith('.cs')) {
				names.add(entry.name.toLowerCase());
			}
		}
	}

	return names;
}

/**
 * Returns which relative template paths from fileList are missing from projectDir.
 * A file is considered present if either the exact target path exists OR a file
 * with the same basename already exists anywhere in the project.
 * @param {string} projectDir
 * @param {string[]} fileList
 * @param {Set<string>} [existingCsNames]
 * @returns {Promise<string[]>}
 */
async function getMissingFiles(projectDir, fileList, existingCsNames) {
	const names = existingCsNames || (await collectExistingCsFileNames(projectDir));
	/** @type {string[]} */
	const missing = [];

	for (const relPath of fileList) {
		const fullPath = path.join(projectDir, relPath);
		const baseName = path.basename(relPath).toLowerCase();
		if (names.has(baseName) || fs.existsSync(fullPath)) {
			continue;
		}
		missing.push(relPath);
	}

	return missing;
}

/**
 * Returns missing Services/Validation files for a project directory.
 * @param {string} projectDir
 * @returns {Promise<string[]>}
 */
async function getMissingValidationFiles(projectDir) {
	return getMissingFiles(projectDir, VALIDATION_FILES);
}

/**
 * Detects line ending style (\r\n or \n) from content.
 * @param {string} content
 * @returns {string}
 */
function detectEol(content) {
	return content.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * Detects indentation unit (tab or spaces) from content.
 * @param {string} content
 * @returns {string}
 */
function detectIndentUnit(content) {
	const lines = content.split(/\r?\n/);
	for (const line of lines) {
		if (/^\t+[^\s]/.test(line)) {
			return '\t';
		}
		const match = line.match(/^( +)[^\s]/);
		if (match) {
			return match[1].length >= 4 ? '    ' : '  ';
		}
	}
	return '\t';
}

/**
 * Produces minimal Program.cs content with validation services and UseCustomHotReload() wired up.
 * @param {string | null} existingContent - null if Program.cs does not exist yet
 * @param {{ uiKind?: 'Views' | 'Pages' | null }} [options]
 * @returns {{ content: string, changed: boolean }}
 */
function patchProgramCsContent(existingContent, options) {
	const uiKind = options && (options.uiKind === 'Views' || options.uiKind === 'Pages') ? options.uiKind : null;

	if (existingContent === null) {
		const eol = '\r\n';
		const lines = [
			'var builder = WebApplication.CreateBuilder(args);',
			'builder.Configuration.EnsureAppsettingConfigured();',
			'',
			'builder.AddSerilog();'
		];
		if (uiKind === 'Pages') {
			lines.push('builder.Services.AddRazorPages();');
		} else if (uiKind === 'Views') {
			lines.push('builder.Services.AddControllersWithViews();');
		}
		lines.push(
			'',
			'builder.AddValidationDuringDevelopment();',
			'var app = builder.Build();',
			'',
			'app.UseCustomHotReload();'
		);
		lines.push('app.UseStaticFiles();');
		if (uiKind === 'Pages') {
			lines.push('app.MapRazorPages();');
		} else if (uiKind === 'Views') {
			lines.push('app.MapDefaultControllerRoute();');
		}
		lines.push(
			'',
			'app.Run();'
		);
		return { content: lines.join(eol), changed: true };
	}

	const eol = detectEol(existingContent);

	let workingContent = existingContent;
	let changed = false;

	// Detect builder & app variable names if customized
	const createBuilderLineMatch = workingContent.match(
		/^([ \t]*)(?:var|WebApplicationBuilder)\s+([A-Za-z_]\w*)\s*=\s*WebApplication\.CreateBuilder\s*\([^)]*\)\s*;[ \t]*$/m
	);
	const createBuilderMatch = workingContent.match(
		/\b(?:var|WebApplicationBuilder)\s+([A-Za-z_]\w*)\s*=\s*WebApplication\.CreateBuilder\s*\(/
	);
	const initialBuildMatch = workingContent.match(
		/^([ \t]*)(?:var|WebApplication)\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\.Build\s*\(\s*\)\s*;[ \t]*$/m
	);

	const builderVar =
		(initialBuildMatch && initialBuildMatch[3]) ||
		(createBuilderLineMatch && createBuilderLineMatch[2]) ||
		(createBuilderMatch && createBuilderMatch[1]) ||
		'builder';
	const appVar = (initialBuildMatch && initialBuildMatch[2]) || 'app';

	const uiServiceLine =
		uiKind === 'Pages'
			? `${builderVar}.Services.AddRazorPages();`
			: uiKind === 'Views'
				? `${builderVar}.Services.AddControllersWithViews();`
				: null;
	const uiMapLine =
		uiKind === 'Pages'
			? `${appVar}.MapRazorPages();`
			: uiKind === 'Views'
				? `${appVar}.MapDefaultControllerRoute();`
				: null;

	const needsEnsureAppsetting = !/\bEnsureAppsettingConfigured\s*\(/.test(workingContent);
	const needsValidation = !/\.\s*AddValidationDuringDevelopment\s*\(/.test(workingContent);
	const needsSerilog =
		!/\.\s*AddSerilog\s*\(/.test(workingContent) &&
		!/\bSetupServices_AddSerilog\s*\(/.test(workingContent);
	const needsUiService =
		(uiKind === 'Pages' && !/\bAddRazorPages\s*\(/.test(workingContent)) ||
		(uiKind === 'Views' && !/\bAddControllersWithViews\s*\(/.test(workingContent));
	const needsUiMap =
		(uiKind === 'Pages' && !/\bMapRazorPages\s*\(/.test(workingContent)) ||
		(uiKind === 'Views' && !/\bMapDefaultControllerRoute\s*\(/.test(workingContent));
	const needsHotReload = !/\.\s*UseCustomHotReload\s*\(\s*\)/.test(workingContent);
	const needsStaticFiles =
		!/\.\s*UseStaticFiles\s*\(/.test(workingContent) &&
		!/\.\s*MapStaticAssets\s*\(/.test(workingContent);

	/** @type {string[]} */
	const missingSetupLines = [];
	if (needsEnsureAppsetting) {
		missingSetupLines.push(`${builderVar}.Configuration.EnsureAppsettingConfigured();`);
	}
	if (needsSerilog) {
		missingSetupLines.push(`${builderVar}.AddSerilog();`);
	}

	if (
		missingSetupLines.length === 0 &&
		!needsValidation &&
		!needsUiService &&
		!needsUiMap &&
		!needsHotReload &&
		!needsStaticFiles
	) {
		return { content: existingContent, changed: false };
	}

	let setupInserted = false;
	if (createBuilderLineMatch && (missingSetupLines.length > 0 || (needsUiService && uiServiceLine))) {
		const cbIndent = createBuilderLineMatch[1];
		const insertPos = createBuilderLineMatch.index + createBuilderLineMatch[0].length;
		let insertion = '';
		if (needsEnsureAppsetting) {
			insertion += `${eol}${cbIndent}${builderVar}.Configuration.EnsureAppsettingConfigured();`;
		}
		/** @type {string[]} */
		const serviceGroup = [];
		if (needsSerilog) {
			serviceGroup.push(`${cbIndent}${builderVar}.AddSerilog();`);
		}
		if (needsUiService && uiServiceLine) {
			serviceGroup.push(`${cbIndent}${uiServiceLine}`);
		}
		if (serviceGroup.length > 0) {
			insertion += `${eol}${eol}${serviceGroup.join(eol)}`;
		}
		workingContent = workingContent.slice(0, insertPos) + insertion + workingContent.slice(insertPos);
		setupInserted = true;
		changed = true;
	}

	const buildMatch = workingContent.match(
		/^([ \t]*)(?:var|WebApplication)\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\.Build\s*\(\s*\)\s*;[ \t]*$/m
	);

	if (buildMatch) {
		const baseIndent = buildMatch[1];
		const matchIndex = buildMatch.index;
		const matchedLine = buildMatch[0];
		const before = workingContent.slice(0, matchIndex);
		const after = workingContent.slice(matchIndex + matchedLine.length);

		/** @type {string[]} */
		const preBuildParts = [];
		if (!setupInserted && needsEnsureAppsetting) {
			preBuildParts.push(`${baseIndent}${builderVar}.Configuration.EnsureAppsettingConfigured();`);
		}
		if (!setupInserted) {
			/** @type {string[]} */
			const serviceGroup = [];
			if (needsSerilog) {
				serviceGroup.push(`${baseIndent}${builderVar}.AddSerilog();`);
			}
			if (needsUiService && uiServiceLine) {
				serviceGroup.push(`${baseIndent}${uiServiceLine}`);
			}
			if (serviceGroup.length > 0) {
				preBuildParts.push(serviceGroup.join(eol));
			}
		}

		let prefix = before;
		if (preBuildParts.length > 0) {
			const preBuildText = preBuildParts.join(`${eol}${eol}`);
			const needsLeadingBlank = prefix.length > 0 && !/\r?\n[ \t]*\r?\n$/.test(prefix);
			const separator = prefix.length === 0 ? '' : needsLeadingBlank ? eol : '';
			prefix = `${prefix}${separator}${preBuildText}${eol}${eol}`;
		}

		let replacementLine = matchedLine;
		if (needsValidation) {
			replacementLine = `${baseIndent}${builderVar}.AddValidationDuringDevelopment();${eol}${replacementLine}`;
		}
		/** @type {string[]} */
		const postBuildLines = [];
		if (needsHotReload) {
			postBuildLines.push(`${baseIndent}${appVar}.UseCustomHotReload();`);
		}
		if (needsStaticFiles) {
			postBuildLines.push(`${baseIndent}${appVar}.UseStaticFiles();`);
		}
		if (needsUiMap && uiMapLine) {
			postBuildLines.push(`${baseIndent}${uiMapLine}`);
		}
		if (postBuildLines.length > 0) {
			replacementLine += `${eol}${eol}${postBuildLines.join(eol)}`;
		}

		return { content: `${prefix}${replacementLine}${after}`, changed: true };
	}

	// No builder.Build() line yet: append minimal required statements
	const trimmedEnd = workingContent.replace(/[ \t\r\n]+$/, '');
	/** @type {string[]} */
	const sections = [];
	if (trimmedEnd.length > 0) {
		sections.push(trimmedEnd);
	}
	if (!createBuilderMatch) {
		const builderLines = [`var ${builderVar} = WebApplication.CreateBuilder(args);`];
		if (needsEnsureAppsetting) {
			builderLines.push(`${builderVar}.Configuration.EnsureAppsettingConfigured();`);
		}
		sections.push(builderLines.join(eol));
		/** @type {string[]} */
		const serviceGroup = [];
		if (needsSerilog) {
			serviceGroup.push(`${builderVar}.AddSerilog();`);
		}
		if (needsUiService && uiServiceLine) {
			serviceGroup.push(uiServiceLine);
		}
		if (serviceGroup.length > 0) {
			sections.push(serviceGroup.join(eol));
		}
	} else if (!setupInserted) {
		if (needsEnsureAppsetting) {
			sections.push(`${builderVar}.Configuration.EnsureAppsettingConfigured();`);
		}
		/** @type {string[]} */
		const serviceGroup = [];
		if (needsSerilog) {
			serviceGroup.push(`${builderVar}.AddSerilog();`);
		}
		if (needsUiService && uiServiceLine) {
			serviceGroup.push(uiServiceLine);
		}
		if (serviceGroup.length > 0) {
			sections.push(serviceGroup.join(eol));
		}
	}
	const buildLines = [];
	if (needsValidation) {
		buildLines.push(`${builderVar}.AddValidationDuringDevelopment();`);
	}
	buildLines.push(`var ${appVar} = ${builderVar}.Build();`);
	sections.push(buildLines.join(eol));

	/** @type {string[]} */
	const postBuildLines = [];
	if (needsHotReload) {
		postBuildLines.push(`${appVar}.UseCustomHotReload();`);
	}
	if (needsStaticFiles) {
		postBuildLines.push(`${appVar}.UseStaticFiles();`);
	}
	if (needsUiMap && uiMapLine) {
		postBuildLines.push(uiMapLine);
	}
	if (postBuildLines.length > 0) {
		sections.push(postBuildLines.join(eol));
	}

	return { content: sections.join(`${eol}${eol}`), changed: true };
}

/**
 * Injects the dev/prod script tags (and @inject IWebHostEnvironment Environment if needed)
 * into an existing _Layout.cshtml if not already present, or creates a minimal _Layout.cshtml
 * when existingContent is null.
 * @param {string | null} existingContent - null if _Layout.cshtml does not exist yet
 * @returns {{ content: string, changed: boolean }}
 */
function patchLayoutCshtmlContent(existingContent) {
	if (existingContent === null) {
		const eol = '\r\n';
		const content = [
			'@inject IWebHostEnvironment Environment',
			'',
			'<!DOCTYPE html>',
			"<html lang='en'>",
			'<head>',
			"\t<meta charset='utf-8' />",
			"\t<meta name='viewport' content='width=device-width, initial-scale=1.0' />",
			'\t<title>@ViewData["Title"]</title>',
			'\t@if(Environment.IsDevelopment())',
			'\t{',
			"\t\t<script src='~/js/devonly/custom-hotreload.js' asp-append-version='true'></script>",
			"\t\t<script src='~/js/devonly/error-banner.js' asp-append-version='true'></script>",
			"\t\t<script src='~/js/devonly/strict.js' asp-append-version='true'></script>",
			"\t\t<script src='~/js/devonly/ids.js' asp-append-version='true'></script>",
			'\t}',
			'\telse',
			'\t{',
			"\t\t<script src='~/js/strict-ids.js' asp-append-version='true'></script>",
			'\t}',
			'</head>',
			'<body>',
			'\t@RenderBody()',
			'\t@await RenderSectionAsync("Scripts", required: false)',
			'</body>',
			'</html>'
		].join(eol);
		return { content, changed: true };
	}

	if (/custom-hotreload\.js/i.test(existingContent)) {
		return { content: existingContent, changed: false };
	}

	const eol = detectEol(existingContent);
	const indentUnit = detectIndentUnit(existingContent);
	const closingMatch = existingContent.match(/^([ \t]*)<\/head>/im) || existingContent.match(/^([ \t]*)<\/body>/im);

	if (!closingMatch) {
		return { content: existingContent, changed: false };
	}

	const closingIndent = closingMatch[1];
	const tagIndent = closingIndent + indentUnit;
	const innerIndent = tagIndent + indentUnit;
	const snippet = [
		`${tagIndent}@if(Environment.IsDevelopment())`,
		`${tagIndent}{`,
		`${innerIndent}<script src='~/js/devonly/custom-hotreload.js' asp-append-version='true'></script>`,
		`${innerIndent}<script src='~/js/devonly/error-banner.js' asp-append-version='true'></script>`,
		`${innerIndent}<script src='~/js/devonly/strict.js' asp-append-version='true'></script>`,
		`${innerIndent}<script src='~/js/devonly/ids.js' asp-append-version='true'></script>`,
		`${tagIndent}}`,
		`${tagIndent}else`,
		`${tagIndent}{`,
		`${innerIndent}<script src='~/js/strict-ids.js' asp-append-version='true'></script>`,
		`${tagIndent}}`
	].join(eol);

	const idx = closingMatch.index;
	const before = existingContent.slice(0, idx);
	const after = existingContent.slice(idx);
	const separator = before.length > 0 && !before.endsWith('\n') ? eol : '';

	let updated = `${before}${separator}${snippet}${eol}${after}`;

	if (!/@inject\s+(?:Microsoft\.AspNetCore\.Hosting\.)?IWebHostEnvironment\s+Environment\b/.test(updated)) {
		updated = `@inject IWebHostEnvironment Environment${eol}${eol}${updated}`;
	}

	return {
		content: updated,
		changed: true
	};
}

/**
 * Creates minimal _ViewStart.cshtml content setting Layout to _Layout.
 * @returns {string}
 */
function createViewStartCshtmlContent() {
	const eol = '\r\n';
	return [
		'@{',
		'\tLayout = "_Layout";',
		'}'
	].join(eol);
}

/**
 * Ensures @addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers and @inject IConfiguration Configuration
 * are present in _ViewImports.cshtml, or creates a minimal _ViewImports.cshtml when existingContent is null.
 * @param {string | null} existingContent - null if _ViewImports.cshtml does not exist yet
 * @returns {{ content: string, changed: boolean }}
 */
function patchViewImportsCshtmlContent(existingContent) {
	const tagHelperLine = '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers';
	const injectConfigLine = '@inject IConfiguration Configuration';
	if (existingContent === null) {
		const eol = '\r\n';
		return { content: [tagHelperLine, injectConfigLine].join(eol), changed: true };
	}

	const hasTagHelper = /@addTagHelper\s+\*\s*,\s*Microsoft\.AspNetCore\.Mvc\.TagHelpers\b/i.test(existingContent);
	const hasInjectConfig = /@inject\s+(?:Microsoft\.Extensions\.Configuration\.)?IConfiguration\s+Configuration\b/.test(existingContent);

	/** @type {string[]} */
	const missingLines = [];
	if (!hasTagHelper) {
		missingLines.push(tagHelperLine);
	}
	if (!hasInjectConfig) {
		missingLines.push(injectConfigLine);
	}

	if (missingLines.length === 0) {
		return { content: existingContent, changed: false };
	}

	const eol = detectEol(existingContent);
	const trimmedEnd = existingContent.replace(/[ \t\r\n]+$/, '');
	const appended = missingLines.join(eol);
	const content = trimmedEnd.length > 0 ? `${trimmedEnd}${eol}${appended}` : appended;
	return { content, changed: true };
}

/**
 * Adds missing Serilog PackageReferences and dev-only Content Update rules to a .csproj file,
 * or creates a new Microsoft.NET.Sdk.Web .csproj when existingContent is null.
 * @param {string | null} existingContent - null if .csproj does not exist yet
 * @returns {{ content: string, changed: boolean, addedPackages: string[] }}
 */
function patchCsprojContent(existingContent) {
	if (existingContent === null) {
		const eol = '\r\n';
		const lines = [
			'<Project Sdk="Microsoft.NET.Sdk.Web">',
			'\t<PropertyGroup>',
			'\t\t<TargetFramework>net11.0-windows</TargetFramework>',
			'\t\t<PlatformTarget>x64</PlatformTarget>',
			'\t\t<RuntimeIdentifier>win-x64</RuntimeIdentifier>',
			'\t\t<ImplicitUsings>enable</ImplicitUsings>',
			'\t\t<Nullable>enable</Nullable>',
			'\t\t<EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild>',
			'\t\t<RollForward>LatestMajor</RollForward>',
			'\t</PropertyGroup>',
			'',
			'\t<ItemGroup>',
			...SERILOG_PACKAGES.map(
				(pkg) => `\t\t<PackageReference Include="${pkg.include}" Version="${pkg.version}" />`
			),
			'\t</ItemGroup>',
			'',
			'\t<ItemGroup>',
			...DEV_ONLY_CONTENT_UPDATES.map(
				(relPath) => `\t\t<Content Update="${relPath}" CopyToPublishDirectory="Never" />`
			),
			'\t</ItemGroup>',
			'',
			'</Project>'
		];
		return {
			content: lines.join(eol),
			changed: true,
			addedPackages: SERILOG_PACKAGES.map((p) => p.include)
		};
	}

	let content = existingContent;
	let changed = false;
	const eol = detectEol(existingContent);
	const indentUnit = detectIndentUnit(existingContent);

	const missing = SERILOG_PACKAGES.filter((pkg) => {
		const escaped = pkg.include.replace(/\./g, '\\.');
		const regex = new RegExp(`<PackageReference\\b[^>]*\\bInclude\\s*=\\s*["']${escaped}["']`, 'i');
		return !regex.test(content);
	});

	/** @type {string[]} */
	let addedPackages = [];

	if (missing.length > 0) {
		const pkgGroupMatch = content.match(
			/(<ItemGroup\b[^>]*>[\s\S]*?<PackageReference\b[\s\S]*?)(\r?\n)([ \t]*)(<\/ItemGroup>)/i
		);

		if (pkgGroupMatch) {
			const groupIndent = pkgGroupMatch[3];
			const itemIndent = groupIndent + indentUnit;
			const lines = missing.map(
				(pkg) => `${itemIndent}<PackageReference Include="${pkg.include}" Version="${pkg.version}" />`
			);
			const insertion = `${pkgGroupMatch[1]}${eol}${lines.join(eol)}${pkgGroupMatch[2]}${groupIndent}${pkgGroupMatch[4]}`;
			content =
				content.slice(0, pkgGroupMatch.index) +
				insertion +
				content.slice(pkgGroupMatch.index + pkgGroupMatch[0].length);
			changed = true;
			addedPackages = missing.map((p) => p.include);
		} else {
			const closingProjectMatch = content.match(/^([ \t]*)<\/Project>/im);
			if (closingProjectMatch) {
				const baseIndent = closingProjectMatch[1];
				const groupIndent = baseIndent + indentUnit;
				const itemIndent = groupIndent + indentUnit;
				const block = [
					`${groupIndent}<ItemGroup>`,
					...missing.map(
						(pkg) => `${itemIndent}<PackageReference Include="${pkg.include}" Version="${pkg.version}" />`
					),
					`${groupIndent}</ItemGroup>`
				].join(eol);

				const idx = closingProjectMatch.index;
				const before = content.slice(0, idx);
				const after = content.slice(idx);
				const needsLeadingBlank = before.length > 0 && !/\r?\n[ \t]*\r?\n$/.test(before);
				const separator = before.length === 0 ? '' : needsLeadingBlank ? eol : '';
				content = `${before}${separator}${block}${eol}${eol}${after}`;
				changed = true;
				addedPackages = missing.map((p) => p.include);
			}
		}
	}

	const missingContentUpdates = DEV_ONLY_CONTENT_UPDATES.filter((relPath) => {
		const escaped = relPath.replace(/[.*+?^${}()|[\]\\]/g, (ch) => (ch === '\\' ? '[\\\\/]' : `\\${ch}`));
		const regex = new RegExp(`<Content\\b[^>]*\\bUpdate\\s*=\\s*["']${escaped}["']`, 'i');
		return !regex.test(content);
	});

	if (missingContentUpdates.length > 0) {
		const closingProjectMatch = content.match(/^([ \t]*)<\/Project>/im);
		if (closingProjectMatch) {
			const baseIndent = closingProjectMatch[1];
			const groupIndent = baseIndent + indentUnit;
			const itemIndent = groupIndent + indentUnit;
			const block = [
				`${groupIndent}<ItemGroup>`,
				...missingContentUpdates.map(
					(relPath) => `${itemIndent}<Content Update="${relPath}" CopyToPublishDirectory="Never" />`
				),
				`${groupIndent}</ItemGroup>`
			].join(eol);

			const idx = closingProjectMatch.index;
			const before = content.slice(0, idx);
			const after = content.slice(idx);
			const needsLeadingBlank = before.length > 0 && !/\r?\n[ \t]*\r?\n$/.test(before);
			const separator = before.length === 0 ? '' : needsLeadingBlank ? eol : '';
			content = `${before}${separator}${block}${eol}${eol}${after}`;
			changed = true;
		}
	}

	return { content, changed, addedPackages };
}

/**
 * Ensures required configuration properties exist in appsettings.json,
 * or creates a minimal appsettings.json if it does not exist yet.
 * @param {string | null} existingContent - null if appsettings.json does not exist yet
 * @returns {{ content: string, changed: boolean }}
 */
function patchAppSettingsContent(existingContent) {
	if (existingContent === null) {
		const eol = '\r\n';
		const defaultObj = {
			Serilog: {
				MinimumLevel: {
					Default: 'Information'
				}
			},
			AllowedHosts: '*',
			LogFolder: 'C:/AspNetLogs',
			RerunValidatorsOnHotReload: 'false'
		};
		const serialized = JSON.stringify(defaultObj, null, '\t').replace(/\n/g, eol);
		return { content: serialized, changed: true };
	}

	let parsed;
	try {
		parsed = JSON.parse(existingContent);
	} catch {
		return { content: existingContent, changed: false };
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { content: existingContent, changed: false };
	}

	let changed = false;
	if (!Object.prototype.hasOwnProperty.call(parsed, 'Serilog')) {
		parsed.Serilog = {
			MinimumLevel: {
				Default: 'Information'
			}
		};
		changed = true;
	}
	if (!Object.prototype.hasOwnProperty.call(parsed, 'AllowedHosts')) {
		parsed.AllowedHosts = '*';
		changed = true;
	}
	if (!Object.prototype.hasOwnProperty.call(parsed, 'LogFolder')) {
		parsed.LogFolder = 'C:/AspNetLogs';
		changed = true;
	}
	if (!Object.prototype.hasOwnProperty.call(parsed, 'RerunValidatorsOnHotReload')) {
		parsed.RerunValidatorsOnHotReload = 'false';
		changed = true;
	}

	if (!changed) {
		return { content: existingContent, changed: false };
	}

	const eol = detectEol(existingContent);
	const indentUnit = detectIndentUnit(existingContent);
	const serialized = JSON.stringify(parsed, null, indentUnit).replace(/\n/g, eol);
	return { content: serialized, changed: true };
}

/**
 * Finds the Web SDK .csproj file in projectDir, if any.
 * @param {string} projectDir
 * @returns {Promise<string | null>}
 */
async function findWebCsprojInDir(projectDir) {
	let entries;
	try {
		entries = await fs.promises.readdir(projectDir, { withFileTypes: true });
	} catch {
		return null;
	}

	for (const entry of entries) {
		if (entry.isFile() && entry.name.toLowerCase().endsWith('.csproj')) {
			const fullPath = path.join(projectDir, entry.name);
			try {
				const content = await fs.promises.readFile(fullPath, 'utf8');
				if (isWebSdkCsproj(content)) {
					return fullPath;
				}
			} catch {
				// ignore
			}
		}
	}

	return null;
}

/**
 * Creates minimal Properties/launchSettings.json content using the project directory name
 * as the *.localhost subdomain and a randomised port.
 * @param {string} projectDir
 * @param {number} [port]
 * @returns {string}
 */
function createLaunchSettingsContent(projectDir, port) {
	const rawName = path.basename(path.resolve(projectDir));
	const hostName = rawName
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/^-+|-+$/g, '') || 'app';
	const resolvedPort = typeof port === 'number' ? port : crypto.randomInt(5001, 8000);
	const eol = '\r\n';
	const obj = {
		profiles: {
			http: {
				commandName: 'Project',
				applicationUrl: `http://${hostName}.localhost:${resolvedPort}`,
				environmentVariables: {
					ASPNETCORE_ENVIRONMENT: 'Development'
				}
			}
		}
	};
	return JSON.stringify(obj, null, '\t').replace(/\n/g, eol);
}

/**
 * Returns true if either Views/Shared/_Layout.cshtml or Pages/Shared/_Layout.cshtml exists.
 * @param {string} projectDir
 * @returns {boolean}
 */
function hasLayoutFile(projectDir) {
	return (
		fs.existsSync(path.join(projectDir, 'Views', 'Shared', '_Layout.cshtml')) ||
		fs.existsSync(path.join(projectDir, 'Pages', 'Shared', '_Layout.cshtml'))
	);
}

/**
 * Copies missing validation, helper, and client asset files into projectDir and patches/creates Program.cs.
 * Also wires Serilog NuGet packages into the .csproj, creates/updates appsettings.json with required keys,
 * and wires dev/prod scripts into _Layout.cshtml (or creates a minimal one if options.createLayoutIn is set).
 * @param {string} projectDir
 * @param {string} templatesDir
 * @param {string} [csprojPath]
 * @param {{ createLayoutIn?: 'Views' | 'Pages' | null }} [options]
 * @returns {Promise<{ addedValidationFiles: string[], addedHelperFiles: string[], addedAssetFiles: string[], addedPackages: string[], programCsStatus: 'created' | 'updated' | 'unchanged', layoutUpdated: boolean, layoutStatus: 'created' | 'updated' | 'unchanged', appSettingsStatus: 'created' | 'updated' | 'unchanged' }>}
 */
async function scaffoldProject(projectDir, templatesDir, csprojPath, options) {
	const existingCsNames = await collectExistingCsFileNames(projectDir);
	const missingValidation = await getMissingFiles(projectDir, VALIDATION_FILES, existingCsNames);
	const missingHelpers = await getMissingFiles(projectDir, HELPER_FILES, existingCsNames);
	const missingAssets = ASSET_FILES.filter((relPath) => !fs.existsSync(path.join(projectDir, relPath)));

	for (const relPath of [...missingValidation, ...missingHelpers, ...missingAssets]) {
		const srcPath = path.join(templatesDir, relPath);
		const destPath = path.join(projectDir, relPath);
		await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
		await fs.promises.copyFile(srcPath, destPath);
	}

	/** @type {string[]} */
	let addedPackages = [];
	/** @type {'created' | 'updated' | 'unchanged'} */
	let csprojStatus = 'unchanged';
	const existingCsprojPath = csprojPath && fs.existsSync(csprojPath)
		? csprojPath
		: await findWebCsprojInDir(projectDir);
	if (existingCsprojPath) {
		const existingCsproj = await fs.promises.readFile(existingCsprojPath, 'utf8');
		const patchedCsproj = patchCsprojContent(existingCsproj);
		if (patchedCsproj.changed) {
			await fs.promises.writeFile(existingCsprojPath, patchedCsproj.content, 'utf8');
			addedPackages = patchedCsproj.addedPackages;
			csprojStatus = 'updated';
		}
	} else {
		const newCsprojPath = csprojPath || path.join(projectDir, `${path.basename(path.resolve(projectDir))}.csproj`);
		const createdCsproj = patchCsprojContent(null);
		await fs.promises.writeFile(newCsprojPath, createdCsproj.content, 'utf8');
		addedPackages = createdCsproj.addedPackages;
		csprojStatus = 'created';
	}

	const programCsPath = path.join(projectDir, 'Program.cs');
	const programCsExists = fs.existsSync(programCsPath);
	const existingProgramCs = programCsExists ? await fs.promises.readFile(programCsPath, 'utf8') : null;
	const uiKind = options && (options.createLayoutIn === 'Views' || options.createLayoutIn === 'Pages')
		? options.createLayoutIn
		: null;
	const { content, changed } = patchProgramCsContent(existingProgramCs, { uiKind });

	/** @type {'created' | 'updated' | 'unchanged'} */
	let programCsStatus = 'unchanged';
	if (changed) {
		await fs.promises.writeFile(programCsPath, content, 'utf8');
		programCsStatus = programCsExists ? 'updated' : 'created';
	}

	/** @type {'created' | 'updated' | 'unchanged'} */
	let layoutStatus = 'unchanged';
	/** @type {('Views' | 'Pages')[]} */
	const activeUiFolders = [];
	/** @type {('Views' | 'Pages')[]} */
	const uiFolders = ['Views', 'Pages'];
	let anyLayoutExists = false;
	for (const uiFolder of uiFolders) {
		const layoutPath = path.join(projectDir, uiFolder, 'Shared', '_Layout.cshtml');
		if (fs.existsSync(layoutPath)) {
			anyLayoutExists = true;
			activeUiFolders.push(uiFolder);
			const existingLayout = await fs.promises.readFile(layoutPath, 'utf8');
			const patchedLayout = patchLayoutCshtmlContent(existingLayout);
			if (patchedLayout.changed) {
				await fs.promises.writeFile(layoutPath, patchedLayout.content, 'utf8');
				layoutStatus = 'updated';
			}
		}
	}

	if (!anyLayoutExists && options && (options.createLayoutIn === 'Views' || options.createLayoutIn === 'Pages')) {
		const newLayoutPath = path.join(projectDir, options.createLayoutIn, 'Shared', '_Layout.cshtml');
		await fs.promises.mkdir(path.dirname(newLayoutPath), { recursive: true });
		await fs.promises.writeFile(newLayoutPath, patchLayoutCshtmlContent(null).content, 'utf8');
		layoutStatus = 'created';
		activeUiFolders.push(options.createLayoutIn);
	}

	const layoutUpdated = layoutStatus !== 'unchanged';

	/** @type {'created' | 'unchanged'} */
	let viewStartStatus = 'unchanged';
	/** @type {'created' | 'updated' | 'unchanged'} */
	let viewImportsStatus = 'unchanged';
	/** @type {'created' | 'unchanged'} */
	let editorTemplateStatus = 'unchanged';
	const objectTemplateSrc = path.join(templatesDir, OBJECT_EDITOR_TEMPLATE_REL_PATH);
	for (const uiFolder of activeUiFolders) {
		const viewStartPath = path.join(projectDir, uiFolder, '_ViewStart.cshtml');
		if (!fs.existsSync(viewStartPath)) {
			await fs.promises.mkdir(path.dirname(viewStartPath), { recursive: true });
			await fs.promises.writeFile(viewStartPath, createViewStartCshtmlContent(), 'utf8');
			viewStartStatus = 'created';
		}

		const viewImportsPath = path.join(projectDir, uiFolder, '_ViewImports.cshtml');
		const viewImportsExists = fs.existsSync(viewImportsPath);
		const existingViewImports = viewImportsExists ? await fs.promises.readFile(viewImportsPath, 'utf8') : null;
		const patchedViewImports = patchViewImportsCshtmlContent(existingViewImports);
		if (patchedViewImports.changed) {
			await fs.promises.mkdir(path.dirname(viewImportsPath), { recursive: true });
			await fs.promises.writeFile(viewImportsPath, patchedViewImports.content, 'utf8');
			viewImportsStatus = viewImportsExists ? 'updated' : 'created';
		}

		const objectTemplateDest = path.join(projectDir, uiFolder, OBJECT_EDITOR_TEMPLATE_REL_PATH);
		if (!fs.existsSync(objectTemplateDest)) {
			await fs.promises.mkdir(path.dirname(objectTemplateDest), { recursive: true });
			await fs.promises.copyFile(objectTemplateSrc, objectTemplateDest);
			editorTemplateStatus = 'created';
		}
	}

	const appSettingsPath = path.join(projectDir, 'appsettings.json');
	const appSettingsExists = fs.existsSync(appSettingsPath);
	const existingAppSettings = appSettingsExists ? await fs.promises.readFile(appSettingsPath, 'utf8') : null;
	const patchedAppSettings = patchAppSettingsContent(existingAppSettings);

	/** @type {'created' | 'updated' | 'unchanged'} */
	let appSettingsStatus = 'unchanged';
	if (patchedAppSettings.changed) {
		await fs.promises.writeFile(appSettingsPath, patchedAppSettings.content, 'utf8');
		appSettingsStatus = appSettingsExists ? 'updated' : 'created';
	}

	const launchSettingsPath = path.join(projectDir, 'Properties', 'launchSettings.json');
	/** @type {'created' | 'unchanged'} */
	let launchSettingsStatus = 'unchanged';
	if (!fs.existsSync(launchSettingsPath)) {
		await fs.promises.mkdir(path.dirname(launchSettingsPath), { recursive: true });
		await fs.promises.writeFile(launchSettingsPath, createLaunchSettingsContent(projectDir), 'utf8');
		launchSettingsStatus = 'created';
	}

	return {
		addedValidationFiles: missingValidation,
		addedHelperFiles: missingHelpers,
		addedAssetFiles: missingAssets,
		addedPackages,
		csprojStatus,
		programCsStatus,
		layoutUpdated,
		layoutStatus,
		viewStartStatus,
		viewImportsStatus,
		editorTemplateStatus,
		appSettingsStatus,
		launchSettingsStatus
	};
}

module.exports = {
	VALIDATION_FILES,
	HELPER_FILES,
	ASSET_FILES,
	SERILOG_PACKAGES,
	isWebSdkCsproj,
	hasLayoutFile,
	getMissingValidationFiles,
	getMissingFiles,
	patchProgramCsContent,
	patchLayoutCshtmlContent,
	createViewStartCshtmlContent,
	patchViewImportsCshtmlContent,
	patchCsprojContent,
	patchAppSettingsContent,
	createLaunchSettingsContent,
	scaffoldProject
};
