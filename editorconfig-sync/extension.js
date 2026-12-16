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
