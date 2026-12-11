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
