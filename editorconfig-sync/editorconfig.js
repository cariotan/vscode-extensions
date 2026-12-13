const DEFAULT_PREAMBLE = [
	{ key: 'root', value: 'true' },
];

const DEFAULT_SECTIONS = [
	{
		header: '[*]',
		properties: [
			{ key: 'indent_style', value: 'tab' },
			{ key: 'indent_size', value: '1' },
			{ key: 'quote_type', value: 'single' },
			{ key: 'insert_final_newline', value: 'false' },
			{ key: 'max_line_length', value: '9999' },
		],
	},
	{
		header: '[*.cs]',
		properties: [
			{ key: 'dotnet_diagnostic.IDE0051.severity', value: 'warning' },
			{ key: 'dotnet_diagnostic.CA1050.severity', value: 'none' },
			{ key: 'dotnet_diagnostic.IDE0017.severity', value: 'none' },
			{ key: 'dotnet_diagnostic.IDE0044.severity', value: 'none' },
			{ key: 'dotnet_diagnostic.CS1998.severity', value: 'none' },
			{ key: 'dotnet_diagnostic.IDE0130.severity', value: 'none' },
			{ key: 'dotnet_diagnostic.IDE0305.severity', value: 'none' },
			{ key: 'csharp_space_after_keywords_in_control_flow_statements', value: 'false' },
		],
	},
];

/**
 * Builds the exact default .editorconfig content.
 * @param {string} [eol]
 * @returns {string}
 */
function buildDefaultContent(eol = '\r\n') {
	const lines = [];

	for (const prop of DEFAULT_PREAMBLE) {
		lines.push(`${prop.key} = ${prop.value}`);
	}

	for (const section of DEFAULT_SECTIONS) {
		lines.push('');
		lines.push(section.header);
		for (const prop of section.properties) {
			lines.push(`${prop.key} = ${prop.value}`);
		}
	}

	return lines.join(eol);
}

/**
 * Extracts a property key (lowercased) from an .editorconfig line, or null if not a property line.
 * @param {string} line
 * @returns {string | null}
 */
function parsePropertyKey(line) {
	const trimmed = line.trim();
	if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
		return null;
	}
	const eqIndex = trimmed.indexOf('=');
	if (eqIndex <= 0) {
		return null;
	}
	return trimmed.slice(0, eqIndex).trim().toLowerCase();
}

/**
 * Finds the index of the last non-blank line in an array of lines, or -1 if all blank.
 * @param {string[]} lines
 * @returns {number}
 */
function lastNonBlankIndex(lines) {
	for (let i = lines.length - 1; i >= 0; i--) {
		if (lines[i].trim() !== '') {
			return i;
		}
	}
	return -1;
}

/**
 * Merges any missing default properties into an existing .editorconfig file's contents.
 * Existing properties, values, comments, extra sections, and line endings are preserved.
 * @param {string} existingText
 * @returns {{ content: string, missingCount: number, missingKeys: string[] }}
 */
function mergeEditorConfig(existingText) {
	const hasBom = existingText.startsWith('\uFEFF');
	const body = hasBom ? existingText.slice(1) : existingText;

	const eol = body.includes('\r\n') ? '\r\n' : (body.includes('\n') ? '\n' : '\r\n');

	if (body.trim() === '') {
		const missingKeys = [
			...DEFAULT_PREAMBLE.map((p) => p.key),
			...DEFAULT_SECTIONS.flatMap((s) => s.properties.map((p) => `${s.header} ${p.key}`)),
		];
		return {
			content: (hasBom ? '\uFEFF' : '') + buildDefaultContent(eol),
			missingCount: missingKeys.length,
			missingKeys,
		};
	}

	const hasTrailingNewline = /\r?\n$/.test(body);
	const rawLines = body.split(/\r?\n/);
	if (hasTrailingNewline) {
		rawLines.pop();
	}

	/** @type {{ header: string | null, lines: string[] }[]} */
	const blocks = [{ header: null, lines: [] }];

	for (const line of rawLines) {
		const trimmed = line.trim();
		if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
			blocks.push({ header: trimmed, lines: [line] });
		} else {
			blocks[blocks.length - 1].lines.push(line);
		}
	}

	const preambleKeys = new Set();
	for (const line of blocks[0].lines) {
		const key = parsePropertyKey(line);
		if (key) {
			preambleKeys.add(key);
		}
	}

	/** @type {Map<string, Set<string>>} */
	const sectionKeys = new Map();
	for (let i = 1; i < blocks.length; i++) {
		const block = blocks[i];
		if (!sectionKeys.has(block.header)) {
			sectionKeys.set(block.header, new Set());
		}
		const keys = sectionKeys.get(block.header);
		for (const line of block.lines) {
			const key = parsePropertyKey(line);
			if (key) {
				keys.add(key);
			}
		}
	}

	/** @type {string[]} */
	const missingKeys = [];

	// 1. Merge missing preamble properties
	const missingPreamble = DEFAULT_PREAMBLE.filter((p) => !preambleKeys.has(p.key.toLowerCase()));
	if (missingPreamble.length > 0) {
		const toInsert = missingPreamble.map((p) => `${p.key} = ${p.value}`);
		for (const p of missingPreamble) {
			missingKeys.push(p.key);
		}

		const preambleBlock = blocks[0];
		const insertAfter = lastNonBlankIndex(preambleBlock.lines);
		if (insertAfter === -1) {
			preambleBlock.lines.unshift(...toInsert);
			if (blocks.length > 1 && preambleBlock.lines[preambleBlock.lines.length - 1].trim() !== '') {
				preambleBlock.lines.push('');
			}
		} else {
			preambleBlock.lines.splice(insertAfter + 1, 0, ...toInsert);
		}
	}

	// 2. Merge missing section properties
	for (const section of DEFAULT_SECTIONS) {
		const existingKeys = sectionKeys.get(section.header);
		if (existingKeys) {
			const missing = section.properties.filter((p) => !existingKeys.has(p.key.toLowerCase()));
			if (missing.length > 0) {
				for (const p of missing) {
					missingKeys.push(`${section.header} ${p.key}`);
				}

				// Find the last block matching this section header
				let targetBlock = null;
				for (let i = blocks.length - 1; i >= 1; i--) {
					if (blocks[i].header === section.header) {
						targetBlock = blocks[i];
						break;
					}
				}

				const insertAfter = lastNonBlankIndex(targetBlock.lines);
				const toInsert = missing.map((p) => `${p.key} = ${p.value}`);
				targetBlock.lines.splice(insertAfter + 1, 0, ...toInsert);
			}
		} else {
			for (const p of section.properties) {
				missingKeys.push(`${section.header} ${p.key}`);
			}

			const lastBlock = blocks[blocks.length - 1];
			if (lastBlock.lines.length > 0 && lastBlock.lines[lastBlock.lines.length - 1].trim() !== '') {
				lastBlock.lines.push('');
			}

			blocks.push({
				header: section.header,
				lines: [
					section.header,
					...section.properties.map((p) => `${p.key} = ${p.value}`),
				],
			});
		}
	}

	if (missingKeys.length === 0) {
		return { content: existingText, missingCount: 0, missingKeys: [] };
	}

	const mergedLines = blocks.flatMap((b) => b.lines);
	let result = mergedLines.join(eol);
	if (hasTrailingNewline) {
		result += eol;
	}
	if (hasBom) {
		result = '\uFEFF' + result;
	}

	return {
		content: result,
		missingCount: missingKeys.length,
		missingKeys,
	};
}

module.exports = {
	buildDefaultContent,
	mergeEditorConfig,
};
