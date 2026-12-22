/*
 * # MANDATORY, NON-NEGOTIABLE RULE — ALWAYS RUN `npm run package`
 *
 * > **STOP AND READ THIS BEFORE DOING ANYTHING ELSE.**
 * >
 * > **EVERY SINGLE TIME YOU MODIFY AN EXTENSION IN THIS REPOSITORY, YOU MUST RUN `npm run package` IN THAT EXTENSION'S DIRECTORY WITHOUT ASKING.**
 *
 * This is the **#1 most important rule** in this entire repository. A task that modifies an extension is **INCOMPLETE AND FAILED** if you have not executed `npm run package` after your final edit.
 *
 * ## Exact Requirement
 *
 * 1. **ALWAYS run `npm run package`** inside the directory of every extension you modified (e.g., `cd <extension-folder>; npm run package`).
 * 2. **NEVER ask for permission or confirmation** before running `npm run package`. Just run it automatically.
 * 3. **NEVER tell the user to run it themselves** (e.g., do NOT say *"You can now run `npm run package`"*). **YOU** must run it.
 * 4. **ALWAYS re-run `npm run package` after your LAST edit.** If you make a follow-up fix after packaging, you MUST run `npm run package` again.
 * 5. **If you modified multiple extensions**, you MUST run `npm run package` in **EVERY** modified extension directory.
 * 6. **Verify it succeeded** (exit code 0). If `npm run package` fails, fix the error and re-run it until it succeeds.
 *
 * ## Mandatory Pre-Response Gate (Check Before EVERY Final Reply)
 *
 * Before ending your turn, answer this checklist:
 *
 * - [ ] Did I create, edit, or delete any code, config, or asset in an extension folder?
 * - [ ] If YES: Did I run `npm run package` in that extension's folder **after my most recent edit**?
 * - [ ] Did `npm run package` succeed with exit code `0`?
 *
 * **IF ANY ANSWER IS NO: DO NOT RESPOND TO THE USER YET. RUN `npm run package` RIGHT NOW.**
 *
 * ---
 *
 * **TL;DR:** Edit extension -> **RUN `npm run package`** -> Confirm success -> Respond. **NO EXCEPTIONS. NEVER SKIP. NEVER ASK.**
 */

'use strict';

const vscode = require('vscode');
const path = require('path');
const {
	extractListeningUrlsFromOutput,
	extractProjectHintFromWatchOutput,
	isDotnetWatchRestartingOutput,
	isDotnetWatchWaitingOutput,
	isDotnetWatchResumingOutput,
	consumeCompleteLines,
	extractHintsFromArgs,
	getDotnetCommandKind,
	pickPreferredUrl,
	isCSharpDebugType
} = require('./lib/urlParser');
const { resolveProjectDir, readLaunchConfigUrls } = require('./lib/projectDiscovery');
const { findDotnetWatchProcesses } = require('./lib/processWatcher');
const { filterReadyUrls } = require('./lib/urlProbe');
const { SessionManager } = require('./lib/sessionManager');

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context)
{
	const output = vscode.window.createOutputChannel('.NET Application URL');
	const sessionManager = new SessionManager();
	const DOTNET_PROJECT_GLOB = '**/*.{csproj,fsproj,sln,slnx}';
	const DOTNET_SEARCH_EXCLUDE = '{**/node_modules/**,**/.git/**,**/bin/**,**/obj/**}';
	let hasDotnetWorkspace = false;
	let statusBarItem = createStatusBarItem();
	let pollTimer = null;
	let probeTimer = null;
	let isPolling = false;
	let isProbing = false;
	let probeRequestedAgain = false;
	let shellExecCounter = 0;
	let taskExecCounter = 0;

	/** @type {WeakMap<object, string>} */
	const shellExecutionIds = new WeakMap();
	/** @type {Map<string, vscode.Terminal>} */
	const sessionTerminals = new Map();
	/** @type {WeakMap<object, string>} */
	const taskExecutionIds = new WeakMap();
	/** @type {Map<string, number>} */
	const probeMissCounts = new Map();
	/** @type {Map<string, number>} */
	const processIdlePolls = new Map();
	const PROBE_TIMEOUT_MS = 1000;
	const PROBE_MISS_THRESHOLD = 2;
	const PROCESS_IDLE_WAITING_THRESHOLD = 2;

	function getConfig()
	{
		return vscode.workspace.getConfiguration('dotnetAppUrl');
	}

	function createStatusBarItem()
	{
		const cfg = getConfig();
		const alignmentStr = cfg.get('statusBarAlignment', 'left');
		const alignment = alignmentStr === 'right'
			? vscode.StatusBarAlignment.Right
			: vscode.StatusBarAlignment.Left;
		const priority = Number(cfg.get('statusBarPriority', 100)) || 100;

		const item = vscode.window.createStatusBarItem(alignment, priority);
		item.command = 'dotnetAppUrl.open';
		return item;
	}

	function formatSessionKind(kind, short = false)
	{
		if(kind === 'debug')
		{
			return short ? 'Debug' : 'C# Debug';
		}
		if(kind === 'run')
		{
			return short ? 'run' : 'dotnet run';
		}
		return short ? 'watch' : 'dotnet watch';
	}

	function getWorkspaceFolderPaths()
	{
		return (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
	}

	function log(msg)
	{
		output.appendLine(`[${new Date().toISOString()}] ${msg}`);
	}

	function formatStatusVerb(status)
	{
		if(status === 'waiting')
		{
			return 'Waiting for changes';
		}
		return status === 'restarting' ? 'Restarting' : 'Starting';
	}

	function formatStatusLine(status)
	{
		if(status === 'waiting')
		{
			return 'Waiting for file change (check terminal for errors)';
		}
		return `${formatStatusVerb(status)}...`;
	}

	function updateStatusBar()
	{
		const sessions = sessionManager.getDisplaySessions();
		const preferHttps = Boolean(getConfig().get('preferHttps', true));
		const warningBg = new vscode.ThemeColor('statusBarItem.warningBackground');

		if(sessions.length === 0)
		{
			statusBarItem.backgroundColor = undefined;
			statusBarItem.hide();
			return;
		}

		if(sessions.length === 1)
		{
			const s = sessions[0];
			if(s.status === 'waiting')
			{
				statusBarItem.text = `$(warning) ${s.label}: Waiting for changes`;
				statusBarItem.backgroundColor = warningBg;
				const md = new vscode.MarkdownString('', true);
				md.appendMarkdown(`**${s.label}** (${formatSessionKind(s.kind)}) — *Waiting for a file change*\n\n`);
				md.appendMarkdown('Build or runtime error stopped the app. Fix the error and save a file to restart.');
				md.appendMarkdown('\n\n*Click to toggle terminal*');
				statusBarItem.tooltip = md;
				statusBarItem.command = { command: 'dotnetAppUrl.focusTerminal', title: 'Toggle Terminal', arguments: [s.id] };
				statusBarItem.show();
				return;
			}

			if(s.status !== 'ready')
			{
				const verb = formatStatusVerb(s.status);
				statusBarItem.text = `$(loading~spin) ${verb} ${s.label}...`;
				statusBarItem.backgroundColor = undefined;
				const md = new vscode.MarkdownString('', true);
				md.appendMarkdown(`**${s.label}** (${formatSessionKind(s.kind)}) — *${verb}...*\n\n`);
				if(s.urls.length > 0)
				{
					md.appendMarkdown('Waiting for:\n');
					for(const u of s.urls)
					{
						md.appendMarkdown(`- ${u}\n`);
					}
					md.appendMarkdown('\n');
				}
				md.appendMarkdown('*Click to toggle terminal*');
				statusBarItem.tooltip = md;
				statusBarItem.command = { command: 'dotnetAppUrl.focusTerminal', title: 'Toggle Terminal', arguments: [s.id] };
				statusBarItem.show();
				return;
			}

			const primaryUrl = pickPreferredUrl(s.urls, preferHttps);
			if(!primaryUrl)
			{
				statusBarItem.backgroundColor = undefined;
				statusBarItem.hide();
				return;
			}

			statusBarItem.text = `$(globe) ${primaryUrl}`;
			statusBarItem.backgroundColor = undefined;
			const md = new vscode.MarkdownString('', true);
			md.appendMarkdown(`**${s.label}** (${formatSessionKind(s.kind)})\n\n`);
			for(const u of s.urls)
			{
				md.appendMarkdown(`- ${u}\n`);
			}
			md.appendMarkdown(`\n*Click to open ${primaryUrl} in browser*`);
			statusBarItem.tooltip = md;
			statusBarItem.command = 'dotnetAppUrl.open';
			statusBarItem.show();
			return;
		}

		const readySessions = sessions.filter((s) => s.status === 'ready');
		const pendingSessions = sessions.filter((s) => s.status !== 'ready');
		const waitingSessions = pendingSessions.filter((s) => s.status === 'waiting');
		const activePendingSessions = pendingSessions.filter((s) => s.status !== 'waiting');

		if(readySessions.length === 0)
		{
			if(activePendingSessions.length === 0)
			{
				const firstTerminalSession = waitingSessions.find((s) => sessionTerminals.has(s.id));
				statusBarItem.text = `$(warning) ${waitingSessions.length} .NET Apps: Waiting for changes`;
				statusBarItem.backgroundColor = warningBg;
				const md = new vscode.MarkdownString('', true);
				md.appendMarkdown('**Active .NET Applications**\n\n');
				for(const s of waitingSessions)
				{
					md.appendMarkdown(`- **${s.label}** (${formatSessionKind(s.kind, true)}): *${formatStatusLine(s.status)}*\n`);
				}
				md.appendMarkdown('\n*Click to toggle terminal*');
				statusBarItem.tooltip = md;
				statusBarItem.command = {
					command: 'dotnetAppUrl.focusTerminal',
					title: 'Toggle Terminal',
					arguments: [firstTerminalSession ? firstTerminalSession.id : undefined]
				};
				statusBarItem.show();
				return;
			}

			const firstTerminalSession = pendingSessions.find((s) => sessionTerminals.has(s.id));
			const allRestarting = activePendingSessions.every((s) => s.status === 'restarting');
			const allStarting = activePendingSessions.every((s) => s.status === 'starting');
			const verb = allRestarting ? 'Restarting' : (allStarting ? 'Starting' : 'Starting/Restarting');
			statusBarItem.text = `$(loading~spin) ${verb} ${pendingSessions.length} .NET Apps...`;
			statusBarItem.backgroundColor = undefined;
			const md = new vscode.MarkdownString('', true);
			md.appendMarkdown('**Active .NET Applications**\n\n');
			for(const s of pendingSessions)
			{
				md.appendMarkdown(`- **${s.label}** (${formatSessionKind(s.kind, true)}): *${formatStatusLine(s.status)}*\n`);
			}
			md.appendMarkdown('\n*Click to toggle terminal*');
			statusBarItem.tooltip = md;
			statusBarItem.command = {
				command: 'dotnetAppUrl.focusTerminal',
				title: 'Toggle Terminal',
				arguments: [firstTerminalSession ? firstTerminalSession.id : undefined]
			};
			statusBarItem.show();
			return;
		}

		if(pendingSessions.length > 0)
		{
			const onlyWaiting = activePendingSessions.length === 0;
			statusBarItem.text = onlyWaiting
				? `$(warning) ${readySessions.length}/${sessions.length} .NET Apps`
				: `$(loading~spin) ${readySessions.length}/${sessions.length} .NET Apps`;
			statusBarItem.backgroundColor = onlyWaiting ? warningBg : undefined;
			const md = new vscode.MarkdownString('', true);
			md.appendMarkdown('**Active .NET Applications**\n\n');
			for(const s of sessions)
			{
				if(s.status === 'ready')
				{
					const u = pickPreferredUrl(s.urls, preferHttps);
					md.appendMarkdown(`- **${s.label}** (${formatSessionKind(s.kind, true)}): ${u}\n`);
				}
				else
				{
					md.appendMarkdown(`- **${s.label}** (${formatSessionKind(s.kind, true)}): *${formatStatusLine(s.status)}*\n`);
				}
			}
			md.appendMarkdown('\n*Click to choose a ready application URL to open*');
			statusBarItem.tooltip = md;
			statusBarItem.command = 'dotnetAppUrl.open';
			statusBarItem.show();
			return;
		}

		const firstUrl = pickPreferredUrl(readySessions[0].urls, preferHttps);
		statusBarItem.text = `$(globe) ${readySessions.length} .NET Apps`;
		statusBarItem.backgroundColor = undefined;
		const md = new vscode.MarkdownString('', true);
		md.appendMarkdown('**Active .NET Applications**\n\n');
		for(const s of readySessions)
		{
			const u = pickPreferredUrl(s.urls, preferHttps);
			md.appendMarkdown(`- **${s.label}** (${formatSessionKind(s.kind, true)}): ${u}\n`);
		}
		if(firstUrl)
		{
			md.appendMarkdown('\n*Click to choose an application URL to open*');
		}
		statusBarItem.tooltip = md;
		statusBarItem.command = 'dotnetAppUrl.open';
		statusBarItem.show();
	}

	function clearProbeTimer()
	{
		if(probeTimer)
		{
			clearTimeout(probeTimer);
			probeTimer = null;
		}
	}

	function scheduleNextProbe()
	{
		clearProbeTimer();
		const candidateSessions = sessionManager.getSessionsWithUrls();
		if(candidateSessions.length === 0)
		{
			return;
		}

		const hasUnreadyOrRetrying = candidateSessions.some(
			(s) => (s.readyUrls.length === 0 && s.status !== 'waiting') || (probeMissCounts.get(s.id) || 0) > 0
		);
		const delayMs = hasUnreadyOrRetrying ? 500 : 2500;
		probeTimer = setTimeout(() =>
		{
			probeTimer = null;
			probeSessionsReadiness();
		}, delayMs);
	}

	async function probeSessionsReadiness()
	{
		if(isProbing)
		{
			probeRequestedAgain = true;
			return;
		}

		const candidateSessions = sessionManager.getSessionsWithUrls();
		if(candidateSessions.length === 0)
		{
			probeMissCounts.clear();
			clearProbeTimer();
			return;
		}

		const activeIds = new Set(candidateSessions.map((s) => s.id));
		for(const id of probeMissCounts.keys())
		{
			if(!activeIds.has(id))
			{
				probeMissCounts.delete(id);
			}
		}

		isProbing = true;
		try
		{
			await Promise.all(
				candidateSessions.map(async (session) =>
				{
					const ready = await filterReadyUrls(session.urls, PROBE_TIMEOUT_MS);
					const prevReady = session.readyUrls || [];

					if(ready.length > 0)
					{
						probeMissCounts.delete(session.id);
					}
					else if(prevReady.length > 0)
					{
						const misses = (probeMissCounts.get(session.id) || 0) + 1;
						probeMissCounts.set(session.id, misses);
						if(misses < PROBE_MISS_THRESHOLD)
						{
							log(`Readiness probe miss ${misses}/${PROBE_MISS_THRESHOLD} (${session.id}); retaining ready state until retry.`);
							return;
						}
					}

					const changed = ready.length !== prevReady.length
						|| ready.some((u, idx) => u !== prevReady[idx]);
					if(changed)
					{
						log(`Readiness changed (${session.id}): ${JSON.stringify(ready)}`);
					}
					sessionManager.setReadyUrls(session.id, ready);
				})
			);
		}
		catch (err)
		{
			log(`Readiness probe error: ${err && err.message ? err.message : err}`);
		}
		finally
		{
			isProbing = false;
			if(probeRequestedAgain)
			{
				probeRequestedAgain = false;
				probeSessionsReadiness();
			}
			else
			{
				scheduleNextProbe();
			}
		}
	}

	function triggerReadinessProbe()
	{
		clearProbeTimer();
		probeSessionsReadiness();
	}

	async function openUrl(url)
	{
		if(!url)
		{
			return;
		}
		log(`Opening URL in browser: ${url}`);
		await vscode.env.openExternal(vscode.Uri.parse(url));
	}

	async function pickAndOpenUrl(sessions)
	{
		const preferHttps = Boolean(getConfig().get('preferHttps', true));
		const items = [];

		for(const s of sessions)
		{
			const preferred = pickPreferredUrl(s.urls, preferHttps);
			const ordered = [...s.urls].sort((a, b) =>
			{
				const aPref = a === preferred ? -1 : 0;
				const bPref = b === preferred ? -1 : 0;
				return aPref - bPref;
			});
			for(const url of ordered)
			{
				items.push({
					label: `$(globe) ${url}`,
					description: s.label,
					detail: `${formatSessionKind(s.kind)}${s.urlSource ? ` • ${s.urlSource}` : ''}`,
					url
				});
			}
		}

		if(items.length === 0)
		{
			vscode.window.showInformationMessage('No ready .NET application URLs detected.');
			return;
		}

		const picked = await vscode.window.showQuickPick(items, {
			placeHolder: 'Select a .NET application URL to open in the browser'
		});
		if(picked)
		{
			await openUrl(picked.url);
		}
	}

	function registerDebugSession(session)
	{
		if(!session || !isCSharpDebugType(session.type))
		{
			return;
		}
		markDotnetWorkspace('debug session');

		const cfg = session.configuration || {};
		const argsHints = extractHintsFromArgs(cfg.args || []);
		const envUrls = (cfg.env && (cfg.env.ASPNETCORE_URLS || cfg.env.DOTNET_URLS)) || null;
		const workspaceFolders = getWorkspaceFolderPaths();

		const projectDir = resolveProjectDir({
			cwd: cfg.cwd || (session.workspaceFolder && session.workspaceFolder.uri.fsPath),
			program: cfg.program,
			projectHint: cfg.projectPath || argsHints.projectHint,
			launchSettingsFilePath: cfg.launchSettingsFilePath,
			workspaceFolders
		});

		const configResult = readLaunchConfigUrls(projectDir, {
			profileName: cfg.launchSettingsProfile || argsHints.profileName,
			envUrls,
			launchSettingsFilePath: cfg.launchSettingsFilePath,
			cliUrls: argsHints.urls
		});

		const label = configResult.projectName || session.name || 'C# Debug';
		const id = `debug:${session.id}`;
		log(`Debug session started: ${label} (${id}), projectDir=${projectDir || 'unknown'}, configUrls=${JSON.stringify(configResult.urls)}`);

		sessionManager.upsertSession(id, {
			kind: 'debug',
			source: 'debug',
			label,
			projectDir,
			configUrls: configResult.urls,
			launchUrl: configResult.launchUrl || null,
			urlSource: configResult.source
		});
		triggerReadinessProbe();
	}

	function createDebugAdapterTracker(session)
	{
		if(!isCSharpDebugType(session.type))
		{
			return undefined;
		}

		const id = `debug:${session.id}`;
		let lineBuffer = '';

		return {
			onDidSendMessage(message)
			{
				if(!message || message.type !== 'event' || message.event !== 'output')
				{
					return;
				}
				const text = message.body && message.body.output;
				if(typeof text !== 'string' || !text)
				{
					return;
				}

				lineBuffer += text;
				const { lines, remainder } = consumeCompleteLines(lineBuffer);
				lineBuffer = remainder.length > 4096 ? remainder.slice(-2048) : remainder;

				if(lines.length > 0)
				{
					const urls = extractListeningUrlsFromOutput(lines.join('\n'));
					if(urls.length > 0)
					{
						log(`Debug runtime URLs detected (${id}): ${JSON.stringify(urls)}`);
						sessionManager.addRuntimeUrls(id, urls, false);
						triggerReadinessProbe();
					}
				}
			}
		};
	}

	async function handleShellExecutionStart(event)
	{
		const execution = event && event.execution;
		const terminal = event && event.terminal;
		const commandLine = execution && execution.commandLine && execution.commandLine.value;
		const cmdKind = getDotnetCommandKind(commandLine);
		if(!commandLine || !cmdKind)
		{
			return;
		}
		markDotnetWorkspace(`shell dotnet ${cmdKind}`);

		const id = `shell:${++shellExecCounter}`;
		shellExecutionIds.set(execution, id);
		if(terminal)
		{
			sessionTerminals.set(id, terminal);
		}

		const hints = extractHintsFromArgs(commandLine);
		const cwd = (execution.cwd && execution.cwd.fsPath)
			|| (terminal && terminal.shellIntegration && terminal.shellIntegration.cwd && terminal.shellIntegration.cwd.fsPath)
			|| getWorkspaceFolderPaths()[0]
			|| null;

		const projectDir = resolveProjectDir({
			cwd,
			projectHint: hints.projectHint,
			workspaceFolders: getWorkspaceFolderPaths()
		});

		const configResult = readLaunchConfigUrls(projectDir, {
			profileName: hints.profileName,
			cliUrls: hints.urls
		});

		const pid = terminal && typeof terminal.processId === 'object'
			? await terminal.processId.catch(() => null)
			: null;

		const label = configResult.projectName || (terminal && terminal.name) || `dotnet ${cmdKind}`;
		log(`Shell dotnet ${cmdKind} started: ${label} (${id}), cmd="${commandLine}", projectDir=${projectDir || 'unknown'}, configUrls=${JSON.stringify(configResult.urls)}`);

		sessionManager.upsertSession(id, {
			kind: cmdKind,
			source: 'shell',
			label,
			projectDir,
			pid,
			configUrls: configResult.urls,
			launchUrl: configResult.launchUrl || null,
			urlSource: configResult.source
		});
		triggerReadinessProbe();

		if(typeof execution.read === 'function')
		{
			(async () =>
			{
				let buffer = '';
				let sawRestart = false;
				let resolvedDir = projectDir;
				try
				{
					for await (const chunk of execution.read())
					{
						if(typeof chunk !== 'string' || !chunk)
						{
							continue;
						}
						buffer += chunk;
						const { lines, remainder } = consumeCompleteLines(buffer);
						buffer = remainder.length > 4096 ? remainder.slice(-2048) : remainder;

						for(const line of lines)
						{
							if(!resolvedDir)
							{
								const outputHint = extractProjectHintFromWatchOutput(line);
								if(outputHint)
								{
									const foundDir = resolveProjectDir({
										cwd,
										projectHint: outputHint,
										program: outputHint,
										workspaceFolders: getWorkspaceFolderPaths()
									});
									if(foundDir)
									{
										resolvedDir = foundDir;
										const discovered = readLaunchConfigUrls(resolvedDir, {
											profileName: hints.profileName,
											cliUrls: hints.urls
										});
										log(`Shell ${cmdKind} resolved projectDir from output (${id}): ${resolvedDir}`);
										sessionManager.upsertSession(id, {
											kind: cmdKind,
											source: 'shell',
											label: discovered.projectName || label,
											projectDir: resolvedDir,
											configUrls: discovered.urls,
											launchUrl: discovered.launchUrl || null,
											urlSource: discovered.source
										});
										triggerReadinessProbe();
									}
								}
							}

							if(cmdKind === 'watch')
							{
								if(isDotnetWatchWaitingOutput(line))
								{
									sawRestart = true;
									probeMissCounts.delete(id);
									log(`Shell dotnet watch waiting for file change (${id})`);
									sessionManager.markNotReady(id, true, 'waiting');
									scheduleNextProbe();
								}
								else if(isDotnetWatchRestartingOutput(line))
								{
									sawRestart = true;
									probeMissCounts.delete(id);
									log(`Shell dotnet watch restarting (${id})`);
									sessionManager.markNotReady(id, true, 'restarting');
									scheduleNextProbe();
								}
								else if(isDotnetWatchResumingOutput(line))
								{
									const current = sessionManager.getActiveSessions().find((s) => s.id === id);
									if(current && current.status === 'waiting')
									{
										sawRestart = true;
										probeMissCounts.delete(id);
										const nextStatus = current.hasBeenReady ? 'restarting' : 'starting';
										log(`Shell dotnet watch resuming (${id}) -> ${nextStatus}`);
										sessionManager.markNotReady(id, false, nextStatus);
										scheduleNextProbe();
									}
								}
							}

							const urls = extractListeningUrlsFromOutput(line);
							if(urls.length > 0)
							{
								log(`Shell runtime URLs detected (${id}): ${JSON.stringify(urls)}`);
								sessionManager.addRuntimeUrls(id, urls, sawRestart);
								sawRestart = false;
								triggerReadinessProbe();
							}
						}
					}
				}
				catch (err)
				{
					log(`Shell stream error (${id}): ${err && err.message ? err.message : err}`);
				}
			})();
		}
	}

	function handleShellExecutionEnd(event)
	{
		const execution = event && event.execution;
		if(!execution)
		{
			return;
		}
		const id = shellExecutionIds.get(execution);
		if(id)
		{
			shellExecutionIds.delete(execution);
			sessionTerminals.delete(id);
			log(`Shell dotnet session ended (${id})`);
			sessionManager.removeSession(id);
		}
	}

	function stringifyShellArg(arg)
	{
		if(typeof arg === 'string')
		{
			return arg;
		}
		if(arg && typeof arg.value === 'string')
		{
			return arg.value;
		}
		return '';
	}

	function handleTaskStart(event)
	{
		const execution = event && event.execution;
		const task = execution && execution.task;
		const execDef = task && task.execution;
		if(!execDef)
		{
			return;
		}

		let cmdLine = '';
		let cwd = null;
		if(typeof execDef.command === 'string' || (execDef.command && typeof execDef.command.value === 'string'))
		{
			const cmd = stringifyShellArg(execDef.command);
			const args = Array.isArray(execDef.args) ? execDef.args.map(stringifyShellArg).filter(Boolean).join(' ') : '';
			cmdLine = `${cmd} ${args}`.trim();
			cwd = execDef.options && execDef.options.cwd;
		}
		else if(typeof execDef.commandLine === 'string')
		{
			cmdLine = execDef.commandLine;
			cwd = execDef.options && execDef.options.cwd;
		}

		const cmdKind = getDotnetCommandKind(cmdLine);
		if(!cmdLine || !cmdKind)
		{
			return;
		}
		markDotnetWorkspace(`task dotnet ${cmdKind}`);

		const workspaceFolders = getWorkspaceFolderPaths();
		const hints = extractHintsFromArgs(cmdLine);
		const projectDir = resolveProjectDir({
			cwd: cwd || (task.scope && task.scope.uri && task.scope.uri.fsPath) || workspaceFolders[0],
			projectHint: hints.projectHint,
			workspaceFolders
		});

		const configResult = readLaunchConfigUrls(projectDir, {
			profileName: hints.profileName,
			cliUrls: hints.urls
		});

		const id = `task:${++taskExecCounter}`;
		taskExecutionIds.set(execution, id);
		log(`Task dotnet ${cmdKind} started: ${task.name} (${id}), configUrls=${JSON.stringify(configResult.urls)}`);
		sessionManager.upsertSession(id, {
			kind: cmdKind,
			source: 'task',
			label: configResult.projectName || task.name || `dotnet ${cmdKind}`,
			projectDir,
			pid: event.processId || null,
			configUrls: configResult.urls,
			launchUrl: configResult.launchUrl || null,
			urlSource: configResult.source
		});
		triggerReadinessProbe();
	}

	function handleTaskEnd(event)
	{
		const execution = event && event.execution;
		if(!execution)
		{
			return;
		}
		const id = taskExecutionIds.get(execution);
		if(id)
		{
			taskExecutionIds.delete(execution);
			log(`Task dotnet session ended (${id})`);
			sessionManager.removeSession(id);
		}
	}

	async function getVsCodeTerminalsByPid()
	{
		const byPid = new Map();
		const terminals = vscode.window.terminals || [];
		const resolved = await Promise.all(
			terminals.map(async (t) =>
			{
				const pid = t && typeof t.processId === 'object'
					? await t.processId.catch(() => null)
					: null;
				return { terminal: t, pid };
			})
		);
		for(const { terminal, pid } of resolved)
		{
			if(pid)
			{
				byPid.set(pid, terminal);
			}
		}
		return byPid;
	}

	function processBelongsToWorkspace(proc, projectDir, workspaceFolders, terminalPids)
	{
		if(terminalPids && terminalPids.has(proc.parentPid))
		{
			return true;
		}
		if(!workspaceFolders || workspaceFolders.length === 0)
		{
			return true;
		}

		const allCmds = [
			proc.commandLine,
			...(proc.childCommandLines || []),
			...(proc.childExecutablePaths || [])
		].join(' ').toLowerCase();

		for(const wf of workspaceFolders)
		{
			const normWf = path.normalize(wf).toLowerCase();
			if(projectDir && path.normalize(projectDir).toLowerCase().startsWith(normWf))
			{
				return true;
			}
			if(allCmds.includes(normWf))
			{
				return true;
			}
		}

		return false;
	}

	function extractProgramHintFromChildren(proc)
	{
		const candidates = [
			...(proc.childExecutablePaths || []),
			...(proc.childCommandLines || [])
		];
		for(const cmd of candidates)
		{
			const match = /(?:"([^"]+\.(?:dll|exe))"|([^\s"]+\.(?:dll|exe)))/gi;
			let m;
			while((m = match.exec(cmd)) !== null)
			{
				const candidate = m[1] || m[2];
				if(candidate
					&& !candidate.includes('=')
					&& !candidate.includes(';')
					&& !/[\\/](?:dotnet(?:\.exe)?|dotnet-watch\.dll|msbuild\.dll|vbcscompiler\.dll|csc\.dll|conhost\.exe|microsoft\.aspnetcore\.watch\.browserrefresh\.dll|microsoft\.extensions\.dotnetdeltaapplier\.dll)$/i.test(candidate))
				{
					return candidate;
				}
			}
		}
		return null;
	}

	function extractChildArgsAndEnv(proc)
	{
		const combined = [proc.commandLine, ...(proc.childCommandLines || [])].join(' ');
		const hints = extractHintsFromArgs(combined);
		let envUrls = null;
		const envMatch = /(?:ASPNETCORE_URLS|DOTNET_URLS)=([^\s"]+|"[^"]+")/i.exec(combined);
		if(envMatch && envMatch[1])
		{
			envUrls = envMatch[1].replace(/^"|"$/g, '');
		}
		return { hints, envUrls };
	}

	async function pollExternalWatchProcesses()
	{
		if(isPolling)
		{
			return;
		}
		const cfg = getConfig();
		if(!cfg.get('enableProcessPolling', true))
		{
			sessionManager.removeWhere((s) => s.source === 'process');
			return;
		}

		isPolling = true;
		try
		{
			const [procs, terminalsByPid] = await Promise.all([
				findDotnetWatchProcesses(),
				getVsCodeTerminalsByPid()
			]);
			if(procs === null)
			{
				log('Process polling failed or timed out; retaining existing process sessions.');
				return;
			}
			const workspaceFolders = getWorkspaceFolderPaths();
			const activeProcIds = new Set();
			let shouldProbe = false;

			for(const proc of procs)
			{
				const id = `proc:${proc.pid}`;
				const existing = sessionManager.getActiveSessions().find((s) => s.id === id);
				const { hints, envUrls } = extractChildArgsAndEnv(proc);
				const childProgram = extractProgramHintFromChildren(proc);
				const projectDir = resolveProjectDir({
					program: childProgram,
					projectHint: hints.projectHint,
					workspaceFolders
				}) || (existing && existing.projectDir) || null;

				if(!processBelongsToWorkspace(proc, projectDir, workspaceFolders, terminalsByPid))
				{
					continue;
				}

				const configResult = readLaunchConfigUrls(projectDir, {
					profileName: hints.profileName,
					envUrls,
					cliUrls: hints.urls
				});

				let urls = configResult.urls;
				let urlSource = configResult.source;

				if(proc.listeningPorts && proc.listeningPorts.length > 0)
				{
					const portSet = new Set(proc.listeningPorts);
					const matchingConfig = urls.filter((u) =>
					{
						try
						{
							const parsed = new URL(u);
							const p = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
							return portSet.has(p);
						}
						catch
						{
							return false;
						}
					});

					if(matchingConfig.length > 0)
					{
						urls = matchingConfig;
					}
					else if(urls.length === 0)
					{
						urls = proc.listeningPorts.map((p) => `http://localhost:${p}`);
						urlSource = 'listening-port';
					}
				}

				if(urls.length === 0 && existing && existing.configUrls && existing.configUrls.length > 0)
				{
					urls = existing.configUrls;
					urlSource = existing.urlSource;
				}

				const primary = sessionManager.findPrimarySessionFor(projectDir, proc.pid, proc.parentPid);
				if(primary)
				{
					processIdlePolls.delete(id);
					if((!primary.urls || primary.urls.length === 0) && urls.length > 0)
					{
						log(`Enriching primary session (${primary.id}) from process pid=${proc.pid}: ${JSON.stringify(urls)}`);
						sessionManager.upsertSession(primary.id, {
							projectDir: primary.projectDir || projectDir,
							label: configResult.projectName || primary.label,
							configUrls: urls,
							launchUrl: primary.launchUrl || configResult.launchUrl || null,
							urlSource
						});
						shouldProbe = true;
					}
					continue;
				}

				activeProcIds.add(id);
				const procTerminal = terminalsByPid.get(proc.parentPid);
				if(procTerminal)
				{
					sessionTerminals.set(id, procTerminal);
				}

				const kind = proc.kind || 'watch';
				const hasListeningPorts = Boolean(proc.listeningPorts && proc.listeningPorts.length > 0);
				const hasActiveChildren = Boolean(proc.hasActiveChildren);
				let nextStatus;

				if(kind === 'watch')
				{
					const isReady = Boolean(existing && existing.readyUrls.length > 0);
					if(isReady || hasListeningPorts)
					{
						processIdlePolls.delete(id);
					}
					else if(hasActiveChildren)
					{
						processIdlePolls.delete(id);
						if(existing && existing.status === 'waiting')
						{
							nextStatus = existing.hasBeenReady ? 'restarting' : 'starting';
							log(`Process dotnet watch resuming (${id}) -> ${nextStatus}`);
							shouldProbe = true;
						}
					}
					else
					{
						const idleCount = (processIdlePolls.get(id) || 0) + 1;
						processIdlePolls.set(id, idleCount);
						if(idleCount >= PROCESS_IDLE_WAITING_THRESHOLD)
						{
							nextStatus = 'waiting';
							if(!existing || existing.status !== 'waiting')
							{
								log(`Process dotnet watch idle with no active child processes (${id}); marking waiting for file change.`);
							}
						}
					}
				}

				if(!existing || existing.urls.join(';') !== urls.join(';'))
				{
					log(`Process dotnet ${kind} detected (${id}): projectDir=${projectDir || 'unknown'}, ports=${JSON.stringify(proc.listeningPorts)}, urls=${JSON.stringify(urls)}`);
					shouldProbe = true;
				}
				else if(process.platform === 'win32' && existing.readyUrls.length > 0 && !hasListeningPorts)
				{
					shouldProbe = true;
				}

				sessionManager.upsertSession(id, {
					kind,
					source: 'process',
					label: configResult.projectName || (existing && existing.label) || `dotnet ${kind} (${proc.pid})`,
					projectDir,
					pid: proc.pid,
					configUrls: urls,
					launchUrl: configResult.launchUrl || (existing && existing.launchUrl) || null,
					urlSource,
					...(nextStatus ? { status: nextStatus } : {})
				});
			}

			for(const id of processIdlePolls.keys())
			{
				if(!activeProcIds.has(id))
				{
					processIdlePolls.delete(id);
				}
			}
			for(const id of sessionTerminals.keys())
			{
				if(id.startsWith('proc:') && !activeProcIds.has(id))
				{
					sessionTerminals.delete(id);
				}
			}
			sessionManager.removeWhere((s) => s.source === 'process' && !activeProcIds.has(s.id));
			if(shouldProbe)
			{
				triggerReadinessProbe();
			}
		}
		catch (err)
		{
			log(`Process polling error: ${err && err.message ? err.message : err}`);
		}
		finally
		{
			isPolling = false;
		}
	}

	function stopPollingTimer()
	{
		if(pollTimer)
		{
			clearInterval(pollTimer);
			pollTimer = null;
		}
	}

	function markDotnetWorkspace(reason)
	{
		if(hasDotnetWorkspace)
		{
			return;
		}
		hasDotnetWorkspace = true;
		log(`.NET workspace detected (${reason}); enabling process polling.`);
		restartPollingTimer();
	}

	async function detectDotnetWorkspace()
	{
		if(hasDotnetWorkspace)
		{
			return true;
		}
		const folders = vscode.workspace.workspaceFolders;
		if(!folders || folders.length === 0)
		{
			return false;
		}
		try
		{
			const matches = await vscode.workspace.findFiles(DOTNET_PROJECT_GLOB, DOTNET_SEARCH_EXCLUDE, 1);
			if(matches && matches.length > 0)
			{
				markDotnetWorkspace(`found ${path.basename(matches[0].fsPath)}`);
				return true;
			}
		}
		catch (err)
		{
			log(`Workspace .NET detection error: ${err && err.message ? err.message : err}`);
		}
		return false;
	}

	function restartPollingTimer()
	{
		stopPollingTimer();

		if(!hasDotnetWorkspace)
		{
			return;
		}

		const cfg = getConfig();
		if(!cfg.get('enableProcessPolling', true))
		{
			return;
		}

		if(!vscode.window.state.focused)
		{
			return;
		}

		const intervalMs = Math.max(1000, Number(cfg.get('pollIntervalMs', 2500)) || 2500);
		pollTimer = setInterval(pollExternalWatchProcesses, intervalMs);
		pollExternalWatchProcesses();
	}

	sessionManager.on('change', () =>
	{
		updateStatusBar();
		if(sessionManager.getSessionsWithUrls().length === 0)
		{
			clearProbeTimer();
		}
	});

	if(vscode.debug.activeDebugSession)
	{
		registerDebugSession(vscode.debug.activeDebugSession);
	}

	context.subscriptions.push(
		output,
		{
			dispose()
			{
				statusBarItem.dispose();
			}
		},
		vscode.debug.onDidStartDebugSession(registerDebugSession),
		vscode.debug.onDidTerminateDebugSession((session) =>
		{
			if(session)
			{
				const id = `debug:${session.id}`;
				log(`Debug session ended: ${id}`);
				sessionManager.removeSession(id);
			}
		}),
		vscode.debug.registerDebugAdapterTrackerFactory('coreclr', { createDebugAdapterTracker }),
		vscode.debug.registerDebugAdapterTrackerFactory('dotnet', { createDebugAdapterTracker }),
		vscode.debug.registerDebugAdapterTrackerFactory('clr', { createDebugAdapterTracker }),
		vscode.tasks.onDidStartTaskProcess(handleTaskStart),
		vscode.tasks.onDidEndTaskProcess(handleTaskEnd),
		vscode.window.onDidChangeWindowState((state) =>
		{
			if(state.focused)
			{
				restartPollingTimer();
				if(sessionManager.getSessionsWithUrls().length > 0)
				{
					triggerReadinessProbe();
				}
			}
			else
			{
				stopPollingTimer();
			}
		}),
		vscode.workspace.onDidChangeConfiguration((e) =>
		{
			if(e.affectsConfiguration('dotnetAppUrl.statusBarAlignment') || e.affectsConfiguration('dotnetAppUrl.statusBarPriority'))
			{
				statusBarItem.dispose();
				statusBarItem = createStatusBarItem();
			}
			if(e.affectsConfiguration('dotnetAppUrl'))
			{
				updateStatusBar();
				restartPollingTimer();
			}
		}),
		vscode.commands.registerCommand('dotnetAppUrl.open', async () =>
		{
			const sessions = sessionManager.getReadySessions();
			const preferHttps = Boolean(getConfig().get('preferHttps', true));

			if(sessions.length === 0)
			{
				const pending = sessionManager.getDisplaySessions().filter((s) => s.status !== 'ready');
				if(pending.length === 1)
				{
					const s = pending[0];
					if(s.status === 'waiting')
					{
						vscode.window.showInformationMessage(`${s.label} is waiting for a file change before restarting (check terminal for errors).`);
					}
					else
					{
						const verb = formatStatusVerb(s.status).toLowerCase();
						vscode.window.showInformationMessage(`${s.label} is currently ${verb}.`);
					}
				}
				else if(pending.length > 1)
				{
					vscode.window.showInformationMessage(`${pending.length} .NET applications are not ready yet.`);
				}
				else
				{
					vscode.window.showInformationMessage('No ready dotnet watch/run or C# debug application URL detected.');
				}
				return;
			}

			if(sessions.length === 1)
			{
				const primary = pickPreferredUrl(sessions[0].urls, preferHttps);
				if(primary)
				{
					await openUrl(primary);
					return;
				}
			}

			await pickAndOpenUrl(sessions);
		}),
		vscode.commands.registerCommand('dotnetAppUrl.pickAndOpen', async () =>
		{
			await pickAndOpenUrl(sessionManager.getReadySessions());
		}),
		vscode.commands.registerCommand('dotnetAppUrl.focusTerminal', async (sessionId) =>
		{
			const terminal = sessionId ? sessionTerminals.get(sessionId) : null;
			if(terminal && vscode.window.terminals.includes(terminal) && vscode.window.activeTerminal !== terminal)
			{
				terminal.show(false);
				return;
			}
			await vscode.commands.executeCommand('workbench.action.terminal.toggleTerminal');
		}),
		vscode.commands.registerCommand('dotnetAppUrl.refresh', async () =>
		{
			await detectDotnetWorkspace();
			await pollExternalWatchProcesses();
			await probeSessionsReadiness();
			updateStatusBar();
		}),
		vscode.workspace.onDidChangeWorkspaceFolders(() =>
		{
			detectDotnetWorkspace();
		}),
		{
			dispose()
			{
				stopPollingTimer();
				clearProbeTimer();
			}
		}
	);

	if(typeof vscode.window.onDidStartTerminalShellExecution === 'function')
	{
		context.subscriptions.push(
			vscode.window.onDidStartTerminalShellExecution(handleShellExecutionStart)
		);
	}
	if(typeof vscode.window.onDidEndTerminalShellExecution === 'function')
	{
		context.subscriptions.push(
			vscode.window.onDidEndTerminalShellExecution(handleShellExecutionEnd)
		);
	}

	const dotnetFileWatcher = vscode.workspace.createFileSystemWatcher(DOTNET_PROJECT_GLOB, false, true, true);
	context.subscriptions.push(
		dotnetFileWatcher,
		dotnetFileWatcher.onDidCreate((uri) =>
		{
			markDotnetWorkspace(`created ${path.basename(uri.fsPath)}`);
		})
	);

	detectDotnetWorkspace();
	updateStatusBar();
	log('.NET Application URL Launcher activated.');
}

function deactivate() {}

module.exports = {
	activate,
	deactivate
};
