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
const {
	extractAllConfigKeys,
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

/**
 * Returns true if the document is a watched .cshtml or .cs file (excluding EnsureAppsettingConfigured.cs).
 * @param {vscode.TextDocument} document
 * @returns {boolean}
 */
function isWatchedDocument(document) {
	if (!document || document.uri.scheme !== 'file') {
		return false;
	}
	const filePath = document.uri.fsPath;
	const ext = path.extname(filePath).toLowerCase();
	if (!WATCHED_EXTENSIONS.has(ext)) {
		return false;
	}
	if (path.basename(filePath).toLowerCase() === ENSURE_FILE_NAME) {
		return false;
	}
	return true;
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
	 * Scans a document for unconfigured GetStringOrThrow keys and prompts the user.
	 * @param {vscode.TextDocument} document
	 */
	async function checkDocument(document) {
		if (!isWatchedDocument(document) || document.isClosed) {
			return;
		}

		const keys = extractAllConfigKeys(document.getText());
		if (keys.length === 0) {
			return;
		}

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

		for (const { fullKey, section } of keys) {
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
				continue;
			}

			const promptId = `${projectRoot.toLowerCase()}::${fullKey}`;
			if (activePrompts.has(promptId) || dismissedKeys.has(promptId)) {
				continue;
			}

			activePrompts.add(promptId);
			try {
				const choice = await vscode.window.showInformationMessage(
					`"${fullKey}" is not configured.`,
					'Configure'
				);

				if (choice !== 'Configure') {
					dismissedKeys.add(promptId);
					continue;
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
						continue;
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
	}

	const changeSub = vscode.workspace.onDidChangeTextDocument((event) => {
		const { document, contentChanges } = event;
		if (!isWatchedDocument(document) || contentChanges.length === 0) {
			return;
		}

		const docKey = document.uri.fsPath.toLowerCase();
		const existingTimer = pendingTimers.get(docKey);
		if (existingTimer) {
			clearTimeout(existingTimer);
		}

		const timer = setTimeout(() => {
			pendingTimers.delete(docKey);
			checkDocument(document);
		}, DEBOUNCE_MS);

		pendingTimers.set(docKey, timer);
	});

	const saveSub = vscode.workspace.onDidSaveTextDocument((document) => {
		if (!isWatchedDocument(document)) {
			return;
		}
		const docKey = document.uri.fsPath.toLowerCase();
		const existingTimer = pendingTimers.get(docKey);
		if (existingTimer) {
			clearTimeout(existingTimer);
			pendingTimers.delete(docKey);
		}
		checkDocument(document);
	});

	context.subscriptions.push(changeSub, saveSub, {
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