'use strict';

const net = require('net');

/**
 * Probes a single TCP host:port to check if a server is accepting connections.
 * @param {string} host
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
function probeTcp(host, port, timeoutMs)
{
	return new Promise((resolve) =>
	{
		let settled = false;
		const socket = net.createConnection({ host, port });

		const finish = (result) =>
		{
			if(settled)
			{
				return;
			}
			settled = true;
			socket.destroy();
			resolve(result);
		};

		socket.setTimeout(timeoutMs);
		socket.once('connect', () => finish(true));
		socket.once('timeout', () => finish(false));
		socket.once('error', () => finish(false));
	});
}

/**
 * Checks whether a URL's TCP endpoint is currently accepting connections.
 * For `localhost`, probes both IPv4 (127.0.0.1) and IPv6 (::1) in parallel
 * so Kestrel bindings on either stack are detected immediately.
 * @param {string} rawUrl
 * @param {number} [timeoutMs=400]
 * @returns {Promise<boolean>}
 */
async function isUrlReachable(rawUrl, timeoutMs = 400)
{
	let parsed;
	try
	{
		parsed = new URL(rawUrl);
	}
	catch
	{
		return false;
	}

	const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
	if(!Number.isInteger(port) || port <= 0 || port > 65535)
	{
		return false;
	}

	const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
	if(!hostname)
	{
		return false;
	}

	const lowerHost = hostname.toLowerCase();
	if(lowerHost === 'localhost' || lowerHost.endsWith('.localhost'))
	{
		return new Promise((resolve) =>
		{
			let pending = 2;
			let done = false;
			const onResult = (ok) =>
			{
				if(done)
				{
					return;
				}
				if(ok)
				{
					done = true;
					resolve(true);
					return;
				}
				pending--;
				if(pending === 0)
				{
					done = true;
					resolve(false);
				}
			};
			probeTcp('127.0.0.1', port, timeoutMs).then(onResult);
			probeTcp('::1', port, timeoutMs).then(onResult);
		});
	}

	return probeTcp(hostname, port, timeoutMs);
}

/**
 * Filters a list of URLs down to those currently accepting TCP connections.
 * Preserves original order.
 * @param {string[]} urls
 * @param {number} [timeoutMs=400]
 * @returns {Promise<string[]>}
 */
async function filterReadyUrls(urls, timeoutMs = 400)
{
	if(!Array.isArray(urls) || urls.length === 0)
	{
		return [];
	}

	const results = await Promise.all(
		urls.map(async (url) => ({ url, ok: await isUrlReachable(url, timeoutMs) }))
	);

	return results.filter((r) => r.ok).map((r) => r.url);
}

module.exports = {
	probeTcp,
	isUrlReachable,
	filterReadyUrls
};
