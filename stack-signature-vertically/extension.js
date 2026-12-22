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
const { formatSignatureVertically } = require('./formatter');

function activate(context) {
	const disposable = vscode.commands.registerCommand('extension.formatSignatureVertical', function () {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return;

		const document = editor.document;
		const indentUnit = editor.options.insertSpaces
			? ' '.repeat(Number(editor.options.tabSize) || 4)
			: '\t';

		const edits = [];
		const processedRanges = new Set();

		for (const selection of editor.selections) {
			const startLine = selection.start.line;
			let endLine = selection.end.line;
			if (endLine > startLine && selection.end.character === 0) {
				endLine--;
			}

			const rangeKey = `${startLine}:${endLine}`;
			if (processedRanges.has(rangeKey)) continue;
			processedRanges.add(rangeKey);

			const range = new vscode.Range(
				startLine,
				0,
				endLine,
				document.lineAt(endLine).text.length
			);
			const text = document.getText(range);
			const cursorOffset = document.offsetAt(selection.active) - document.offsetAt(range.start);

			const result = formatSignatureVertically(text, { cursorOffset, indentUnit });
			if (result !== null && result !== text) {
				edits.push({ range, result });
			}
		}

		if (edits.length > 0) {
			editor.edit(editBuilder => {
				for (const { range, result } of edits) {
					editBuilder.replace(range, result);
				}
			});
		}
	});

	context.subscriptions.push(disposable);
}

function deactivate() { }

module.exports = {
	activate,
	deactivate,
};
