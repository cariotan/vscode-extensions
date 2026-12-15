const vscode = require('vscode');
const { formatSignatureVertically } = require('./formatter');

function activate(context) {
	const disposable = vscode.commands.registerCommand('extension.formatSignatureVertical', function () {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return;

		const document = editor.document;
		const indentUnit = editor.options.insertSpaces
			? ' '.repeat(Number(editor.options.tabSize) || 4)
			: '\t';

		const edits = [];
		const processedRanges = new Set();

		for (const selection of editor.selections) {
			const startLine = selection.start.line;
			let endLine = selection.end.line;
			if (endLine > startLine && selection.end.character === 0) {
				endLine--;
			}

			const rangeKey = `${startLine}:${endLine}`;
			if (processedRanges.has(rangeKey)) continue;
			processedRanges.add(rangeKey);

			const range = new vscode.Range(
				startLine,
				0,
				endLine,
				document.lineAt(endLine).text.length
			);
			const text = document.getText(range);
			const cursorOffset = document.offsetAt(selection.active) - document.offsetAt(range.start);

			const result = formatSignatureVertically(text, { cursorOffset, indentUnit });
			if (result !== null && result !== text) {
				edits.push({ range, result });
			}
		}

		if (edits.length > 0) {
			editor.edit(editBuilder => {
				for (const { range, result } of edits) {
					editBuilder.replace(range, result);
				}
			});
		}
	});

	context.subscriptions.push(disposable);
}

function deactivate() { }

module.exports = {
	activate,
	deactivate,
};
