const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const IGNORED_DIRS = new Set(['bin', 'obj', '.git', '.vs', 'node_modules', 'wwwroot']);

const HOTRELOAD_FILES = [
	'Static Class/UseCustomHotReload.cs'
];

const ASSET_FILES = [
	'wwwroot/js/devonly/custom-hotreload.js'
];

const DEV_ONLY_CONTENT_UPDATES = [
	'wwwroot\\js\\devonly\\**'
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
 * Produces minimal Program.cs content with UseCustomHotReload() and UseStaticFiles() wired up.
 * @param {string | null} existingContent - null if Program.cs does not exist yet
 * @param {{ uiKind?: 'Views' | 'Pages' | null }} [options]
 * @returns {{ content: string, changed: boolean }}
 */
function patchProgramCsContent(existingContent, options) {
	const uiKind = options && (options.uiKind === 'Views' || options.uiKind === 'Pages') ? options.uiKind : null;

	if (existingContent === null) {
		const eol = '\r\n';
		const lines = [
			'var builder = WebApplication.CreateBuilder(args);'
		];
		if (uiKind === 'Pages') {
			lines.push('', 'builder.Services.AddRazorPages();');
		} else if (uiKind === 'Views') {
			lines.push('', 'builder.Services.AddControllersWithViews();');
		}
		lines.push(
			'',
			'var app = builder.Build();',
			'',
			'app.UseCustomHotReload();',
			'app.UseStaticFiles();'
		);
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

	if (!needsUiService && !needsUiMap && !needsHotReload && !needsStaticFiles) {
		return { content: existingContent, changed: false };
	}

	let setupInserted = false;
	if (createBuilderLineMatch && needsUiService && uiServiceLine) {
		const cbIndent = createBuilderLineMatch[1];
		const insertPos = createBuilderLineMatch.index + createBuilderLineMatch[0].length;
		const insertion = `${eol}${eol}${cbIndent}${uiServiceLine}`;
		workingContent = workingContent.slice(0, insertPos) + insertion + workingContent.slice(insertPos);
		setupInserted = true;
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

		let prefix = before;
		if (!setupInserted && needsUiService && uiServiceLine) {
			const needsLeadingBlank = prefix.length > 0 && !/\r?\n[ \t]*\r?\n$/.test(prefix);
			const separator = prefix.length === 0 ? '' : needsLeadingBlank ? eol : '';
			prefix = `${prefix}${separator}${baseIndent}${uiServiceLine}${eol}${eol}`;
		}

		let replacementLine = matchedLine;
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
		sections.push(`var ${builderVar} = WebApplication.CreateBuilder(args);`);
		if (needsUiService && uiServiceLine) {
			sections.push(uiServiceLine);
		}
	} else if (!setupInserted && needsUiService && uiServiceLine) {
		sections.push(uiServiceLine);
	}

	sections.push(`var ${appVar} = ${builderVar}.Build();`);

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
 * Injects the dev-only custom-hotreload.js script tag (and @inject IWebHostEnvironment Environment if needed)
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
 * Ensures @addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers is present in _ViewImports.cshtml,
 * or creates a minimal _ViewImports.cshtml when existingContent is null.
 * @param {string | null} existingContent - null if _ViewImports.cshtml does not exist yet
 * @returns {{ content: string, changed: boolean }}
 */
function patchViewImportsCshtmlContent(existingContent) {
	const tagHelperLine = '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers';
	if (existingContent === null) {
		return { content: tagHelperLine, changed: true };
	}

	const hasTagHelper = /@addTagHelper\s+\*\s*,\s*Microsoft\.AspNetCore\.Mvc\.TagHelpers\b/i.test(existingContent);
	if (hasTagHelper) {
		return { content: existingContent, changed: false };
	}

	const eol = detectEol(existingContent);
	const trimmedEnd = existingContent.replace(/[ \t\r\n]+$/, '');
	const content = trimmedEnd.length > 0 ? `${trimmedEnd}${eol}${tagHelperLine}` : tagHelperLine;
	return { content, changed: true };
}

/**
 * Adds dev-only Content Update rules to a .csproj file,
 * or creates a new Microsoft.NET.Sdk.Web .csproj when existingContent is null.
 * @param {string | null} existingContent - null if .csproj does not exist yet
 * @returns {{ content: string, changed: boolean }}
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
			...DEV_ONLY_CONTENT_UPDATES.map(
				(relPath) => `\t\t<Content Update="${relPath}" CopyToPublishDirectory="Never" />`
			),
			'\t</ItemGroup>',
			'',
			'</Project>'
		];
		return {
			content: lines.join(eol),
			changed: true
		};
	}

	let content = existingContent;
	let changed = false;
	const eol = detectEol(existingContent);
	const indentUnit = detectIndentUnit(existingContent);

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

	return { content, changed };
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
 * Copies missing custom hot reload files into projectDir and patches/creates .csproj, Program.cs,
 * _Layout.cshtml (plus _ViewStart.cshtml / _ViewImports.cshtml when creating a layout),
 * and Properties/launchSettings.json.
 * @param {string} projectDir
 * @param {string} templatesDir
 * @param {string} [csprojPath]
 * @param {{ createLayoutIn?: 'Views' | 'Pages' | null }} [options]
 */
async function scaffoldProject(projectDir, templatesDir, csprojPath, options) {
	const existingCsNames = await collectExistingCsFileNames(projectDir);
	const missingHotReloadFiles = await getMissingFiles(projectDir, HOTRELOAD_FILES, existingCsNames);
	const missingAssets = ASSET_FILES.filter((relPath) => !fs.existsSync(path.join(projectDir, relPath)));

	for (const relPath of [...missingHotReloadFiles, ...missingAssets]) {
		const srcPath = path.join(templatesDir, relPath);
		const destPath = path.join(projectDir, relPath);
		await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
		await fs.promises.copyFile(srcPath, destPath);
	}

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
			csprojStatus = 'updated';
		}
	} else {
		const newCsprojPath = csprojPath || path.join(projectDir, `${path.basename(path.resolve(projectDir))}.csproj`);
		const createdCsproj = patchCsprojContent(null);
		await fs.promises.writeFile(newCsprojPath, createdCsproj.content, 'utf8');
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
		addedHotReloadFiles: missingHotReloadFiles,
		addedAssetFiles: missingAssets,
		csprojStatus,
		programCsStatus,
		layoutUpdated,
		layoutStatus,
		viewStartStatus,
		viewImportsStatus,
		launchSettingsStatus
	};
}

module.exports = {
	HOTRELOAD_FILES,
	ASSET_FILES,
	isWebSdkCsproj,
	hasLayoutFile,
	getMissingFiles,
	patchProgramCsContent,
	patchLayoutCshtmlContent,
	createViewStartCshtmlContent,
	patchViewImportsCshtmlContent,
	patchCsprojContent,
	createLaunchSettingsContent,
	scaffoldProject
};
