const fs = require('fs');
const path = require('path');

const IGNORED_DIRS = new Set(['bin', 'obj', '.git', '.vs', 'node_modules', 'wwwroot']);

const SERVICE_FILES = [
	'Services/Discord/IDiscordService.cs',
	'Services/Email/BaseEmailService.cs'
];

const ACTOR_FILES = [
	'Actors/Brain.cs',
	'Actors/DiscordActor.cs',
	'Actors/EmailActor.cs',
	'Actors/DeadLetterActor.cs'
];

const HELPER_FILES = [
	'Exceptions/ActorTypeMismatchException.cs',
	'Static Class/Configuration/GetStringOrThrow.cs',
	'Static Class/GetOrCreateChild.cs',
	'Static Class/Js.cs',
	'Static Class/LoggerExtensions.cs',
	'Static Class/LoggingAdapterExtensions.cs',
	'Static Class/SetupServices/AddAkka.cs',
	'Static Class/Tell.cs'
];

const ASSET_FILES = [
	'Directory.Build.targets'
];

const REQUIRED_PACKAGES = [
	{ include: 'Newtonsoft.Json', version: '13.0.4' },
	{ include: 'Akka', version: '1.5.76' },
	{ include: 'Akka.Hosting', version: '1.5.76' }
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
 * Returns missing Discord & Email service files for a project directory.
 * @param {string} projectDir
 * @returns {Promise<string[]>}
 */
async function getMissingServiceFiles(projectDir) {
	return getMissingFiles(projectDir, SERVICE_FILES);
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
 * Produces or updates Program.cs with HttpClient, BaseEmailService, and IDiscordService registrations.
 * @param {string | null} existingContent - null if Program.cs does not exist yet
 * @returns {{ content: string, changed: boolean }}
 */
function patchProgramCsContent(existingContent) {
	if (existingContent === null) {
		const eol = '\r\n';
		const lines = [
			'var builder = WebApplication.CreateBuilder(args);',
			'',
			'builder.Services.AddHttpClient();',
			'builder.Services.AddSingleton<BaseEmailService, TestEmailService>();',
			'builder.Services.AddSingleton<IDiscordService, TestDiscordService>();',
			'builder.AddAkka();',
			'',
			'var app = builder.Build();',
			'',
			'app.Run();'
		];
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

	const needsHttpClient = !/\.\s*AddHttpClient\s*(?:<[^>]+>)?\s*\(/.test(workingContent);
	const needsEmailService = !/\bBaseEmailService\b/.test(workingContent);
	const needsDiscordService = !/\bIDiscordService\b/.test(workingContent);
	const needsAkka =
		!/\bSetupServices_AddAkka\s*\(/.test(workingContent) &&
		!/\.\s*AddAkka\s*\(/.test(workingContent);

	/** @type {string[]} */
	const missingLines = [];
	if (needsHttpClient) {
		missingLines.push(`${builderVar}.Services.AddHttpClient();`);
	}
	if (needsEmailService) {
		missingLines.push(`${builderVar}.Services.AddSingleton<BaseEmailService, TestEmailService>();`);
	}
	if (needsDiscordService) {
		missingLines.push(`${builderVar}.Services.AddSingleton<IDiscordService, TestDiscordService>();`);
	}
	if (needsAkka) {
		missingLines.push(`${builderVar}.AddAkka();`);
	}

	if (missingLines.length === 0) {
		return { content: existingContent, changed: false };
	}

	if (createBuilderLineMatch) {
		const cbIndent = createBuilderLineMatch[1];
		const insertPos = createBuilderLineMatch.index + createBuilderLineMatch[0].length;
		const indentedLines = missingLines.map((line) => `${cbIndent}${line}`);
		const insertion = `${eol}${eol}${indentedLines.join(eol)}`;
		workingContent = workingContent.slice(0, insertPos) + insertion + workingContent.slice(insertPos);
		return { content: workingContent, changed: true };
	}

	if (initialBuildMatch) {
		const baseIndent = initialBuildMatch[1];
		const matchIndex = initialBuildMatch.index;
		const before = workingContent.slice(0, matchIndex);
		const after = workingContent.slice(matchIndex);
		const indentedLines = missingLines.map((line) => `${baseIndent}${line}`).join(eol);
		const needsLeadingBlank = before.length > 0 && !/\r?\n[ \t]*\r?\n$/.test(before);
		const separator = before.length === 0 ? '' : needsLeadingBlank ? eol : '';
		return {
			content: `${before}${separator}${indentedLines}${eol}${eol}${after}`,
			changed: true
		};
	}

	const trimmedEnd = workingContent.replace(/[ \t\r\n]+$/, '');
	/** @type {string[]} */
	const sections = [];
	if (trimmedEnd.length > 0) {
		sections.push(trimmedEnd);
	}
	if (!createBuilderMatch) {
		sections.push(`var ${builderVar} = WebApplication.CreateBuilder(args);`);
	}
	sections.push(missingLines.join(eol));
	sections.push(`var ${appVar} = ${builderVar}.Build();`);
	sections.push(`${appVar}.Run();`);

	return { content: sections.join(`${eol}${eol}`), changed: true };
}

/**
 * Adds missing NuGet PackageReferences (Newtonsoft.Json) to a .csproj file,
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
			...REQUIRED_PACKAGES.map(
				(pkg) => `\t\t<PackageReference Include="${pkg.include}" Version="${pkg.version}" />`
			),
			'\t</ItemGroup>',
			'',
			'</Project>'
		];
		return {
			content: lines.join(eol),
			changed: true,
			addedPackages: REQUIRED_PACKAGES.map((p) => p.include)
		};
	}

	let content = existingContent;
	let changed = false;
	const eol = detectEol(existingContent);
	const indentUnit = detectIndentUnit(existingContent);

	const missing = REQUIRED_PACKAGES.filter((pkg) => {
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

	return { content, changed, addedPackages };
}

/**
 * Ensures required configuration properties for Discord and Email services exist in appsettings.json,
 * or creates a minimal appsettings.json if it does not exist yet.
 * @param {string | null} existingContent - null if appsettings.json does not exist yet
 * @returns {{ content: string, changed: boolean }}
 */
function patchAppSettingsContent(existingContent) {
	const defaults = {
		UseDiscord: 'false',
		UseSendgrid: 'false',
		UsePostal: 'false',
		DefaultFromEmail: 'from@example.com',
		DefaultToAdminEmail: 'to@example.com',
		SendGrid: {
			ApiKey: ''
		},
		Postal: {
			Url: '',
			Username: '',
			Password: '',
			Port: ''
		}
	};

	if (existingContent === null) {
		const eol = '\r\n';
		const serialized = JSON.stringify(defaults, null, '\t').replace(/\n/g, eol);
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
	for (const [key, value] of Object.entries(defaults)) {
		if (!Object.prototype.hasOwnProperty.call(parsed, key)) {
			parsed[key] = value;
			changed = true;
		}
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
 * Finds EnsureAppsettingConfigured.cs (or EnsureSettingConfigured.cs) anywhere under projectDir,
 * skipping build/vendor folders.
 * @param {string} projectDir
 * @returns {Promise<string | null>}
 */
async function findEnsureAppsettingConfiguredFile(projectDir) {
	const targetNames = new Set(['ensureappsettingconfigured.cs', 'ensuresettingconfigured.cs']);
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
			} else if (entry.isFile() && targetNames.has(entry.name.toLowerCase())) {
				return path.join(current, entry.name);
			}
		}
	}

	return null;
}

/**
 * Inserts Discord, SendGrid, and Postal config checks into an existing EnsureAppsettingConfigured.cs
 * right before `if(missingConfig.Count > 0)`, skipping any blocks already present.
 * @param {string} existingContent
 * @returns {{ content: string, changed: boolean }}
 */
function patchEnsureAppsettingConfiguredContent(existingContent) {
	if (!existingContent || typeof existingContent !== 'string') {
		return { content: existingContent, changed: false };
	}

	const anchorMatch = existingContent.match(/^([ \t]*)if\s*\(\s*missingConfig\.Count\s*>\s*0\s*\)/m);
	if (!anchorMatch) {
		return { content: existingContent, changed: false };
	}

	const eol = detectEol(existingContent);
	const indentUnit = detectIndentUnit(existingContent);
	const baseIndent = anchorMatch[1];
	const innerIndent = baseIndent + indentUnit;

	const needsDiscord = !/"UseDiscord"/.test(existingContent);
	const needsSendGrid = !/"SendGrid:ApiKey"/.test(existingContent);
	const needsPostal = !/"Postal:Url"/.test(existingContent);

	/** @type {string[]} */
	const blocks = [];

	if (needsDiscord) {
		blocks.push(
			[
				`${baseIndent}RequireString("UseDiscord");`,
				`${baseIndent}if(configuration.GetValue<string>("UseDiscord", "false") == "true")`,
				`${baseIndent}{`,
				`${innerIndent}RequireString("DefaultFromEmail");`,
				`${innerIndent}RequireString("DefaultToAdminEmail");`,
				`${baseIndent}}`
			].join(eol)
		);
	}

	if (needsSendGrid) {
		blocks.push(
			[
				`${baseIndent}if(configuration.GetValue<string>("UseSendgrid", "false") == "true")`,
				`${baseIndent}{`,
				`${innerIndent}RequireString("SendGrid:ApiKey");`,
				`${innerIndent}RequireString("DefaultFromEmail");`,
				`${baseIndent}}`
			].join(eol)
		);
	}

	if (needsPostal) {
		blocks.push(
			[
				`${baseIndent}if(configuration.GetValue<string>("UsePostal", "false") == "true")`,
				`${baseIndent}{`,
				`${innerIndent}RequireString("Postal:Url");`,
				`${innerIndent}RequireString("Postal:Username");`,
				`${innerIndent}RequireString("Postal:Password");`,
				`${innerIndent}RequireString("Postal:Port");`,
				`${baseIndent}}`
			].join(eol)
		);
	}

	if (blocks.length === 0) {
		return { content: existingContent, changed: false };
	}

	const idx = anchorMatch.index;
	const before = existingContent.slice(0, idx);
	const after = existingContent.slice(idx);
	const needsLeadingBlank = before.length > 0 && !/\r?\n[ \t]*\r?\n$/.test(before);
	const separator = before.length === 0 ? '' : needsLeadingBlank ? eol : '';
	const insertion = blocks.join(`${eol}${eol}`);

	return {
		content: `${before}${separator}${insertion}${eol}${eol}${after}`,
		changed: true
	};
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
 * Copies missing Discord/Email service files, helper files, and Directory.Build.targets into projectDir,
 * wires Newtonsoft.Json into the .csproj, wires DI registrations into Program.cs,
 * and adds required keys to appsettings.json.
 * @param {string} projectDir
 * @param {string} templatesDir
 * @param {string} [csprojPath]
 * @returns {Promise<{ addedServiceFiles: string[], addedHelperFiles: string[], addedAssetFiles: string[], addedPackages: string[], csprojStatus: 'created' | 'updated' | 'unchanged', programCsStatus: 'created' | 'updated' | 'unchanged', appSettingsStatus: 'created' | 'updated' | 'unchanged' }>}
 */
async function scaffoldProject(projectDir, templatesDir, csprojPath) {
	const existingCsNames = await collectExistingCsFileNames(projectDir);
	const missingServices = await getMissingFiles(projectDir, SERVICE_FILES, existingCsNames);
	const missingActors = await getMissingFiles(projectDir, ACTOR_FILES, existingCsNames);
	const missingHelpers = await getMissingFiles(projectDir, HELPER_FILES, existingCsNames);
	const missingAssets = ASSET_FILES.filter((relPath) => !fs.existsSync(path.join(projectDir, relPath)));

	for (const relPath of [...missingServices, ...missingActors, ...missingHelpers, ...missingAssets]) {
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
	const { content, changed } = patchProgramCsContent(existingProgramCs);

	/** @type {'created' | 'updated' | 'unchanged'} */
	let programCsStatus = 'unchanged';
	if (changed) {
		await fs.promises.writeFile(programCsPath, content, 'utf8');
		programCsStatus = programCsExists ? 'updated' : 'created';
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

	/** @type {'updated' | 'unchanged'} */
	let ensureAppsettingStatus = 'unchanged';
	const ensureAppsettingPath = await findEnsureAppsettingConfiguredFile(projectDir);
	if (ensureAppsettingPath) {
		const existingEnsure = await fs.promises.readFile(ensureAppsettingPath, 'utf8');
		const patchedEnsure = patchEnsureAppsettingConfiguredContent(existingEnsure);
		if (patchedEnsure.changed) {
			await fs.promises.writeFile(ensureAppsettingPath, patchedEnsure.content, 'utf8');
			ensureAppsettingStatus = 'updated';
		}
	}

	return {
		addedServiceFiles: missingServices,
		addedActorFiles: missingActors,
		addedHelperFiles: missingHelpers,
		addedAssetFiles: missingAssets,
		addedPackages,
		csprojStatus,
		programCsStatus,
		appSettingsStatus,
		ensureAppsettingStatus
	};
}

module.exports = {
	SERVICE_FILES,
	ACTOR_FILES,
	HELPER_FILES,
	ASSET_FILES,
	REQUIRED_PACKAGES,
	isWebSdkCsproj,
	getMissingServiceFiles,
	getMissingFiles,
	findEnsureAppsettingConfiguredFile,
	patchProgramCsContent,
	patchCsprojContent,
	patchAppSettingsContent,
	patchEnsureAppsettingConfiguredContent,
	scaffoldProject
};
