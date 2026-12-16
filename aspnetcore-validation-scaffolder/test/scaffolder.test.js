const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
	VALIDATION_FILES,
	HELPER_FILES,
	ASSET_FILES,
	SERILOG_PACKAGES,
	isWebSdkCsproj,
	hasLayoutFile,
	getMissingValidationFiles,
	patchProgramCsContent,
	patchLayoutCshtmlContent,
	createViewStartCshtmlContent,
	patchViewImportsCshtmlContent,
	patchCsprojContent,
	patchAppSettingsContent,
	createLaunchSettingsContent,
	scaffoldProject
} = require('../scaffolder');

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');

test('isWebSdkCsproj detects Microsoft.NET.Sdk.Web in attribute and element forms', () => {
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.Net.Sdk.Web"></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.NET.Sdk.Web/9.0.0"></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project><Sdk Name="Microsoft.NET.Sdk.Web" /></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.NET.Sdk"></Project>'), false);
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.NET.Sdk.Worker"></Project>'), false);
	assert.equal(isWebSdkCsproj(''), false);
});

test('patchProgramCsContent creates minimal Program.cs when missing', () => {
	const result = patchProgramCsContent(null);
	assert.equal(result.changed, true);
	assert.match(result.content, /var builder = WebApplication\.CreateBuilder\(args\);/);
	assert.match(result.content, /builder\.Configuration\.EnsureAppsettingConfigured\(\);/);
	assert.match(result.content, /builder\.AddSerilog\(\);/);
	assert.match(result.content, /builder\.AddValidationDuringDevelopment\(\);\r?\nvar app = builder\.Build\(\);\r?\n\r?\napp\.UseCustomHotReload\(\);\r?\napp\.UseStaticFiles\(\);/);
	assert.match(result.content, /app\.Run\(\);/);
});

test('patchProgramCsContent inserts setup after CreateBuilder, validation right before Build, and middleware after Build', () => {
	const input = [
		'var builder = WebApplication.CreateBuilder(args);',
		'builder.Services.AddControllersWithViews();',
		'',
		'var app = builder.Build();',
		'app.MapGet("/", () => "Hello World!");',
		'app.Run();',
		''
	].join('\n');

	const result = patchProgramCsContent(input);
	assert.equal(result.changed, true);

	const ensureIdx = result.content.indexOf('builder.Configuration.EnsureAppsettingConfigured();');
	const serilogIdx = result.content.indexOf('builder.AddSerilog();');
	const servicesIdx = result.content.indexOf('builder.Services.AddControllersWithViews();');
	const validationIdx = result.content.indexOf('builder.AddValidationDuringDevelopment();');
	const buildIdx = result.content.indexOf('var app = builder.Build();');
	const hotReloadIdx = result.content.indexOf('app.UseCustomHotReload();');

	assert.ok(ensureIdx > 0 && ensureIdx < serilogIdx && serilogIdx < servicesIdx && servicesIdx < validationIdx && validationIdx < buildIdx);
	assert.ok(
		result.content.includes('builder.AddValidationDuringDevelopment();\nvar app = builder.Build();\n\napp.UseCustomHotReload();\napp.UseStaticFiles();'),
		'AddValidationDuringDevelopment() must appear directly above var app = builder.Build(); and UseCustomHotReload()/UseStaticFiles() after'
	);
	assert.ok(hotReloadIdx > buildIdx);

	// Running a second time is a no-op
	const second = patchProgramCsContent(result.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, result.content);
});

test('patchProgramCsContent handles existing Program.cs without builder.Build()', () => {
	const input = 'var builder = WebApplication.CreateBuilder(args);\n';
	const result = patchProgramCsContent(input);
	assert.equal(result.changed, true);
	assert.match(result.content, /builder\.Configuration\.EnsureAppsettingConfigured\(\);/);
	assert.match(result.content, /builder\.AddValidationDuringDevelopment\(\);/);
	assert.match(result.content, /builder\.AddSerilog\(\);/);
	assert.match(result.content, /var app = builder\.Build\(\);\n\napp\.UseCustomHotReload\(\);\napp\.UseStaticFiles\(\);/);
});

test('patchProgramCsContent adds AddRazorPages/MapRazorPages or AddControllersWithViews/MapDefaultControllerRoute', () => {
	const createdPages = patchProgramCsContent(null, { uiKind: 'Pages' });
	assert.match(
		createdPages.content,
		/builder\.AddSerilog\(\);\r?\nbuilder\.Services\.AddRazorPages\(\);/
	);
	assert.match(
		createdPages.content,
		/app\.UseCustomHotReload\(\);\r?\napp\.UseStaticFiles\(\);\r?\napp\.MapRazorPages\(\);/
	);

	const createdViews = patchProgramCsContent(null, { uiKind: 'Views' });
	assert.match(
		createdViews.content,
		/builder\.AddSerilog\(\);\r?\nbuilder\.Services\.AddControllersWithViews\(\);/
	);
	assert.match(
		createdViews.content,
		/app\.UseCustomHotReload\(\);\r?\napp\.UseStaticFiles\(\);\r?\napp\.MapDefaultControllerRoute\(\);/
	);

	const existing = [
		'var builder = WebApplication.CreateBuilder(args);',
		'',
		'var app = builder.Build();',
		'app.Run();',
		''
	].join('\n');

	const patched = patchProgramCsContent(existing, { uiKind: 'Pages' });
	assert.equal(patched.changed, true);
	assert.ok(
		patched.content.includes('builder.AddSerilog();\nbuilder.Services.AddRazorPages();'),
		'AddRazorPages() must appear directly under AddSerilog()'
	);
	assert.ok(
		patched.content.includes('app.UseCustomHotReload();\napp.UseStaticFiles();\napp.MapRazorPages();'),
		'UseStaticFiles() and MapRazorPages() must appear after UseCustomHotReload()'
	);

	const second = patchProgramCsContent(patched.content, { uiKind: 'Pages' });
	assert.equal(second.changed, false);
	assert.equal(second.content, patched.content);
});

test('patchLayoutCshtmlContent injects dev/prod scripts + @inject before </head> and is idempotent', () => {
	const input = [
		'<!DOCTYPE html>',
		'<html>',
		'<head>',
		'\t<title>Test</title>',
		'</head>',
		'<body>@RenderBody()</body>',
		'</html>'
	].join('\n');

	const first = patchLayoutCshtmlContent(input);
	assert.equal(first.changed, true);
	assert.match(first.content, /^@inject IWebHostEnvironment Environment/);
	assert.match(first.content, /@if\(Environment\.IsDevelopment\(\)\)/);
	assert.match(first.content, /<script src='~\/js\/devonly\/custom-hotreload\.js' asp-append-version='true'><\/script>/);
	assert.match(first.content, /<script src='~\/js\/devonly\/error-banner\.js' asp-append-version='true'><\/script>/);
	assert.match(first.content, /<script src='~\/js\/devonly\/strict\.js' asp-append-version='true'><\/script>/);
	assert.match(first.content, /<script src='~\/js\/devonly\/ids\.js' asp-append-version='true'><\/script>/);
	assert.match(first.content, /<script src='~\/js\/strict-ids\.js' asp-append-version='true'><\/script>/);
	assert.ok(first.content.indexOf('custom-hotreload.js') < first.content.indexOf('</head>'));

	const second = patchLayoutCshtmlContent(first.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, first.content);
});

test('patchLayoutCshtmlContent creates minimal _Layout.cshtml when missing and is idempotent', () => {
	const created = patchLayoutCshtmlContent(null);
	assert.equal(created.changed, true);
	assert.match(created.content, /^@inject IWebHostEnvironment Environment/);
	assert.match(created.content, /<!DOCTYPE html>/);
	assert.match(created.content, /<html lang='en'>/);
	assert.match(created.content, /<meta charset='utf-8' \/>/);
	assert.match(created.content, /<meta name='viewport' content='width=device-width, initial-scale=1\.0' \/>/);
	assert.doesNotMatch(created.content, /<[a-zA-Z][^>]*="/);
	assert.match(created.content, /@RenderBody\(\)/);
	assert.match(created.content, /<script src='~\/js\/devonly\/custom-hotreload\.js' asp-append-version='true'><\/script>/);
	assert.match(created.content, /<script src='~\/js\/strict-ids\.js' asp-append-version='true'><\/script>/);

	const second = patchLayoutCshtmlContent(created.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, created.content);
});

test('createViewStartCshtmlContent sets Layout to _Layout', () => {
	const content = createViewStartCshtmlContent();
	assert.equal(content, '@{\r\n\tLayout = "_Layout";\r\n}');
});

test('patchViewImportsCshtmlContent creates or appends TagHelpers and IConfiguration directives and is idempotent', () => {
	const created = patchViewImportsCshtmlContent(null);
	assert.equal(created.changed, true);
	assert.equal(
		created.content,
		'@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\r\n@inject IConfiguration Configuration'
	);

	const secondCreated = patchViewImportsCshtmlContent(created.content);
	assert.equal(secondCreated.changed, false);
	assert.equal(secondCreated.content, created.content);

	const existing = '@using MyApp.Models\n';
	const patched = patchViewImportsCshtmlContent(existing);
	assert.equal(patched.changed, true);
	assert.equal(
		patched.content,
		'@using MyApp.Models\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@inject IConfiguration Configuration'
	);

	const secondPatched = patchViewImportsCshtmlContent(patched.content);
	assert.equal(secondPatched.changed, false);
	assert.equal(secondPatched.content, patched.content);

	const existingWithTagHelperOnly = '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n';
	const patchedConfig = patchViewImportsCshtmlContent(existingWithTagHelperOnly);
	assert.equal(patchedConfig.changed, true);
	assert.equal(
		patchedConfig.content,
		'@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@inject IConfiguration Configuration'
	);
});

test('patchCsprojContent creates a new Web SDK .csproj when missing and is idempotent', () => {
	const created = patchCsprojContent(null);
	assert.equal(created.changed, true);
	assert.equal(created.addedPackages.length, SERILOG_PACKAGES.length);
	assert.equal(isWebSdkCsproj(created.content), true);
	assert.match(created.content, /<TargetFramework>net11\.0-windows<\/TargetFramework>/);
	assert.match(created.content, /<PlatformTarget>x64<\/PlatformTarget>/);
	assert.match(created.content, /<RuntimeIdentifier>win-x64<\/RuntimeIdentifier>/);
	assert.match(created.content, /<ImplicitUsings>enable<\/ImplicitUsings>/);
	assert.match(created.content, /<Nullable>enable<\/Nullable>/);
	assert.match(created.content, /<EnforceCodeStyleInBuild>true<\/EnforceCodeStyleInBuild>/);
	assert.match(created.content, /<RollForward>LatestMajor<\/RollForward>/);
	assert.match(created.content, /Include="Serilog\.AspNetCore"/);
	assert.match(created.content, /Include="Serilog\.Settings\.Configuration"/);
	assert.match(created.content, /Include="Serilog\.Sinks\.File"/);
	assert.match(created.content, /Content Update="wwwroot\\js\\devonly\\\*\*" CopyToPublishDirectory="Never"/);

	const second = patchCsprojContent(created.content);
	assert.equal(second.changed, false);
	assert.equal(second.addedPackages.length, 0);
});

test('patchCsprojContent adds missing Serilog PackageReferences and is idempotent', () => {
	const input = [
		'<Project Sdk="Microsoft.NET.Sdk.Web">',
		'  <PropertyGroup>',
		'    <TargetFramework>net11.0</TargetFramework>',
		'  </PropertyGroup>',
		'</Project>',
		''
	].join('\n');

	const first = patchCsprojContent(input);
	assert.equal(first.changed, true);
	assert.equal(first.addedPackages.length, SERILOG_PACKAGES.length);
	assert.match(first.content, /Include="Serilog\.AspNetCore"/);
	assert.match(first.content, /Include="Serilog\.Settings\.Configuration"/);
	assert.match(first.content, /Include="Serilog\.Sinks\.File"/);
	assert.match(first.content, /Content Update="wwwroot\\js\\devonly\\\*\*" CopyToPublishDirectory="Never"/);

	const second = patchCsprojContent(first.content);
	assert.equal(second.changed, false);
	assert.equal(second.addedPackages.length, 0);
});

test('patchAppSettingsContent creates appsettings.json when missing and adds missing keys when present', () => {
	const created = patchAppSettingsContent(null);
	assert.equal(created.changed, true);
	const createdParsed = JSON.parse(created.content);
	assert.equal(createdParsed.Serilog.MinimumLevel.Default, 'Information');
	assert.equal(createdParsed.AllowedHosts, '*');
	assert.equal(createdParsed.LogFolder, 'C:/AspNetLogs');
	assert.equal(createdParsed.RerunValidatorsOnHotReload, 'false');

	const input = '{\n  "CustomKey": "keep"\n}\n';
	const first = patchAppSettingsContent(input);
	assert.equal(first.changed, true);
	const parsed = JSON.parse(first.content);
	assert.equal(parsed.CustomKey, 'keep');
	assert.equal(parsed.Serilog.MinimumLevel.Default, 'Information');
	assert.equal(parsed.AllowedHosts, '*');
	assert.equal(parsed.LogFolder, 'C:/AspNetLogs');
	assert.equal(parsed.RerunValidatorsOnHotReload, 'false');

	const second = patchAppSettingsContent(first.content);
	assert.equal(second.changed, false);
});

test('createLaunchSettingsContent uses directory name and randomised port', () => {
	const content = createLaunchSettingsContent('C:\\Dev\\MySampleApp');
	const parsed = JSON.parse(content);
	assert.deepEqual(Object.keys(parsed), ['profiles']);
	assert.deepEqual(Object.keys(parsed.profiles), ['http']);
	assert.equal(parsed.profiles.http.commandName, 'Project');
	assert.match(parsed.profiles.http.applicationUrl, /^http:\/\/mysampleapp\.localhost:(\d+)$/);
	const port = Number(parsed.profiles.http.applicationUrl.split(':').pop());
	assert.ok(port >= 5001 && port <= 7999, `Expected port in 5001..7999, got ${port}`);
	assert.deepEqual(parsed.profiles.http.environmentVariables, {
		ASPNETCORE_ENVIRONMENT: 'Development'
	});
});

test('scaffoldProject creates missing files and is idempotent', async () => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aspnetcore-val-test-'));
	try {
		const missingBefore = await getMissingValidationFiles(tmpDir);
		assert.equal(missingBefore.length, VALIDATION_FILES.length);

		const first = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.equal(first.addedValidationFiles.length, VALIDATION_FILES.length);
		assert.equal(first.addedHelperFiles.length, HELPER_FILES.length);
		assert.equal(first.addedAssetFiles.length, ASSET_FILES.length);
		assert.equal(first.csprojStatus, 'created');
		assert.equal(first.addedPackages.length, SERILOG_PACKAGES.length);
		assert.equal(first.programCsStatus, 'created');
		assert.equal(first.appSettingsStatus, 'created');
		assert.equal(first.launchSettingsStatus, 'created');
		assert.equal(first.layoutUpdated, false);
		assert.equal(first.viewStartStatus, 'unchanged');
		assert.equal(first.viewImportsStatus, 'unchanged');
		assert.equal(first.editorTemplateStatus, 'unchanged');

		for (const rel of [...VALIDATION_FILES, ...HELPER_FILES, ...ASSET_FILES]) {
			assert.equal(fs.existsSync(path.join(tmpDir, rel)), true, `Expected ${rel} to exist`);
		}
		const expectedCsprojPath = path.join(tmpDir, `${path.basename(tmpDir)}.csproj`);
		assert.equal(fs.existsSync(expectedCsprojPath), true, 'Expected .csproj to be created');
		const csprojContent = await fs.promises.readFile(expectedCsprojPath, 'utf8');
		assert.equal(isWebSdkCsproj(csprojContent), true);
		assert.match(csprojContent, /<TargetFramework>net11\.0-windows<\/TargetFramework>/);
		assert.equal(fs.existsSync(path.join(tmpDir, 'Program.cs')), true);
		assert.equal(fs.existsSync(path.join(tmpDir, 'appsettings.json')), true);
		assert.equal(fs.existsSync(path.join(tmpDir, 'Properties', 'launchSettings.json')), true);

		const missingAfter = await getMissingValidationFiles(tmpDir);
		assert.equal(missingAfter.length, 0);

		const second = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.equal(second.addedValidationFiles.length, 0);
		assert.equal(second.addedHelperFiles.length, 0);
		assert.equal(second.addedAssetFiles.length, 0);
		assert.equal(second.csprojStatus, 'unchanged');
		assert.equal(second.addedPackages.length, 0);
		assert.equal(second.programCsStatus, 'unchanged');
		assert.equal(second.appSettingsStatus, 'unchanged');
		assert.equal(second.launchSettingsStatus, 'unchanged');
		assert.equal(second.layoutUpdated, false);
	} finally {
		await fs.promises.rm(tmpDir, { recursive: true, force: true });
	}
});

test('scaffoldProject creates .csproj with custom name when csprojPath does not exist yet', async () => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aspnetcore-val-custom-'));
	try {
		const customCsprojPath = path.join(tmpDir, 'CustomApp.csproj');
		const first = await scaffoldProject(tmpDir, TEMPLATES_DIR, customCsprojPath);
		assert.equal(first.csprojStatus, 'created');
		assert.equal(fs.existsSync(customCsprojPath), true);
		const content = await fs.promises.readFile(customCsprojPath, 'utf8');
		assert.equal(isWebSdkCsproj(content), true);

		const second = await scaffoldProject(tmpDir, TEMPLATES_DIR, customCsprojPath);
		assert.equal(second.csprojStatus, 'unchanged');
	} finally {
		await fs.promises.rm(tmpDir, { recursive: true, force: true });
	}
});

test('scaffoldProject creates minimal _Layout.cshtml under Views or Pages when requested', async () => {
	for (const folder of ['Views', 'Pages']) {
		const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `aspnetcore-val-layout-${folder}-`));
		try {
			assert.equal(hasLayoutFile(tmpDir), false);
			const result = await scaffoldProject(tmpDir, TEMPLATES_DIR, undefined, { createLayoutIn: folder });
			assert.equal(result.layoutStatus, 'created');
			assert.equal(result.layoutUpdated, true);
			assert.equal(result.viewStartStatus, 'created');
			assert.equal(result.viewImportsStatus, 'created');
			assert.equal(result.editorTemplateStatus, 'created');
			assert.equal(hasLayoutFile(tmpDir), true);

			const expectedPath = path.join(tmpDir, folder, 'Shared', '_Layout.cshtml');
			assert.equal(fs.existsSync(expectedPath), true);
			const content = await fs.promises.readFile(expectedPath, 'utf8');
			assert.match(content, /@RenderBody\(\)/);
			assert.match(content, /custom-hotreload\.js/);

			const viewStartPath = path.join(tmpDir, folder, '_ViewStart.cshtml');
			assert.equal(fs.existsSync(viewStartPath), true);
			const viewStartContent = await fs.promises.readFile(viewStartPath, 'utf8');
			assert.equal(viewStartContent, '@{\r\n\tLayout = "_Layout";\r\n}');

			const viewImportsPath = path.join(tmpDir, folder, '_ViewImports.cshtml');
			assert.equal(fs.existsSync(viewImportsPath), true);
			const viewImportsContent = await fs.promises.readFile(viewImportsPath, 'utf8');
			assert.equal(
				viewImportsContent,
				'@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\r\n@inject IConfiguration Configuration'
			);

			const objectTemplatePath = path.join(tmpDir, folder, 'Shared', 'EditorTemplates', 'Object.cshtml');
			assert.equal(fs.existsSync(objectTemplatePath), true);
			const objectTemplateContent = await fs.promises.readFile(objectTemplatePath, 'utf8');
			assert.match(objectTemplateContent, /OfType<SelectAttribute>\(\)/);

			const programContent = await fs.promises.readFile(path.join(tmpDir, 'Program.cs'), 'utf8');
			const expectedCall = folder === 'Pages' ? 'builder.Services.AddRazorPages();' : 'builder.Services.AddControllersWithViews();';
			const expectedMap = folder === 'Pages' ? 'app.MapRazorPages();' : 'app.MapDefaultControllerRoute();';
			assert.ok(
				programContent.includes(`builder.AddSerilog();\r\n${expectedCall}`),
				`Expected ${expectedCall} directly under AddSerilog()`
			);
			assert.ok(
				programContent.includes(`app.UseCustomHotReload();\r\napp.UseStaticFiles();\r\n${expectedMap}`),
				`Expected UseStaticFiles() and ${expectedMap} after UseCustomHotReload()`
			);

			const second = await scaffoldProject(tmpDir, TEMPLATES_DIR, undefined, { createLayoutIn: folder });
			assert.equal(second.layoutStatus, 'unchanged');
			assert.equal(second.layoutUpdated, false);
			assert.equal(second.viewStartStatus, 'unchanged');
			assert.equal(second.viewImportsStatus, 'unchanged');
			assert.equal(second.editorTemplateStatus, 'unchanged');
		} finally {
			await fs.promises.rm(tmpDir, { recursive: true, force: true });
		}
	}
});

test('getMissingValidationFiles returns empty on AspNetCore.Grace', async () => {
	const graceDir = 'c:\\Dev\\AspNetCore.Grace';
	if (fs.existsSync(graceDir)) {
		const missing = await getMissingValidationFiles(graceDir);
		assert.deepEqual(missing, []);
	}
});
