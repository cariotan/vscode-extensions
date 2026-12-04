'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { isUrlReachable, filterReadyUrls } = require('../lib/urlProbe');

function startEphemeralServer(host = '127.0.0.1')
{
	return new Promise((resolve, reject) =>
	{
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, host, () =>
		{
			const addr = server.address();
			resolve({ server, port: addr.port });
		});
	});
}

function closeServer(server)
{
	return new Promise((resolve) => server.close(() => resolve()));
}

test('isUrlReachable returns true only while TCP port is actively listening', async () =>
{
	const { server, port } = await startEphemeralServer('127.0.0.1');
	const url = `http://localhost:${port}`;

	try
	{
		assert.equal(await isUrlReachable(url, 300), true);
		assert.equal(await isUrlReachable(`http://myapp.localhost:${port}`, 300), true);
		assert.equal(await isUrlReachable(`https://127.0.0.1:${port}/swagger`, 300), true);
	}
	finally
	{
		await closeServer(server);
	}

	assert.equal(await isUrlReachable(url, 300), false);
});

test('filterReadyUrls keeps only reachable URLs in original order', async () =>
{
	const { server: s1, port: openPort } = await startEphemeralServer('127.0.0.1');
	const { server: s2, port: closedPort } = await startEphemeralServer('127.0.0.1');
	await closeServer(s2);

	try
	{
		const ready = await filterReadyUrls([
			`http://localhost:${closedPort}`,
			`https://localhost:${openPort}`,
			'not-a-valid-url'
		], 300);

		assert.deepEqual(ready, [`https://localhost:${openPort}`]);
	}
	finally
	{
		await closeServer(s1);
	}
});
