const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const {
	isWebSdkCsproj,
	hasLayoutFile,
	scaffoldProject
} = require('./scaffolder');

const EXCLUDE_GLOB = '**/{bin,obj,node_modules,.git,.vs}/**';

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	const templatesDir = path.join(context.extensionPath, 'templates');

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
	 * @param {string} projectDir
	 * @param {string} [csprojPath]
	 */
	async function applyScaffolding(projectDir, csprojPath) {
		const projectName = csprojPath
			? path.basename(csprojPath, '.csproj')
			: path.basename(projectDir);

		/** @type {'Views' | 'Pages' | null} */
		let createLayoutIn = null;
		if (!hasLayoutFile(projectDir)) {
			const picked = await vscode.window.showQuickPick(
				[
					{
						label: 'Razor Pages',
						description: 'AddRazorPages() + Pages (_Layout, _ViewStart, _ViewImports)',
						value: /** @type {'Pages'} */ ('Pages')
					},
					{
						label: 'Controllers / Views',
						description: 'AddControllersWithViews() + Views (_Layout, _ViewStart, _ViewImports)',
						value: /** @type {'Views'} */ ('Views')
					}
				],
				{
					placeHolder: 'No _Layout.cshtml found. Is this project using Razor Pages or Controllers/Views? (Esc to skip)'
				}
			);
			createLayoutIn = picked ? picked.value : null;
		}

		const result = await scaffoldProject(projectDir, templatesDir, csprojPath, { createLayoutIn });
		const totalFiles =
			result.addedValidationFiles.length +
			result.addedHelperFiles.length +
			result.addedAssetFiles.length;

		if (
			totalFiles === 0 &&
			result.addedPackages.length === 0 &&
			result.csprojStatus === 'unchanged' &&
			result.programCsStatus === 'unchanged' &&
			result.layoutStatus === 'unchanged' &&
			result.viewStartStatus === 'unchanged' &&
			result.viewImportsStatus === 'unchanged' &&
			result.editorTemplateStatus === 'unchanged' &&
			result.appSettingsStatus === 'unchanged' &&
			result.launchSettingsStatus === 'unchanged'
		) {
			vscode.window.showInformationMessage(
				`"${projectName}" already has all validation classes, Serilog, and Program.cs wiring.`
			);
			return;
		}

		const parts = [];
		if (result.csprojStatus === 'created') {
			parts.push(`${projectName}.csproj created`);
		}
		if (result.addedValidationFiles.length > 0) {
			parts.push(`${result.addedValidationFiles.length} validation file(s)`);
		}
		if (result.addedHelperFiles.length > 0) {
			parts.push(`${result.addedHelperFiles.length} helper file(s)`);
		}
		if (result.addedAssetFiles.length > 0) {
			parts.push(`${result.addedAssetFiles.length} asset/config file(s)`);
		}
		if (result.csprojStatus !== 'created' && result.addedPackages.length > 0) {
			parts.push(`${result.addedPackages.length} Serilog package(s)`);
		}
		if (result.programCsStatus !== 'unchanged') {
			parts.push(`Program.cs ${result.programCsStatus}`);
		}
		if (result.appSettingsStatus !== 'unchanged') {
			parts.push(`appsettings.json ${result.appSettingsStatus}`);
		}
		if (result.layoutStatus !== 'unchanged') {
			parts.push(`_Layout.cshtml ${result.layoutStatus}`);
		}
		if (result.viewStartStatus !== 'unchanged') {
			parts.push(`_ViewStart.cshtml ${result.viewStartStatus}`);
		}
		if (result.viewImportsStatus !== 'unchanged') {
			parts.push(`_ViewImports.cshtml ${result.viewImportsStatus}`);
		}
		if (result.editorTemplateStatus !== 'unchanged') {
			parts.push(`EditorTemplates/Object.cshtml ${result.editorTemplateStatus}`);
		}
		if (result.launchSettingsStatus !== 'unchanged') {
			parts.push(`launchSettings.json ${result.launchSettingsStatus}`);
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

		/** @type {string} */
		let targetDir;
		/** @type {string | undefined} */
		let targetCsproj;

		if (webProjects.length > 0) {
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
			targetDir = path.dirname(target.csprojPath);
			targetCsproj = target.csprojPath;
		} else {
			const folders = vscode.workspace.workspaceFolders;
			if (!folders || folders.length === 0) {
				vscode.window.showInformationMessage('No workspace folder is open.');
				return;
			}

			let targetFolder = folders[0];
			if (folders.length > 1) {
				const picked = await vscode.window.showQuickPick(
					folders.map((folder) => ({
						label: folder.name,
						description: folder.uri.fsPath,
						folder
					})),
					{
						placeHolder: 'Select a workspace folder to scaffold the ASP.NET Core project into'
					}
				);
				if (!picked) {
					return;
				}
				targetFolder = picked.folder;
			}
			targetDir = targetFolder.uri.fsPath;
			const defaultProjectName = path.basename(targetDir);
			const enteredName = await vscode.window.showInputBox({
				prompt: 'No .csproj found. Enter a name for the new project',
				value: defaultProjectName,
				placeHolder: 'e.g. MyWebApp',
				validateInput: (value) => {
					const trimmed = value.trim().replace(/\.csproj$/i, '');
					if (!trimmed) {
						return 'Project name cannot be empty.';
					}
					if (/[<>:"/\\|?*]/.test(trimmed)) {
						return 'Project name contains invalid filename characters.';
					}
					return null;
				}
			});
			if (enteredName === undefined) {
				return;
			}
			const cleanName = enteredName.trim().replace(/\.csproj$/i, '');
			targetCsproj = path.join(targetDir, `${cleanName}.csproj`);
		}

		try {
			await applyScaffolding(targetDir, targetCsproj);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			vscode.window.showErrorMessage(`Failed to scaffold validation classes: ${message}`);
		}
	});

	context.subscriptions.push(addCommand);
}

function deactivate() {}

module.exports = {
	activate,
	deactivate
};
