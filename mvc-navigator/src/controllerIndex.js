'use strict';

const path = require('path');

/**
 * Pure parser: extracts all MVC controller definitions and their action methods from a C# file.
 * Supports:
 * - ControllerNamespaceAreaConvention (file-scoped `namespace V2;` and block-scoped `namespace V1 { ... }`)
 * - [Area("...")] and [Area(nameof(...))] attributes
 * - C# 12 primary constructors on controller classes
 * - [ActionName("...")], [NonAction], [HttpGet], [HttpPost], [HttpPut], [HttpDelete], [HttpPatch], [AcceptVerbs]
 *
 * @param {string} text
 * @param {string} filePath
 * @returns {Array<{
 *   controllerName: string,
 *   className: string,
 *   area: string,
 *   namespace: string | null,
 *   filePath: string,
 *   dirPath: string,
 *   classLine: number,
 *   classCol: number,
 *   bodyStart: number,
 *   bodyEnd: number,
 *   actions: Array<{
 *     methodName: string,
 *     actionNames: string[],
 *     httpMethods: string[],
 *     line: number,
 *     col: number
 *   }>
 * }>}
 */
function parseControllersFromCSharp(text, filePath) {
	if (!text) {
		return [];
	}

	const lineStarts = computeLineStarts(text);
	const fileScopedNs = extractFileScopedNamespace(text);
	const blockNamespaces = extractBlockNamespaces(text);

	const controllers = [];
	const classRegex = /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*(?:\([\s\S]*?\))?\s*(?::\s*([^{;]+))?\{/g;

	let match;
	while ((match = classRegex.exec(text)) !== null) {
		const className = match[1];
		const baseClause = match[2] || '';
		const classKeywordOffset = match.index;
		const classNameOffset = text.indexOf(className, classKeywordOffset + 5);
		const bodyOpenBrace = match.index + match[0].length - 1;

		// Skip matches inside comments or strings
		if (isInsideCommentOrString(text, classKeywordOffset)) {
			continue;
		}

		// Grab attributes immediately preceding this class declaration
		const classAttrsText = extractLeadingAttributes(text, classKeywordOffset);

		const isController = isControllerClass(className, baseClause, classAttrsText);
		if (!isController) {
			continue;
		}

		const bodyCloseBrace = findMatchingBrace(text, bodyOpenBrace);
		if (bodyCloseBrace === -1) {
			continue;
		}

		const ns = findNamespaceAtOffset(classKeywordOffset, fileScopedNs, blockNamespaces);
		const attrArea = extractAreaAttribute(classAttrsText);

		// Mirror ControllerNamespaceAreaConvention in Program.cs:
		// If controllerType.Namespace is not null, RouteValues["area"] = controllerType.Namespace.
		// Otherwise fall back to [Area(...)] attribute, or '' (root/no area).
		const area = ns || attrArea || '';

		const controllerName = className.endsWith('Controller') && className.length > 'Controller'.length
			? className.slice(0, -'Controller'.length)
			: className;

		const classPos = offsetToLineCol(lineStarts, classNameOffset);
		const actions = extractActionsFromClassBody(text, bodyOpenBrace + 1, bodyCloseBrace, className, lineStarts);

		controllers.push({
			controllerName,
			className,
			area,
			namespace: ns,
			filePath,
			dirPath: path.dirname(filePath),
			classLine: classPos.line,
			classCol: classPos.col,
			bodyStart: bodyOpenBrace,
			bodyEnd: bodyCloseBrace,
			actions
		});
	}

	return controllers;
}

/**
 * Finds the controller enclosing `offset` in a C# file, if any.
 * @param {string} text
 * @param {number} offset
 * @param {string} filePath
 */
function findEnclosingControllerAt(text, offset, filePath) {
	const controllers = parseControllersFromCSharp(text, filePath);
	for (const ctrl of controllers) {
		if (offset >= ctrl.bodyStart && offset <= ctrl.bodyEnd) {
			return ctrl;
		}
	}
	return controllers.length === 1 ? controllers[0] : null;
}

/**
 * Builds metadata for a `.cshtml` view file.
 * @param {string} filePath
 */
function parseViewFileInfo(filePath) {
	const normalized = filePath.replace(/\\/g, '/');
	const viewName = path.basename(filePath, path.extname(filePath));
	const dirPath = path.dirname(filePath);

	const areaMatch = /(?:^|\/)Areas\/([^/]+)\//i.exec(normalized);
	const area = areaMatch ? areaMatch[1] : '';

	const viewsFolderMatch = /(?:^|\/)Views\/([^/]+)\//i.exec(normalized);
	const pagesFolderMatch = /(?:^|\/)Pages\/([^/]+)\//i.exec(normalized);
	const controllerFolder = viewsFolderMatch
		? viewsFolderMatch[1]
		: pagesFolderMatch
			? pagesFolderMatch[1]
			: path.basename(dirPath);

	return {
		filePath,
		normalizedPath: normalized,
		viewName,
		dirPath,
		area,
		controllerFolder
	};
}

/**
 * Builds metadata for a Razor Page `.cshtml` file under `Pages/` or `Areas/<Area>/Pages/`.
 * Returns null if the file is not a routable Razor Page (e.g. under `Views/` or starts with `_`).
 * @param {string} filePath
 */
function parsePageFileInfo(filePath) {
	const normalized = filePath.replace(/\\/g, '/');
	const match = /(?:^|\/)(?:Areas\/([^/]+)\/)?Pages\/(.+)\.cshtml$/i.exec(normalized);
	if (!match) {
		return null;
	}

	const area = match[1] || '';
	const relPagePath = match[2];
	const pageName = path.basename(relPagePath);
	if (pageName.startsWith('_')) {
		return null;
	}

	return {
		filePath,
		normalizedPath: normalized,
		pageRoute: `/${relPagePath}`,
		pageName,
		dirPath: path.dirname(filePath),
		area
	};
}

/**
 * Pure parser: extracts Razor Pages `PageModel` definitions and their handler methods from a C# file.
 * @param {string} text
 * @param {string} filePath
 */
function parsePageModelsFromCSharp(text, filePath) {
	if (!text) {
		return [];
	}

	const lineStarts = computeLineStarts(text);
	const pageModels = [];
	const classRegex = /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*(?:\([\s\S]*?\))?\s*(?::\s*([^{;]+))?\{/g;

	let match;
	while ((match = classRegex.exec(text)) !== null) {
		const className = match[1];
		const baseClause = match[2] || '';
		const classKeywordOffset = match.index;
		const classNameOffset = text.indexOf(className, classKeywordOffset + 5);
		const bodyOpenBrace = match.index + match[0].length - 1;

		if (isInsideCommentOrString(text, classKeywordOffset)) {
			continue;
		}

		const classAttrsText = extractLeadingAttributes(text, classKeywordOffset);
		if (!isPageModelClass(className, baseClause, classAttrsText, filePath)) {
			continue;
		}

		const bodyCloseBrace = findMatchingBrace(text, bodyOpenBrace);
		if (bodyCloseBrace === -1) {
			continue;
		}

		const classPos = offsetToLineCol(lineStarts, classNameOffset);
		const handlers = extractPageHandlersFromClassBody(text, bodyOpenBrace + 1, bodyCloseBrace, className, lineStarts);
		const associatedPagePath = filePath && filePath.toLowerCase().endsWith('.cshtml.cs')
			? filePath.slice(0, -3)
			: null;

		pageModels.push({
			className,
			filePath,
			dirPath: path.dirname(filePath),
			associatedPagePath,
			classLine: classPos.line,
			classCol: classPos.col,
			bodyStart: bodyOpenBrace,
			bodyEnd: bodyCloseBrace,
			handlers
		});
	}

	return pageModels;
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function isControllerClass(className, baseClause, classAttrsText) {
	if (/\[\s*(?:ApiController|Controller)\b/.test(classAttrsText)) {
		return true;
	}
	if (/\b(?:Controller|ControllerBase)\b/.test(baseClause)) {
		return true;
	}
	if (className.endsWith('Controller') && baseClause.trim().length > 0) {
		return true;
	}
	return false;
}

function isPageModelClass(className, baseClause, classAttrsText, filePath) {
	if (/\[\s*PageModel(?:Attribute)?\b/.test(classAttrsText)) {
		return true;
	}
	if (/\b[A-Za-z0-9_]*PageModel\b/.test(baseClause)) {
		return true;
	}
	if (filePath && filePath.toLowerCase().endsWith('.cshtml.cs') && (className.endsWith('Model') || className.endsWith('Page'))) {
		return true;
	}
	return false;
}

/**
 * Extracts public Razor Pages handler methods (`OnGet`, `OnPostAsync`, `OnPostDeleteAsync`, etc.)
 * directly inside a PageModel class body.
 */
function extractPageHandlersFromClassBody(text, bodyStart, bodyEnd, className, lineStarts) {
	const handlers = [];
	const topLevelSlice = maskNestedAndComments(text, bodyStart, bodyEnd);
	const methodRegex = /\bpublic\s+(?:(?:async|virtual|override|new|sealed|extern)\s+)*([A-Za-z_][A-Za-z0-9_<>,.\s?[\]]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/g;

	let match;
	while ((match = methodRegex.exec(topLevelSlice)) !== null) {
		const returnType = match[1].trim();
		const methodName = match[2];

		if (
			methodName === className ||
			/^(?:class|record|struct|enum|interface|delegate|static|readonly|const)$/.test(returnType) ||
			/\b(?:class|record|struct|enum|interface|delegate)\b/.test(returnType)
		) {
			continue;
		}

		const handlerMatch = /^On(Get|Post|Put|Delete|Patch|Head|Options)(.*)$/.exec(methodName);
		if (!handlerMatch) {
			continue;
		}

		const httpMethod = handlerMatch[1].toUpperCase();
		let rest = handlerMatch[2] || '';
		if (rest.length > 0 && !/^[A-Z0-9_]/.test(rest)) {
			continue;
		}
		if (rest.endsWith('Async')) {
			rest = rest.slice(0, -5);
		}

		const matchAbsStart = bodyStart + match.index;
		const openParenAbs = bodyStart + match.index + match[0].length - 1;
		const methodNameAbs = text.lastIndexOf(methodName, openParenAbs);

		const attrsText = extractLeadingAttributes(text, matchAbsStart);
		if (/\[\s*NonHandler(?:Attribute)?\b/.test(attrsText)) {
			continue;
		}

		const pos = offsetToLineCol(lineStarts, methodNameAbs);
		handlers.push({
			methodName,
			handlerName: rest,
			httpMethod,
			line: pos.line,
			col: pos.col
		});
	}

	return handlers;
}

function extractFileScopedNamespace(text) {
	const regex = /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*;/m;
	const match = regex.exec(text);
	return match ? match[1] : null;
}

function extractBlockNamespaces(text) {
	const results = [];
	const regex = /\bnamespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*\{/g;
	let match;
	while ((match = regex.exec(text)) !== null) {
		if (isInsideCommentOrString(text, match.index)) {
			continue;
		}
		const openBrace = match.index + match[0].length - 1;
		const closeBrace = findMatchingBrace(text, openBrace);
		if (closeBrace !== -1) {
			results.push({ name: match[1], start: openBrace, end: closeBrace });
		}
	}
	return results;
}

function findNamespaceAtOffset(offset, fileScopedNs, blockNamespaces) {
	const matched = [];
	for (const ns of blockNamespaces) {
		if (offset > ns.start && offset < ns.end) {
			matched.push(ns.name);
		}
	}
	if (matched.length > 0) {
		return matched.join('.');
	}
	return fileScopedNs;
}

function extractLeadingAttributes(text, declOffset) {
	// Look backwards up to 1500 chars, stopping at ';', '{', or '}' outside attribute brackets
	const minPos = Math.max(0, declOffset - 1500);
	let i = declOffset - 1;
	let bracketDepth = 0;
	let parenDepth = 0;

	while (i >= minPos) {
		const ch = text[i];
		if (ch === ']') bracketDepth++;
		else if (ch === '[') {
			if (bracketDepth > 0) bracketDepth--;
		} else if (ch === ')') parenDepth++;
		else if (ch === '(') {
			if (parenDepth > 0) parenDepth--;
		} else if (bracketDepth === 0 && parenDepth === 0) {
			if (ch === ';' || ch === '{' || ch === '}') {
				return text.slice(i + 1, declOffset);
			}
		}
		i--;
	}
	return text.slice(minPos, declOffset);
}

function extractAreaAttribute(attrsText) {
	const strMatch = /\[\s*Area(?:Attribute)?\s*\(\s*"([^"]*)"\s*\)\s*\]/.exec(attrsText);
	if (strMatch) {
		return strMatch[1];
	}
	const nameofMatch = /\[\s*Area(?:Attribute)?\s*\(\s*nameof\s*\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\)\s*\]/.exec(attrsText);
	if (nameofMatch) {
		return nameofMatch[1];
	}
	return null;
}

/**
 * Extracts public action methods directly inside a controller class body (brace depth 0 relative to bodyStart).
 */
function extractActionsFromClassBody(text, bodyStart, bodyEnd, className, lineStarts) {
	const actions = [];

	// Build a masked copy of the body where comments, strings, and nested { ... } blocks are blanked out
	// so regex matching only sees top-level controller members at exact original character offsets!
	const topLevelSlice = maskNestedAndComments(text, bodyStart, bodyEnd);

	// Match public methods: public [modifiers] <ReturnType> <MethodName>(
	const methodRegex = /\bpublic\s+(?:(?:async|virtual|override|new|sealed|extern)\s+)*([A-Za-z_][A-Za-z0-9_<>,.\s?[\]]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/g;

	let match;
	while ((match = methodRegex.exec(topLevelSlice)) !== null) {
		const returnType = match[1].trim();
		const methodName = match[2];

		// Skip constructors, records, classes, structs, enums, interfaces, delegates
		if (
			methodName === className ||
			/^(?:class|record|struct|enum|interface|delegate|static|readonly|const)$/.test(returnType) ||
			/\b(?:class|record|struct|enum|interface|delegate)\b/.test(returnType)
		) {
			continue;
		}

		// Find exact offset of methodName in original text
		const matchAbsStart = bodyStart + match.index;
		const openParenAbs = bodyStart + match.index + match[0].length - 1;
		const methodNameAbs = text.lastIndexOf(methodName, openParenAbs);

		// Extract leading attributes (from the original unmasked text so string literals in [ActionName("...")] are intact!)
		const attrsText = extractLeadingAttributes(text, matchAbsStart);

		if (/\[\s*NonAction(?:Attribute)?\b/.test(attrsText)) {
			continue;
		}

		const actionNames = [];
		const actionNameRegex = /\[\s*ActionName(?:Attribute)?\s*\(\s*(?:"([^"]+)"|nameof\s*\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)*([A-Za-z_][A-Za-z0-9_]*)\s*\))\s*\)\s*\]/g;
		let anMatch;
		while ((anMatch = actionNameRegex.exec(attrsText)) !== null) {
			actionNames.push(anMatch[1] || anMatch[2]);
		}

		if (actionNames.length === 0) {
			actionNames.push(methodName);
			if (methodName.endsWith('Async') && methodName.length > 5) {
				actionNames.push(methodName.slice(0, -5));
			}
		}

		const httpMethods = extractHttpMethods(attrsText);
		const pos = offsetToLineCol(lineStarts, methodNameAbs);

		actions.push({
			methodName,
			actionNames,
			httpMethods,
			line: pos.line,
			col: pos.col
		});
	}

	return actions;
}

function extractHttpMethods(attrsText) {
	const methods = new Set();
	const verbMap = [
		[/\[\s*HttpGet(?:Attribute)?\b/g, 'GET'],
		[/\[\s*HttpPost(?:Attribute)?\b/g, 'POST'],
		[/\[\s*HttpPut(?:Attribute)?\b/g, 'PUT'],
		[/\[\s*HttpDelete(?:Attribute)?\b/g, 'DELETE'],
		[/\[\s*HttpPatch(?:Attribute)?\b/g, 'PATCH'],
		[/\[\s*HttpHead(?:Attribute)?\b/g, 'HEAD']
	];
	for (const [regex, verb] of verbMap) {
		if (regex.test(attrsText)) {
			methods.add(verb);
		}
	}
	const acceptVerbsRegex = /\[\s*AcceptVerbs(?:Attribute)?\s*\(([^)]+)\)\s*\]/g;
	let avMatch;
	while ((avMatch = acceptVerbsRegex.exec(attrsText)) !== null) {
		const strRegex = /"([A-Za-z]+)"/g;
		let s;
		while ((s = strRegex.exec(avMatch[1])) !== null) {
			methods.add(s[1].toUpperCase());
		}
	}
	return Array.from(methods);
}

/**
 * Replaces comments, strings, and any `{ ... }` blocks inside `[start, end)` with spaces
 * while preserving exact string length and character indices.
 */
function maskNestedAndComments(text, start, end) {
	const chars = [];
	let braceDepth = 0;
	let i = start;

	while (i < end) {
		const ch = text[i];
		const next = i + 1 < end ? text[i + 1] : '';

		// Single-line comment
		if (ch === '/' && next === '/') {
			while (i < end && text[i] !== '\n') {
				chars.push(' ');
				i++;
			}
			continue;
		}

		// Multi-line comment
		if (ch === '/' && next === '*') {
			chars.push(' ', ' ');
			i += 2;
			while (i < end) {
				if (text[i] === '*' && i + 1 < end && text[i + 1] === '/') {
					chars.push(' ', ' ');
					i += 2;
					break;
				}
				chars.push(text[i] === '\n' ? '\n' : ' ');
				i++;
			}
			continue;
		}

		// String literal
		if (ch === '"') {
			const isVerbatim = i > start && text[i - 1] === '@';
			chars.push(' ');
			i++;
			while (i < end) {
				if (isVerbatim) {
					if (text[i] === '"' && i + 1 < end && text[i + 1] === '"') {
						chars.push(' ', ' ');
						i += 2;
						continue;
					}
					if (text[i] === '"') {
						chars.push(' ');
						i++;
						break;
					}
				} else {
					if (text[i] === '\\' && i + 1 < end) {
						chars.push(' ', ' ');
						i += 2;
						continue;
					}
					if (text[i] === '"') {
						chars.push(' ');
						i++;
						break;
					}
				}
				chars.push(text[i] === '\n' ? '\n' : ' ');
				i++;
			}
			continue;
		}

		if (ch === '{') {
			chars.push(braceDepth === 0 ? '{' : ' ');
			braceDepth++;
			i++;
			continue;
		}

		if (ch === '}') {
			if (braceDepth > 0) braceDepth--;
			chars.push(braceDepth === 0 ? '}' : ' ');
			i++;
			continue;
		}

		chars.push(braceDepth > 0 ? (ch === '\n' ? '\n' : ' ') : ch);
		i++;
	}

	return chars.join('');
}

function findMatchingBrace(text, openBraceOffset) {
	let depth = 0;
	let i = openBraceOffset;
	while (i < text.length) {
		const ch = text[i];
		const next = text[i + 1];

		if (ch === '/' && next === '/') {
			i += 2;
			while (i < text.length && text[i] !== '\n') i++;
			continue;
		}
		if (ch === '/' && next === '*') {
			i += 2;
			while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
			i += 2;
			continue;
		}
		if (ch === '"') {
			const isVerbatim = text[i - 1] === '@';
			i++;
			while (i < text.length) {
				if (isVerbatim) {
					if (text[i] === '"' && text[i + 1] === '"') {
						i += 2;
						continue;
					}
					if (text[i] === '"') {
						i++;
						break;
					}
				} else {
					if (text[i] === '\\') {
						i += 2;
						continue;
					}
					if (text[i] === '"') {
						i++;
						break;
					}
				}
				i++;
			}
			continue;
		}
		if (ch === '\'') {
			i++;
			if (text[i] === '\\') i += 2;
			else i++;
			if (text[i] === '\'') i++;
			continue;
		}

		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) return i;
		}
		i++;
	}
	return -1;
}

function isInsideCommentOrString(text, offset) {
	const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
	const beforeOnLine = text.slice(lineStart, offset);
	if (/^\s*\/\//.test(beforeOnLine)) {
		return true;
	}
	let inStr = false;
	for (let i = 0; i < beforeOnLine.length; i++) {
		if (!inStr && beforeOnLine[i] === '/' && beforeOnLine[i + 1] === '/') {
			return true;
		}
		if (beforeOnLine[i] === '\\' && inStr) {
			i++;
			continue;
		}
		if (beforeOnLine[i] === '"') {
			inStr = !inStr;
		}
	}
	return inStr;
}

function computeLineStarts(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '\n') {
			starts.push(i + 1);
		}
	}
	return starts;
}

function offsetToLineCol(lineStarts, offset) {
	let low = 0;
	let high = lineStarts.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (lineStarts[mid] <= offset) {
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	const line = Math.max(0, high);
	return { line, col: Math.max(0, offset - lineStarts[line]) };
}

// ---------------------------------------------------------------------------
// In-Memory Index Store
// ---------------------------------------------------------------------------

class MvcIndex {
	constructor() {
		/** @type {Map<string, ReturnType<typeof parseControllersFromCSharp>>} */
		this.controllersByFile = new Map();
		/** @type {Map<string, ReturnType<typeof parsePageModelsFromCSharp>>} */
		this.pageModelsByFile = new Map();
		/** @type {Map<string, ReturnType<typeof parseViewFileInfo>>} */
		this.viewsByFile = new Map();
		/** @type {Map<string, NonNullable<ReturnType<typeof parsePageFileInfo>>>} */
		this.pagesByFile = new Map();
	}

	/**
	 * @param {string} filePath
	 * @param {string} text
	 */
	indexCSharpFile(filePath, text) {
		const key = normalizePathKey(filePath);
		const controllers = parseControllersFromCSharp(text, filePath);
		if (controllers.length > 0) {
			this.controllersByFile.set(key, controllers);
		} else {
			this.controllersByFile.delete(key);
		}

		const pageModels = parsePageModelsFromCSharp(text, filePath);
		if (pageModels.length > 0) {
			this.pageModelsByFile.set(key, pageModels);
		} else {
			this.pageModelsByFile.delete(key);
		}
	}

	/**
	 * @param {string} filePath
	 */
	indexViewFile(filePath) {
		const key = normalizePathKey(filePath);
		this.viewsByFile.set(key, parseViewFileInfo(filePath));

		const pageInfo = parsePageFileInfo(filePath);
		if (pageInfo) {
			this.pagesByFile.set(key, pageInfo);
		} else {
			this.pagesByFile.delete(key);
		}
	}

	/**
	 * @param {string} filePath
	 */
	removeFile(filePath) {
		const key = normalizePathKey(filePath);
		this.controllersByFile.delete(key);
		this.pageModelsByFile.delete(key);
		this.viewsByFile.delete(key);
		this.pagesByFile.delete(key);
	}

	/**
	 * Removes a file or all indexed files under a directory prefix (for folder moves/renames/deletes).
	 * @param {string} targetPath
	 */
	removePathPrefix(targetPath) {
		const key = normalizePathKey(targetPath);
		const dirPrefix = key.endsWith('/') ? key : `${key}/`;
		for (const map of [this.controllersByFile, this.pageModelsByFile, this.viewsByFile, this.pagesByFile]) {
			for (const entryKey of Array.from(map.keys())) {
				if (entryKey === key || entryKey.startsWith(dirPrefix)) {
					map.delete(entryKey);
				}
			}
		}
	}

	clearViewsAndPages() {
		this.viewsByFile.clear();
		this.pagesByFile.clear();
	}

	clear() {
		this.controllersByFile.clear();
		this.pageModelsByFile.clear();
		this.viewsByFile.clear();
		this.pagesByFile.clear();
	}

	getAllControllers() {
		const all = [];
		for (const list of this.controllersByFile.values()) {
			for (const c of list) {
				all.push(c);
			}
		}
		return all;
	}

	getAllPageModels() {
		const all = [];
		for (const list of this.pageModelsByFile.values()) {
			for (const pm of list) {
				all.push(pm);
			}
		}
		return all;
	}

	getAllViews() {
		return Array.from(this.viewsByFile.values());
	}

	getAllPages() {
		return Array.from(this.pagesByFile.values());
	}

	/**
	 * Finds the PageModel(s) associated with a Razor Page `.cshtml` file.
	 * @param {string} pageFilePath
	 */
	getPageModelsForPage(pageFilePath) {
		const targetKey = normalizePathKey(pageFilePath);
		return this.getAllPageModels().filter(
			(pm) => pm.associatedPagePath && normalizePathKey(pm.associatedPagePath) === targetKey
		);
	}

	/**
	 * Finds controllers located in the same directory as `dirPath` (feature-folder convention).
	 * @param {string} dirPath
	 */
	getControllersInDirectory(dirPath) {
		const targetDir = normalizePathKey(dirPath);
		return this.getAllControllers().filter((c) => normalizePathKey(c.dirPath) === targetDir);
	}
}

function normalizePathKey(p) {
	return path.resolve(p).replace(/\\/g, '/').toLowerCase();
}

module.exports = {
	MvcIndex,
	parseControllersFromCSharp,
	parsePageModelsFromCSharp,
	findEnclosingControllerAt,
	parseViewFileInfo,
	parsePageFileInfo,
	normalizePathKey
};
