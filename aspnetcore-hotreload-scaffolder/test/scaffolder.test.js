const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
	HOTRELOAD_FILES,
	ASSET_FILES,
	isWebSdkCsproj,
	hasLayoutFile,
	patchProgramCsContent,
	patchLayoutCshtmlContent,
	createViewStartCshtmlContent,
	patchViewImportsCshtmlContent,
	patchCsprojContent,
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

test('patchProgramCsContent creates minimal Program.cs with only hot reload wiring when missing', () => {
	const result = patchProgramCsContent(null);
	assert.equal(result.changed, true);
	assert.match(result.content, /var builder = WebApplication\.CreateBuilder\(args\);/);
	assert.match(result.content, /var app = builder\.Build\(\);\r?\n\r?\napp\.UseCustomHotReload\(\);\r?\napp\.UseStaticFiles\(\);/);
	assert.match(result.content, /app\.Run\(\);/);
	assert.doesNotMatch(result.content, /Serilog|EnsureAppsettingConfigured|AddValidationDuringDevelopment/);
});

test('patchProgramCsContent inserts UseCustomHotReload() and UseStaticFiles() after Build and is idempotent', () => {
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
	assert.ok(
		result.content.includes('var app = builder.Build();\n\napp.UseCustomHotReload();\napp.UseStaticFiles();'),
		'UseCustomHotReload() and UseStaticFiles() must appear after var app = builder.Build();'
	);
	assert.doesNotMatch(result.content, /Serilog|EnsureAppsettingConfigured|AddValidationDuringDevelopment/);

	const second = patchProgramCsContent(result.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, result.content);
});

test('patchProgramCsContent handles existing Program.cs without builder.Build()', () => {
	const input = 'var builder = WebApplication.CreateBuilder(args);\n';
	const result = patchProgramCsContent(input);
	assert.equal(result.changed, true);
	assert.match(result.content, /var app = builder\.Build\(\);\n\napp\.UseCustomHotReload\(\);\napp\.UseStaticFiles\(\);/);
});

test('patchProgramCsContent adds AddRazorPages/MapRazorPages or AddControllersWithViews/MapDefaultControllerRoute', () => {
	const createdPages = patchProgramCsContent(null, { uiKind: 'Pages' });
	assert.match(createdPages.content, /builder\.Services\.AddRazorPages\(\);/);
	assert.match(
		createdPages.content,
		/app\.UseCustomHotReload\(\);\r?\napp\.UseStaticFiles\(\);\r?\napp\.MapRazorPages\(\);/
	);

	const createdViews = patchProgramCsContent(null, { uiKind: 'Views' });
	assert.match(createdViews.content, /builder\.Services\.AddControllersWithViews\(\);/);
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
	assert.ok(patched.content.includes('builder.Services.AddRazorPages();'));
	assert.ok(patched.content.includes('app.UseCustomHotReload();\napp.UseStaticFiles();\napp.MapRazorPages();'));

	const second = patchProgramCsContent(patched.content, { uiKind: 'Pages' });
	assert.equal(second.changed, false);
	assert.equal(second.content, patched.content);
});

test('patchLayoutCshtmlContent injects only custom-hotreload.js + @inject before </head> and is idempotent', () => {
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
	assert.doesNotMatch(first.content, /error-banner\.js|strict\.js|ids\.js|strict-ids\.js/);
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
	assert.match(created.content, /@RenderBody\(\)/);
	assert.match(created.content, /<script src='~\/js\/devonly\/custom-hotreload\.js' asp-append-version='true'><\/script>/);
	assert.doesNotMatch(created.content, /error-banner\.js|strict\.js|ids\.js|strict-ids\.js/);

	const second = patchLayoutCshtmlContent(created.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, created.content);
});

test('createViewStartCshtmlContent sets Layout to _Layout', () => {
	const content = createViewStartCshtmlContent();
	assert.equal(content, '@{\r\n\tLayout = "_Layout";\r\n}');
});

test('patchViewImportsCshtmlContent creates or appends TagHelpers directive and is idempotent', () => {
	const created = patchViewImportsCshtmlContent(null);
	assert.equal(created.changed, true);
	assert.equal(created.content, '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');

	const secondCreated = patchViewImportsCshtmlContent(created.content);
	assert.equal(secondCreated.changed, false);
	assert.equal(secondCreated.content, created.content);

	const existing = '@using MyApp.Models\n';
	const patched = patchViewImportsCshtmlContent(existing);
	assert.equal(patched.changed, true);
	assert.equal(
		patched.content,
		'@using MyApp.Models\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'
	);

	const secondPatched = patchViewImportsCshtmlContent(patched.content);
	assert.equal(secondPatched.changed, false);
	assert.equal(secondPatched.content, patched.content);
});

test('patchCsprojContent creates a new Web SDK .csproj without Serilog packages and is idempotent', () => {
	const created = patchCsprojContent(null);
	assert.equal(created.changed, true);
	assert.equal(isWebSdkCsproj(created.content), true);
	assert.match(created.content, /<TargetFramework>net11\.0-windows<\/TargetFramework>/);
	assert.match(created.content, /Content Update="wwwroot\\js\\devonly\\\*\*" CopyToPublishDirectory="Never"/);
	assert.doesNotMatch(created.content, /Serilog/);

	const second = patchCsprojContent(created.content);
	assert.equal(second.changed, false);
});

test('patchCsprojContent adds devonly Content Update to existing .csproj and is idempotent', () => {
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
	assert.match(first.content, /Content Update="wwwroot\\js\\devonly\\\*\*" CopyToPublishDirectory="Never"/);
	assert.doesNotMatch(first.content, /Serilog/);

	const second = patchCsprojContent(first.content);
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

test('templates contain only custom hot reload code and no validation references', async () => {
	const csContent = await fs.promises.readFile(path.join(TEMPLATES_DIR, 'Static Class', 'UseCustomHotReload.cs'), 'utf8');
	assert.match(csContent, /using System\.Text;/);
	assert.match(csContent, /MetadataUpdateHandler/);
	assert.match(csContent, /UseCustomHotReload/);
	assert.doesNotMatch(csContent, /Validation|JsonSerializer/);

	const jsContent = await fs.promises.readFile(path.join(TEMPLATES_DIR, 'wwwroot', 'js', 'devonly', 'custom-hotreload.js'), 'utf8');
	assert.match(jsContent, /\/ws-reload/);
	assert.match(jsContent, /window\.location\.reload\(\)/);
	assert.doesNotMatch(jsContent, /validation-error|validation-clear|showValidationErrorBanner/);
});

test('scaffoldProject creates missing files and is idempotent', async () => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aspnetcore-hr-test-'));
	try {
		const first = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.equal(first.addedHotReloadFiles.length, HOTRELOAD_FILES.length);
		assert.equal(first.addedAssetFiles.length, ASSET_FILES.length);
		assert.equal(first.csprojStatus, 'created');
		assert.equal(first.programCsStatus, 'created');
		assert.equal(first.launchSettingsStatus, 'created');
		assert.equal(first.layoutUpdated, false);
		assert.equal(first.viewStartStatus, 'unchanged');
		assert.equal(first.viewImportsStatus, 'unchanged');

		for (const rel of [...HOTRELOAD_FILES, ...ASSET_FILES]) {
			assert.equal(fs.existsSync(path.join(tmpDir, rel)), true, `Expected ${rel} to exist`);
		}
		const expectedCsprojPath = path.join(tmpDir, `${path.basename(tmpDir)}.csproj`);
		assert.equal(fs.existsSync(expectedCsprojPath), true, 'Expected .csproj to be created');
		assert.equal(fs.existsSync(path.join(tmpDir, 'Program.cs')), true);
		assert.equal(fs.existsSync(path.join(tmpDir, 'Properties', 'launchSettings.json')), true);
		assert.equal(fs.existsSync(path.join(tmpDir, 'appsettings.json')), false);
		assert.equal(fs.existsSync(path.join(tmpDir, 'Services')), false);

		const second = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.equal(second.addedHotReloadFiles.length, 0);
		assert.equal(second.addedAssetFiles.length, 0);
		assert.equal(second.csprojStatus, 'unchanged');
		assert.equal(second.programCsStatus, 'unchanged');
		assert.equal(second.launchSettingsStatus, 'unchanged');
		assert.equal(second.layoutUpdated, false);
	} finally {
		await fs.promises.rm(tmpDir, { recursive: true, force: true });
	}
});

test('scaffoldProject creates minimal _Layout.cshtml under Views or Pages when requested', async () => {
	for (const folder of ['Views', 'Pages']) {
		const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `aspnetcore-hr-layout-${folder}-`));
		try {
			assert.equal(hasLayoutFile(tmpDir), false);
			const result = await scaffoldProject(tmpDir, TEMPLATES_DIR, undefined, { createLayoutIn: folder });
			assert.equal(result.layoutStatus, 'created');
			assert.equal(result.layoutUpdated, true);
			assert.equal(result.viewStartStatus, 'created');
			assert.equal(result.viewImportsStatus, 'created');
			assert.equal(hasLayoutFile(tmpDir), true);

			const expectedPath = path.join(tmpDir, folder, 'Shared', '_Layout.cshtml');
			assert.equal(fs.existsSync(expectedPath), true);
			const content = await fs.promises.readFile(expectedPath, 'utf8');
			assert.match(content, /@RenderBody\(\)/);
			assert.match(content, /custom-hotreload\.js/);
			assert.doesNotMatch(content, /error-banner\.js|strict\.js|ids\.js/);

			const viewStartPath = path.join(tmpDir, folder, '_ViewStart.cshtml');
			assert.equal(fs.existsSync(viewStartPath), true);

			const viewImportsPath = path.join(tmpDir, folder, '_ViewImports.cshtml');
			assert.equal(fs.existsSync(viewImportsPath), true);
			const viewImportsContent = await fs.promises.readFile(viewImportsPath, 'utf8');
			assert.equal(viewImportsContent, '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');

			const programContent = await fs.promises.readFile(path.join(tmpDir, 'Program.cs'), 'utf8');
			const expectedCall = folder === 'Pages' ? 'builder.Services.AddRazorPages();' : 'builder.Services.AddControllersWithViews();';
			const expectedMap = folder === 'Pages' ? 'app.MapRazorPages();' : 'app.MapDefaultControllerRoute();';
			assert.ok(programContent.includes(expectedCall), `Expected ${expectedCall}`);
			assert.ok(
				programContent.includes(`app.UseCustomHotReload();\r\napp.UseStaticFiles();\r\n${expectedMap}`),
				`Expected UseStaticFiles() and ${expectedMap} after UseCustomHotReload()`
			);

			const second = await scaffoldProject(tmpDir, TEMPLATES_DIR, undefined, { createLayoutIn: folder });
			assert.equal(second.layoutStatus, 'unchanged');
			assert.equal(second.layoutUpdated, false);
			assert.equal(second.viewStartStatus, 'unchanged');
			assert.equal(second.viewImportsStatus, 'unchanged');
		} finally {
			await fs.promises.rm(tmpDir, { recursive: true, force: true });
		}
	}
});
