'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
	resolveProjectDir,
	readLaunchConfigUrls
} = require('../lib/projectDiscovery');
const { SessionManager } = require('../lib/sessionManager');

test('resolveProjectDir walks up from bin/Debug/net8.0/App.dll to project root', () =>
{
	const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-app-url-test-'));
	try
	{
		const projDir = path.join(tmpRoot, 'MyWebApp');
		const binDir = path.join(projDir, 'bin', 'Debug', 'net8.0');
		const propsDir = path.join(projDir, 'Properties');
		fs.mkdirSync(binDir, { recursive: true });
		fs.mkdirSync(propsDir, { recursive: true });
		fs.writeFileSync(path.join(projDir, 'MyWebApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>');
		fs.writeFileSync(
			path.join(propsDir, 'launchSettings.json'),
			JSON.stringify({
				profiles: {
					https: {
						commandName: 'Project',
						applicationUrl: 'https://localhost:7111;http://localhost:5111'
					}
				}
			})
		);

		const resolved = resolveProjectDir({
			cwd: projDir,
			program: path.join(binDir, 'MyWebApp.dll')
		});
		assert.equal(resolved, projDir);

		const config = readLaunchConfigUrls(resolved, { profileName: 'https' });
		assert.equal(config.projectName, 'MyWebApp');
		assert.equal(config.source, 'launchSettings.json');
		assert.deepEqual(config.urls, ['https://localhost:7111', 'http://localhost:5111']);
	}
	finally
	{
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	}
});

test('readLaunchConfigUrls prioritizes CLI --urls and ASPNETCORE_URLS over launchSettings.json', () =>
{
	const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dotnet-app-url-test2-'));
	try
	{
		const propsDir = path.join(tmpRoot, 'Properties');
		fs.mkdirSync(propsDir, { recursive: true });
		fs.writeFileSync(path.join(tmpRoot, 'Demo.csproj'), '<Project />');
		fs.writeFileSync(
			path.join(propsDir, 'launchSettings.json'),
			JSON.stringify({
				profiles: {
					http: {
						commandName: 'Project',
						applicationUrl: 'http://localhost:5000'
					}
				}
			})
		);

		const fromEnv = readLaunchConfigUrls(tmpRoot, { envUrls: 'https://localhost:6001' });
		assert.deepEqual(fromEnv.urls, ['https://localhost:6001']);
		assert.equal(fromEnv.source, 'ASPNETCORE_URLS');

		const fromCli = readLaunchConfigUrls(tmpRoot, {
			envUrls: 'https://localhost:6001',
			cliUrls: ['https://localhost:7777']
		});
		assert.deepEqual(fromCli.urls, ['https://localhost:7777']);
		assert.equal(fromCli.source, 'cli-urls');
	}
	finally
	{
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	}
});

test('SessionManager prioritizes runtimeUrls over configUrls and deduplicates primary sessions', () =>
{
	const mgr = new SessionManager();
	mgr.upsertSession('debug:1', {
		kind: 'debug',
		source: 'debug',
		label: 'WebApi',
		projectDir: 'C:\\Dev\\WebApi',
		configUrls: ['https://localhost:7000']
	});

	assert.equal(mgr.hasPrimarySessionFor('c:\\dev\\webapi', null), true);
	assert.deepEqual(mgr.getSessionsWithUrls()[0].urls, ['https://localhost:7000']);

	mgr.addRuntimeUrls('debug:1', ['https://localhost:7999', 'http://localhost:5999'], false);
	assert.deepEqual(mgr.getSessionsWithUrls()[0].urls, ['https://localhost:7999', 'http://localhost:5999']);
});

test('SessionManager matches primary session by parentPid for dotnet watch shell terminals', () =>
{
	const mgr = new SessionManager();
	mgr.upsertSession('shell:1', {
		kind: 'watch',
		source: 'shell',
		label: 'pwsh',
		projectDir: null,
		pid: 20904,
		configUrls: []
	});

	const matched = mgr.findPrimarySessionFor(null, 18032, 20904);
	assert.ok(matched);
	assert.equal(matched.id, 'shell:1');
	assert.equal(mgr.hasPrimarySessionFor(null, 18032, 20904), true);
});

test('SessionManager only exposes sessions in getReadySessions after URLs are confirmed ready', () =>
{
	const mgr = new SessionManager();
	let changeCount = 0;
	mgr.on('change', () => { changeCount++; });

	mgr.upsertSession('debug:1', {
		kind: 'debug',
		source: 'debug',
		label: 'WebApi',
		projectDir: 'C:\\Dev\\WebApi',
		configUrls: ['https://localhost:7000'],
		launchUrl: 'swagger'
	});
	assert.equal(changeCount, 1);

	// Identical upsert should not emit redundant change events
	mgr.upsertSession('debug:1', {
		kind: 'debug',
		source: 'debug',
		label: 'WebApi',
		projectDir: 'C:\\Dev\\WebApi',
		configUrls: ['https://localhost:7000'],
		launchUrl: 'swagger'
	});
	assert.equal(changeCount, 1);

	// Not ready yet, so status bar list is empty
	assert.equal(mgr.getReadySessions().length, 0);

	// Mark ready -> appears with launchUrl applied
	mgr.setReadyUrls('debug:1', ['https://localhost:7000']);
	assert.equal(changeCount, 2);
	assert.equal(mgr.getReadySessions().length, 1);
	assert.deepEqual(mgr.getReadySessions()[0].urls, ['https://localhost:7000/swagger']);

	// Mark not ready on rebuild/restart -> hidden from ready list, transitions to restarting
	mgr.markNotReady('debug:1', true);
	assert.equal(changeCount, 3);
	assert.equal(mgr.getReadySessions().length, 0);
	assert.equal(mgr.getDisplaySessions().length, 1);
	assert.equal(mgr.getDisplaySessions()[0].status, 'restarting');
});

test('SessionManager tracks starting, ready, and restarting states for status bar display', () =>
{
	const mgr = new SessionManager();

	// Console app with no candidate URLs should not appear in status bar
	mgr.upsertSession('shell:console', {
		kind: 'run',
		source: 'shell',
		label: 'ConsoleApp',
		configUrls: []
	});
	assert.equal(mgr.getDisplaySessions().length, 0);

	// Web app with configUrls starts in 'starting' state
	mgr.upsertSession('shell:web', {
		kind: 'watch',
		source: 'shell',
		label: 'WebApp',
		configUrls: ['https://localhost:7001'],
		launchUrl: 'swagger'
	});
	let displayed = mgr.getDisplaySessions();
	assert.equal(displayed.length, 1);
	assert.equal(displayed[0].id, 'shell:web');
	assert.equal(displayed[0].status, 'starting');
	assert.deepEqual(displayed[0].urls, ['https://localhost:7001/swagger']);

	// Becomes ready once probe succeeds
	mgr.setReadyUrls('shell:web', ['https://localhost:7001']);
	displayed = mgr.getDisplaySessions();
	assert.equal(displayed[0].status, 'ready');

	// Probe dropping to empty after having been ready transitions to 'restarting'
	mgr.setReadyUrls('shell:web', []);
	displayed = mgr.getDisplaySessions();
	assert.equal(displayed.length, 1);
	assert.equal(displayed[0].status, 'restarting');

	// Explicit restart on a session without configUrls still shows as restarting
	mgr.upsertSession('shell:runtimeOnly', {
		kind: 'watch',
		source: 'shell',
		label: 'RuntimeWeb',
		configUrls: []
	});
	mgr.addRuntimeUrls('shell:runtimeOnly', ['http://localhost:5000'], false);
	mgr.setReadyUrls('shell:runtimeOnly', ['http://localhost:5000']);
	mgr.markNotReady('shell:runtimeOnly', true, 'restarting');
	displayed = mgr.getDisplaySessions();
	const runtimeSession = displayed.find((s) => s.id === 'shell:runtimeOnly');
	assert.ok(runtimeSession);
	assert.equal(runtimeSession.status, 'restarting');
	assert.deepEqual(runtimeSession.urls, []);

	// Waiting for file change preserves 'waiting' even if readiness probe returns []
	mgr.markNotReady('shell:web', true, 'waiting');
	assert.equal(mgr.getDisplaySessions().find((s) => s.id === 'shell:web').status, 'waiting');
	mgr.setReadyUrls('shell:web', []);
	assert.equal(mgr.getDisplaySessions().find((s) => s.id === 'shell:web').status, 'waiting');

	// Resuming back to ready works cleanly
	mgr.setReadyUrls('shell:web', ['https://localhost:7001']);
	assert.equal(mgr.getDisplaySessions().find((s) => s.id === 'shell:web').status, 'ready');
});
