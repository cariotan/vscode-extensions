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
	assert.match(result.content, /AddHostedService<ConfigurationValidationHostedService>\(\);/);
	assert.match(result.content, /AddHostedService<MvcRouteValidationHostedService>\(\);/);
	assert.match(result.content, /ReflectionFromServicesValidator\.Validate\(builder\.Services\);/);
	assert.match(result.content, /ScopeGetRequiredServiceValidator\.Validate\(builder\.Services, builder\.Environment\.ContentRootPath\);/);
	assert.match(result.content, /SetupServices_AddSerilog\(builder\);/);
	assert.match(result.content, /EnsureAppsettingConfigured\(builder\);/);
	assert.match(result.content, /var app = builder\.Build\(\);\r?\napp\.UseCustomHotReload\(\);/);
	assert.match(result.content, /app\.Run\(\);/);
});

test('patchProgramCsContent inserts services before builder.Build() and UseCustomHotReload right underneath', () => {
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

	const devBlockIdx = result.content.indexOf('if(builder.Environment.IsDevelopment())');
	const buildIdx = result.content.indexOf('var app = builder.Build();');
	const hotReloadIdx = result.content.indexOf('app.UseCustomHotReload();');

	assert.ok(devBlockIdx > 0 && devBlockIdx < buildIdx, 'services block must appear before builder.Build()');
	assert.ok(
		result.content.includes('var app = builder.Build();\napp.UseCustomHotReload();'),
		'UseCustomHotReload() must appear directly underneath var app = builder.Build();'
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
	assert.match(result.content, /var app = builder\.Build\(\);\napp\.UseCustomHotReload\(\);/);
});

test('patchProgramCsContent adds AddRazorPages or AddControllersWithViews right underneath var builder', () => {
	const createdPages = patchProgramCsContent(null, { uiKind: 'Pages' });
	assert.match(
		createdPages.content,
		/var builder = WebApplication\.CreateBuilder\(args\);\r?\nbuilder\.Services\.AddRazorPages\(\);/
	);

	const createdViews = patchProgramCsContent(null, { uiKind: 'Views' });
	assert.match(
		createdViews.content,
		/var builder = WebApplication\.CreateBuilder\(args\);\r?\nbuilder\.Services\.AddControllersWithViews\(\);/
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
		patched.content.includes('var builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddRazorPages();'),
		'AddRazorPages() must appear directly underneath var builder = WebApplication.CreateBuilder(args);'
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
	assert.match(first.content, /<script src='~\/js\/custom-hotreload\.js' asp-append-version='true'><\/script>/);
	assert.match(first.content, /<script src='~\/js\/error-banner\.js' asp-append-version='true'><\/script>/);
	assert.match(first.content, /<script src='~\/js\/strict\.js' asp-append-version='true'><\/script>/);
	assert.match(first.content, /<script src='~\/js\/ids\.js' asp-append-version='true'><\/script>/);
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
	assert.match(created.content, /<script src='~\/js\/custom-hotreload\.js' asp-append-version='true'><\/script>/);
	assert.match(created.content, /<script src='~\/js\/strict-ids\.js' asp-append-version='true'><\/script>/);

	const second = patchLayoutCshtmlContent(created.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, created.content);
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
	assert.match(first.content, /Content Update="wwwroot\\js\\strict\.js" CopyToPublishDirectory="Never"/);
	assert.match(first.content, /Content Update="wwwroot\\js\\ids\.js" CopyToPublishDirectory="Never"/);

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
	assert.deepEqual(Object.keys(parsed.profiles), ['https']);
	assert.equal(parsed.profiles.https.commandName, 'Project');
	assert.match(parsed.profiles.https.applicationUrl, /^https:\/\/mysampleapp\.localhost:(\d+)$/);
	const port = Number(parsed.profiles.https.applicationUrl.split(':').pop());
	assert.ok(port >= 5001 && port <= 7999, `Expected port in 5001..7999, got ${port}`);
	assert.deepEqual(parsed.profiles.https.environmentVariables, {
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
		assert.equal(first.programCsStatus, 'created');
		assert.equal(first.appSettingsStatus, 'created');
		assert.equal(first.launchSettingsStatus, 'created');
		assert.equal(first.layoutUpdated, false);

		for (const rel of [...VALIDATION_FILES, ...HELPER_FILES, ...ASSET_FILES]) {
			assert.equal(fs.existsSync(path.join(tmpDir, rel)), true, `Expected ${rel} to exist`);
		}
		assert.equal(fs.existsSync(path.join(tmpDir, 'Program.cs')), true);
		assert.equal(fs.existsSync(path.join(tmpDir, 'appsettings.json')), true);
		assert.equal(fs.existsSync(path.join(tmpDir, 'Properties', 'launchSettings.json')), true);

		const missingAfter = await getMissingValidationFiles(tmpDir);
		assert.equal(missingAfter.length, 0);

		const second = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.equal(second.addedValidationFiles.length, 0);
		assert.equal(second.addedHelperFiles.length, 0);
		assert.equal(second.addedAssetFiles.length, 0);
		assert.equal(second.programCsStatus, 'unchanged');
		assert.equal(second.appSettingsStatus, 'unchanged');
		assert.equal(second.launchSettingsStatus, 'unchanged');
		assert.equal(second.layoutUpdated, false);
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
			assert.equal(hasLayoutFile(tmpDir), true);

			const expectedPath = path.join(tmpDir, folder, 'Shared', '_Layout.cshtml');
			assert.equal(fs.existsSync(expectedPath), true);
			const content = await fs.promises.readFile(expectedPath, 'utf8');
			assert.match(content, /@RenderBody\(\)/);
			assert.match(content, /custom-hotreload\.js/);

			const programContent = await fs.promises.readFile(path.join(tmpDir, 'Program.cs'), 'utf8');
			const expectedCall = folder === 'Pages' ? 'builder.Services.AddRazorPages();' : 'builder.Services.AddControllersWithViews();';
			assert.ok(
				programContent.includes(`var builder = WebApplication.CreateBuilder(args);\r\n${expectedCall}`),
				`Expected ${expectedCall} directly underneath var builder`
			);

			const second = await scaffoldProject(tmpDir, TEMPLATES_DIR, undefined, { createLayoutIn: folder });
			assert.equal(second.layoutStatus, 'unchanged');
			assert.equal(second.layoutUpdated, false);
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
