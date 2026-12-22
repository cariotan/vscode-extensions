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

let vscode = require("vscode");

async function renameFile()
{
	let editor = vscode.window.activeTextEditor;
	if(!editor) return;

	let currentFilePath = editor.document.fileName;
	let fileName = currentFilePath.split("\\").pop()?.split("/").pop() || "";
	let fileExtension = fileName.includes(".") ? "." + fileName.split(".").pop() : "";

	let currentWord = "";
	if(!editor.selection.isEmpty)
	{
		currentWord = editor.document.getText(editor.selection);
	} else
	{
		let position = editor.selection.active;
		let wordRange = editor.document.getWordRangeAtPosition(position);
		if(wordRange)
		{
			currentWord = editor.document.getText(wordRange);
		}
	}

	let newName;
	if(currentWord)
	{
		newName = currentWord + fileExtension;
	} else
	{
		newName = await vscode.window.showInputBox({
			prompt: "Enter the new file name",
			value: fileName
		});
	}

	if(!newName || newName === fileName) return;

	try
	{
		let cursorPosition = editor.selection.active;
		let viewColumn = editor.viewColumn;

		if(editor.document.isDirty)
		{
			await editor.document.save();
		}

		let currentDir = currentFilePath.substring(
			0,
			currentFilePath.lastIndexOf("\\") !== -1 ? currentFilePath.lastIndexOf("\\") : currentFilePath.lastIndexOf("/")
		);
		let newFilePath = currentDir + (currentFilePath.includes("\\") ? "\\" : "/") + newName;

		let currentFileUri = vscode.Uri.file(currentFilePath);
		let newFileUri = vscode.Uri.file(newFilePath);

		await vscode.workspace.fs.rename(currentFileUri, newFileUri, { overwrite: false });

		if(newName.toLowerCase() !== fileName.toLowerCase())
		{
			await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
			let newDocument = await vscode.workspace.openTextDocument(newFileUri);
			let newEditor = await vscode.window.showTextDocument(newDocument, viewColumn);
			newEditor.selection = new vscode.Selection(cursorPosition, cursorPosition);
		}
	} catch(error)
	{
		vscode.window.showErrorMessage(`Error renaming file: ${error}`);
	}
}

function activate(context)
{
	let renameFileDisposable = vscode.commands.registerCommand("editor.renameFile", renameFile);
	context.subscriptions.push(renameFileDisposable);
}

function deactivate() { }

module.exports = {
	activate,
	deactivate
};