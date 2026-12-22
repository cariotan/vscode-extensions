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