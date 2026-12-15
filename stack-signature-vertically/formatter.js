'use strict';

const TUPLE_PRECEDING_KEYWORDS = new Set([
	'public', 'private', 'protected', 'internal',
	'static', 'async', 'virtual', 'override', 'abstract',
	'sealed', 'extern', 'unsafe', 'readonly', 'ref', 'partial',
	'delegate', 'return', 'yield', 'await', 'throw', 'new',
	'const', 'let', 'var', 'export', 'default', 'readonly',
]);

const POST_SIGNATURE_KEYWORDS = new Set([
	'where', 'throws', 'const', 'override', 'final', 'noexcept',
	'as', 'is', 'in', 'of', 'extends', 'implements',
]);

const CONTROL_FLOW_KEYWORDS = new Set([
	'if', 'while', 'for', 'foreach', 'switch', 'using', 'lock', 'catch', 'fixed', 'when',
]);

/**
 * If `str[i]` begins a comment or string/char/template literal, returns the index
 * of the last character of that token. Otherwise returns -1.
 */
function skipStringOrComment(str, i) {
	const ch = str[i];
	const next = str[i + 1];

	// Single-line comment // ...
	if (ch === '/' && next === '/') {
		let j = i + 2;
		while (j < str.length && str[j] !== '\n') {
			j++;
		}
		return j - 1;
	}

	// Block comment /* ... */
	if (ch === '/' && next === '*') {
		let j = i + 2;
		while (j < str.length) {
			if (str[j] === '*' && str[j + 1] === '/') {
				return j + 1;
			}
			j++;
		}
		return str.length - 1;
	}

	// C# verbatim strings: @"...", $@"...", @$"..."
	if (
		(ch === '@' && next === '"') ||
		(ch === '@' && next === '$' && str[i + 2] === '"') ||
		(ch === '$' && next === '@' && str[i + 2] === '"')
	) {
		let j = ch === '@' && next === '"' ? i + 2 : i + 3;
		while (j < str.length) {
			if (str[j] === '"') {
				if (str[j + 1] === '"') {
					j += 2; // Escaped quote ""
					continue;
				}
				return j;
			}
			j++;
		}
		return str.length - 1;
	}

	// C# raw string literals: """...""" (3+ double quotes)
	if (ch === '"' && next === '"' && str[i + 2] === '"') {
		let quoteCount = 3;
		while (str[i + quoteCount] === '"') {
			quoteCount++;
		}
		let j = i + quoteCount;
		while (j < str.length) {
			if (str[j] === '"') {
				let run = 0;
				while (str[j + run] === '"') {
					run++;
				}
				if (run >= quoteCount) {
					return j + quoteCount - 1;
				}
				j += run;
				continue;
			}
			j++;
		}
		return str.length - 1;
	}

	// Standard string, char, or template literals: "...", '...', `...`
	if (ch === '"' || ch === "'" || ch === '`') {
		let j = i + 1;
		while (j < str.length) {
			if (str[j] === '\\') {
				j += 2; // Skip escaped character (handles \\ properly)
				continue;
			}
			if (str[j] === ch) {
				return j;
			}
			j++;
		}
		// Unclosed single quote (e.g., Rust lifetime 'a): don't swallow the rest of the line
		if (ch === "'") {
			return -1;
		}
		return str.length - 1;
	}

	return -1;
}

/**
 * If `str[openIdx] === '<'` opens a generic type argument list, returns the index
 * of its matching '>'. Otherwise returns -1 (e.g., for comparison '<', '<=', '<<').
 */
function findMatchingAngleBracket(str, openIdx) {
	if (str[openIdx] !== '<') return -1;
	if (str[openIdx + 1] === '=' || str[openIdx + 1] === '<') return -1;

	// Generic '<' is attached directly to an identifier or '::' (e.g., Task<T>, Login<T>, Vec::<T>)
	if (openIdx === 0 || !/[A-Za-z0-9_$:]/.test(str[openIdx - 1])) {
		return -1;
	}

	let depthAngle = 1;
	let depthParen = 0;
	let depthBracket = 0;
	let depthBrace = 0;

	for (let j = openIdx + 1; j < str.length; j++) {
		const skipped = skipStringOrComment(str, j);
		if (skipped !== -1) {
			j = skipped;
			continue;
		}

		const ch = str[j];
		const next = str[j + 1];

		if (ch === '(') {
			depthParen++;
			continue;
		}
		if (ch === ')') {
			if (depthParen === 0) return -1;
			depthParen--;
			continue;
		}
		if (ch === '[') {
			depthBracket++;
			continue;
		}
		if (ch === ']') {
			if (depthBracket === 0) return -1;
			depthBracket--;
			continue;
		}
		if (ch === '{') {
			depthBrace++;
			continue;
		}
		if (ch === '}') {
			if (depthBrace === 0) return -1;
			depthBrace--;
			continue;
		}

		if (depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
			// Tokens that cannot appear directly inside a generic argument list
			if (ch === ';') return -1;
			if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) return -1;
			if ((ch === '=' && next === '=') || (ch === '!' && next === '=')) return -1;

			// Arrow operators => and -> are not closing angle brackets
			if ((ch === '=' || ch === '-') && next === '>') {
				j++;
				continue;
			}

			if (ch === '<') {
				if (next === '=' || next === '<') return -1;
				depthAngle++;
			} else if (ch === '>') {
				depthAngle--;
				if (depthAngle === 0) {
					return j;
				}
			}
		}
	}

	return -1;
}

/**
 * Splits a string by top-level commas, ignoring commas inside parentheses,
 * brackets, braces, generic angle brackets, comments, and string literals.
 */
function splitTopLevelArgs(str) {
	const result = [];
	let current = '';
	let depthParen = 0;
	let depthBracket = 0;
	let depthBrace = 0;
	const angleCloseStack = [];

	for (let i = 0; i < str.length; i++) {
		const skipped = skipStringOrComment(str, i);
		if (skipped !== -1) {
			current += str.slice(i, skipped + 1);
			i = skipped;
			continue;
		}

		const char = str[i];

		if (angleCloseStack.length > 0 && i === angleCloseStack[angleCloseStack.length - 1]) {
			angleCloseStack.pop();
			current += char;
			continue;
		}

		if (char === '(') {
			depthParen++;
		} else if (char === ')') {
			depthParen = Math.max(0, depthParen - 1);
		} else if (char === '[') {
			depthBracket++;
		} else if (char === ']') {
			depthBracket = Math.max(0, depthBracket - 1);
		} else if (char === '{') {
			depthBrace++;
		} else if (char === '}') {
			depthBrace = Math.max(0, depthBrace - 1);
		} else if (char === '<') {
			const closeIdx = findMatchingAngleBracket(str, i);
			if (closeIdx !== -1) {
				angleCloseStack.push(closeIdx);
			}
		} else if (
			char === ',' &&
			depthParen === 0 &&
			depthBracket === 0 &&
			depthBrace === 0 &&
			angleCloseStack.length === 0
		) {
			result.push(current.trim());
			current = '';
			continue;
		}

		current += char;
	}

	if (current.trim().length > 0) {
		result.push(current.trim());
	}

	return result;
}

/**
 * Returns true if the paren pair looks like a tuple return type or C-style cast
 * (e.g., `public (bool ok, string err) Login(...)`, `(MyType)DoWork(...)`).
 */
function isTupleTypeOrCast(text, pair) {
	const before = text.slice(0, pair.open).trimEnd();
	let precededByNonCallable = false;

	if (before.length === 0) {
		precededByNonCallable = true;
	} else {
		const lastChar = before[before.length - 1];
		if (!/[A-Za-z0-9_$>\])]/.test(lastChar)) {
			precededByNonCallable = true;
		} else {
			const wordMatch = before.match(/([A-Za-z_$][A-Za-z0-9_$]*)$/);
			if (wordMatch && TUPLE_PRECEDING_KEYWORDS.has(wordMatch[1])) {
				precededByNonCallable = true;
			}
		}
	}

	if (!precededByNonCallable) {
		return false;
	}

	// Skip optional nullable `?` or array suffix `[]` after the closing paren
	const after = text.slice(pair.close + 1).replace(/^\s*(?:\?|\[\s*\])*\s*/, '');
	const nextIdent = after.match(/^([A-Za-z_$][A-Za-z0-9_$]*)/);
	if (!nextIdent) {
		return false;
	}

	return !POST_SIGNATURE_KEYWORDS.has(nextIdent[1]);
}

/**
 * Returns true if the paren pair is a control-flow condition (e.g., `if (...)`, `while (...)`).
 */
function isControlFlowCondition(text, pair) {
	const before = text.slice(0, pair.open).trimEnd();
	const wordMatch = before.match(/([A-Za-z_$][A-Za-z0-9_$]*)$/);
	return Boolean(wordMatch && CONTROL_FLOW_KEYWORDS.has(wordMatch[1]));
}

/**
 * Finds the best balanced `(...)` pair in `text` to format vertically.
 */
function findTargetParenPair(text, cursorOffset = -1) {
	const topLevelPairs = [];
	const innerPairs = [];
	const parenStack = [];
	let depthBracket = 0;
	let depthBrace = 0;
	const angleCloseStack = [];

	for (let i = 0; i < text.length; i++) {
		const skipped = skipStringOrComment(text, i);
		if (skipped !== -1) {
			i = skipped;
			continue;
		}

		const ch = text[i];

		if (angleCloseStack.length > 0 && i === angleCloseStack[angleCloseStack.length - 1]) {
			angleCloseStack.pop();
			continue;
		}

		if (ch === '(') {
			const isTopLevel =
				parenStack.length === 0 &&
				depthBracket === 0 &&
				depthBrace === 0 &&
				angleCloseStack.length === 0;
			parenStack.push({ open: i, isTopLevel });
		} else if (ch === ')') {
			if (parenStack.length > 0) {
				const entry = parenStack.pop();
				const pair = { open: entry.open, close: i };
				if (entry.isTopLevel) {
					topLevelPairs.push(pair);
				} else {
					innerPairs.push(pair);
				}
			}
		} else if (ch === '[') {
			depthBracket++;
		} else if (ch === ']') {
			depthBracket = Math.max(0, depthBracket - 1);
		} else if (ch === '{') {
			depthBrace++;
		} else if (ch === '}') {
			depthBrace = Math.max(0, depthBrace - 1);
		} else if (ch === '<') {
			const closeIdx = findMatchingAngleBracket(text, i);
			if (closeIdx !== -1) {
				angleCloseStack.push(closeIdx);
			}
		}
	}

	const hasUnclosedTopLevelParen = parenStack.some(entry => entry.isTopLevel);

	const nonEmptyTopLevel = topLevelPairs.filter(
		p => text.slice(p.open + 1, p.close).trim().length > 0
	);

	if (nonEmptyTopLevel.length === 0) {
		// If there is an unclosed top-level '(' (e.g. an already-stacked signature header),
		// do not accidentally stack a tuple inside the return type.
		if (hasUnclosedTopLevelParen) {
			return null;
		}

		// Fallback to inner parens if the line has no top-level paren pairs at all
		const nonEmptyInner = innerPairs.filter(
			p => text.slice(p.open + 1, p.close).trim().length > 0
		);
		if (nonEmptyInner.length === 0) {
			return null;
		}

		if (cursorOffset >= 0) {
			// Prefer the innermost pair containing the cursor
			const containing = nonEmptyInner.filter(
				p => cursorOffset >= p.open && cursorOffset <= p.close
			);
			if (containing.length > 0) {
				containing.sort((a, b) => (a.close - a.open) - (b.close - b.open));
				return containing[0];
			}
		}
		return nonEmptyInner[0];
	}

	if (nonEmptyTopLevel.length === 1) {
		return nonEmptyTopLevel[0];
	}

	// Exclude tuple return types and C-style casts when other top-level pairs exist
	const nonTupleCandidates = nonEmptyTopLevel.filter(p => !isTupleTypeOrCast(text, p));
	const candidates = nonTupleCandidates.length > 0 ? nonTupleCandidates : nonEmptyTopLevel;

	// If the cursor is inside a specific candidate, prefer it
	if (cursorOffset >= 0) {
		const atCursor = candidates.find(
			p => cursorOffset >= p.open && cursorOffset <= p.close
		);
		if (atCursor) {
			return atCursor;
		}
	}

	// Deprioritize control-flow conditions like `if (cond) DoWork(a, b)`
	const nonControlFlow = candidates.filter(p => !isControlFlowCondition(text, p));
	if (nonControlFlow.length > 0) {
		return nonControlFlow[0];
	}

	return candidates[0];
}

/**
 * Formats the target parameter/argument list in `text` vertically.
 * Returns the formatted string, or null if nothing should be changed.
 */
function formatSignatureVertically(text, options = {}) {
	const {
		cursorOffset = -1,
		indentUnit = '\t',
	} = options;

	const pair = findTargetParenPair(text, cursorOffset);
	if (!pair) {
		return null;
	}

	const indentMatch = text.match(/^[ \t]*/);
	const indent = indentMatch ? indentMatch[0] : '';

	const prefix = text.slice(0, pair.open + 1);
	const argsContent = text.slice(pair.open + 1, pair.close);
	const suffix = text.slice(pair.close);

	const argsArray = splitTopLevelArgs(argsContent);
	if (argsArray.length === 0) {
		return null;
	}

	const formattedArgs = argsArray.map(arg => `${indent}${indentUnit}${arg}`).join(',\n');
	return `${prefix}\n${formattedArgs}\n${indent}${suffix}`;
}

module.exports = {
	skipStringOrComment,
	findMatchingAngleBracket,
	splitTopLevelArgs,
	findTargetParenPair,
	formatSignatureVertically,
};
