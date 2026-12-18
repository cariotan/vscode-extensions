const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
	SERVICE_FILES,
	ACTOR_FILES,
	HELPER_FILES,
	ASSET_FILES,
	REQUIRED_PACKAGES,
	isWebSdkCsproj,
	getMissingServiceFiles,
	patchProgramCsContent,
	patchCsprojContent,
	patchAppSettingsContent,
	patchEnsureAppsettingConfiguredContent,
	scaffoldProject
} = require('../scaffolder');

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');

test('isWebSdkCsproj detects Microsoft.NET.Sdk.Web in attribute and element forms', () => {
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.NET.Sdk.Web"></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.Net.Sdk.Web"></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.NET.Sdk.Web/9.0.0"></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project><Sdk Name="Microsoft.NET.Sdk.Web" /></Project>'), true);
	assert.equal(isWebSdkCsproj('<Project Sdk="Microsoft.NET.Sdk"></Project>'), false);
	assert.equal(isWebSdkCsproj(''), false);
});

test('patchProgramCsContent creates minimal Program.cs when missing', () => {
	const result = patchProgramCsContent(null);
	assert.equal(result.changed, true);
	assert.match(result.content, /var builder = WebApplication\.CreateBuilder\(args\);/);
	assert.match(result.content, /builder\.Services\.AddHttpClient\(\);/);
	assert.match(result.content, /builder\.Services\.AddSingleton<BaseEmailService, TestEmailService>\(\);/);
	assert.match(result.content, /builder\.Services\.AddSingleton<IDiscordService, TestDiscordService>\(\);/);
	assert.match(result.content, /builder\.AddAkka\(\);/);
	assert.match(result.content, /var app = builder\.Build\(\);/);
	assert.match(result.content, /app\.Run\(\);/);
});

test('patchProgramCsContent inserts missing DI registrations after CreateBuilder and is idempotent', () => {
	const input = [
		'var builder = WebApplication.CreateBuilder(args);',
		'builder.Services.AddControllersWithViews();',
		'',
		'var app = builder.Build();',
		'app.Run();',
		''
	].join('\n');

	const result = patchProgramCsContent(input);
	assert.equal(result.changed, true);

	const createIdx = result.content.indexOf('WebApplication.CreateBuilder(args);');
	const httpIdx = result.content.indexOf('builder.Services.AddHttpClient();');
	const emailIdx = result.content.indexOf('builder.Services.AddSingleton<BaseEmailService, TestEmailService>();');
	const discordIdx = result.content.indexOf('builder.Services.AddSingleton<IDiscordService, TestDiscordService>();');
	const akkaIdx = result.content.indexOf('builder.AddAkka();');
	const buildIdx = result.content.indexOf('var app = builder.Build();');

	assert.ok(createIdx >= 0 && createIdx < httpIdx && httpIdx < emailIdx && emailIdx < discordIdx && discordIdx < akkaIdx && akkaIdx < buildIdx);

	// Second run is a no-op
	const second = patchProgramCsContent(result.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, result.content);
});

test('patchProgramCsContent respects custom implementations already registered', () => {
	const input = [
		'var builder = WebApplication.CreateBuilder(args);',
		'builder.Services.AddHttpClient<IDiscordService, DiscordService>();',
		'builder.Services.AddSingleton<BaseEmailService, PostalEmailService>();',
		'builder.AddAkka();',
		'var app = builder.Build();',
		'app.Run();'
	].join('\n');

	const result = patchProgramCsContent(input);
	assert.equal(result.changed, false);
	assert.equal(result.content, input);
});

test('patchCsprojContent adds Newtonsoft.Json into existing PackageReference ItemGroup and is idempotent', () => {
	const input = [
		'<Project Sdk="Microsoft.NET.Sdk.Web">',
		'\t<ItemGroup>',
		'\t\t<PackageReference Include="Serilog.AspNetCore" Version="11.0.1" />',
		'\t</ItemGroup>',
		'</Project>'
	].join('\r\n');

	const result = patchCsprojContent(input);
	assert.equal(result.changed, true);
	assert.deepEqual(result.addedPackages, ['Newtonsoft.Json', 'Akka', 'Akka.Hosting']);
	assert.match(result.content, /<PackageReference Include="Newtonsoft\.Json" Version="13\.0\.4" \/>/);
	assert.match(result.content, /<PackageReference Include="Akka" Version="1\.5\.76" \/>/);
	assert.match(result.content, /<PackageReference Include="Akka\.Hosting" Version="1\.5\.76" \/>/);

	const second = patchCsprojContent(result.content);
	assert.equal(second.changed, false);
	assert.deepEqual(second.addedPackages, []);
});

test('patchCsprojContent creates new ItemGroup when none exists', () => {
	const input = [
		'<Project Sdk="Microsoft.NET.Sdk.Web">',
		'\t<PropertyGroup>',
		'\t\t<TargetFramework>net11.0-windows</TargetFramework>',
		'\t</PropertyGroup>',
		'</Project>'
	].join('\n');

	const result = patchCsprojContent(input);
	assert.equal(result.changed, true);
	assert.deepEqual(result.addedPackages, ['Newtonsoft.Json', 'Akka', 'Akka.Hosting']);
	assert.match(result.content, /<ItemGroup>\n\t\t<PackageReference Include="Newtonsoft\.Json" Version="13\.0\.4" \/>\n\t\t<PackageReference Include="Akka" Version="1\.5\.76" \/>\n\t\t<PackageReference Include="Akka\.Hosting" Version="1\.5\.76" \/>\n\t<\/ItemGroup>/);
});

test('patchAppSettingsContent creates and updates appsettings.json without overwriting existing values', () => {
	const created = patchAppSettingsContent(null);
	assert.equal(created.changed, true);
	const createdObj = JSON.parse(created.content);
	assert.equal(createdObj.UseDiscord, 'false');
	assert.equal(createdObj.UseSendgrid, 'false');
	assert.equal(createdObj.UsePostal, 'false');
	assert.equal(createdObj.DefaultFromEmail, 'from@example.com');
	assert.equal(createdObj.DefaultToAdminEmail, 'to@example.com');
	assert.deepEqual(createdObj.SendGrid, { ApiKey: '' });
	assert.deepEqual(createdObj.Postal, { Url: '', Username: '', Password: '', Port: '' });

	const existing = JSON.stringify({ UseDiscord: 'true', AllowedHosts: '*' }, null, '\t');
	const updated = patchAppSettingsContent(existing);
	assert.equal(updated.changed, true);
	const updatedObj = JSON.parse(updated.content);
	assert.equal(updatedObj.UseDiscord, 'true');
	assert.equal(updatedObj.AllowedHosts, '*');
	assert.equal(updatedObj.DefaultFromEmail, 'from@example.com');
	assert.deepEqual(updatedObj.SendGrid, { ApiKey: '' });

	const second = patchAppSettingsContent(updated.content);
	assert.equal(second.changed, false);
});

test('scaffoldProject copies all files, patches project, and is idempotent on rerun', async () => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'discord-email-scaffolder-'));
	try {
		const csprojPath = path.join(tmpDir, 'SampleWeb.csproj');
		await fs.promises.writeFile(
			csprojPath,
			'<Project Sdk="Microsoft.NET.Sdk.Web">\n\t<PropertyGroup>\n\t\t<TargetFramework>net11.0-windows</TargetFramework>\n\t</PropertyGroup>\n</Project>\n',
			'utf8'
		);

		const first = await scaffoldProject(tmpDir, TEMPLATES_DIR, csprojPath);
		assert.deepEqual(first.addedServiceFiles, SERVICE_FILES);
		assert.deepEqual(first.addedActorFiles, ACTOR_FILES);
		assert.deepEqual(first.addedHelperFiles, HELPER_FILES);
		assert.deepEqual(first.addedAssetFiles, ASSET_FILES);
		assert.deepEqual(first.addedPackages, REQUIRED_PACKAGES.map((p) => p.include));
		assert.equal(first.csprojStatus, 'updated');
		assert.equal(first.programCsStatus, 'created');
		assert.equal(first.appSettingsStatus, 'created');

		for (const rel of [...SERVICE_FILES, ...ACTOR_FILES, ...HELPER_FILES, ...ASSET_FILES]) {
			assert.equal(fs.existsSync(path.join(tmpDir, rel)), true, `Expected ${rel} to exist`);
		}

		assert.deepEqual(await getMissingServiceFiles(tmpDir), []);

		// Running a second time should be completely unchanged
		const second = await scaffoldProject(tmpDir, TEMPLATES_DIR, csprojPath);
		assert.deepEqual(second.addedServiceFiles, []);
		assert.deepEqual(second.addedActorFiles, []);
		assert.deepEqual(second.addedHelperFiles, []);
		assert.deepEqual(second.addedAssetFiles, []);
		assert.deepEqual(second.addedPackages, []);
		assert.equal(second.csprojStatus, 'unchanged');
		assert.equal(second.programCsStatus, 'unchanged');
		assert.equal(second.appSettingsStatus, 'unchanged');
	} finally {
		await fs.promises.rm(tmpDir, { recursive: true, force: true });
	}
});

test('scaffoldProject skips helper files if same filename already exists elsewhere in project', async () => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'discord-email-existing-'));
	try {
		await fs.promises.mkdir(path.join(tmpDir, 'Helpers'), { recursive: true });
		await fs.promises.writeFile(path.join(tmpDir, 'Helpers', 'LoggerExtensions.cs'), '// existing', 'utf8');
		await fs.promises.writeFile(path.join(tmpDir, 'Helpers', 'Js.cs'), '// existing', 'utf8');
		await fs.promises.writeFile(path.join(tmpDir, 'Helpers', 'GetStringOrThrow.cs'), '// existing', 'utf8');

		const result = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.deepEqual(result.addedServiceFiles, SERVICE_FILES);
		assert.deepEqual(result.addedActorFiles, ACTOR_FILES);
		assert.equal(result.addedHelperFiles.includes('Static Class/LoggerExtensions.cs'), false);
		assert.equal(result.addedHelperFiles.includes('Static Class/Js.cs'), false);
		assert.equal(result.addedHelperFiles.includes('Static Class/Configuration/GetStringOrThrow.cs'), false);
		assert.equal(result.addedHelperFiles.includes('Static Class/LoggingAdapterExtensions.cs'), true);
		assert.equal(result.csprojStatus, 'created');
		assert.equal(result.ensureAppsettingStatus, 'unchanged');
	} finally {
		await fs.promises.rm(tmpDir, { recursive: true, force: true });
	}
});

test('patchEnsureAppsettingConfiguredContent adds Discord, SendGrid, and Postal checks before missingConfig check and is idempotent', () => {
	const input = [
		'static partial class StaticMethods',
		'{',
		'\tpublic static void EnsureAppsettingConfigured(this IConfiguration configuration)',
		'\t{',
		'\t\tRequireString("AllowedHosts");',
		'',
		'\t\tif(missingConfig.Count > 0)',
		'\t\t{',
		'\t\t\tthrow new Exception();',
		'\t\t}',
		'\t}',
		'}'
	].join('\r\n');

	const first = patchEnsureAppsettingConfiguredContent(input);
	assert.equal(first.changed, true);
	assert.match(first.content, /RequireString\("UseDiscord"\);/);
	assert.match(first.content, /RequireString\("DefaultFromEmail"\);/);
	assert.match(first.content, /RequireString\("DefaultToAdminEmail"\);/);
	assert.match(first.content, /RequireString\("SendGrid:ApiKey"\);/);
	assert.match(first.content, /RequireString\("Postal:Url"\);/);
	assert.match(first.content, /RequireString\("Postal:Port"\);/);
	assert.ok(first.content.indexOf('RequireString("Postal:Port");') < first.content.indexOf('if(missingConfig.Count > 0)'));

	const second = patchEnsureAppsettingConfiguredContent(first.content);
	assert.equal(second.changed, false);
	assert.equal(second.content, first.content);
});

test('scaffoldProject detects and updates EnsureAppsettingConfigured.cs when present', async () => {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'discord-email-ensure-'));
	try {
		const staticDir = path.join(tmpDir, 'Static Class');
		await fs.promises.mkdir(staticDir, { recursive: true });
		const ensurePath = path.join(staticDir, 'EnsureAppsettingConfigured.cs');
		await fs.promises.writeFile(
			ensurePath,
			[
				'static partial class StaticMethods',
				'{',
				'\tpublic static void EnsureAppsettingConfigured(this IConfiguration configuration)',
				'\t{',
				'\t\tRequireString("AllowedHosts");',
				'',
				'\t\tif(missingConfig.Count > 0)',
				'\t\t{',
				'\t\t}',
				'\t}',
				'}'
			].join('\n'),
			'utf8'
		);

		const first = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.equal(first.ensureAppsettingStatus, 'updated');
		const updatedContent = await fs.promises.readFile(ensurePath, 'utf8');
		assert.match(updatedContent, /RequireString\("UseDiscord"\);/);
		assert.match(updatedContent, /RequireString\("SendGrid:ApiKey"\);/);
		assert.match(updatedContent, /RequireString\("Postal:Url"\);/);

		const second = await scaffoldProject(tmpDir, TEMPLATES_DIR);
		assert.equal(second.ensureAppsettingStatus, 'unchanged');
	} finally {
		await fs.promises.rm(tmpDir, { recursive: true, force: true });
	}
});
