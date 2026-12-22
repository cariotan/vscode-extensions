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

let vscode = require('vscode')

function activate(context)
{
	let disposable = vscode.commands.registerCommand('html-expander.expandTag', function ()
	{
		let editor = vscode.window.activeTextEditor
		if(!editor)
		{
			return
		}

		let document = editor.document
		let position = editor.selection.active

		// Regex to find the full tag on a single line
		let tagRegex = /<(?<tag>[a-zA-Z0-9]+)(?<attrs>[^>]*)>(?<content>.*)<\/\k<tag>>/
		let range = document.getWordRangeAtPosition(position, tagRegex)

		if(range)
		{
			let text = document.getText(range)
			let match = tagRegex.exec(text)

			if(match)
			{
				// Get the current line's text to find its leading whitespace
				let line = document.lineAt(range.start.line)
				let indentMatch = line.text.match(/^\s*/)
				let currentIndent = indentMatch ? indentMatch[0] : ''

				// Construct the new block:
				// Line 1: The opening tag (already correctly placed)
				// Line 2: Current indent + 1 tab + content
				// Line 3: Current indent + closing tag
				let expanded = '<' + match.groups.tag + match.groups.attrs + '>\n' +
					currentIndent + '\t' + match.groups.content.trim() + '\n' +
					currentIndent + '</' + match.groups.tag + '>'

				editor.edit(function (editBuilder)
				{
					editBuilder.replace(range, expanded)
				})
			}
		}
	})

	context.subscriptions.push(disposable)
}

function deactivate() { }

module.exports = {
	activate,
	deactivate
}