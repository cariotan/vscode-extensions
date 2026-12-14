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

		// Add using System.Threading.Tasks; if missing
		const fullText = doc.getText();
		if(!/using\s+System\.Threading\.Tasks;/.test(fullText))
		{
			let insertLine = 0;
			for(let i = 0; i < doc.lineCount; i++)
			{
				const line = doc.lineAt(i).text;
				if(/^using\s+\w/.test(line))
				{
					insertLine = i + 1;
				}
				else if(line.trim() && !line.startsWith('//'))
				{
					break;
				}
			}
			edit.insert(doc.uri, new vscode.Position(insertLine, 0), 'using System.Threading.Tasks;\n');
		}

		await vscode.workspace.applyEdit(edit);
		vscode.window.showInformationMessage(`Converted '${result.methodName}' to async successfully!`);
	});

	context.subscriptions.push(disposable);
}

function deactivate() { }

module.exports = { activate, deactivate, findEnclosingMethod, buildAsyncSignature };