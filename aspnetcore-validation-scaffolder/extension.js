const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const {
	isWebSdkCsproj,
	getMissingValidationFiles,
	scaffoldProject
} = require('./scaffolder');

const DISMISSED_STATE_KEY = 'aspnetcoreValidation.dismissedProjects';
const EXCLUDE_GLOB = '**/{bin,obj,node_modules,.git,.vs}/**';
const WATCH_DEBOUNCE_MS = 500;

/** @param {string} filePath */
function normalizeKey(filePath) {
	return path.resolve(filePath).toLowerCase();
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	const templatesDir = path.join(context.extensionPath, 'templates');

	/** @type {Set<string>} */
	const inFlightPrompts = new Set();
	/** @type {Set<string>} */
	const sessionSkipped = new Set();
	/** @type {Map<string, NodeJS.Timeout>} */
	const debounceTimers = new Map();

	/** @returns {Set<string>} */
	function getDismissedSet() {
		const saved = context.workspaceState.get(DISMISSED_STATE_KEY, []);
		return new Set(Array.isArray(saved) ? saved : []);
	}

	/** @param {string} projectKey */
	async function markDismissed(projectKey) {
		const dismissed = getDismissedSet();
		dismissed.add(projectKey);
		await context.workspaceState.update(DISMISSED_STATE_KEY, Array.from(dismissed));
	}

	/**
	 * Reads a .csproj and returns true if it uses Microsoft.NET.Sdk.Web.
	 * @param {string} csprojPath
	 * @returns {Promise<boolean>}
	 */
	async function isWebProject(csprojPath) {
		try {
			const content = await fs.promises.readFile(csprojPath, 'utf8');
			return isWebSdkCsproj(content);
		} catch {
			return false;
		}
	}

	/**
	 * Runs scaffolding for a single project directory and reports the result.
	 * @param {string} csprojPath
	 */
	async function applyScaffolding(csprojPath) {
		const projectDir = path.dirname(csprojPath);
		const projectName = path.basename(csprojPath, '.csproj');

		const result = await scaffoldProject(projectDir, templatesDir, csprojPath);
		const totalFiles =
			result.addedValidationFiles.length +
			result.addedHelperFiles.length +
			result.addedAssetFiles.length;

		if (
			totalFiles === 0 &&
			result.addedPackages.length === 0 &&
			result.programCsStatus === 'unchanged' &&
			!result.layoutUpdated &&
			result.appSettingsStatus === 'unchanged'
		) {
			vscode.window.showInformationMessage(
				`"${projectName}" already has all validation classes, Serilog, and Program.cs wiring.`
			);
			return;
		}

		const parts = [];
		if (result.addedValidationFiles.length > 0) {
			parts.push(`${result.addedValidationFiles.length} validation file(s)`);
		}
		if (result.addedHelperFiles.length > 0) {
			parts.push(`${result.addedHelperFiles.length} helper file(s)`);
		}
		if (result.addedAssetFiles.length > 0) {
			parts.push(`${result.addedAssetFiles.length} asset/config file(s)`);
		}
		if (result.addedPackages.length > 0) {
			parts.push(`${result.addedPackages.length} Serilog package(s)`);
		}
		if (result.programCsStatus !== 'unchanged') {
			parts.push(`Program.cs ${result.programCsStatus}`);
		}
		if (result.appSettingsStatus !== 'unchanged') {
			parts.push(`appsettings.json ${result.appSettingsStatus}`);
		}
		if (result.layoutUpdated) {
			parts.push('_Layout.cshtml updated');
		}

		const action = await vscode.window.showInformationMessage(
			`Added to "${projectName}": ${parts.join(', ')}.`,
			'Open Program.cs'
		);

		if (action === 'Open Program.cs') {
			const programUri = vscode.Uri.file(path.join(projectDir, 'Program.cs'));
			const doc = await vscode.workspace.openTextDocument(programUri);
			await vscode.window.showTextDocument(doc);
		}
	}

	/**
	 * Inspects a .csproj and prompts the user if it is a Web SDK project missing validation classes.
	 * @param {string} csprojPath
	 */
	async function checkAndPrompt(csprojPath) {
		const config = vscode.workspace.getConfiguration('aspnetcoreValidation');
		if (!config.get('autoPrompt', true)) {
			return;
		}

		const key = normalizeKey(csprojPath);
		if (inFlightPrompts.has(key) || sessionSkipped.has(key) || getDismissedSet().has(key)) {
			return;
		}

		if (!(await isWebProject(csprojPath))) {
			return;
		}

		const projectDir = path.dirname(csprojPath);
		const missing = await getMissingValidationFiles(projectDir);
		if (missing.length === 0) {
			return;
		}

		inFlightPrompts.add(key);
		try {
			const projectName = path.basename(csprojPath, '.csproj');
			const choice = await vscode.window.showInformationMessage(
				`ASP.NET Core Web project "${projectName}" is missing ${missing.length} Services/Validation class(es). Add them and wire up Program.cs?`,
				'Add',
				'Not Now',
				"Don't Ask Again"
			);

			if (choice === 'Add') {
				await applyScaffolding(csprojPath);
			} else if (choice === "Don't Ask Again") {
				await markDismissed(key);
			} else {
				sessionSkipped.add(key);
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			vscode.window.showErrorMessage(`Failed to scaffold validation classes: ${message}`);
		} finally {
			inFlightPrompts.delete(key);
		}
	}

	/** @param {vscode.Uri} uri */
	function scheduleCheck(uri) {
		if (!uri || uri.scheme !== 'file') {
			return;
		}
		const fsPath = uri.fsPath;
		const key = normalizeKey(fsPath);
		const existing = debounceTimers.get(key);
		if (existing) {
			clearTimeout(existing);
		}

		const timer = setTimeout(() => {
			debounceTimers.delete(key);
			void checkAndPrompt(fsPath);
		}, WATCH_DEBOUNCE_MS);

		debounceTimers.set(key, timer);
	}

	async function scanWorkspace() {
		const uris = await vscode.workspace.findFiles('**/*.csproj', EXCLUDE_GLOB);
		for (const uri of uris) {
			void checkAndPrompt(uri.fsPath);
		}
	}

	const addCommand = vscode.commands.registerCommand('aspnetcoreValidation.addToProject', async () => {
		const uris = await vscode.workspace.findFiles('**/*.csproj', EXCLUDE_GLOB);
		/** @type {{ label: string, description: string, csprojPath: string }[]} */
		const webProjects = [];

		for (const uri of uris) {
			if (await isWebProject(uri.fsPath)) {
				webProjects.push({
					label: path.basename(uri.fsPath, '.csproj'),
					description: vscode.workspace.asRelativePath(uri.fsPath),
					csprojPath: uri.fsPath
				});
			}
		}

		if (webProjects.length === 0) {
			vscode.window.showInformationMessage('No Microsoft.NET.Sdk.Web projects found in this workspace.');
			return;
		}

		let target = webProjects[0];
		if (webProjects.length > 1) {
			const picked = await vscode.window.showQuickPick(webProjects, {
				placeHolder: 'Select an ASP.NET Core Web project to add Services/Validation to'
			});
			if (!picked) {
				return;
			}
			target = picked;
		}

		try {
			await applyScaffolding(target.csprojPath);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			vscode.window.showErrorMessage(`Failed to scaffold validation classes: ${message}`);
		}
	});

	const resetCommand = vscode.commands.registerCommand('aspnetcoreValidation.resetDismissed', async () => {
		await context.workspaceState.update(DISMISSED_STATE_KEY, []);
		sessionSkipped.clear();
		vscode.window.showInformationMessage('Reset dismissed ASP.NET Core Validation prompts.');
		await scanWorkspace();
	});

	const watcher = vscode.workspace.createFileSystemWatcher('**/*.csproj');
	watcher.onDidCreate(scheduleCheck, null, context.subscriptions);
	watcher.onDidChange(scheduleCheck, null, context.subscriptions);

	context.subscriptions.push(addCommand, resetCommand, watcher, {
		dispose() {
			for (const timer of debounceTimers.values()) {
				clearTimeout(timer);
			}
			debounceTimers.clear();
		}
	});

	void scanWorkspace();
}

function deactivate() {}

module.exports = {
	activate,
	deactivate
};
