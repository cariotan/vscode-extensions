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
const fs = require('fs')
const path = require('path')

function getPaths()
{
	const target = path.join(vscode.env.appRoot, 'out', 'vs', 'workbench', 'workbench.desktop.main.js')
	return {
		target,
		backup: `${target}.bak`
	}
}

async function promptReload(message)
{
	const selection = await vscode.window.showInformationMessage(message, 'Reload Window')
	if(selection === 'Reload Window')
	{
		await vscode.commands.executeCommand('workbench.action.reloadWindow')
	}
}

function applyPatch()
{
	const { target, backup } = getPaths()
	const level = vscode.workspace.getConfiguration('deepIndentPatcher').get('indentLevel', 4)

	try
	{
		if(!fs.existsSync(target))
		{
			vscode.window.showErrorMessage(`Could not find ${target}`)
			return
		}

		const content = fs.readFileSync(target, 'utf8')
		const pattern = /([a-zA-Z_$][\w$]*)===3\?(\d+):\1===2\?1:0/g
		let count = 0

		const patched = content.replace(pattern, (match, varName) =>
		{
			count++
			return `${varName}===3?${level}:${varName}===2?1:0`
		})

		if(count === 0)
		{
			vscode.window.showWarningMessage('Pattern not found. VS Code may have changed its minified output.')
			return
		}

		if(!fs.existsSync(backup))
		{
			fs.copyFileSync(target, backup)
		}

		fs.writeFileSync(target, patched, 'utf8')
		promptReload(`Patched ${count} location(s) to deepIndent = ${level}.`)
	}
	catch(err)
	{
		vscode.window.showErrorMessage(`Patch failed: ${err.message}`)
	}
}

function restoreBackup()
{
	const { target, backup } = getPaths()

	try
	{
		if(!fs.existsSync(backup))
		{
			vscode.window.showWarningMessage('No backup file found for this VS Code version.')
			return
		}

		fs.copyFileSync(backup, target)
		promptReload('Restored original workbench.desktop.main.js.')
	}
	catch(err)
	{
		vscode.window.showErrorMessage(`Restore failed: ${err.message}`)
	}
}

function activate(context)
{
	context.subscriptions.push(
		vscode.commands.registerCommand('deepIndentPatcher.apply', applyPatch),
		vscode.commands.registerCommand('deepIndentPatcher.restore', restoreBackup)
	)
}

function deactivate()
{
}

module.exports = {
	activate,
	deactivate
}