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