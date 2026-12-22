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

const forbiddenReturnTypes = [
	'class', 'struct', 'record', 'interface', 'enum', 'namespace', 'delegate',
	'public', 'private', 'protected', 'internal', 'file',
	'static', 'virtual', 'override', 'abstract', 'sealed', 'unsafe', 'extern', 'new', 'partial', 'readonly', 'async', 'ref',
	'await', 'return', 'if', 'while', 'for', 'foreach', 'using', 'throw', 'try', 'catch', 'finally',
	'else', 'switch', 'lock', 'fixed', 'checked', 'unchecked', 'yield', 'case', 'var', 'typeof', 'nameof', 'sizeof', 'default', 'where'
].join('|');

const modifierKeywords = '(?:public|private|protected|internal|file|static|virtual|override|abstract|sealed|unsafe|extern|new|partial|readonly|async|ref)';

// Robust C# method detection regex
const methodRegex = new RegExp(
	'^(\\s*)' +                                                                                   // 1. Indentation
	`((?:${modifierKeywords}\\s+)*)` +                                                            // 2. Modifiers (with trailing space)
	`(?!(?:${forbiddenReturnTypes})\\b)` +                                                       // Avoid non-return-type keywords
	'((?:\\([^()]+\\)|[\\w.?]+(?:<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>)?(?:\\[\\])*\\??))\\s+' +     // 3. Return type
	'([\\w]+(?:<[^>]+>)?)\\s*' +                                                                  // 4. Method name
	'(\\()'                                                                                       // 5. Opening parenthesis
);

function stripStringsAndComments(line)
{
	let result = '';
	let inString = false;
	let inChar = false;
	let isVerbatim = false;

	for(let i = 0; i < line.length; i++)
	{
		const ch = line[i];
		const next = line[i + 1];

		if(!inString && !inChar)
		{
			if(ch === '/' && next === '/')
			{
				break;
			}
			if(ch === '@' && next === '"')
			{
				inString = true;
				isVerbatim = true;
				i++;
				continue;
			}
			if(ch === '"')
			{
				inString = true;
				isVerbatim = false;
				continue;
			}
			if(ch === '\'')
			{
				inChar = true;
				continue;
			}
			result += ch;
		}
		else if(inString)
		{
			if(isVerbatim)
			{
				if(ch === '"' && next === '"')
				{
					i++;
				}
				else if(ch === '"')
				{
					inString = false;
					isVerbatim = false;
				}
			}
			else
			{
				if(ch === '\\')
				{
					i++;
				}
				else if(ch === '"')
				{
					inString = false;
				}
			}
		}
		else if(inChar)
		{
			if(ch === '\\')
			{
				i++;
			}
			else if(ch === '\'')
			{
				inChar = false;
			}
		}
	}

	return result;
}

function findEnclosingMethod(lines, cursorLine)
{
	let depth = 0;
	let minDepth = 0;
	let canMatch = true;

	for(let i = cursorLine; i >= 0; i--)
	{
		const lineText = lines[i];
		const trimmed = lineText.trim();

		if(i < cursorLine)
		{
			const codeOnly = stripStringsAndComments(lineText);
			for(let j = codeOnly.length - 1; j >= 0; j--)
			{
				const ch = codeOnly[j];
				if(ch === '}')
				{
					depth++;
					canMatch = false;
				}
				else if(ch === '{')
				{
					depth--;
					if(depth < minDepth)
					{
						minDepth = depth;
						canMatch = true;
					}
				}
			}
		}

		// Skip empty lines, comments, standalone braces
		if(!trimmed || trimmed.startsWith('//') || trimmed === '}' || trimmed === '{')
		{
			continue;
		}

		if(!canMatch)
		{
			continue;
		}

		const match = lineText.match(methodRegex);
		if(match)
		{
			// Extra guard: skip property accessors
			if(/\b(get|set|init)\b/.test(lineText) && lineText.includes('{'))
			{
				continue;
			}

			return { lineNumber: i, match };
		}
	}

	return null;
}

function buildAsyncSignature(originalLine, match)
{
	const [fullMatch, indent, modifiersRaw, returnTypeRaw, methodName] = match;
	const modifiers = modifiersRaw.trim() ? modifiersRaw.trim().split(/\s+/) : [];

	if(modifiers.includes('async'))
	{
		return { alreadyAsync: true, methodName };
	}

	modifiers.push('async');

	const cleanReturnType = returnTypeRaw.trim();
	const isAlreadyTask = /^(?:System\.Threading\.Tasks\.)?(?:Value)?Task(?:<.*>)?$/.test(cleanReturnType);
	const newReturnType = cleanReturnType === 'void'
		? 'Task'
		: (isAlreadyTask ? cleanReturnType : `Task<${cleanReturnType}>`);

	const restOfSignature = originalLine.substring(fullMatch.length - 1);
	const modifierString = modifiers.join(' ') + ' ';

	return {
		alreadyAsync: false,
		methodName,
		newSignature: `${indent}${modifierString}${newReturnType} ${methodName}${restOfSignature}`
	};
}

function activate(context)
{
	let disposable = vscode.commands.registerCommand('extension.convertToAsync', async function ()
	{
		const editor = vscode.window.activeTextEditor;
		if(!editor)
		{
			vscode.window.showInformationMessage('No active editor.');
			return;
		}

		const doc = editor.document;
		const cursorLine = editor.selection.active.line;
		const lines = [];
		for(let i = 0; i < doc.lineCount; i++)
		{
			lines.push(doc.lineAt(i).text);
		}

		const found = findEnclosingMethod(lines, cursorLine);
		if(!found)
		{
			vscode.window.showInformationMessage('No valid C# method found above cursor.');
			return;
		}

		const { lineNumber: methodLineNumber, match: capturedGroups } = found;
		const originalLine = doc.lineAt(methodLineNumber).text;
		const result = buildAsyncSignature(originalLine, capturedGroups);

		if(result.alreadyAsync)
		{
			vscode.window.showInformationMessage(`'${result.methodName}' is already async.`);
			return;
		}

		// Apply edits
		const edit = new vscode.WorkspaceEdit();
		const lineRange = doc.lineAt(methodLineNumber).range;
		edit.replace(doc.uri, lineRange, result.newSignature);

		await vscode.workspace.applyEdit(edit);
		vscode.window.showInformationMessage(`Converted '${result.methodName}' to async successfully!`);
	});

	context.subscriptions.push(disposable);
}

function deactivate() { }

module.exports = { activate, deactivate, findEnclosingMethod, buildAsyncSignature };