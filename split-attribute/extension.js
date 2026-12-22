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

function activate(context) {
    let disposable = vscode.commands.registerCommand('split-attribute.format', function () {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;

        const document = editor.document;
        const selection = editor.selection;
        const line = document.lineAt(selection.active.line);
        const lineText = line.text;
        const cursorChar = selection.active.character;

        // Pulls the exact whitespace currently starting the line
        const baseIndentation = lineText.match(/^\s*/)[0];

        // Regex: handles attribute-names, 'single' or "double" quotes, and the value
        const regex = /([\w-]+)\s*=\s*(['"])(.*?)\2/g;
        let match;
        let found = false;

        while ((match = regex.exec(lineText)) !== null) {
            const start = match.index;
            const end = start + match[0].length;

            if (cursorChar >= start && cursorChar <= end) {
                const attrName = match[1];
                const quote = match[2];
                const content = match[3];

                // Formatting:
                // name=
                // [indent]'
                // [indent][tab]value
                // [indent]'
                const replacement = `${attrName}=\n${baseIndentation}${quote}\n${baseIndentation}\t${content}\n${baseIndentation}${quote}`;

                editor.edit(editBuilder => {
                    const range = new vscode.Range(line.lineNumber, start, line.lineNumber, end);
                    editBuilder.replace(range, replacement);
                });
                found = true;
                break;
            }
        }

        if (!found) {
            vscode.window.setStatusBarMessage('Cursor not inside an attribute.', 3000);
        }
    });

    context.subscriptions.push(disposable);
}

exports.activate = activate;