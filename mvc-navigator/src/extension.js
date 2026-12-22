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

'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { parseCursorContext } = require('./contextParser');
const { MvcIndex } = require('./controllerIndex');
const { resolveTargets } = require('./resolver');

const EXCLUDE_GLOB = '{**/bin/**,**/obj/**,**/node_modules/**,**/.git/**,**/vscode-mvc-navigator/**}';
const EXCLUDE_PATH_REGEX = /[\\/](?:bin|obj|node_modules|\.git|vscode-mvc-navigator)[\\/]/i;

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
	const index = new MvcIndex();
	let initialIndexPromise = buildFullIndex(index);

	// Keep index up to date on file changes
	const csWatcher = vscode.workspace.createFileSystemWatcher('**/*.cs');
	const cshtmlWatcher = vscode.workspace.createFileSystemWatcher('**/*.cshtml');

	const handleCsUpsert = async (uri) => {
		if (!uri || uri.scheme !== 'file' || isExcludedPath(uri.fsPath)) {
			return;
		}
		try {
			const text = await readFileText(uri);
			index.indexCSharpFile(uri.fsPath, text);
		} catch {
			// File may have been deleted mid-read
		}
	};

	const handleCshtmlUpsert = (uri) => {
		if (!uri || uri.scheme !== 'file' || isExcludedPath(uri.fsPath)) {
			return;
		}
		index.indexViewFile(uri.fsPath);
	};

	const handleDelete = (uri) => {
		if (!uri || uri.scheme !== 'file') {
			return;
		}
		index.removeFile(uri.fsPath);
	};

	csWatcher.onDidCreate(handleCsUpsert);
	csWatcher.onDidChange(handleCsUpsert);
	csWatcher.onDidDelete(handleDelete);

	cshtmlWatcher.onDidCreate(handleCshtmlUpsert);
	cshtmlWatcher.onDidChange(handleCshtmlUpsert);
	cshtmlWatcher.onDidDelete(handleDelete);

	// FileSystemWatcher does not reliably emit per-child events when a folder is moved/renamed/deleted
	const renameListener = vscode.workspace.onDidRenameFiles(async (e) => {
		for (const { oldUri, newUri } of e.files) {
			if (oldUri && oldUri.scheme === 'file') {
				index.removePathPrefix(oldUri.fsPath);
			}
			if (!newUri || newUri.scheme !== 'file' || isExcludedPath(newUri.fsPath)) {
				continue;
			}
			try {
				const stat = await fs.promises.stat(newUri.fsPath);
				if (stat.isDirectory()) {
					const [csUris, cshtmlUris] = await Promise.all([
						vscode.workspace.findFiles(new vscode.RelativePattern(newUri, '**/*.cs'), EXCLUDE_GLOB),
						vscode.workspace.findFiles(new vscode.RelativePattern(newUri, '**/*.cshtml'), EXCLUDE_GLOB)
					]);
					for (const uri of cshtmlUris) {
						handleCshtmlUpsert(uri);
					}
					await Promise.all(csUris.map(handleCsUpsert));
				} else {
					const ext = path.extname(newUri.fsPath).toLowerCase();
					if (ext === '.cs') {
						await handleCsUpsert(newUri);
					} else if (ext === '.cshtml') {
						handleCshtmlUpsert(newUri);
					}
				}
			} catch {
				// Path may have been removed mid-rename
			}
		}
	});

	const deleteListener = vscode.workspace.onDidDeleteFiles((e) => {
		for (const uri of e.files) {
			if (uri && uri.scheme === 'file') {
				index.removePathPrefix(uri.fsPath);
			}
		}
	});

	// Also refresh immediately when a document is saved in VS Code
	const saveListener = vscode.workspace.onDidSaveTextDocument((doc) => {
		if (doc.uri.scheme !== 'file' || isExcludedPath(doc.uri.fsPath)) {
			return;
		}
		const ext = path.extname(doc.uri.fsPath).toLowerCase();
		if (ext === '.cs') {
			index.indexCSharpFile(doc.uri.fsPath, doc.getText());
		} else if (ext === '.cshtml') {
			index.indexViewFile(doc.uri.fsPath);
		}
	});

	// Refresh open dirty .cs documents on demand before resolving
	const ensureReadyAndFresh = async (document) => {
		await initialIndexPromise;
		for (const openDoc of vscode.workspace.textDocuments) {
			if (
				openDoc.isDirty &&
				openDoc.uri.scheme === 'file' &&
				!isExcludedPath(openDoc.uri.fsPath) &&
				path.extname(openDoc.uri.fsPath).toLowerCase() === '.cs'
			) {
				index.indexCSharpFile(openDoc.uri.fsPath, openDoc.getText());
			}
		}
		if (document && document.uri.scheme === 'file' && path.extname(document.uri.fsPath).toLowerCase() === '.cs') {
			index.indexCSharpFile(document.uri.fsPath, document.getText());
		}
	};

	// Track whether cursor is currently inside a recognized MVC string
	// so our F12 keybinding ONLY activates inside MVC strings (leaving normal F12 untouched everywhere else,
	// and preventing Roslyn's String.cs definition from popping up in Peek Definition).
	let lastInMvcString = null;
	const updateMvcContextKey = (editor) => {
		let inMvcString = false;
		if (editor && editor.document && editor.document.uri.scheme === 'file') {
			const filePath = editor.document.uri.fsPath;
			const ext = path.extname(filePath).toLowerCase();
			if (ext === '.cs' || ext === '.cshtml') {
				const text = editor.document.getText();
				const offset = editor.document.offsetAt(editor.selection.active);
				inMvcString = parseCursorContext(text, offset, filePath) !== null;
			}
		}
		if (inMvcString !== lastInMvcString) {
			lastInMvcString = inMvcString;
			vscode.commands.executeCommand('setContext', 'mvcNavigator.inMvcString', inMvcString);
		}
	};

	updateMvcContextKey(vscode.window.activeTextEditor);

	const selectionListener = vscode.window.onDidChangeTextEditorSelection((e) => {
		updateMvcContextKey(e.textEditor);
	});
	const activeEditorListener = vscode.window.onDidChangeActiveTextEditor((editor) => {
		updateMvcContextKey(editor);
	});
	const docChangeListener = vscode.workspace.onDidChangeTextDocument((e) => {
		const active = vscode.window.activeTextEditor;
		if (active && active.document === e.document) {
			updateMvcContextKey(active);
		}
	});

	/**
	 * Shared navigation runner. Returns true if an MVC target was resolved and handled.
	 */
	const runMvcNavigation = async (editor, showStatusMessages) => {
		if (!editor) {
			return false;
		}

		const document = editor.document;
		const filePath = document.uri.fsPath;
		const ext = path.extname(filePath).toLowerCase();
		if (ext !== '.cs' && ext !== '.cshtml') {
			if (showStatusMessages) {
				vscode.window.setStatusBarMessage('MVC Navigator: Only .cs and .cshtml files are supported.', 3000);
			}
			return false;
		}

		const text = document.getText();
		const offset = document.offsetAt(editor.selection.active);
		const ctx = parseCursorContext(text, offset, filePath);

		if (!ctx) {
			if (showStatusMessages) {
				vscode.window.setStatusBarMessage(
					'MVC Navigator: Cursor is not inside a recognized MVC or Razor Pages string.',
					3000
				);
			}
			return false;
		}

		await ensureReadyAndFresh(document);
		let targets = resolveTargets(ctx, filePath, text, offset, index);
		if (targets.length === 0 && (ctx.kind === 'page' || ctx.kind === 'view')) {
			await refreshCshtmlIndex(index);
			targets = resolveTargets(ctx, filePath, text, offset, index);
		}

		if (targets.length === 0) {
			if (showStatusMessages) {
				const name = getContextDisplayName(ctx);
				vscode.window.setStatusBarMessage(`MVC Navigator: No matching target found for "${name}".`, 3000);
			}
			return false;
		}

		if (targets.length === 1) {
			await navigateToTarget(targets[0]);
			return true;
		}

		// Multiple candidates -> show Quick Pick
		const picked = await vscode.window.showQuickPick(
			targets.map((t) => ({
				label: t.label,
				description: t.detail,
				detail: `${vscode.workspace.asRelativePath(t.filePath)}:${t.line + 1}`,
				target: t
			})),
			{
				placeHolder: `Select target for "${getContextDisplayName(ctx)}"`
			}
		);

		if (picked) {
			await navigateToTarget(picked.target);
		}
		return true;
	};

	// 1. Explicit Command: mvcNavigator.goToAction
	const goToActionCmd = vscode.commands.registerCommand('mvcNavigator.goToAction', async () => {
		await runMvcNavigation(vscode.window.activeTextEditor, true);
	});

	// 1b. Smart F12 Command (only bound when mvcNavigator.inMvcString is true):
	// Jumps straight to the MVC target without Roslyn's String.cs popping up;
	// if no MVC target resolves, falls back to normal Go to Definition.
	const goToActionOrFallbackCmd = vscode.commands.registerCommand('mvcNavigator.goToActionOrFallback', async () => {
		const handled = await runMvcNavigation(vscode.window.activeTextEditor, false);
		if (!handled) {
			await vscode.commands.executeCommand('editor.action.revealDefinition');
		}
	});

	// 2. Non-overriding F12 / Ctrl+Click DefinitionProvider
	// Returns undefined whenever the cursor is not inside a recognized MVC string,
	// so built-in C# / Razor Go to Definition continues to work untouched.
	const definitionProvider = vscode.languages.registerDefinitionProvider(
		[
			{ scheme: 'file', pattern: '**/*.cs' },
			{ scheme: 'file', pattern: '**/*.cshtml' }
		],
		{
			async provideDefinition(document, position, token) {
				const enabled = vscode.workspace
					.getConfiguration('mvcNavigator')
					.get('enableDefinitionProvider', true);
				if (!enabled) {
					return undefined;
				}

				const filePath = document.uri.fsPath;
				const text = document.getText();
				const offset = document.offsetAt(position);
				const ctx = parseCursorContext(text, offset, filePath);
				if (!ctx || token.isCancellationRequested) {
					return undefined;
				}

				await ensureReadyAndFresh(document);
				if (token.isCancellationRequested) {
					return undefined;
				}

				let targets = resolveTargets(ctx, filePath, text, offset, index);
				if (targets.length === 0 && (ctx.kind === 'page' || ctx.kind === 'view')) {
					await refreshCshtmlIndex(index);
					if (token.isCancellationRequested) {
						return undefined;
					}
					targets = resolveTargets(ctx, filePath, text, offset, index);
				}
				if (targets.length === 0) {
					return undefined;
				}

				const originSelectionRange = new vscode.Range(
					document.positionAt(ctx.originRange.start),
					document.positionAt(ctx.originRange.end)
				);

				return targets.map((t) => {
					const targetUri = vscode.Uri.file(t.filePath);
					const targetPos = new vscode.Position(t.line, t.col);
					const targetRange = new vscode.Range(targetPos, targetPos);
					return {
						originSelectionRange,
						targetUri,
						targetRange,
						targetSelectionRange: targetRange
					};
				});
			}
		}
	);

	// Rebuild index if workspace folders change
	const workspaceListener = vscode.workspace.onDidChangeWorkspaceFolders(() => {
		index.clear();
		initialIndexPromise = buildFullIndex(index);
	});

	context.subscriptions.push(
		csWatcher,
		cshtmlWatcher,
		renameListener,
		deleteListener,
		saveListener,
		selectionListener,
		activeEditorListener,
		docChangeListener,
		goToActionCmd,
		goToActionOrFallbackCmd,
		definitionProvider,
		workspaceListener
	);
}

async function buildFullIndex(index) {
	const [csUris, cshtmlUris] = await Promise.all([
		vscode.workspace.findFiles('**/*.cs', EXCLUDE_GLOB),
		vscode.workspace.findFiles('**/*.cshtml', EXCLUDE_GLOB)
	]);

	for (const uri of cshtmlUris) {
		if (!isExcludedPath(uri.fsPath)) {
			index.indexViewFile(uri.fsPath);
		}
	}

	// Read .cs files in parallel batches
	const batchSize = 32;
	for (let i = 0; i < csUris.length; i += batchSize) {
		const batch = csUris.slice(i, i + batchSize);
		await Promise.all(
			batch.map(async (uri) => {
				if (isExcludedPath(uri.fsPath)) {
					return;
				}
				try {
					const text = await readFileText(uri);
					index.indexCSharpFile(uri.fsPath, text);
				} catch {
					// Ignore unreadable files
				}
			})
		);
	}
}

async function refreshCshtmlIndex(index) {
	const cshtmlUris = await vscode.workspace.findFiles('**/*.cshtml', EXCLUDE_GLOB);
	index.clearViewsAndPages();
	for (const uri of cshtmlUris) {
		if (!isExcludedPath(uri.fsPath)) {
			index.indexViewFile(uri.fsPath);
		}
	}
}

async function readFileText(uri) {
	const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === uri.fsPath);
	if (openDoc) {
		return openDoc.getText();
	}
	return fs.promises.readFile(uri.fsPath, 'utf8');
}

function getContextDisplayName(ctx) {
	if (ctx.kind === 'view') {
		return ctx.viewName;
	}
	if (ctx.kind === 'page') {
		return ctx.pageName || ctx.handlerName;
	}
	return ctx.actionName;
}

function isExcludedPath(fsPath) {
	return EXCLUDE_PATH_REGEX.test(fsPath);
}

async function navigateToTarget(target) {
	const uri = vscode.Uri.file(target.filePath);
	const doc = await vscode.workspace.openTextDocument(uri);
	const editor = await vscode.window.showTextDocument(doc);
	const pos = new vscode.Position(target.line, target.col);
	editor.selection = new vscode.Selection(pos, pos);
	editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
}

function deactivate() {}

module.exports = {
	activate,
	deactivate
};
