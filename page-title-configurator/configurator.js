const CONFIG_KEY_REGEX = /\.GetStringOrThrow\(\s*"([^"\r\n]+)"/;
const CONFIG_KEY_GLOBAL_REGEX = /\.GetStringOrThrow\(\s*"([^"\r\n]+)"/g;

const SECTION_COMMENTS = {
	PageTitles: /^\s*\/\/\s*Page titles\b/i,
	ErrorMessages: /^\s*\/\/\s*Error messages\b/i,
};

/**
 * Validates and parses a raw captured key string into { fullKey, section, parts }, or null if incomplete.
 * @param {string} fullKey
 * @returns {{ fullKey: string, section: string | null, parts: string[] } | null}
 */
function parseConfigKey(fullKey) {
	if (!fullKey || fullKey !== fullKey.trim()) {
		return null;
	}

	const parts = fullKey.split(':');
	if (parts.some((p) => !p || p !== p.trim())) {
		return null;
	}

	return {
		fullKey,
		section: parts.length > 1 ? parts[0] : null,
		parts,
	};
}

/**
 * Extracts a configuration key from a line containing .GetStringOrThrow("..."), or null if none/incomplete.
 * Ignores empty keys, trailing colons (e.g. "PageTitles:"), or leading/trailing whitespace on any segment.
 * @param {string} lineText
 * @returns {{ fullKey: string, section: string | null, parts: string[] } | null}
 */
function extractConfigKey(lineText) {
	if (!lineText) {
		return null;
	}
	const match = CONFIG_KEY_REGEX.exec(lineText);
	return match ? parseConfigKey(match[1]) : null;
}

/**
 * Extracts all unique valid configuration keys from a full document.
 * @param {string} text
 * @returns {Array<{ fullKey: string, section: string | null, parts: string[] }>}
 */
function extractAllConfigKeys(text) {
	if (!text) {
		return [];
	}
	const seen = new Set();
	const results = [];
	CONFIG_KEY_GLOBAL_REGEX.lastIndex = 0;

	let match;
	while ((match = CONFIG_KEY_GLOBAL_REGEX.exec(text)) !== null) {
		const parsed = parseConfigKey(match[1]);
		if (parsed && !seen.has(parsed.fullKey)) {
			seen.add(parsed.fullKey);
			results.push(parsed);
		}
	}

	return results;
}

/**
 * Detects indentation unit used in a JSON file (defaults to tab).
 * @param {string} text
 * @returns {string}
 */
function detectJsonIndent(text) {
	const match = text.match(/^[ \t]+(?=")/m);
	return match ? match[0] : '\t';
}

/**
 * Detects EOL sequence used in text.
 * @param {string} text
 * @returns {string}
 */
function detectEol(text) {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * Checks whether fullKey (colon-delimited path or top-level key) already exists in appsettings.json content.
 * @param {string} jsonText
 * @param {string} fullKey
 * @returns {boolean}
 */
function hasConfigKeyInAppsettings(jsonText, fullKey) {
	try {
		const data = JSON.parse(jsonText);
		const parts = fullKey.split(':');
		let current = data;
		for (let i = 0; i < parts.length; i++) {
			if (!current || typeof current !== 'object' || Array.isArray(current)) {
				return false;
			}
			if (!Object.prototype.hasOwnProperty.call(current, parts[i])) {
				return false;
			}
			current = current[parts[i]];
		}
		return true;
	} catch {
		return false;
	}
}

/**
 * Inserts or updates fullKey (colon-delimited path or top-level key) = value in appsettings.json content.
 * Preserves indentation, EOL, and trailing newline style.
 * @param {string} jsonText
 * @param {string} fullKey
 * @param {string} value
 * @returns {string}
 */
function upsertConfigKeyInAppsettings(jsonText, fullKey, value) {
	const eol = detectEol(jsonText);
	const indent = detectJsonIndent(jsonText);
	const hasTrailingNewline = /\r?\n$/.test(jsonText);

	const data = JSON.parse(jsonText);
	const parts = fullKey.split(':');
	let current = data;
	for (let i = 0; i < parts.length - 1; i++) {
		const part = parts[i];
		if (!current[part] || typeof current[part] !== 'object' || Array.isArray(current[part])) {
			current[part] = {};
		}
		current = current[part];
	}
	current[parts[parts.length - 1]] = value;

	let serialized = JSON.stringify(data, null, indent);
	if (eol === '\r\n') {
		serialized = serialized.replace(/\n/g, '\r\n');
	}
	if (hasTrailingNewline) {
		serialized += eol;
	}
	return serialized;
}

/**
 * Escapes special regex characters.
 * @param {string} str
 * @returns {string}
 */
function escapeRegExp(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether RequireString("<fullKey>") already exists in EnsureAppsettingConfigured.cs.
 * @param {string} csText
 * @param {string} fullKey
 * @returns {boolean}
 */
function hasConfigKeyInEnsure(csText, fullKey) {
	const pattern = new RegExp(`RequireString\\(\\s*"${escapeRegExp(fullKey)}"\\s*\\)`);
	return pattern.test(csText);
}

/**
 * Inserts RequireString("<fullKey>"); into EnsureAppsettingConfigured.cs.
 * @param {string} csText
 * @param {string} fullKey
 * @returns {{ changed: boolean, content: string }}
 */
function insertConfigKeyInEnsure(csText, fullKey) {
	if (hasConfigKeyInEnsure(csText, fullKey)) {
		return { changed: false, content: csText };
	}

	const eol = detectEol(csText);
	const lines = csText.split(/\r?\n/);

	const getIndent = (line) => {
		const m = line.match(/^([ \t]*)/);
		return m ? m[1] : '\t\t';
	};

	const newStatement = (indent) => `${indent}RequireString("${fullKey}");`;
	const parts = fullKey.split(':');
	const section = parts.length > 1 ? parts[0] : null;

	if (section) {
		const sectionRequirePattern = new RegExp(`^\\s*RequireString\\(\\s*"${escapeRegExp(section)}:`);

		// 1. Prefer inserting at the end of the matching section comment block (e.g. `// Page titles` or `// Error messages`)
		const commentRegex = SECTION_COMMENTS[section];
		if (commentRegex) {
			const commentIndex = lines.findIndex((line) => commentRegex.test(line));
			if (commentIndex !== -1) {
				let insertAfter = commentIndex;
				let indent = getIndent(lines[commentIndex]);

				for (let i = commentIndex + 1; i < lines.length; i++) {
					if (sectionRequirePattern.test(lines[i])) {
						insertAfter = i;
						indent = getIndent(lines[i]);
					} else {
						break;
					}
				}

				lines.splice(insertAfter + 1, 0, newStatement(indent));
				return { changed: true, content: lines.join(eol) };
			}
		}

		// 2. Fallback: after the last RequireString("<section>:...") line
		let lastSectionIndex = -1;
		for (let i = 0; i < lines.length; i++) {
			if (sectionRequirePattern.test(lines[i])) {
				lastSectionIndex = i;
			}
		}
		if (lastSectionIndex !== -1) {
			const indent = getIndent(lines[lastSectionIndex]);
			lines.splice(lastSectionIndex + 1, 0, newStatement(indent));
			return { changed: true, content: lines.join(eol) };
		}
	}

	// 3. Fallback: after the last RequireString(...) line
	let lastRequireIndex = -1;
	for (let i = 0; i < lines.length; i++) {
		if (/^\s*RequireString\(/.test(lines[i])) {
			lastRequireIndex = i;
		}
	}
	if (lastRequireIndex !== -1) {
		const indent = getIndent(lines[lastRequireIndex]);
		lines.splice(lastRequireIndex + 1, 0, newStatement(indent));
		return { changed: true, content: lines.join(eol) };
	}

	// 4. Fallback: before `if(missingConfig.Count > 0)`
	const missingCheckIndex = lines.findIndex((line) => /^\s*if\s*\(\s*missingConfig\.Count\s*>\s*0\s*\)/.test(line));
	if (missingCheckIndex !== -1) {
		const indent = getIndent(lines[missingCheckIndex]);
		lines.splice(missingCheckIndex, 0, newStatement(indent), '');
		return { changed: true, content: lines.join(eol) };
	}

	return { changed: false, content: csText };
}

module.exports = {
	extractConfigKey,
	extractAllConfigKeys,
	hasConfigKeyInAppsettings,
	upsertConfigKeyInAppsettings,
	hasConfigKeyInEnsure,
	insertConfigKeyInEnsure,
};