const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const {
	extractConfigKey,
	hasConfigKeyInAppsettings,
	upsertConfigKeyInAppsettings,
	hasConfigKeyInEnsure,
	insertConfigKeyInEnsure,
} = require('./configurator');

const IGNORED_DIRS = new Set(['bin', 'obj', '.git', '.vs', 'node_modules']);
const WATCHED_EXTENSIONS = new Set(['.cshtml', '.cs']);
const DEBOUNCE_MS = 700;
const ENSURE_FILE_NAME = 'ensureappsettingconfigured.cs';

const SECTION_PROMPTS = {
	PageTitles: { label: 'page title', placeHolder: 'e.g. Login' },
	ErrorMessages: { label: 'error message', placeHolder: 'e.g. Something went wrong.' },
};

/**
 * Walks up from startDir to stopDir and returns the nearest directory containing appsettings.json.
 * @param {string} startDir
 * @param {string | undefined} stopDir
 * @returns {Promise<string | null>}
 */
async function findProjectRootWithAppsettings(startDir, stopDir) {
	let dir = path.resolve(startDir);
	const root = stopDir ? path.resolve(stopDir) : path.parse(dir).root;

	while (true) {
		const candidate = path.join(dir, 'appsettings.json');
		try {
			const stat = await fs.promises.stat(candidate);
			if (stat.isFile()) {
				return dir;
			}
		} catch {
			// Not in this directory; keep walking up.
		}

		if (dir.toLowerCase() === root.toLowerCase()) {
			break;
		}

		const parent = path.dirname(dir);
		if (parent === dir) {
			break;
		}
		dir = parent;
	}

	return null;
}

/**
 * Recursively searches projectRoot for EnsureAppsettingConfigured.cs.
 * @param {string} dir
 * @returns {Promise<string | null>}
 */
async function findEnsureFile(dir) {
	let entries;
	try {
		entries = await fs.promises.readdir(dir, { withFileTypes: true });
	} catch {
		return null;
	}

	for (const entry of entries) {
		if (entry.isFile() && entry.name.toLowerCase() === ENSURE_FILE_NAME) {
			return path.join(dir, entry.name);
		}
	}

	for (const entry of entries) {
		if (entry.isDirectory() && !IGNORED_DIRS.has(entry.name.toLowerCase())) {
			const found = await findEnsureFile(path.join(dir, entry.name));
			if (found) {
				return found;
			}
		}
	}

	return null;
}

/**
 * Reads a file's current text, preferring an open VS Code document buffer if present.
 * @param {string} filePath
 * @returns {Promise<string>}
 */
async function readCurrentText(filePath) {
	const openDoc = vscode.workspace.textDocuments.find(
		(doc) => doc.uri.scheme === 'file' && doc.uri.fsPath.toLowerCase() === filePath.toLowerCase()
	);
	if (openDoc) {
		return openDoc.getText();
	}
	return fs.promises.readFile(filePath, 'utf8');
}

/**
 * Writes updated text to a file. Uses WorkspaceEdit + save if open in VS Code, else fs.writeFile.
 * @param {string} filePath
 * @param {string} newText
 */
async function writeUpdatedText(filePath, newText) {
	const openDoc = vscode.workspace.textDocuments.find(
		(doc) => doc.uri.scheme === 'file' && doc.uri.fsPath.toLowerCase() === filePath.toLowerCase()
	);

	if (openDoc) {
		const fullRange = new vscode.Range(
			openDoc.positionAt(0),
			openDoc.positionAt(openDoc.getText().length)
		);
		const edit = new vscode.WorkspaceEdit();
		edit.replace(openDoc.uri, fullRange, newText);
		await vscode.workspace.applyEdit(edit);
		await openDoc.save();
		return;
	}

	await fs.promises.writeFile(filePath, newText, 'utf8');
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	/** @type {Map<string, NodeJS.Timeout>} */
	const pendingTimers = new Map();
	/** @type {Set<string>} */
	const activePrompts = new Set();
	/** @type {Set<string>} */
	const dismissedKeys = new Set();

	/**
	 * Checks a line for an unconfigured GetStringOrThrow key and prompts the user.
	 * @param {vscode.TextDocument} document
	 * @param {number} lineNumber
	 */
	async function checkLine(document, lineNumber) {
		if (lineNumber < 0 || lineNumber >= document.lineCount) {
			return;
		}

		const lineText = document.lineAt(lineNumber).text;
		const extracted = extractConfigKey(lineText);
		if (!extracted) {
			return;
		}

		const { fullKey, section } = extracted;

		const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
		const projectRoot = await findProjectRootWithAppsettings(
			path.dirname(document.uri.fsPath),
			workspaceFolder ? workspaceFolder.uri.fsPath : undefined
		);
		if (!projectRoot) {
			return;
		}

		const appsettingsPath = path.join(projectRoot, 'appsettings.json');
		const ensurePath = await findEnsureFile(projectRoot);

		let appsettingsText;
		try {
			appsettingsText = await readCurrentText(appsettingsPath);
		} catch {
			return;
		}

		const inAppsettings = hasConfigKeyInAppsettings(appsettingsText, fullKey);
		let inEnsure = true;
		if (ensurePath) {
			try {
				const ensureText = await readCurrentText(ensurePath);
				inEnsure = hasConfigKeyInEnsure(ensureText, fullKey);
			} catch {
				inEnsure = true;
			}
		}

		if (inAppsettings && inEnsure) {
			return;
		}

		const promptId = `${projectRoot.toLowerCase()}::${fullKey}`;
		if (activePrompts.has(promptId) || dismissedKeys.has(promptId)) {
			return;
		}

		activePrompts.add(promptId);
		try {
			const choice = await vscode.window.showInformationMessage(
				`"${fullKey}" is not configured.`,
				'Configure'
			);

			if (choice !== 'Configure') {
				dismissedKeys.add(promptId);
				return;
			}

			const promptMeta = (section && SECTION_PROMPTS[section]) || { label: 'value', placeHolder: 'Enter value' };
			let configValue;
			if (!inAppsettings) {
				configValue = await vscode.window.showInputBox({
					title: `Configure ${fullKey}`,
					prompt: `Enter the ${promptMeta.label} for "${fullKey}"`,
					placeHolder: promptMeta.placeHolder,
					ignoreFocusOut: true,
					validateInput: (val) => (val.trim().length === 0 ? 'Value cannot be empty.' : null),
				});

				if (configValue === undefined) {
					return;
				}
			}

			const updatedTargets = [];

			if (!inAppsettings && configValue !== undefined) {
				const latestAppsettings = await readCurrentText(appsettingsPath);
				const updatedJson = upsertConfigKeyInAppsettings(latestAppsettings, fullKey, configValue);
				await writeUpdatedText(appsettingsPath, updatedJson);
				updatedTargets.push('appsettings.json');
			}

			if (ensurePath && !inEnsure) {
				const latestEnsure = await readCurrentText(ensurePath);
				const { changed, content } = insertConfigKeyInEnsure(latestEnsure, fullKey);
				if (changed) {
					await writeUpdatedText(ensurePath, content);
					updatedTargets.push(path.basename(ensurePath));
				}
			}

			if (updatedTargets.length > 0) {
				vscode.window.setStatusBarMessage(
					`Configured "${fullKey}" in ${updatedTargets.join(' & ')}`,
					4000
				);
			}
		} catch (err) {
			vscode.window.showErrorMessage(
				`Failed to configure "${fullKey}": ${err instanceof Error ? err.message : String(err)}`
			);
		} finally {
			activePrompts.delete(promptId);
		}
	}

	const changeSub = vscode.workspace.onDidChangeTextDocument((event) => {
		const { document, contentChanges } = event;
		if (!document || document.uri.scheme !== 'file' || contentChanges.length === 0) {
			return;
		}

		const filePath = document.uri.fsPath;
		const ext = path.extname(filePath).toLowerCase();
		if (!WATCHED_EXTENSIONS.has(ext)) {
			return;
		}

		if (path.basename(filePath).toLowerCase() === ENSURE_FILE_NAME) {
			return;
		}

		const lastChange = contentChanges[contentChanges.length - 1];
		const lineNumber = lastChange.range.start.line;
		const docKey = filePath.toLowerCase();

		const existingTimer = pendingTimers.get(docKey);
		if (existingTimer) {
			clearTimeout(existingTimer);
		}

		const timer = setTimeout(() => {
			pendingTimers.delete(docKey);
			checkLine(document, lineNumber);
		}, DEBOUNCE_MS);

		pendingTimers.set(docKey, timer);
	});

	context.subscriptions.push(changeSub, {
		dispose() {
			for (const timer of pendingTimers.values()) {
				clearTimeout(timer);
			}
			pendingTimers.clear();
		},
	});
}

function deactivate() {}

module.exports = { activate, deactivate };