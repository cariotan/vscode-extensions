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

const IGNORED_DIRS = new Set(['bin', 'obj', '.git', '.vs', 'node_modules']);
const WATCHED_EXTENSIONS = new Set(['.cs', '.cshtml']);
const DEBOUNCE_MS = 200;

/** @param {string} filePath */
function isIgnoredPath(filePath) {
	const segments = path.normalize(filePath).split(path.sep);
	return segments.some((seg) => IGNORED_DIRS.has(seg.toLowerCase()));
}

/**
 * Walks up from startDir to stopDir and returns any *.csproj files
 * found in the nearest directory that contains one.
 * @param {string} startDir
 * @param {string | undefined} stopDir
 * @returns {Promise<string[]>}
 */
async function findNearestCsproj(startDir, stopDir) {
	let dir = path.resolve(startDir);
	const root = stopDir ? path.resolve(stopDir) : path.parse(dir).root;

	while (true) {
		try {
			const entries = await fs.promises.readdir(dir, { withFileTypes: true });
			const csprojs = entries
				.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.csproj'))
				.map((e) => path.join(dir, e.name));

			if (csprojs.length > 0) {
				return csprojs;
			}
		} catch {
			// Directory may have been deleted; keep walking up.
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

	return [];
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	/** @type {Map<string, NodeJS.Timeout>} */
	const pending = new Map();

	/** @param {string} csprojPath */
	function scheduleTouch(csprojPath) {
		const key = csprojPath.toLowerCase();
		const existing = pending.get(key);
		if (existing) {
			clearTimeout(existing);
		}

		const timer = setTimeout(async () => {
			pending.delete(key);
			try {
				const now = new Date();
				await fs.promises.utimes(csprojPath, now, now);
			} catch {
				// Ignore transient locks or missing files.
			}
		}, DEBOUNCE_MS);

		pending.set(key, timer);
	}

	/** @param {vscode.Uri} uri */
	async function handleCsUri(uri) {
		if (!uri || uri.scheme !== 'file') {
			return;
		}

		const filePath = uri.fsPath;
		const ext = path.extname(filePath).toLowerCase();
		if (!WATCHED_EXTENSIONS.has(ext) || isIgnoredPath(filePath)) {
			return;
		}

		const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
		const csprojs = await findNearestCsproj(
			path.dirname(filePath),
			workspaceFolder ? workspaceFolder.uri.fsPath : undefined
		);

		for (const csproj of csprojs) {
			scheduleTouch(csproj);
		}
	}

	const watcher = vscode.workspace.createFileSystemWatcher('**/*.{cs,cshtml}');
	watcher.onDidCreate(handleCsUri, null, context.subscriptions);
	watcher.onDidDelete(handleCsUri, null, context.subscriptions);

	const renameSub = vscode.workspace.onDidRenameFiles((event) => {
		for (const { oldUri, newUri } of event.files) {
			handleCsUri(oldUri);
			handleCsUri(newUri);
		}
	});

	context.subscriptions.push(watcher, renameSub, {
		dispose() {
			for (const timer of pending.values()) {
				clearTimeout(timer);
			}
			pending.clear();
		},
	});
}

function deactivate() {}

module.exports = { activate, deactivate };
