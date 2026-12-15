const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const IGNORED_DIRS = new Set(['bin', 'obj', '.git', '.vs', 'node_modules', 'wwwroot']);

const VALIDATION_FILES = [
	'Services/Validation/ConfigurationValidationHostedService.cs',
	'Services/Validation/MvcRouteValidationHostedService.cs',
	'Services/Validation/ReflectionFromServicesValidator.cs',
	'Services/Validation/ScopeGetRequiredServiceValidator.cs',
	'Services/Validation/UseCustomHotReload.cs'
];

const HELPER_FILES = [
	'Static Class/EnsureAppsettingConfigured.cs',
	'Static Class/EnsureAppWritePermissionOrThrow.cs',
	'Static Class/LoggerExtensions.cs',
	'Static Class/Js.cs',
	'Static Class/Environment/Environment_GetAssemblyName.cs',
	'Static Class/Configuration/Configuration_GetString.cs',
	'Static Class/Configuration/Configuration_GetSection.cs',
	'Static Class/SetupServices/SetupServices_AddSerilog.cs'
];

const ASSET_FILES = [
	'Directory.Build.targets',
	'wwwroot/js/custom-hotreload.js',
	'wwwroot/js/error-banner.js',
	'wwwroot/js/strict.js',
	'wwwroot/js/ids.js',
	'wwwroot/js/strict-ids.js'
];

const DEV_ONLY_CONTENT_UPDATES = [
	'wwwroot\\js\\strict.js',
	'wwwroot\\js\\ids.js'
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
		const lines = ['var builder = WebApplication.CreateBuilder(args);'];
		if (uiKind === 'Pages') {
			lines.push('builder.Services.AddRazorPages();');
		} else if (uiKind === 'Views') {
			lines.push('builder.Services.AddControllersWithViews();');
		}
		lines.push(
			'',
			'if(builder.Environment.IsDevelopment())',
			'{',
			'\tbuilder.Services.AddHostedService<ConfigurationValidationHostedService>();',
			'\tbuilder.Services.AddHostedService<MvcRouteValidationHostedService>();',
			'\tReflectionFromServicesValidator.Validate(builder.Services);',
			'\tScopeGetRequiredServiceValidator.Validate(builder.Services, builder.Environment.ContentRootPath);',
			'}',
			'',
			'SetupServices_AddSerilog(builder);',
			'EnsureAppsettingConfigured(builder);',
			'',
			'var app = builder.Build();',
			'app.UseCustomHotReload();',
			'',
			'app.Run();',
			''
		);
		return { content: lines.join(eol), changed: true };
	}

	const eol = detectEol(existingContent);
	const indentUnit = detectIndentUnit(existingContent);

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

	const needsUiService =
		(uiKind === 'Pages' && !/\bAddRazorPages\s*\(/.test(workingContent)) ||
		(uiKind === 'Views' && !/\bAddControllersWithViews\s*\(/.test(workingContent));

	if (needsUiService && uiServiceLine && createBuilderLineMatch) {
		const cbIndent = createBuilderLineMatch[1];
		const insertPos = createBuilderLineMatch.index + createBuilderLineMatch[0].length;
		workingContent =
			workingContent.slice(0, insertPos) +
			`${eol}${cbIndent}${uiServiceLine}` +
			workingContent.slice(insertPos);
		changed = true;
	}

	const buildMatch = workingContent.match(
		/^([ \t]*)(?:var|WebApplication)\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\.Build\s*\(\s*\)\s*;[ \t]*$/m
	);

	/** @type {string[]} */
	const missingPreBuildLines = [];
	if (!/\bAddHostedService\s*<\s*ConfigurationValidationHostedService\s*>/.test(workingContent)) {
		missingPreBuildLines.push(`${builderVar}.Services.AddHostedService<ConfigurationValidationHostedService>();`);
	}
	if (!/\bAddHostedService\s*<\s*MvcRouteValidationHostedService\s*>/.test(workingContent)) {
		missingPreBuildLines.push(`${builderVar}.Services.AddHostedService<MvcRouteValidationHostedService>();`);
	}
	if (!/\bReflectionFromServicesValidator\s*\.\s*Validate\s*\(/.test(workingContent)) {
		missingPreBuildLines.push(`ReflectionFromServicesValidator.Validate(${builderVar}.Services);`);
	}
	if (!/\bScopeGetRequiredServiceValidator\s*\.\s*Validate\s*\(/.test(workingContent)) {
		missingPreBuildLines.push(
			`ScopeGetRequiredServiceValidator.Validate(${builderVar}.Services, ${builderVar}.Environment.ContentRootPath);`
		);
	}

	const needsSerilog = !/\bSetupServices_AddSerilog\s*\(/.test(workingContent);
	const needsEnsureAppsetting = !/\bEnsureAppsettingConfigured\s*\(/.test(workingContent);
	const needsHotReload = !/\.\s*UseCustomHotReload\s*\(\s*\)/.test(workingContent);
	const needsFallbackUiService = needsUiService && !createBuilderLineMatch;

	if (
		!changed &&
		missingPreBuildLines.length === 0 &&
		!needsSerilog &&
		!needsEnsureAppsetting &&
		!needsHotReload &&
		!needsFallbackUiService
	) {
		return { content: existingContent, changed: false };
	}

	/**
	 * Builds the indented if(builder.Environment.IsDevelopment()) block.
	 * @param {string} baseIndent
	 */
	const buildDevBlock = (baseIndent) => {
		const innerIndent = baseIndent + indentUnit;
		return [
			`${baseIndent}if(${builderVar}.Environment.IsDevelopment())`,
			`${baseIndent}{`,
			...missingPreBuildLines.map((line) => `${innerIndent}${line}`),
			`${baseIndent}}`
		].join(eol);
	};

	if (buildMatch) {
		const baseIndent = buildMatch[1];
		const matchIndex = buildMatch.index;
		const matchedLine = buildMatch[0];
		const before = workingContent.slice(0, matchIndex);
		const after = workingContent.slice(matchIndex + matchedLine.length);

		/** @type {string[]} */
		const preBuildParts = [];
		if (missingPreBuildLines.length > 0) {
			preBuildParts.push(buildDevBlock(baseIndent));
		}
		/** @type {string[]} */
		const setupCalls = [];
		if (needsSerilog) {
			setupCalls.push(`${baseIndent}SetupServices_AddSerilog(${builderVar});`);
		}
		if (needsEnsureAppsetting) {
			setupCalls.push(`${baseIndent}EnsureAppsettingConfigured(${builderVar});`);
		}
		if (setupCalls.length > 0) {
			preBuildParts.push(setupCalls.join(eol));
		}

		let prefix = before;
		if (preBuildParts.length > 0) {
			const preBuildText = preBuildParts.join(`${eol}${eol}`);
			const needsLeadingBlank = prefix.length > 0 && !/\r?\n[ \t]*\r?\n$/.test(prefix);
			const separator = prefix.length === 0 ? '' : needsLeadingBlank ? eol : '';
			prefix = `${prefix}${separator}${preBuildText}${eol}${eol}`;
		}

		let replacementLine = matchedLine;
		if (needsHotReload) {
			replacementLine = `${matchedLine}${eol}${baseIndent}${appVar}.UseCustomHotReload();`;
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
		const createLine =
			needsFallbackUiService && uiServiceLine
				? `var ${builderVar} = WebApplication.CreateBuilder(args);${eol}${uiServiceLine}`
				: `var ${builderVar} = WebApplication.CreateBuilder(args);`;
		sections.push(createLine);
	} else if (needsFallbackUiService && uiServiceLine) {
		sections.push(uiServiceLine);
	}
	if (missingPreBuildLines.length > 0) {
		sections.push(buildDevBlock(''));
	}
	/** @type {string[]} */
	const setupCalls = [];
	if (needsSerilog) {
		setupCalls.push(`SetupServices_AddSerilog(${builderVar});`);
	}
	if (needsEnsureAppsetting) {
		setupCalls.push(`EnsureAppsettingConfigured(${builderVar});`);
	}
	if (setupCalls.length > 0) {
		sections.push(setupCalls.join(eol));
	}
	if (needsHotReload) {
		sections.push(`var ${appVar} = ${builderVar}.Build();${eol}${appVar}.UseCustomHotReload();`);
	} else {
		sections.push(`var ${appVar} = ${builderVar}.Build();`);
	}

	return { content: sections.join(`${eol}${eol}`) + eol, changed: true };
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
			"\t\t<script src='~/js/custom-hotreload.js' asp-append-version='true'></script>",
			"\t\t<script src='~/js/error-banner.js' asp-append-version='true'></script>",
			"\t\t<script src='~/js/strict.js' asp-append-version='true'></script>",
			"\t\t<script src='~/js/ids.js' asp-append-version='true'></script>",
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
			'</html>',
			''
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
		`${innerIndent}<script src='~/js/custom-hotreload.js' asp-append-version='true'></script>`,
		`${innerIndent}<script src='~/js/error-banner.js' asp-append-version='true'></script>`,
		`${innerIndent}<script src='~/js/strict.js' asp-append-version='true'></script>`,
		`${innerIndent}<script src='~/js/ids.js' asp-append-version='true'></script>`,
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
 * Adds missing Serilog PackageReferences and dev-only Content Update rules to a .csproj file.
 * @param {string} existingContent
 * @returns {{ content: string, changed: boolean, addedPackages: string[] }}
 */
function patchCsprojContent(existingContent) {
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
		const escaped = relPath.replace(/\\/g, '[\\\\/]').replace(/\./g, '\\.');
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
		const serialized = JSON.stringify(defaultObj, null, '\t').replace(/\n/g, eol) + eol;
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
	const serialized = JSON.stringify(parsed, null, indentUnit).replace(/\n/g, eol) + eol;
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
			https: {
				commandName: 'Project',
				applicationUrl: `https://${hostName}.localhost:${resolvedPort}`,
				environmentVariables: {
					ASPNETCORE_ENVIRONMENT: 'Development'
				}
			}
		}
	};
	return JSON.stringify(obj, null, '\t').replace(/\n/g, eol) + eol;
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
	const targetCsproj = csprojPath || (await findWebCsprojInDir(projectDir));
	if (targetCsproj && fs.existsSync(targetCsproj)) {
		const existingCsproj = await fs.promises.readFile(targetCsproj, 'utf8');
		const patchedCsproj = patchCsprojContent(existingCsproj);
		if (patchedCsproj.changed) {
			await fs.promises.writeFile(targetCsproj, patchedCsproj.content, 'utf8');
			addedPackages = patchedCsproj.addedPackages;
		}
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
	const layoutPaths = [
		path.join(projectDir, 'Views', 'Shared', '_Layout.cshtml'),
		path.join(projectDir, 'Pages', 'Shared', '_Layout.cshtml')
	];
	let anyLayoutExists = false;
	for (const layoutPath of layoutPaths) {
		if (fs.existsSync(layoutPath)) {
			anyLayoutExists = true;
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
	}

	const layoutUpdated = layoutStatus !== 'unchanged';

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
		programCsStatus,
		layoutUpdated,
		layoutStatus,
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
	patchCsprojContent,
	patchAppSettingsContent,
	createLaunchSettingsContent,
	scaffoldProject
};
