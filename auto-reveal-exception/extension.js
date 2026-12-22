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

const vscode = require('vscode')
const { DEFAULT_PATTERNS, createStreamMatcher } = require('./matcher')

// Common Ctrl+C / SIGINT exit codes (POSIX 130, Windows STATUS_CONTROL_C_EXIT)
const INTERRUPT_EXIT_CODES = new Set([130, 3221225786, -1073741510])

function getSettings()
{
	const config = vscode.workspace.getConfiguration('autoRevealException')
	return {
		patterns: config.get('patterns', DEFAULT_PATTERNS),
		caseSensitive: config.get('caseSensitive', false),
		revealOnNonZeroExitCode: config.get('revealOnNonZeroExitCode', true),
		preserveFocus: config.get('preserveFocus', true),
		cooldownMs: Math.max(0, config.get('cooldownMs', 500))
	}
}

function activate(context)
{
	const output = vscode.window.createOutputChannel('Auto Reveal Exception')
	const lastShownAt = new WeakMap()
	let settings = getSettings()
	let isDisposed = false

	function log(message)
	{
		if(!isDisposed)
		{
			output.appendLine(`[${new Date().toISOString()}] ${message}`)
		}
	}

	function revealTerminal(terminal, reason)
	{
		if(!terminal || terminal.exitStatus !== undefined)
		{
			return
		}

		const now = Date.now()
		const previous = lastShownAt.get(terminal) || 0
		if(now - previous < settings.cooldownMs)
		{
			return
		}

		lastShownAt.set(terminal, now)
		log(`Revealing terminal "${terminal.name}" (${reason})`)

		try
		{
			terminal.show(settings.preserveFocus)
		}
		catch(err)
		{
			log(`Failed to reveal terminal "${terminal.name}": ${err && err.message ? err.message : String(err)}`)
		}
	}

	const configDisposable = vscode.workspace.onDidChangeConfiguration(e =>
	{
		if(e.affectsConfiguration('autoRevealException'))
		{
			settings = getSettings()
			log('Reloaded configuration')
		}
	})

	const startDisposable = vscode.window.onDidStartTerminalShellExecution(async e =>
	{
		const stream = e.execution.read()
		const matcher = createStreamMatcher({
			patterns: settings.patterns,
			caseSensitive: settings.caseSensitive
		})

		try
		{
			for await(const data of stream)
			{
				const result = matcher.push(data)
				if(result.matched)
				{
					revealTerminal(e.terminal, `matched "${result.matchText}"`)
				}
			}
		}
		catch(err)
		{
			log(`Error reading execution stream for "${e.terminal.name}": ${err && err.message ? err.message : String(err)}`)
		}
	})

	const endDisposable = vscode.window.onDidEndTerminalShellExecution(e =>
	{
		if(!settings.revealOnNonZeroExitCode)
		{
			return
		}

		if(e.exitCode !== undefined && e.exitCode !== 0 && !INTERRUPT_EXIT_CODES.has(e.exitCode))
		{
			revealTerminal(e.terminal, `exit code ${e.exitCode}`)
		}
	})

	const closeDisposable = vscode.window.onDidCloseTerminal(terminal =>
	{
		lastShownAt.delete(terminal)
	})

	function checkShellIntegration(terminal)
	{
		if(!terminal || terminal.exitStatus !== undefined || terminal.shellIntegration)
		{
			return
		}

		const timer = setTimeout(() =>
		{
			if(!isDisposed && terminal.exitStatus === undefined && !terminal.shellIntegration)
			{
				log(`Warning: Shell integration is not active on "${terminal.name}". VS Code will not fire command execution events for this terminal.`)
			}
		}, 4000)

		if(typeof timer.unref === 'function')
		{
			timer.unref()
		}
	}

	const openDisposable = vscode.window.onDidOpenTerminal(terminal =>
	{
		checkShellIntegration(terminal)
	})

	for(const terminal of vscode.window.terminals || [])
	{
		checkShellIntegration(terminal)
	}

	context.subscriptions.push(
		{ dispose() { isDisposed = true } },
		output,
		configDisposable,
		startDisposable,
		endDisposable,
		closeDisposable,
		openDisposable
	)
}

module.exports = { activate }
