const vscode = require('vscode')

function activate(context)
{
	const button = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
	button.text = '$(sparkle) Format All'
	button.tooltip = 'Format every file and subfolder'
	button.command = 'oneClickFormatAll.run'
	button.show()

	const command = vscode.commands.registerCommand('oneClickFormatAll.run', async () =>
	{
		const exclude = '{**/node_modules/**,**/.git/**,**/.vs/**,**/dist/**,**/build/**,**/bin/**,**/obj/**,**/packages/**,**/TestResults/**,**/*.g.cs,**/*.g.i.cs,**/*.Designer.cs,**/*.designer.cs,**/*.generated.cs,**/*.AssemblyInfo.cs,**/*.AssemblyAttributes.cs}'
		const files = await vscode.workspace.findFiles('**/*', exclude)

		if(files.length === 0)
		{
			vscode.window.showInformationMessage('No files found to format.')
			return
		}

		let formattedCount = 0

		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Formatting all files...',
				cancellable: true
			},
			async (progress, token) =>
			{
				for(let i = 0; i < files.length; i++)
				{
					if(token.isCancellationRequested)
					{
						break
					}

					const uri = files[i]
					progress.report({
						increment: 100 / files.length,
						message: `${i + 1}/${files.length}`
					})

					try
					{
						const doc = await vscode.workspace.openTextDocument(uri)
						const before = doc.getText()

						const langConfig = vscode.workspace.getConfiguration('editor', doc)
						const editor = await vscode.window.showTextDocument(doc, {
							preview: true,
							preserveFocus: true
						})

						editor.options = {
							tabSize: langConfig.get('tabSize', 4),
							insertSpaces: langConfig.get('insertSpaces', false)
						}

						await vscode.commands.executeCommand('editor.action.formatDocument')

						const after = doc.getText()
						if(after !== before)
						{
							await doc.save()
							formattedCount++
						}
					}
					catch
					{
						// Skip binary files or files with no registered formatter
					}
				}
			}
		)

		vscode.window.showInformationMessage(`Formatted ${formattedCount} file(s).`)
	})

	context.subscriptions.push(button, command)
}

function deactivate()
{
}

module.exports = { activate, deactivate }