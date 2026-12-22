'use strict';

const { EventEmitter } = require('events');
const path = require('path');

function arraysEqual(a, b)
{
	if(a === b)
	{
		return true;
	}
	if(!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
	{
		return false;
	}
	for(let i = 0; i < a.length; i++)
	{
		if(a[i] !== b[i])
		{
			return false;
		}
	}
	return true;
}

function appendLaunchPath(baseUrl, launchUrl)
{
	if(!launchUrl || typeof launchUrl !== 'string')
	{
		return baseUrl;
	}
	const trimmed = launchUrl.trim();
	if(!trimmed)
	{
		return baseUrl;
	}
	if(/^https?:\/\//i.test(trimmed))
	{
		return trimmed.replace(/\/$/, '');
	}
	try
	{
		const parsed = new URL(baseUrl);
		if(parsed.pathname && parsed.pathname !== '/')
		{
			return baseUrl;
		}
		const rel = trimmed.replace(/^\/+/, '');
		return `${parsed.origin}/${rel}`.replace(/\/$/, '');
	}
	catch
	{
		return baseUrl;
	}
}

class SessionManager extends EventEmitter
{
	constructor()
	{
		super();
		/** @type {Map<string, any>} */
		this._sessions = new Map();
	}

	/**
	 * Adds or updates an active session. Only emits 'change' when data actually changes.
	 * @param {string} id
	 * @param {{
	 *   kind?: 'debug' | 'watch' | 'run',
	 *   source?: 'debug' | 'shell' | 'task' | 'process',
	 *   label?: string,
	 *   projectDir?: string | null,
	 *   pid?: number | null,
	 *   configUrls?: string[],
	 *   runtimeUrls?: string[],
	 *   readyUrls?: string[],
	 *   status?: 'starting' | 'ready' | 'restarting' | 'waiting',
	 *   launchUrl?: string | null,
	 *   urlSource?: string | null
	 * }} data
	 */
	upsertSession(id, data)
	{
		const existing = this._sessions.get(id);
		const prev = existing || {};
		const readyUrls = Array.isArray(data.readyUrls) ? [...data.readyUrls] : (prev.readyUrls || []);
		const hasBeenReady = Boolean(prev.hasBeenReady) || readyUrls.length > 0;
		const status = readyUrls.length > 0
			? 'ready'
			: (data.status || prev.status || (hasBeenReady ? 'restarting' : 'starting'));

		const next = {
			id,
			kind: data.kind || prev.kind || 'watch',
			source: data.source || prev.source || 'shell',
			label: data.label || prev.label || (data.projectDir ? path.basename(data.projectDir) : '.NET App'),
			projectDir: data.projectDir !== undefined ? data.projectDir : (prev.projectDir || null),
			pid: data.pid !== undefined ? data.pid : (prev.pid || null),
			configUrls: Array.isArray(data.configUrls) ? [...data.configUrls] : (prev.configUrls || []),
			runtimeUrls: Array.isArray(data.runtimeUrls) ? [...data.runtimeUrls] : (prev.runtimeUrls || []),
			readyUrls,
			hasBeenReady,
			status,
			launchUrl: data.launchUrl !== undefined ? data.launchUrl : (prev.launchUrl || null),
			urlSource: data.urlSource !== undefined ? data.urlSource : (prev.urlSource || null),
			startedAt: prev.startedAt || Date.now()
		};

		const changed = !existing
			|| existing.kind !== next.kind
			|| existing.source !== next.source
			|| existing.label !== next.label
			|| existing.projectDir !== next.projectDir
			|| existing.pid !== next.pid
			|| existing.status !== next.status
			|| existing.launchUrl !== next.launchUrl
			|| existing.urlSource !== next.urlSource
			|| !arraysEqual(existing.configUrls, next.configUrls)
			|| !arraysEqual(existing.runtimeUrls, next.runtimeUrls)
			|| !arraysEqual(existing.readyUrls, next.readyUrls);

		this._sessions.set(id, next);
		if(changed)
		{
			this.emit('change');
		}
		return next;
	}

	/**
	 * Merges newly observed runtime listening URLs into a session.
	 * @param {string} id
	 * @param {string[]} urls
	 * @param {boolean} [replace=false]
	 */
	addRuntimeUrls(id, urls, replace = false)
	{
		const existing = this._sessions.get(id);
		if(!existing || !Array.isArray(urls) || urls.length === 0)
		{
			return;
		}

		const merged = replace ? [] : [...existing.runtimeUrls];
		for(const u of urls)
		{
			if(!merged.includes(u))
			{
				merged.push(u);
			}
		}

		if(!arraysEqual(merged, existing.runtimeUrls))
		{
			existing.runtimeUrls = merged;
			existing.urlSource = 'runtime-output';
			this.emit('change');
		}
	}

	/**
	 * Updates the confirmed reachable/ready URLs for a session.
	 * @param {string} id
	 * @param {string[]} urls
	 */
	setReadyUrls(id, urls)
	{
		const existing = this._sessions.get(id);
		if(!existing)
		{
			return;
		}
		const nextUrls = Array.isArray(urls) ? Array.from(new Set(urls)) : [];
		const nextHasBeenReady = existing.hasBeenReady || nextUrls.length > 0;
		const nextStatus = nextUrls.length > 0
			? 'ready'
			: (existing.status === 'waiting'
				? 'waiting'
				: (nextHasBeenReady ? 'restarting' : (existing.status || 'starting')));

		const changed = !arraysEqual(nextUrls, existing.readyUrls)
			|| existing.status !== nextStatus
			|| existing.hasBeenReady !== nextHasBeenReady;

		if(changed)
		{
			existing.readyUrls = nextUrls;
			existing.hasBeenReady = nextHasBeenReady;
			existing.status = nextStatus;
			this.emit('change');
		}
	}

	/**
	 * Marks a session as not ready (e.g. while rebuilding or restarting).
	 * Optionally clears runtimeUrls so stale ports are not reused.
	 * @param {string} id
	 * @param {boolean} [clearRuntimeUrls=false]
	 * @param {'starting' | 'restarting' | 'waiting' | null} [nextStatus=null]
	 */
	markNotReady(id, clearRuntimeUrls = false, nextStatus = null)
	{
		const existing = this._sessions.get(id);
		if(!existing)
		{
			return;
		}
		let changed = false;
		if(existing.readyUrls.length > 0)
		{
			existing.readyUrls = [];
			changed = true;
		}
		if(clearRuntimeUrls && existing.runtimeUrls.length > 0)
		{
			existing.runtimeUrls = [];
			changed = true;
		}
		const targetStatus = nextStatus || (existing.hasBeenReady ? 'restarting' : 'starting');
		if(existing.status !== targetStatus)
		{
			existing.status = targetStatus;
			changed = true;
		}
		if(changed)
		{
			this.emit('change');
		}
	}

	/**
	 * Updates configUrls on an existing session.
	 * @param {string} id
	 * @param {string[]} urls
	 * @param {string | null} [urlSource]
	 */
	setConfigUrls(id, urls, urlSource = null)
	{
		const existing = this._sessions.get(id);
		if(!existing)
		{
			return;
		}
		const nextUrls = Array.isArray(urls) ? urls : [];
		if(!arraysEqual(nextUrls, existing.configUrls))
		{
			existing.configUrls = nextUrls;
			if(existing.runtimeUrls.length === 0 && urlSource)
			{
				existing.urlSource = urlSource;
			}
			this.emit('change');
		}
	}

	/**
	 * Removes a session by ID.
	 * @param {string} id
	 * @returns {boolean}
	 */
	removeSession(id)
	{
		const deleted = this._sessions.delete(id);
		if(deleted)
		{
			this.emit('change');
		}
		return deleted;
	}

	/**
	 * Removes all sessions matching a predicate.
	 * @param {(session: any) => boolean} predicate
	 */
	removeWhere(predicate)
	{
		let removed = false;
		for(const [id, session] of this._sessions.entries())
		{
			if(predicate(session))
			{
				this._sessions.delete(id);
				removed = true;
			}
		}
		if(removed)
		{
			this.emit('change');
		}
	}

	/**
	 * Finds a non-process-polled watch/run/debug session matching the given projectDir, PID, or parent PID.
	 * @param {string | null} projectDir
	 * @param {number | null} pid
	 * @param {number | null} [parentPid=null]
	 * @returns {any | null}
	 */
	findPrimarySessionFor(projectDir, pid, parentPid = null)
	{
		for(const s of this._sessions.values())
		{
			if(s.source === 'process')
			{
				continue;
			}
			if(pid && s.pid && s.pid === pid)
			{
				return s;
			}
			if(parentPid && s.pid && s.pid === parentPid)
			{
				return s;
			}
			if(projectDir && s.projectDir && path.normalize(s.projectDir).toLowerCase() === path.normalize(projectDir).toLowerCase())
			{
				return s;
			}
		}
		return null;
	}

	/**
	 * Returns true if a non-process-polled watch/run/debug session already covers the given projectDir or PID.
	 * @param {string | null} projectDir
	 * @param {number | null} pid
	 * @param {number | null} [parentPid=null]
	 * @returns {boolean}
	 */
	hasPrimarySessionFor(projectDir, pid, parentPid = null)
	{
		return Boolean(this.findPrimarySessionFor(projectDir, pid, parentPid));
	}

	/**
	 * Returns all active sessions with their candidate URLs (`urls`) and confirmed `readyUrls`.
	 * @returns {Array<any>}
	 */
	getActiveSessions()
	{
		return Array.from(this._sessions.values()).map((s) =>
		{
			const effectiveUrls = s.runtimeUrls.length > 0 ? s.runtimeUrls : s.configUrls;
			return {
				...s,
				urls: effectiveUrls,
				readyUrls: s.readyUrls
			};
		});
	}

	/**
	 * Returns all active sessions that have at least one candidate URL.
	 * @returns {Array<any>}
	 */
	getSessionsWithUrls()
	{
		return this.getActiveSessions().filter((s) => s.urls.length > 0);
	}

	/**
	 * Returns only active sessions whose server URLs are confirmed ready to use,
	 * with any configured `launchUrl` path applied.
	 * @returns {Array<any>}
	 */
	getReadySessions()
	{
		return Array.from(this._sessions.values())
			.filter((s) => s.readyUrls.length > 0)
			.map((s) => ({
				...s,
				status: 'ready',
				urls: s.readyUrls.map((u) => appendLaunchPath(u, s.launchUrl))
			}));
	}

	/**
	 * Returns sessions to display in the status bar: ready sessions, restarting/waiting sessions,
	 * and starting sessions that have at least one candidate URL.
	 * @returns {Array<any>}
	 */
	getDisplaySessions()
	{
		return Array.from(this._sessions.values())
			.filter((s) =>
			{
				if(s.readyUrls.length > 0)
				{
					return true;
				}
				if(s.status === 'restarting' || s.status === 'waiting')
				{
					return true;
				}
				return s.runtimeUrls.length > 0 || s.configUrls.length > 0;
			})
			.map((s) =>
			{
				const isReady = s.readyUrls.length > 0;
				const baseUrls = isReady
					? s.readyUrls
					: (s.runtimeUrls.length > 0 ? s.runtimeUrls : s.configUrls);
				return {
					...s,
					status: isReady ? 'ready' : (s.status || 'starting'),
					urls: baseUrls.map((u) => appendLaunchPath(u, s.launchUrl))
				};
			});
	}
}

module.exports = { SessionManager, appendLaunchPath };
