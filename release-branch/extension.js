const vscode = require('vscode')
const { execFile } = require('child_process')

function activate(context)
{
	const disposable = vscode.commands.registerCommand('releaseBranch.create', async () =>
	{
		const activeUri = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document.uri : null
		const workspaceFolder = getWorkspaceFolder(activeUri)

		if(!workspaceFolder)
		{
			vscode.window.showErrorMessage('Open a folder before creating a release branch.')
			return
		}

		const branchName = formatReleaseBranchName(new Date())

		try
		{
			await runGit(['checkout', '-b', branchName], workspaceFolder.uri.fsPath)
			vscode.window.showInformationMessage(`Created local branch: ${branchName}`)
		}
		catch(err)
		{
			vscode.window.showErrorMessage(`Failed to create branch '${branchName}': ${err.message}`)
		}
	})

	context.subscriptions.push(disposable)
}

function formatReleaseBranchName(date)
{
	const year = date.getFullYear()
	const month = String(date.getMonth() + 1).padStart(2, '0')
	const day = String(date.getDate()).padStart(2, '0')
	return `release-${year}-${month}-${day}`
}

function getWorkspaceFolder(activeUri)
{
	if(activeUri)
	{
		const folder = vscode.workspace.getWorkspaceFolder(activeUri)
		if(folder)
		{
			return folder
		}
	}

	if(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0)
	{
		return vscode.workspace.workspaceFolders[0]
	}

	return null
}

function runGit(args, cwd)
{
	return new Promise((resolve, reject) =>
	{
		execFile('git', args, { cwd }, (err, stdout, stderr) =>
		{
			if(err)
			{
				const message = (stderr || stdout || err.message).trim()
				reject(new Error(message))
				return
			}

			resolve(stdout.trim())
		})
	})
}

function deactivate()
{
}

module.exports =
{
	activate,
	deactivate
}
