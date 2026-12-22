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

const MAX_INLINE_OPTIONS = 4

function extractNamespace(title)
{
	const match = title.trim().match(/^(?:add\s+)?using\s+([\w.]+)/i)
	return match ? match[1] : title.trim()
}

function getUniqueUsingActions(actions)
{
	const byNamespace = new Map()
	for(const action of actions)
	{
		if(!/^(add\s+)?using\s+[\w.]+/i.test(action.title.trim()))
		{
			continue
		}

		const namespace = extractNamespace(action.title)
		const existing = byNamespace.get(namespace)
		if(!existing || (!existing.action.isPreferred && action.isPreferred))
		{
			byNamespace.set(namespace, { namespace, action })
		}
	}

	return Array.from(byNamespace.values()).sort((a, b) =>
	{
		if(a.action.isPreferred && !b.action.isPreferred)
		{
			return -1
		}
		if(!a.action.isPreferred && b.action.isPreferred)
		{
			return 1
		}
		return 0
	})
}

async function applyUsingAction(action, output)
{
	if(action.edit)
	{
		const applied = await vscode.workspace.applyEdit(action.edit)
		output.appendLine(`[Apply] Edit applied (${action.title}): ${applied}`)
	}

	if(action.command)
	{
		await vscode.commands.executeCommand(
			action.command.command,
			...(action.command.arguments || [])
		)
		output.appendLine(`[Apply] Command executed (${action.title}): ${action.command.command}`)
	}
}

async function promptForUsing(symbolText, uniqueActions)
{
	const symbolSuffix =
		symbolText && !symbolText.includes('\n') && symbolText.length <= 60
			? ` for '${symbolText}'`
			: ''

	if(uniqueActions.length === 1)
	{
		const only = uniqueActions[0]
		const choice = await vscode.window.showInformationMessage(
			`Import '${only.namespace}'${symbolSuffix}?`,
			'Import',
			'Dismiss'
		)

		return choice === 'Import' ? only : null
	}

	const hasOverflow = uniqueActions.length > MAX_INLINE_OPTIONS
	const shownOptions = hasOverflow
		? uniqueActions.slice(0, MAX_INLINE_OPTIONS - 1)
		: uniqueActions

	const buttons = shownOptions.map((u) => u.namespace)
	if(hasOverflow)
	{
		buttons.push('More...')
	}
	buttons.push('Dismiss')

	const choice = await vscode.window.showInformationMessage(
		`Multiple namespaces found${symbolSuffix}. Select one to import:`,
		...buttons
	)

	if(!choice || choice === 'Dismiss')
	{
		return null
	}

	if(choice === 'More...')
	{
		const picked = await vscode.window.showQuickPick(
			uniqueActions.map((u) => ({
				label: u.namespace,
				description: u.action.isPreferred ? 'Recommended' : undefined,
				entry: u
			})),
			{
				placeHolder: `Select namespace to import${symbolSuffix}`
			}
		)

		return picked ? picked.entry : null
	}

	return uniqueActions.find((u) => u.namespace === choice) || null
}

function activate(context)
{
	const output = vscode.window.createOutputChannel('C# Auto Using')
	output.appendLine('[Init] C# Auto Using activated.')

	let timeout
	let isChecking = false
	const activePrompts = new Set()
	const dismissedPrompts = new Set()

	function scheduleCheck(editor, source)
	{
		if(!editor || editor.document.languageId !== 'csharp')
		{
			return
		}
		clearTimeout(timeout)
		timeout = setTimeout(() =>
		{
			checkMissingUsings(editor, output, source)
		}, 350)
	}

	function clearDismissedForDocument(docUriStr, activeSymbols)
	{
		for(const key of dismissedPrompts)
		{
			if(!key.startsWith(`${docUriStr}|`))
			{
				continue
			}

			if(!activeSymbols)
			{
				dismissedPrompts.delete(key)
				continue
			}

			const symbol = key.split('|')[1]
			if(!activeSymbols.has(symbol))
			{
				dismissedPrompts.delete(key)
			}
		}
	}

	context.subscriptions.push(
		output,
		{ dispose: () => clearTimeout(timeout) },
		vscode.languages.onDidChangeDiagnostics(() =>
		{
			scheduleCheck(vscode.window.activeTextEditor, 'onDidChangeDiagnostics')
		}),
		vscode.window.onDidChangeTextEditorSelection((event) =>
		{
			scheduleCheck(event.textEditor, 'onDidChangeTextEditorSelection')
		}),
		vscode.workspace.onDidCloseTextDocument((doc) =>
		{
			clearDismissedForDocument(doc.uri.toString(), null)
		})
	)

	async function checkMissingUsings(editor, output, source)
	{
		if(isChecking)
		{
			return
		}

		const doc = editor.document
		const docUriStr = doc.uri.toString()
		const allDiagnostics = vscode.languages.getDiagnostics(doc.uri)
		const targetCodes = new Set(['CS0246', 'CS0103', 'CS1061'])

		const missingDiagnostics = allDiagnostics.filter((d) =>
		{
			const rawCode = typeof d.code === 'object' && d.code !== null ? d.code.value : d.code
			const codeStr = String(rawCode || '')
			return (
				targetCodes.has(codeStr) ||
				d.message.includes('could not be found') ||
				d.message.includes('does not exist in the current context')
			)
		})

		const currentSymbols = new Set(
			missingDiagnostics.map((d) => doc.getText(d.range).trim())
		)
		clearDismissedForDocument(docUriStr, currentSymbols)

		if(missingDiagnostics.length === 0)
		{
			return
		}

		isChecking = true
		try
		{
			for(const diag of missingDiagnostics)
			{
				const cursor = editor.selection.active

				if(diag.range.contains(cursor) || diag.range.end.isEqual(cursor))
				{
					continue
				}

				const actions = await vscode.commands.executeCommand(
					'vscode.executeCodeActionProvider',
					doc.uri,
					diag.range,
					vscode.CodeActionKind.QuickFix.value,
					100
				)

				if(!actions || actions.length === 0)
				{
					continue
				}

				const uniqueActions = getUniqueUsingActions(actions)
				if(uniqueActions.length === 0)
				{
					continue
				}

				const symbolText = doc.getText(diag.range).trim()
				const namespacesKey = uniqueActions.map((u) => u.namespace).join(',')
				const promptKey = `${docUriStr}|${symbolText}|${namespacesKey}`

				if(activePrompts.has(promptKey) || dismissedPrompts.has(promptKey))
				{
					continue
				}

				activePrompts.add(promptKey)
				output.appendLine(
					`[Prompt] (${source}) '${symbolText}' -> ${uniqueActions.map((u) => u.namespace).join(', ')}`
				)

				;(async () =>
				{
					try
					{
						const selected = await promptForUsing(symbolText, uniqueActions)
						if(selected)
						{
							await applyUsingAction(selected.action, output)
							scheduleCheck(vscode.window.activeTextEditor, 'afterApply')
						}
						else
						{
							dismissedPrompts.add(promptKey)
							scheduleCheck(vscode.window.activeTextEditor, 'afterDismiss')
						}
					}
					catch(err)
					{
						output.appendLine(`[Error] ${err.stack || err.message || err}`)
					}
					finally
					{
						activePrompts.delete(promptKey)
					}
				})()

				break
			}
		}
		catch(err)
		{
			output.appendLine(`[Error] ${err.stack || err.message || err}`)
		}
		finally
		{
			isChecking = false
		}
	}
}

function deactivate()
{
}

module.exports = { activate, deactivate }