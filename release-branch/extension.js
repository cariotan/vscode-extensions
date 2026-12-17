const vscode = require('vscode')
const { execFile } = require('child_process')

function activate(context)
{
	let isPromptOpen = false

	const disposable = vscode.commands.registerCommand('releaseBranch.create', async (targetWorkspaceFolder) =>
	{
		const activeUri = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document.uri : null
		const workspaceFolder = targetWorkspaceFolder || getWorkspaceFolder(activeUri)

		if(!workspaceFolder)
		{
			vscode.window.showErrorMessage('Open a folder before creating a release branch.')
			return
		}

		const projectNameInput = await vscode.window.showInputBox(
		{
			prompt: 'Enter project name for the release branch',
			placeHolder: 'e.g. my-project',
			value: workspaceFolder.name,
			validateInput: (value) =>
			{
				const sanitized = sanitizeProjectName(value)
				if(!sanitized)
				{
					return 'Enter a valid project name.'
				}

				return null
			}
		})

		if(projectNameInput === undefined)
		{
			return
		}

		const projectName = sanitizeProjectName(projectNameInput)
		const branchName = formatReleaseBranchName(projectName, new Date())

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

	async function promptReleaseBranch(workspaceFolder)
	{
		const config = vscode.workspace.getConfiguration('releaseBranch')
		if(!config.get('promptAfterDotnetPublish', true) || isPromptOpen)
		{
			return
		}

		isPromptOpen = true
		try
		{
			const choice = await vscode.window.showInformationMessage(
				'dotnet publish succeeded. Create a release branch?',
				'Create Release Branch',
				'Dismiss'
			)

			if(choice === 'Create Release Branch')
			{
				await vscode.commands.executeCommand('releaseBranch.create', workspaceFolder)
			}
		}
		finally
		{
			isPromptOpen = false
		}
	}

	if(typeof vscode.window.onDidEndTerminalShellExecution === 'function')
	{
		const terminalDisposable = vscode.window.onDidEndTerminalShellExecution((event) =>
		{
			if(event.exitCode !== 0)
			{
				return
			}

			const commandLine = event.execution && event.execution.commandLine ? event.execution.commandLine.value : ''
			if(!isDotnetPublishCommand(commandLine))
			{
				return
			}

			const cwd = event.execution.cwd
			const folder = cwd ? vscode.workspace.getWorkspaceFolder(cwd) : null
			promptReleaseBranch(folder)
		})

		context.subscriptions.push(terminalDisposable)
	}

	const taskDisposable = vscode.tasks.onDidEndTaskProcess((event) =>
	{
		if(event.exitCode !== 0)
		{
			return
		}

		const task = event.execution.task
		if(!isDotnetPublishTask(task))
		{
			return
		}

		const scope = task.scope
		const folder = scope && typeof scope === 'object' && 'uri' in scope ? scope : null
		promptReleaseBranch(folder)
	})

	context.subscriptions.push(taskDisposable)
}

function isDotnetPublishCommand(commandLine)
{
	const text = String(commandLine || '')
	const config = vscode.workspace.getConfiguration('releaseBranch')
	const patterns = config.get('publishCommandPatterns', [
		'\\bdotnet(?:\\.exe)?\\s+publish\\b',
		'^\\s*pub(?:\\s|$)'
	])

	if(!Array.isArray(patterns))
	{
		return false
	}

	return patterns.some((pattern) =>
	{
		try
		{
			return new RegExp(pattern, 'i').test(text)
		}
		catch
		{
			return false
		}
	})
}

function isDotnetPublishTask(task)
{
	if(!task)
	{
		return false
	}

	const execution = task.execution
	if(execution instanceof vscode.ProcessExecution)
	{
		const isDotnet = /(?:^|[\\/])dotnet(?:\.exe)?$/i.test(execution.process || '')
		const hasPublishArg = Array.isArray(execution.args) && execution.args.some((arg) => String(arg).toLowerCase() === 'publish')
		return isDotnet && hasPublishArg
	}

	if(execution instanceof vscode.ShellExecution)
	{
		if(execution.commandLine)
		{
			return isDotnetPublishCommand(execution.commandLine)
		}

		const command = typeof execution.command === 'string'
			? execution.command
			: (execution.command && execution.command.value ? execution.command.value : '')
		const args = Array.isArray(execution.args)
			? execution.args.map((arg) => (typeof arg === 'string' ? arg : (arg && arg.value ? arg.value : '')))
			: []
		return isDotnetPublishCommand([command, ...args].join(' '))
	}

	return isDotnetPublishCommand(task.name)
}

function sanitizeProjectName(name)
{
	return String(name || '')
		.trim()
		.replace(/\s+/g, '-')
		.replace(/[~^:?*[\]\\/]+/g, '-')
		.replace(/\.\.+/g, '-')
		.replace(/@\{/g, '-')
		.replace(/-+/g, '-')
		.replace(/^[-.]+|[-.]+$/g, '')
}

function formatReleaseBranchName(projectName, date)
{
	const year = date.getFullYear()
	const month = String(date.getMonth() + 1).padStart(2, '0')
	const day = String(date.getDate()).padStart(2, '0')
	return `release-${projectName}-${year}-${month}-${day}`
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
