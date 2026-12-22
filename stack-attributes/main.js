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

function activate(context) {
	let disposable = vscode.commands.registerCommand('html-attribute-stacker.stack', function () {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return;

		const document = editor.document;
		const position = editor.selection.active;
		const lineText = document.lineAt(position.line).text;

		const tagRegex = /<([a-zA-Z0-9\-]+)([^>]*)>(.*?)(<\/\1>)?/g;
		let match;
		let targetMatch = null;

		while ((match = tagRegex.exec(lineText)) !== null) {
			const start = match.index;
			const end = start + match[0].length;
			if (position.character >= start && position.character <= end) {
				targetMatch = match;
				break;
			}
		}

		if (!targetMatch) {
			vscode.window.showInformationMessage('No HTML tag found at cursor on this line.');
			return;
		}

		const fullMatch = targetMatch[0];
		const tagName = targetMatch[1];
		const attributesString = targetMatch[2];
		const innerContent = targetMatch[3] || "";
		const closingTag = targetMatch[4] || "";

		const baseIndent = lineText.match(/^\s*/)[0];
		const attrIndent = baseIndent + '\t';

		const attrRegex = /([^\s=/]+)(?:\s*=\s*(?:(["'])(.*?)\2|([^\s]+)))?/g;
		let attrMatch;
		let lastIndex = 0;
		const valuelessAttrs = [];
		const valueAttrs = [];

		while ((attrMatch = attrRegex.exec(attributesString)) !== null) {
			lastIndex = attrRegex.lastIndex;
			const attrName = attrMatch[1];
			const hasValue = attrMatch[2] !== undefined || attrMatch[4] !== undefined;
			if (hasValue) {
				valueAttrs.push(attrMatch[0]);
			} else {
				valuelessAttrs.push(attrName);
			}
		}

		const isSelfClosing = attributesString.slice(lastIndex).trim() === '/';

		let formatted = `<${tagName}`;
		if (valuelessAttrs.length > 0) {
			formatted += ` ${valuelessAttrs.join(' ')}`;
		}

		if (valueAttrs.length > 0) {
			valueAttrs.forEach(attr => {
				formatted += `\n${attrIndent}${attr}`;
			});
			// Drops the closing > down to a new line matching the tag's base indentation
			formatted += `\n${baseIndent}${isSelfClosing ? '/>' : '>'}`;
		} else {
			formatted += isSelfClosing ? ' />' : '>';
		}

		if (innerContent || closingTag) {
			formatted += `\n${attrIndent}${innerContent}${closingTag}`;
		}

		const startPos = new vscode.Position(position.line, targetMatch.index);
		const endPos = new vscode.Position(position.line, targetMatch.index + fullMatch.length);
		const range = new vscode.Range(startPos, endPos);

		editor.edit(editBuilder => {
			editBuilder.replace(range, formatted);
		});
	});

	context.subscriptions.push(disposable);
}

function deactivate() {}

module.exports = {
	activate,
	deactivate
};