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

const vscode = require('vscode');

function activate(context)
{
	let disposable = vscode.commands.registerCommand('extension.convertHtmlQuotes', function ()
	{
		const editor = vscode.window.activeTextEditor;

		if(!editor)
		{
			vscode.window.showInformationMessage('No active editor found');
			return;
		}

		const document = editor.document;
		const fullText = document.getText();

		let newText = fullText;
		let htmlReplacements = 0;
		let jsReplacements = 0;

		// Step 1: Protect Razor expressions
		const razorRegex = /@\([^)]*\)/g;
		const razorPlaceholders = [];
		newText = newText.replace(razorRegex, (match) =>
		{
			razorPlaceholders.push(match);
			return `__RAZOR_${razorPlaceholders.length - 1}__`;
		});

		// Step 2: Convert HTML attribute quotes
		const htmlAttrRegex = /(\w+)=("|')([^'"]*)\2/g;
		let match;
		while((match = htmlAttrRegex.exec(newText)) !== null)
		{
			const [fullMatch, attrName, quoteType, content] = match;
			if(quoteType === '"')
			{
				const newAttr = `${attrName}='${content}'`;
				newText = newText.replace(fullMatch, newAttr);
				htmlReplacements++;
			}
		}

		// Step 3: Restore Razor expressions
		razorPlaceholders.forEach((razor, index) =>
		{
			newText = newText.replace(`__RAZOR_${index}__`, razor);
		});

		// Step 4: Convert JavaScript double quotes in <script> tags
		if(['html', 'razor'].includes(document.languageId))
		{
			// Convert <script> tag content
			const scriptTagRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
			newText = newText.replace(scriptTagRegex, (scriptTagMatch, scriptContent) =>
			{
				if(!scriptContent.trim()) return scriptTagMatch;
				let updatedScript = scriptContent.replace(
					/(?<!\\)"([^"\n\r]*[^\\])"/g,
					(_, content) => `'${content}'`
				);
				jsReplacements += (scriptContent.match(/"([^"\n\r]*[^\\])"/g) || []).length;
				return scriptTagMatch.replace(scriptContent, updatedScript);
			});
		} else if(['javascript', 'javascriptreact'].includes(document.languageId))
		{
			// Convert entire file if it's .js or .jsx
			newText = newText.replace(
				/(?<!\\)"([^"\n\r]*[^\\])"/g,
				(_, content) => `'${content}'`
			);
			jsReplacements += (fullText.match(/"([^"\n\r]*[^\\])"/g) || []).length;
		}

		// Apply the changes
		editor.edit(editBuilder =>
		{
			const fullRange = new vscode.Range(
				document.positionAt(0),
				document.positionAt(fullText.length)
			);
			editBuilder.replace(fullRange, newText);
		}).then(success =>
		{
			if(success)
			{
				vscode.window.showInformationMessage(
					`Converted ${htmlReplacements} HTML attributes and ${jsReplacements} JS strings to single quotes`
				);
			}
		});
	});

	context.subscriptions.push(disposable);
}

function deactivate() { }

module.exports = {
	activate,
	deactivate
}