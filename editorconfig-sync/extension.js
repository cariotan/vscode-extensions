const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { buildDefaultContent, mergeEditorConfig } = require('./editorconfig');

const IGNORED_FOLDERS_KEY = 'editorconfigSync.ignoredFolders';

/**
 * @param {vscode.ExtensionContext} context
 * @returns {Set<string>}
 */
function getIgnoredFolders(context) {
	const saved = context.globalState.get(IGNORED_FOLDERS_KEY, []);
	return new Set(Array.isArray(saved) ? saved.map((p) => p.toLowerCase()) : []);
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {string} folderPath
 */
async function addIgnoredFolder(context, folderPath) {
	const ignored = getIgnoredFolders(context);
	ignored.add(folderPath.toLowerCase());
	await context.globalState.update(IGNORED_FOLDERS_KEY, Array.from(ignored));
}

/**
 * @param {vscode.ExtensionContext} context
 * @param {string} folderPath
 */
async function removeIgnoredFolder(context, folderPath) {
	const ignored = getIgnoredFolders(context);
	if (ignored.delete(folderPath.toLowerCase())) {
		await context.globalState.update(IGNORED_FOLDERS_KEY, Array.from(ignored));
	}
}

/**
 * @param {string} filePath
 */
async function openFile(filePath) {
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
	await vscode.window.showTextDocument(doc);
}

/**
 * Checks a single workspace folder for a missing or incomplete .editorconfig.
 * @param {vscode.ExtensionContext} context
 * @param {vscode.WorkspaceFolder} folder
 * @param {boolean} isManual
 * @returns {Promise<'up-to-date' | 'prompted' | 'skipped'>}
 */
async function checkFolder(context, folder, isManual) {
	if (folder.uri.scheme !== 'file') {
		return 'skipped';
	}

	const folderPath = folder.uri.fsPath;
	if (!isManual && getIgnoredFolders(context).has(folderPath.toLowerCase())) {
		return 'skipped';
	}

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
			'Not Now',
			"Don't Ask Again"
		);

		if (choice === 'Add') {
			await fs.promises.writeFile(editorConfigPath, buildDefaultContent(), 'utf8');
			await removeIgnoredFolder(context, folderPath);
			const next = await vscode.window.showInformationMessage(
				`Created .editorconfig in "${folder.name}".`,
				'Open File'
			);
			if (next === 'Open File') {
				await openFile(editorConfigPath);
			}
		} else if (choice === "Don't Ask Again") {
			await addIgnoredFolder(context, folderPath);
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
		'Not Now',
		"Don't Ask Again"
	);

	if (choice === 'Merge') {
		await fs.promises.writeFile(editorConfigPath, content, 'utf8');
		await removeIgnoredFolder(context, folderPath);
		const next = await vscode.window.showInformationMessage(
			`Merged ${missingCount} missing ${propLabel} into .editorconfig in "${folder.name}".`,
			'Open File'
		);
		if (next === 'Open File') {
			await openFile(editorConfigPath);
		}
	} else if (choice === "Don't Ask Again") {
		await addIgnoredFolder(context, folderPath);
	}
	return 'prompted';
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	/** @type {Set<string>} */
	const checkedThisSession = new Set();

	/**
	 * @param {readonly vscode.WorkspaceFolder[] | undefined} folders
	 * @param {boolean} isManual
	 */
	async function checkFolders(folders, isManual) {
		if (!folders || folders.length === 0) {
			if (isManual) {
				vscode.window.showInformationMessage('Open a folder first to check .editorconfig.');
			}
			return;
		}

		let promptedAny = false;
		for (const folder of folders) {
			const key = folder.uri.fsPath.toLowerCase();
			if (!isManual && checkedThisSession.has(key)) {
				continue;
			}
			checkedThisSession.add(key);

			const result = await checkFolder(context, folder, isManual);
			if (result === 'prompted') {
				promptedAny = true;
			}
		}

		if (isManual && !promptedAny) {
			vscode.window.showInformationMessage('All workspace .editorconfig files are up to date.');
		}
	}

	const cmd = vscode.commands.registerCommand('editorconfigSync.check', () => {
		return checkFolders(vscode.workspace.workspaceFolders, true);
	});

	const folderWatcher = vscode.workspace.onDidChangeWorkspaceFolders((event) => {
		if (event.added.length > 0) {
			checkFolders(event.added, false);
		}
	});

	context.subscriptions.push(cmd, folderWatcher);

	checkFolders(vscode.workspace.workspaceFolders, false);
}

function deactivate() {}

module.exports = { activate, deactivate };
