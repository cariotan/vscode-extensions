'use strict';

const path = require('path');

/**
 * Unspecified / explicit / dynamic area descriptor.
 * @typedef {{ kind: 'unspecified' | 'explicit' | 'dynamic', value: string | null }} AreaSpec
 */

/**
 * Parsed cursor navigation context.
 * @typedef {{
 *   kind: 'action' | 'view' | 'page',
 *   actionName: string | null,
 *   viewName: string | null,
 *   pageName?: string | null,
 *   handlerName?: string | null,
 *   controllerName: string | null,
 *   fallbackToController?: boolean,
 *   area: AreaSpec,
 *   httpMethodHint: 'GET' | 'POST' | null,
 *   originRange: { start: number, end: number },
 *   source: 'tag-helper' | 'csharp-call' | 'razor-layout'
 * }} CursorContext
 */

const UNSPECIFIED_AREA = Object.freeze({ kind: 'unspecified', value: null });

/**
 * Main entry point: inspect text at cursor offset and return MVC navigation context, or null.
 * @param {string} text
 * @param {number} offset
 * @param {string} filePath
 * @returns {CursorContext | null}
 */
function parseCursorContext(text, offset, filePath) {
	if (!text || offset < 0 || offset > text.length) {
		return null;
	}

	const ext = path.extname(filePath || '').toLowerCase();

	if (ext === '.cshtml') {
		const tagCtx = parseRazorTagHelperContext(text, offset);
		if (tagCtx) {
			return tagCtx;
		}
		const layoutCtx = parseRazorLayoutAssignment(text, offset);
		if (layoutCtx) {
			return layoutCtx;
		}
		// Fall through to C# call parsing for inline Razor expressions like @Url.Action("Index", "AltchaChallenge")
		return parseCSharpCallContext(text, offset);
	}

	if (ext === '.cs') {
		return parseCSharpCallContext(text, offset);
	}

	return null;
}

// ---------------------------------------------------------------------------
// Razor Tag Helper Parsing (.cshtml)
// ---------------------------------------------------------------------------

/**
 * Finds the enclosing HTML opening tag around `offset` and checks if cursor is
 * inside `asp-action` or `asp-controller`.
 * @param {string} text
 * @param {number} offset
 * @returns {CursorContext | null}
 */
function parseRazorTagHelperContext(text, offset) {
	const tagBounds = findEnclosingHtmlOpenTag(text, offset);
	if (!tagBounds) {
		return null;
	}

	const tagText = text.slice(tagBounds.start, tagBounds.end);
	const tagNameMatch = /^<\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(tagText);
	if (!tagNameMatch) {
		return null;
	}

	const tagName = tagNameMatch[1].toLowerCase();
	const attributes = parseHtmlAttributes(tagText, tagBounds.start);

	const attrByName = new Map();
	for (const attr of attributes) {
		attrByName.set(attr.name.toLowerCase(), attr);
	}

	// Find which attribute value contains the cursor
	let activeAttr = null;
	for (const attr of attributes) {
		if (offset >= attr.valueStart && offset <= attr.valueEnd) {
			activeAttr = attr;
			break;
		}
	}

	// <partial name="_MyPartial" fallback-name="_Fallback" ... />
	if (tagName === 'partial') {
		return parsePartialTagHelperContext(tagBounds, tagText, tagNameMatch, attrByName, activeAttr, offset);
	}

	if (!activeAttr) {
		return null;
	}

	const activeName = activeAttr.name.toLowerCase();
	if (
		activeName !== 'asp-action' &&
		activeName !== 'asp-controller' &&
		activeName !== 'asp-page' &&
		activeName !== 'asp-page-handler'
	) {
		return null;
	}

	const activeValue = activeAttr.value.trim();
	if (!activeValue || activeValue.startsWith('@')) {
		return null;
	}

	const areaAttr = attrByName.get('asp-area') || attrByName.get('asp-route-area');
	const methodAttr = attrByName.get('method');

	const area = parseRazorAreaAttribute(areaAttr);
	const httpMethodHint = inferRazorHttpMethod(tagName, methodAttr);

	if (activeName === 'asp-page' || activeName === 'asp-page-handler') {
		const pageAttr = attrByName.get('asp-page');
		const originRange = { start: activeAttr.valueStart, end: activeAttr.valueEnd };

		if (activeName === 'asp-page') {
			return {
				kind: 'page',
				actionName: null,
				viewName: null,
				pageName: activeValue,
				handlerName: null,
				controllerName: null,
				area,
				httpMethodHint,
				originRange,
				source: 'tag-helper'
			};
		}

		// activeName === 'asp-page-handler'
		const pageVal = pageAttr ? pageAttr.value.trim() : '';
		return {
			kind: 'page',
			actionName: null,
			viewName: null,
			pageName: pageVal && !pageVal.startsWith('@') ? pageVal : null,
			handlerName: activeValue,
			controllerName: null,
			area,
			httpMethodHint,
			originRange,
			source: 'tag-helper'
		};
	}

	const actionAttr = attrByName.get('asp-action');
	const controllerAttr = attrByName.get('asp-controller');

	if (activeName === 'asp-action') {
		const controllerVal = controllerAttr ? controllerAttr.value.trim() : '';
		return {
			kind: 'action',
			actionName: activeValue,
			viewName: null,
			controllerName: controllerVal && !controllerVal.startsWith('@') ? controllerVal : null,
			fallbackToController: false,
			area,
			httpMethodHint,
			originRange: { start: activeAttr.valueStart, end: activeAttr.valueEnd },
			source: 'tag-helper'
		};
	}

	// activeName === 'asp-controller':
	// Always jump to asp-action if determinable, otherwise Index (falling back to controller class)
	const actionVal = actionAttr ? actionAttr.value.trim() : '';
	const hasStaticAction = Boolean(actionVal && !actionVal.startsWith('@'));
	return {
		kind: 'action',
		actionName: hasStaticAction ? actionVal : 'Index',
		viewName: null,
		controllerName: activeValue,
		fallbackToController: !hasStaticAction,
		area,
		httpMethodHint,
		originRange: { start: activeAttr.valueStart, end: activeAttr.valueEnd },
		source: 'tag-helper'
	};
}

/**
 * Handles `<partial name="_Widget" ... />` (and optional `fallback-name`).
 * Works when the cursor is inside the `name` / `fallback-name` attribute value,
 * or anywhere else inside the `<partial ... />` tag outside other attribute values
 * (so `model="..."`, `for="..."`, `view-data="..."` keep normal C#/Razor F12).
 */
function parsePartialTagHelperContext(tagBounds, tagText, tagNameMatch, attrByName, activeAttr, offset) {
	if (activeAttr) {
		const activeName = activeAttr.name.toLowerCase();
		if (activeName !== 'name' && activeName !== 'fallback-name') {
			return null;
		}
		const val = activeAttr.value.trim();
		if (!val || val.startsWith('@')) {
			return null;
		}
		return {
			kind: 'view',
			actionName: null,
			viewName: val,
			controllerName: null,
			area: UNSPECIFIED_AREA,
			httpMethodHint: null,
			originRange: { start: activeAttr.valueStart, end: activeAttr.valueEnd },
			source: 'tag-helper'
		};
	}

	// Cursor is not inside an attribute value: ensure it is strictly inside `<partial ... />`
	if (offset <= tagBounds.start || offset >= tagBounds.end) {
		return null;
	}

	const nameAttr = attrByName.get('name');
	if (!nameAttr) {
		return null;
	}

	const nameVal = nameAttr.value.trim();
	if (!nameVal || nameVal.startsWith('@')) {
		return null;
	}

	const tagNameStart = tagBounds.start + tagText.indexOf(tagNameMatch[1]);
	const tagNameEnd = tagNameStart + tagNameMatch[1].length;
	const originRange = offset >= tagNameStart && offset <= tagNameEnd
		? { start: tagNameStart, end: tagNameEnd }
		: { start: tagBounds.start, end: tagBounds.end };

	return {
		kind: 'view',
		actionName: null,
		viewName: nameVal,
		controllerName: null,
		area: UNSPECIFIED_AREA,
		httpMethodHint: null,
		originRange,
		source: 'tag-helper'
	};
}

/**
 * @param {{ value: string } | undefined} areaAttr
 * @returns {AreaSpec}
 */
function parseRazorAreaAttribute(areaAttr) {
	if (!areaAttr) {
		return UNSPECIFIED_AREA;
	}
	const val = areaAttr.value.trim();
	if (val.startsWith('@')) {
		return { kind: 'dynamic', value: null };
	}
	return { kind: 'explicit', value: val };
}

/**
 * @param {string} tagName
 * @param {{ value: string } | undefined} methodAttr
 * @returns {'GET' | 'POST' | null}
 */
function inferRazorHttpMethod(tagName, methodAttr) {
	if (methodAttr) {
		const m = methodAttr.value.trim().toUpperCase();
		if (m === 'GET' || m === 'POST') {
			return m;
		}
	}
	if (tagName === 'form' || tagName === 'button' || tagName === 'input') {
		// ASP.NET Core FormTagHelper / FormActionTagHelper defaults to POST
		return 'POST';
	}
	if (tagName === 'a') {
		return 'GET';
	}
	return null;
}

/**
 * Locates the start and end offset of the HTML opening tag containing `offset`.
 * @param {string} text
 * @param {number} offset
 * @returns {{ start: number, end: number } | null}
 */
function findEnclosingHtmlOpenTag(text, offset) {
	// Scan backward to find the opening '<' of the tag (limit search window to 4000 chars)
	const minPos = Math.max(0, offset - 4000);
	let tagStart = -1;
	for (let i = offset - 1; i >= minPos; i--) {
		const ch = text[i];
		if (ch === '<') {
			const next = text[i + 1];
			if (next && /[a-zA-Z]/.test(next)) {
				tagStart = i;
				break;
			}
		} else if (ch === '>') {
			// Only stop at '>' if it looks like the end of a previous tag (not inside quotes).
			// We verify cleanly by scanning forward from any candidate '<' below.
			// Keep scanning backward past '>' inside attribute values just in case,
			// but if we find no earlier '<' that reaches `offset`, we'll return null.
		}
	}

	if (tagStart === -1) {
		return null;
	}

	// Scan forward from tagStart respecting single/double quotes to find the matching '>'
	const maxPos = Math.min(text.length, tagStart + 6000);
	let quote = null;
	for (let i = tagStart + 1; i < maxPos; i++) {
		const ch = text[i];
		if (quote) {
			if (ch === quote) {
				quote = null;
			}
		} else if (ch === '"' || ch === '\'') {
			quote = ch;
		} else if (ch === '>') {
			const tagEnd = i + 1;
			if (offset >= tagStart && offset <= tagEnd) {
				return { start: tagStart, end: tagEnd };
			}
			return null;
		} else if (ch === '<') {
			// Unclosed tag before another tag started
			return null;
		}
	}

	return null;
}

/**
 * Parses attributes from an HTML opening tag string.
 * @param {string} tagText
 * @param {number} baseOffset
 * @returns {Array<{ name: string, value: string, valueStart: number, valueEnd: number }>}
 */
function parseHtmlAttributes(tagText, baseOffset) {
	const attrs = [];
	const regex = /([a-zA-Z_:@][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let match;
	while ((match = regex.exec(tagText)) !== null) {
		const name = match[1];
		const isDouble = match[2] !== undefined;
		const value = isDouble ? match[2] : match[3];
		const quoteChar = isDouble ? '"' : '\'';
		const eqIdx = match[0].indexOf('=');
		const openQuoteRel = match[0].indexOf(quoteChar, eqIdx);
		const valueStart = baseOffset + match.index + openQuoteRel + 1;
		const valueEnd = valueStart + value.length;
		attrs.push({ name, value, valueStart, valueEnd });
	}
	return attrs;
}

// ---------------------------------------------------------------------------
// Razor Layout Assignment Parsing (.cshtml): Layout = "_Layout"
// ---------------------------------------------------------------------------

/**
 * Parses Razor `Layout = "_Layout"` (including `this.Layout = ...` and `Layout ??= ...`).
 * @param {string} text
 * @param {number} offset
 * @returns {CursorContext | null}
 */
function parseRazorLayoutAssignment(text, offset) {
	const strLit = findCSharpStringLiteralAt(text, offset);
	if (!strLit) {
		return null;
	}

	if (strLit.isInterpolated && strLit.value.includes('{')) {
		return null;
	}

	const viewName = strLit.value.trim();
	if (!viewName) {
		return null;
	}

	// Ensure the string literal is not part of a concatenation (e.g. Layout = "_" + name)
	const afterQuote = text.slice(strLit.closeQuoteOffset + 1);
	if (/^\s*\+/.test(afterQuote)) {
		return null;
	}

	let literalStart = strLit.openQuoteOffset;
	if (strLit.isVerbatim && strLit.isInterpolated) {
		literalStart -= 2;
	} else if (strLit.isVerbatim || strLit.isInterpolated) {
		literalStart -= 1;
	}

	const before = text.slice(Math.max(0, literalStart - 200), literalStart);
	const assignMatch = /(?:^|[^a-zA-Z0-9_.])((?:this\s*\.\s*)?)Layout\s*(?:\?\?=|(?<![=!<>+\-*/%&|^])=)\s*$/.exec(before);
	if (!assignMatch) {
		return null;
	}

	// Reject local variable declarations like `var Layout = "_Layout"` or `string Layout = "_Layout"`
	if (!assignMatch[1]) {
		const layoutIdx = before.lastIndexOf('Layout');
		const beforeLayout = before.slice(0, layoutIdx);
		if (/\b(?:var|string|const|object|dynamic)\s+$/.test(beforeLayout)) {
			return null;
		}
	}

	return {
		kind: 'view',
		actionName: null,
		viewName,
		controllerName: null,
		area: UNSPECIFIED_AREA,
		httpMethodHint: null,
		originRange: { start: strLit.contentStart, end: strLit.contentEnd },
		source: 'razor-layout'
	};
}

// ---------------------------------------------------------------------------
// C# Method Call Parsing (.cs and inline Razor @... expressions)
// ---------------------------------------------------------------------------

/**
 * Parses C# MVC method calls around the cursor offset.
 * @param {string} text
 * @param {number} offset
 * @returns {CursorContext | null}
 */
function parseCSharpCallContext(text, offset) {
	const strLit = findCSharpStringLiteralAt(text, offset);
	if (!strLit) {
		return null;
	}

	// Skip interpolated strings containing dynamic expressions
	if (strLit.isInterpolated && strLit.value.includes('{')) {
		return null;
	}

	const call = findEnclosingCSharpCall(text, strLit.openQuoteOffset);
	if (!call) {
		return null;
	}

	const args = splitCSharpArguments(text, call.argsStart, call.argsEnd);
	const activeArgIndex = args.findIndex(
		(a) => strLit.openQuoteOffset >= a.start && strLit.closeQuoteOffset <= a.end
	);
	if (activeArgIndex === -1) {
		return null;
	}

	const activeArg = args[activeArgIndex];
	// Ensure the string literal IS the argument's value (not nested inside a sub-call or route values object)
	if (!isDirectStringArgument(activeArg, strLit)) {
		return null;
	}

	return interpretCSharpMvcCall(call, args, activeArgIndex, strLit);
}

/**
 * Checks whether `strLit` is the direct expression of `arg` (after optional `paramName:`).
 * @param {{ raw: string, start: number, name: string | null, valueStart: number, valueText: string }} arg
 * @param {{ openQuoteOffset: number, closeQuoteOffset: number }} strLit
 */
function isDirectStringArgument(arg, strLit) {
	const trimmed = arg.valueText.trim();
	// Leading prefix before opening quote can be empty, '@', '$', '$@', or '@$'
	const prefixLen = strLit.openQuoteOffset - arg.valueStart;
	if (prefixLen < 0) {
		return false;
	}
	const beforeQuote = arg.valueText.slice(0, prefixLen).trim();
	if (beforeQuote !== '' && beforeQuote !== '@' && beforeQuote !== '$' && beforeQuote !== '$@' && beforeQuote !== '@$') {
		return false;
	}
	const afterQuote = arg.valueText.slice(strLit.closeQuoteOffset - arg.valueStart + 1).trim();
	return afterQuote === '' && trimmed.length > 0;
}

/**
 * Finds the C# string literal containing `offset` on the current line.
 * @param {string} text
 * @param {number} offset
 * @returns {{ value: string, contentStart: number, contentEnd: number, openQuoteOffset: number, closeQuoteOffset: number, isVerbatim: boolean, isInterpolated: boolean } | null}
 */
function findCSharpStringLiteralAt(text, offset) {
	const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
	let lineEnd = text.indexOf('\n', offset);
	if (lineEnd === -1) {
		lineEnd = text.length;
	}

	let i = lineStart;
	while (i < lineEnd) {
		const ch = text[i];

		// Line comment
		if (ch === '/' && text[i + 1] === '/') {
			break;
		}

		// Character literal
		if (ch === '\'') {
			i++;
			if (i < lineEnd && text[i] === '\\') {
				i += 2;
			} else {
				i++;
			}
			if (i < lineEnd && text[i] === '\'') {
				i++;
			}
			continue;
		}

		// String literal: "...", @"...", $"...", $@"...", @$"..."
		if (ch === '"') {
			const prefix2 = i >= lineStart + 2 ? text.slice(i - 2, i) : '';
			const prefix1 = i >= lineStart + 1 ? text[i - 1] : '';
			const isVerbatim = prefix2 === '$@' || prefix2 === '@$' || prefix1 === '@';
			const isInterpolated = prefix2 === '$@' || prefix2 === '@$' || prefix1 === '$';
			const openQuoteOffset = i;
			i++;
			const contentStart = i;
			let value = '';
			let closeQuoteOffset = -1;

			while (i < lineEnd) {
				if (isVerbatim) {
					if (text[i] === '"') {
						if (text[i + 1] === '"') {
							value += '"';
							i += 2;
							continue;
						}
						closeQuoteOffset = i;
						i++;
						break;
					}
					value += text[i];
					i++;
				} else {
					if (text[i] === '\\') {
						if (i + 1 < lineEnd) {
							value += text[i + 1];
							i += 2;
							continue;
						}
					}
					if (text[i] === '"') {
						closeQuoteOffset = i;
						i++;
						break;
					}
					value += text[i];
					i++;
				}
			}

			if (closeQuoteOffset !== -1 && offset >= contentStart && offset <= closeQuoteOffset) {
				return {
					value,
					contentStart,
					contentEnd: closeQuoteOffset,
					openQuoteOffset,
					closeQuoteOffset,
					isVerbatim,
					isInterpolated
				};
			}
			continue;
		}

		i++;
	}

	return null;
}

/**
 * Walks backwards from `pos` to locate the enclosing C# method invocation `Receiver.Method(...)`.
 * @param {string} text
 * @param {number} pos
 * @returns {{ methodName: string, receiver: string | null, argsStart: number, argsEnd: number } | null}
 */
function findEnclosingCSharpCall(text, pos) {
	const minPos = Math.max(0, pos - 2000);
	let parenDepth = 0;
	let braceDepth = 0;
	let bracketDepth = 0;
	let openParen = -1;

	for (let i = pos - 1; i >= minPos; i--) {
		const ch = text[i];
		if (ch === '"') {
			// Skip backwards over a string literal
			i--;
			while (i >= minPos) {
				if (text[i] === '"' && text[i - 1] !== '\\') {
					break;
				}
				i--;
			}
			continue;
		}

		if (ch === ')') parenDepth++;
		else if (ch === '(') {
			if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
				openParen = i;
				break;
			}
			if (parenDepth > 0) parenDepth--;
		} else if (ch === '}') braceDepth++;
		else if (ch === '{') {
			if (braceDepth > 0) braceDepth--;
			else return null; // We're inside an anonymous object / block, not directly in call args
		} else if (ch === ']') bracketDepth++;
		else if (ch === '[') {
			if (bracketDepth > 0) bracketDepth--;
		} else if (ch === ';' && parenDepth === 0 && braceDepth === 0) {
			return null;
		}
	}

	if (openParen === -1) {
		return null;
	}

	// Extract method identifier (and optional receiver) immediately before openParen
	const before = text.slice(Math.max(0, openParen - 120), openParen);
	const callMatch = /(?:([a-zA-Z_][a-zA-Z0-9_]*)\s*\.\s*)?([a-zA-Z_][a-zA-Z0-9_]*)\s*$/.exec(before);
	if (!callMatch) {
		return null;
	}

	const receiver = callMatch[1] || null;
	const methodName = callMatch[2];

	// Scan forward from openParen to find matching ')'
	const maxPos = Math.min(text.length, openParen + 3000);
	let depth = 0;
	let closeParen = -1;
	let inString = false;
	let isVerbatim = false;

	for (let i = openParen; i < maxPos; i++) {
		const ch = text[i];
		if (inString) {
			if (isVerbatim) {
				if (ch === '"') {
					if (text[i + 1] === '"') {
						i++;
					} else {
						inString = false;
					}
				}
			} else {
				if (ch === '\\') {
					i++;
				} else if (ch === '"') {
					inString = false;
				}
			}
			continue;
		}

		if (ch === '"') {
			inString = true;
			isVerbatim = text[i - 1] === '@';
			continue;
		}

		if (ch === '(') depth++;
		else if (ch === ')') {
			depth--;
			if (depth === 0) {
				closeParen = i;
				break;
			}
		}
	}

	if (closeParen === -1) {
		return null;
	}

	return {
		methodName,
		receiver,
		argsStart: openParen + 1,
		argsEnd: closeParen
	};
}

/**
 * Splits a C# argument list into top-level arguments with offsets and optional named-parameter names.
 * @param {string} text
 * @param {number} argsStart
 * @param {number} argsEnd
 * @returns {Array<{ raw: string, start: number, end: number, name: string | null, valueStart: number, valueText: string }>}
 */
function splitCSharpArguments(text, argsStart, argsEnd) {
	const args = [];
	let currentStart = argsStart;
	let parenDepth = 0;
	let braceDepth = 0;
	let bracketDepth = 0;
	let inString = false;
	let isVerbatim = false;

	const pushArg = (start, end) => {
		const raw = text.slice(start, end);
		if (!raw.trim()) {
			return;
		}
		const namedMatch = /^(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*)/.exec(raw);
		if (namedMatch) {
			args.push({
				raw,
				start,
				end,
				name: namedMatch[2],
				valueStart: start + namedMatch[1].length,
				valueText: raw.slice(namedMatch[1].length)
			});
		} else {
			args.push({
				raw,
				start,
				end,
				name: null,
				valueStart: start,
				valueText: raw
			});
		}
	};

	for (let i = argsStart; i < argsEnd; i++) {
		const ch = text[i];
		if (inString) {
			if (isVerbatim) {
				if (ch === '"') {
					if (text[i + 1] === '"') i++;
					else inString = false;
				}
			} else {
				if (ch === '\\') i++;
				else if (ch === '"') inString = false;
			}
			continue;
		}

		if (ch === '"') {
			inString = true;
			isVerbatim = text[i - 1] === '@';
			continue;
		}

		if (ch === '(') parenDepth++;
		else if (ch === ')') parenDepth--;
		else if (ch === '{') braceDepth++;
		else if (ch === '}') braceDepth--;
		else if (ch === '[') bracketDepth++;
		else if (ch === ']') bracketDepth--;
		else if (ch === ',' && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
			pushArg(currentStart, i);
			currentStart = i + 1;
		}
	}

	pushArg(currentStart, argsEnd);
	return args;
}

/**
 * Extracts a simple string literal value from a C# argument expression, or null if not a string literal.
 * @param {string} expr
 * @returns {string | null}
 */
function extractSimpleCSharpString(expr) {
	const trimmed = expr.trim();
	const verbatimMatch = /^@"((?:""|[^"])*)"$/.exec(trimmed);
	if (verbatimMatch) {
		return verbatimMatch[1].replace(/""/g, '"');
	}
	const normalMatch = /^"((?:\\.|[^"\\])*)"$/.exec(trimmed);
	if (normalMatch) {
		return normalMatch[1].replace(/\\(.)/g, '$1');
	}
	return null;
}

/**
 * Parses `area` from a route values argument like `new { area = "V2" }`, `new { area = "" }`, `new { area }`, `new { area = nameof(V2) }`.
 * @param {Array<{ name: string | null, valueText: string }>} args
 * @param {number[]} candidateIndices
 * @returns {AreaSpec}
 */
function extractAreaFromCSharpArgs(args, candidateIndices) {
	// Check named routeValues/values arg first
	let routeArg = args.find((a) => a.name && /^(routeValues|values)$/i.test(a.name));
	if (!routeArg) {
		for (const idx of candidateIndices) {
			const candidate = args[idx];
			if (candidate && !candidate.name && /\bnew\s*\{/.test(candidate.valueText)) {
				routeArg = candidate;
				break;
			}
		}
	}

	if (!routeArg) {
		return UNSPECIFIED_AREA;
	}

	const objMatch = /new\s*\{([\s\S]*)\}/.exec(routeArg.valueText);
	if (!objMatch) {
		return UNSPECIFIED_AREA;
	}

	const body = objMatch[1];

	// Explicit assignment: area = ...
	const assignMatch = /\barea\s*=\s*([^,}]+)/i.exec(body);
	if (assignMatch) {
		const rhs = assignMatch[1].trim();
		const strVal = extractSimpleCSharpString(rhs);
		if (strVal !== null) {
			return { kind: 'explicit', value: strVal };
		}
		const nameofMatch = /^nameof\s*\(\s*(?:[a-zA-Z_][a-zA-Z0-9_]*\.)*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)$/.exec(rhs);
		if (nameofMatch) {
			return { kind: 'explicit', value: nameofMatch[1] };
		}
		if (rhs === 'null' || rhs === 'string.Empty') {
			return { kind: 'explicit', value: '' };
		}
		return { kind: 'dynamic', value: null };
	}

	// Shorthand anonymous property: new { area } or new { foo, area }
	if (/(?:^|,)\s*area\s*(?:,|$)/i.test(body)) {
		return { kind: 'dynamic', value: null };
	}

	return UNSPECIFIED_AREA;
}

const REDIRECT_ACTION_METHODS = new Set([
	'RedirectToAction',
	'RedirectToActionPermanent',
	'RedirectToActionPreserveMethod',
	'RedirectToActionPermanentPreserveMethod'
]);

const REDIRECT_PAGE_METHODS = new Set([
	'RedirectToPage',
	'RedirectToPagePermanent',
	'RedirectToPagePreserveMethod',
	'RedirectToPagePermanentPreserveMethod'
]);

const CREATED_ACCEPTED_ACTION_METHODS = new Set([
	'CreatedAtAction',
	'AcceptedAtAction'
]);

const VIEW_METHODS = new Set([
	'View',
	'PartialView',
	'Partial'
]);

const HTML_PARTIAL_METHODS = new Set([
	'Partial',
	'PartialAsync',
	'RenderPartial',
	'RenderPartialAsync'
]);

/**
 * Interprets a parsed C# method call and produces a CursorContext if it's a supported MVC call.
 * @param {{ methodName: string, receiver: string | null }} call
 * @param {Array<{ name: string | null, valueText: string }>} args
 * @param {number} activeArgIndex
 * @param {{ value: string, contentStart: number, contentEnd: number }} strLit
 * @returns {CursorContext | null}
 */
function interpretCSharpMvcCall(call, args, activeArgIndex, strLit) {
	const { methodName, receiver } = call;
	const activeArg = args[activeArgIndex];
	const activeName = activeArg.name ? activeArg.name.toLowerCase() : null;
	const originRange = { start: strLit.contentStart, end: strLit.contentEnd };

	// 1. View("Index", ...) / PartialView("_Widget", ...)
	if (VIEW_METHODS.has(methodName) && (!receiver || receiver === 'this')) {
		const isViewNameArg = activeName === 'viewname' || (!activeName && activeArgIndex === 0);
		if (!isViewNameArg) {
			return null;
		}
		return {
			kind: 'view',
			actionName: null,
			viewName: strLit.value.trim(),
			controllerName: null,
			area: UNSPECIFIED_AREA,
			httpMethodHint: null,
			originRange,
			source: 'csharp-call'
		};
	}

	// 1b. Html.Partial("_Widget", ...) / Html.PartialAsync / Html.RenderPartial / Html.RenderPartialAsync
	if (HTML_PARTIAL_METHODS.has(methodName) && receiver && /html/i.test(receiver)) {
		const isViewNameArg = activeName === 'partialviewname' || (!activeName && activeArgIndex === 0);
		if (!isViewNameArg) {
			return null;
		}
		return {
			kind: 'view',
			actionName: null,
			viewName: strLit.value.trim(),
			controllerName: null,
			area: UNSPECIFIED_AREA,
			httpMethodHint: null,
			originRange,
			source: 'csharp-call'
		};
	}

	// 2. RedirectToAction*("Action", "Controller", new { area = ... })
	if (REDIRECT_ACTION_METHODS.has(methodName)) {
		return buildActionCallContext(args, activeArgIndex, strLit, {
			actionPos: 0,
			controllerPos: 1,
			routeValuesPositions: [1, 2],
			actionParamNames: ['actionname'],
			controllerParamNames: ['controllername'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	// 3. CreatedAtAction / AcceptedAtAction
	if (CREATED_ACCEPTED_ACTION_METHODS.has(methodName)) {
		return buildActionCallContext(args, activeArgIndex, strLit, {
			actionPos: 0,
			controllerPos: 1,
			routeValuesPositions: [1, 2],
			actionParamNames: ['actionname'],
			controllerParamNames: ['controllername'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	// 4. Url.Action / Url.ActionLink
	if ((methodName === 'Action' || methodName === 'ActionLink') && receiver && /url/i.test(receiver)) {
		return buildActionCallContext(args, activeArgIndex, strLit, {
			actionPos: 0,
			controllerPos: 1,
			routeValuesPositions: [2],
			actionParamNames: ['action'],
			controllerParamNames: ['controller'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	// 5. Html.ActionLink("Text", "Action", "Controller", routeValues, ...)
	if (methodName === 'ActionLink' && receiver && /html/i.test(receiver)) {
		return buildActionCallContext(args, activeArgIndex, strLit, {
			actionPos: 1,
			controllerPos: 2,
			routeValuesPositions: [3],
			actionParamNames: ['actionname'],
			controllerParamNames: ['controllername'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	// 6. Html.BeginForm("Action", "Controller", ...)
	if (methodName === 'BeginForm' && receiver && /html/i.test(receiver)) {
		const isGet = args.some((a) => /FormMethod\.Get\b/.test(a.valueText));
		return buildActionCallContext(args, activeArgIndex, strLit, {
			actionPos: 0,
			controllerPos: 1,
			routeValuesPositions: [2],
			actionParamNames: ['actionname'],
			controllerParamNames: ['controllername'],
			httpMethodHint: isGet ? 'GET' : 'POST',
			originRange
		});
	}

	// 7. LinkGenerator.GetPathByAction / GetUriByAction
	if (methodName === 'GetPathByAction' || methodName === 'GetUriByAction') {
		// First arg may be HttpContext (non-string) or action (string)
		const firstIsString = args[0] && !args[0].name && extractSimpleCSharpString(args[0].valueText) !== null;
		const offsetIdx = firstIsString ? 0 : 1;
		return buildActionCallContext(args, activeArgIndex, strLit, {
			actionPos: offsetIdx,
			controllerPos: offsetIdx + 1,
			routeValuesPositions: [offsetIdx + 2],
			actionParamNames: ['action'],
			controllerParamNames: ['controller'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	// 8. RedirectToPage*("PageName", "Handler", new { area = ... })
	if (REDIRECT_PAGE_METHODS.has(methodName)) {
		return buildPageCallContext(args, activeArgIndex, strLit, {
			pagePos: 0,
			handlerPos: 1,
			routeValuesPositions: [1, 2],
			pageParamNames: ['pagename'],
			handlerParamNames: ['pagehandler'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	// 9. Url.Page / Url.PageLink
	if ((methodName === 'Page' || methodName === 'PageLink') && receiver && /url/i.test(receiver)) {
		return buildPageCallContext(args, activeArgIndex, strLit, {
			pagePos: 0,
			handlerPos: 1,
			routeValuesPositions: [2],
			pageParamNames: ['pagename', 'page'],
			handlerParamNames: ['pagehandler', 'handler'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	// 10. LinkGenerator.GetPathByPage / GetUriByPage
	if (methodName === 'GetPathByPage' || methodName === 'GetUriByPage') {
		const firstIsString = args[0] && !args[0].name && extractSimpleCSharpString(args[0].valueText) !== null;
		const offsetIdx = firstIsString ? 0 : 1;
		return buildPageCallContext(args, activeArgIndex, strLit, {
			pagePos: offsetIdx,
			handlerPos: offsetIdx + 1,
			routeValuesPositions: [offsetIdx + 2],
			pageParamNames: ['page', 'pagename'],
			handlerParamNames: ['handler', 'pagehandler'],
			httpMethodHint: 'GET',
			originRange
		});
	}

	return null;
}

/**
 * Builds a CursorContext for C# Razor Pages calls with page/handler/routeValues arguments.
 */
function buildPageCallContext(args, activeArgIndex, strLit, spec) {
	const activeArg = args[activeArgIndex];
	const activeName = activeArg.name ? activeArg.name.toLowerCase() : null;

	const isPageArg =
		(activeName && spec.pageParamNames.includes(activeName)) ||
		(!activeName && activeArgIndex === spec.pagePos);

	const isHandlerArg =
		(activeName && spec.handlerParamNames.includes(activeName)) ||
		(!activeName && activeArgIndex === spec.handlerPos);

	if (!isPageArg && !isHandlerArg) {
		return null;
	}

	const getStringArg = (paramNames, pos) => {
		const named = args.find((a) => a.name && paramNames.includes(a.name.toLowerCase()));
		if (named) {
			return extractSimpleCSharpString(named.valueText);
		}
		const positional = args[pos];
		if (positional && !positional.name) {
			return extractSimpleCSharpString(positional.valueText);
		}
		return null;
	};

	const area = extractAreaFromCSharpArgs(args, spec.routeValuesPositions);

	if (isPageArg) {
		const pageVal = strLit.value.trim();
		if (!pageVal) {
			return null;
		}
		return {
			kind: 'page',
			actionName: null,
			viewName: null,
			pageName: pageVal,
			handlerName: null,
			controllerName: null,
			area,
			httpMethodHint: spec.httpMethodHint,
			originRange: spec.originRange,
			source: 'csharp-call'
		};
	}

	// Cursor is on handler argument
	const handlerVal = strLit.value.trim();
	if (!handlerVal) {
		return null;
	}
	const pageVal = getStringArg(spec.pageParamNames, spec.pagePos);
	return {
		kind: 'page',
		actionName: null,
		viewName: null,
		pageName: pageVal && pageVal.trim() ? pageVal.trim() : null,
		handlerName: handlerVal,
		controllerName: null,
		area,
		httpMethodHint: spec.httpMethodHint,
		originRange: spec.originRange,
		source: 'csharp-call'
	};
}

/**
 * Builds a CursorContext for C# calls with action/controller/routeValues arguments.
 */
function buildActionCallContext(args, activeArgIndex, strLit, spec) {
	const activeArg = args[activeArgIndex];
	const activeName = activeArg.name ? activeArg.name.toLowerCase() : null;

	const isActionArg =
		(activeName && spec.actionParamNames.includes(activeName)) ||
		(!activeName && activeArgIndex === spec.actionPos);

	const isControllerArg =
		(activeName && spec.controllerParamNames.includes(activeName)) ||
		(!activeName && activeArgIndex === spec.controllerPos);

	if (!isActionArg && !isControllerArg) {
		return null;
	}

	const getStringArg = (paramNames, pos) => {
		const named = args.find((a) => a.name && paramNames.includes(a.name.toLowerCase()));
		if (named) {
			return extractSimpleCSharpString(named.valueText);
		}
		const positional = args[pos];
		if (positional && !positional.name) {
			return extractSimpleCSharpString(positional.valueText);
		}
		return null;
	};

	const area = extractAreaFromCSharpArgs(args, spec.routeValuesPositions);

	if (isActionArg) {
		const controllerName = getStringArg(spec.controllerParamNames, spec.controllerPos);
		return {
			kind: 'action',
			actionName: strLit.value.trim(),
			viewName: null,
			controllerName: controllerName ? controllerName.trim() : null,
			fallbackToController: false,
			area,
			httpMethodHint: spec.httpMethodHint,
			originRange: spec.originRange,
			source: 'csharp-call'
		};
	}

	// Cursor is on controller argument -> jump to action if determinable, else Index (fallback to controller class)
	const actionName = getStringArg(spec.actionParamNames, spec.actionPos);
	return {
		kind: 'action',
		actionName: actionName ? actionName.trim() : 'Index',
		viewName: null,
		controllerName: strLit.value.trim(),
		fallbackToController: !actionName,
		area,
		httpMethodHint: spec.httpMethodHint,
		originRange: spec.originRange,
		source: 'csharp-call'
	};
}

module.exports = {
	parseCursorContext,
	extractSimpleCSharpString
};
