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
const fs = require('fs');
const path = require('path');
const { buildDefaultContent, mergeEditorConfig } = require('./editorconfig');

/**
 * @param {string} filePath
 */
async function openFile(filePath) {
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
	await vscode.window.showTextDocument(doc);
}

/**
 * Checks a single workspace folder for a missing or incomplete .editorconfig.
 * @param {vscode.WorkspaceFolder} folder
 * @returns {Promise<'up-to-date' | 'prompted' | 'skipped'>}
 */
async function checkFolder(folder) {
	if (folder.uri.scheme !== 'file') {
		return 'skipped';
	}

	const folderPath = folder.uri.fsPath;
	const editorConfigPath = path.join(folderPath, '.editorconfig');

	let existingContent = null;
	try {
		existingContent = await fs.promises.readFile(editorConfigPath, 'utf8');
	} catch (err) {
		if (err && err.code !== 'ENOENT') {
			return 'skipped';
		}
	}

	if (existingContent === null) {
		const choice = await vscode.window.showInformationMessage(
			`No .editorconfig found in "${folder.name}". Add default .editorconfig?`,
			'Add',
			'Not Now'
		);

		if (choice === 'Add') {
			await fs.promises.writeFile(editorConfigPath, buildDefaultContent(), 'utf8');
			const next = await vscode.window.showInformationMessage(
				`Created .editorconfig in "${folder.name}".`,
				'Open File'
			);
			if (next === 'Open File') {
				await openFile(editorConfigPath);
			}
		}
		return 'prompted';
	}

	const { content, missingCount } = mergeEditorConfig(existingContent);
	if (missingCount === 0) {
		return 'up-to-date';
	}

	const propLabel = missingCount === 1 ? 'property' : 'properties';
	const choice = await vscode.window.showInformationMessage(
		`.editorconfig in "${folder.name}" is missing ${missingCount} default ${propLabel}. Merge them?`,
		'Merge',
		'Not Now'
	);

	if (choice === 'Merge') {
		await fs.promises.writeFile(editorConfigPath, content, 'utf8');
		const next = await vscode.window.showInformationMessage(
			`Merged ${missingCount} missing ${propLabel} into .editorconfig in "${folder.name}".`,
			'Open File'
		);
		if (next === 'Open File') {
			await openFile(editorConfigPath);
		}
	}
	return 'prompted';
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	/**
	 * @param {readonly vscode.WorkspaceFolder[] | undefined} folders
	 */
	async function checkFolders(folders) {
		if (!folders || folders.length === 0) {
			vscode.window.showInformationMessage('Open a folder first to check .editorconfig.');
			return;
		}

		let promptedAny = false;
		for (const folder of folders) {
			const result = await checkFolder(folder);
			if (result === 'prompted') {
				promptedAny = true;
			}
		}

		if (!promptedAny) {
			vscode.window.showInformationMessage('All workspace .editorconfig files are up to date.');
		}
	}

	const cmd = vscode.commands.registerCommand('editorconfigSync.check', () => {
		return checkFolders(vscode.workspace.workspaceFolders);
	});

	context.subscriptions.push(cmd);
}

function deactivate() {}

module.exports = { activate, deactivate };
