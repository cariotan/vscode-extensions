'use strict';

const path = require('path');
const {
	findEnclosingControllerAt,
	parseViewFileInfo,
	normalizePathKey
} = require('./controllerIndex');

/**
 * Resolves a parsed CursorContext into ranked navigation targets.
 *
 * @param {import('./contextParser').CursorContext} ctx
 * @param {string} currentFilePath
 * @param {string} currentFileText
 * @param {number} cursorOffset
 * @param {import('./controllerIndex').MvcIndex} index
 * @returns {Array<{
 *   filePath: string,
 *   line: number,
 *   col: number,
 *   label: string,
 *   detail: string,
 *   kind: 'action' | 'controller' | 'view'
 * }>}
 */
function resolveTargets(ctx, currentFilePath, currentFileText, cursorOffset, index) {
	if (!ctx) {
		return [];
	}

	if (ctx.kind === 'view') {
		return resolveViewTargets(ctx, currentFilePath, currentFileText, cursorOffset, index);
	}

	return resolveActionTargets(ctx, currentFilePath, currentFileText, cursorOffset, index);
}

// ---------------------------------------------------------------------------
// View Resolution: View("Index", ...) / PartialView("_Widget", ...) / <partial name="..." />
// ---------------------------------------------------------------------------

function resolveViewTargets(ctx, currentFilePath, currentFileText, cursorOffset, index) {
	const rawViewName = (ctx.viewName || '').trim();
	if (!rawViewName) {
		return [];
	}

	const allViews = index.getAllViews();
	if (allViews.length === 0) {
		return [];
	}

	const normalizedRaw = rawViewName.replace(/\\/g, '/');
	const ext = path.extname(currentFilePath).toLowerCase();
	const currentDirRaw = path.dirname(currentFilePath);
	const currentDir = normalizePathKey(currentDirRaw);

	let controllerName = null;
	let area = '';
	if (ext === '.cs') {
		const enclosingCtrl = findEnclosingControllerAt(currentFileText, cursorOffset, currentFilePath);
		controllerName = enclosingCtrl ? enclosingCtrl.controllerName.toLowerCase() : null;
		area = enclosingCtrl ? enclosingCtrl.area.toLowerCase() : inferAreaFromPath(currentFilePath).toLowerCase();
	} else if (ext === '.cshtml') {
		const coLocated = index.getControllersInDirectory(currentDirRaw);
		if (coLocated.length > 0) {
			controllerName = coLocated[0].controllerName.toLowerCase();
			area = (coLocated[0].area || '').toLowerCase();
		} else {
			const viewInfo = parseViewFileInfo(currentFilePath);
			controllerName = viewInfo.controllerFolder && viewInfo.controllerFolder.toLowerCase() !== 'shared'
				? viewInfo.controllerFolder.toLowerCase()
				: null;
			area = (viewInfo.area || '').toLowerCase();
		}
	}

	// 1. Explicit app-relative path like "~/Views/Shared/_Layout.cshtml" or "/Views/Home/Index.cshtml"
	if (normalizedRaw.startsWith('~/') || normalizedRaw.startsWith('/')) {
		const cleaned = normalizedRaw.replace(/^~?\//, '').toLowerCase();
		const cleanedWithExt = cleaned.endsWith('.cshtml') ? cleaned : `${cleaned}.cshtml`;
		const directMatches = allViews.filter(
			(v) => v.normalizedPath.toLowerCase().endsWith(`/${cleanedWithExt}`) ||
				v.normalizedPath.toLowerCase() === cleanedWithExt
		);
		return directMatches.map(toViewTarget);
	}

	// 2. Explicit relative path like "../Shared/_AltchaWidget" or "./_SubPartial.cshtml"
	if (normalizedRaw.startsWith('./') || normalizedRaw.startsWith('../')) {
		const withExt = /\.cshtml$/i.test(normalizedRaw) ? normalizedRaw : `${normalizedRaw}.cshtml`;
		const resolvedKey = normalizePathKey(path.resolve(currentDirRaw, withExt));
		const exactRelative = allViews.filter((v) => normalizePathKey(v.filePath) === resolvedKey);
		if (exactRelative.length > 0) {
			return exactRelative.map(toViewTarget);
		}
	}

	// 3. Subpath like "Partials/_AltchaWidget" or "Shared/_AltchaWidget"
	if (normalizedRaw.includes('/')) {
		const withExt = /\.cshtml$/i.test(normalizedRaw) ? normalizedRaw : `${normalizedRaw}.cshtml`;
		const resolvedKey = normalizePathKey(path.resolve(currentDirRaw, withExt));
		const exactFromCurrent = allViews.filter((v) => normalizePathKey(v.filePath) === resolvedKey);
		if (exactFromCurrent.length > 0) {
			return exactFromCurrent.map(toViewTarget);
		}

		const suffixLower = `/${withExt.toLowerCase()}`;
		const suffixMatches = allViews.filter((v) => v.normalizedPath.toLowerCase().endsWith(suffixLower));
		if (suffixMatches.length > 0) {
			if (area) {
				const sameArea = suffixMatches.filter((v) => v.area.toLowerCase() === area);
				if (sameArea.length > 0) {
					return sameArea.map(toViewTarget);
				}
			}
			const rootArea = suffixMatches.filter((v) => v.area === '');
			if (rootArea.length > 0) {
				return rootArea.map(toViewTarget);
			}
			return suffixMatches.map(toViewTarget);
		}
		return [];
	}

	// 4. Simple view / partial name like "_AltchaWidget" or "_AltchaWidget.cshtml"
	const targetViewName = normalizedRaw.replace(/\.cshtml$/i, '').toLowerCase();
	const matchingViews = allViews.filter((v) => v.viewName.toLowerCase() === targetViewName);
	if (matchingViews.length === 0) {
		return [];
	}

	// Priority 1: Co-located in the exact same directory (feature-folder layout)
	const sameDir = matchingViews.filter((v) => normalizePathKey(v.dirPath) === currentDir);
	if (sameDir.length > 0) {
		return sameDir.map(toViewTarget);
	}

	// Priority 2: Standard controller view folder in the same area
	if (controllerName) {
		const sameAreaCtrlViews = matchingViews.filter(
			(v) => v.area.toLowerCase() === area && v.controllerFolder.toLowerCase() === controllerName
		);
		if (sameAreaCtrlViews.length > 0) {
			return sameAreaCtrlViews.map(toViewTarget);
		}
	}

	// Priority 3: Area Shared folder (Areas/<area>/Views/Shared/<view>.cshtml)
	if (area) {
		const areaShared = matchingViews.filter(
			(v) => v.area.toLowerCase() === area && v.controllerFolder.toLowerCase() === 'shared'
		);
		if (areaShared.length > 0) {
			return areaShared.map(toViewTarget);
		}
	}

	// Priority 4: Root Shared folder (Views/Shared/<view>.cshtml or Pages/Shared/<view>.cshtml)
	const rootShared = matchingViews.filter(
		(v) => v.area === '' && v.controllerFolder.toLowerCase() === 'shared'
	);
	if (rootShared.length > 0) {
		return rootShared.map(toViewTarget);
	}

	// Priority 5: Any controller folder matching controllerName regardless of area
	if (controllerName) {
		const anyAreaCtrlViews = matchingViews.filter(
			(v) => v.controllerFolder.toLowerCase() === controllerName
		);
		if (anyAreaCtrlViews.length > 0) {
			return anyAreaCtrlViews.map(toViewTarget);
		}
	}

	// Fallback: all matching views by name
	return matchingViews.map(toViewTarget);
}

function toViewTarget(viewInfo) {
	const areaPrefix = viewInfo.area ? `[${viewInfo.area}] ` : '';
	return {
		filePath: viewInfo.filePath,
		line: 0,
		col: 0,
		label: `${areaPrefix}${viewInfo.controllerFolder}/${viewInfo.viewName}.cshtml`,
		detail: 'Razor View',
		kind: 'view'
	};
}

// ---------------------------------------------------------------------------
// Action / Controller Resolution
// ---------------------------------------------------------------------------

function resolveActionTargets(ctx, currentFilePath, currentFileText, cursorOffset, index) {
	const ext = path.extname(currentFilePath).toLowerCase();
	const currentDir = path.dirname(currentFilePath);

	// 1. Infer current file's implicit controller and implicit area
	let implicitController = null;
	let implicitArea = '';

	if (ext === '.cs') {
		const enclosing = findEnclosingControllerAt(currentFileText, cursorOffset, currentFilePath);
		if (enclosing) {
			implicitController = enclosing.controllerName;
			implicitArea = enclosing.area;
		} else {
			implicitArea = inferAreaFromPath(currentFilePath);
		}
	} else if (ext === '.cshtml') {
		const coLocated = index.getControllersInDirectory(currentDir);
		if (coLocated.length > 0) {
			implicitController = coLocated[0].controllerName;
			implicitArea = coLocated[0].area;
		} else {
			const viewInfo = parseViewFileInfo(currentFilePath);
			implicitController = viewInfo.controllerFolder && viewInfo.controllerFolder.toLowerCase() !== 'shared'
				? viewInfo.controllerFolder
				: null;
			implicitArea = viewInfo.area;
		}
	}

	// 2. Determine target controller name
	let targetControllerName = ctx.controllerName
		? stripControllerSuffix(ctx.controllerName)
		: implicitController;

	if (!targetControllerName) {
		return [];
	}

	const targetControllerLower = targetControllerName.toLowerCase();
	const allMatchingControllers = index
		.getAllControllers()
		.filter((c) => c.controllerName.toLowerCase() === targetControllerLower);

	if (allMatchingControllers.length === 0) {
		return [];
	}

	// 3. Apply area filtering
	let candidateControllers = allMatchingControllers;

	if (ctx.area.kind === 'explicit') {
		const explicitAreaLower = (ctx.area.value || '').toLowerCase();
		candidateControllers = allMatchingControllers.filter(
			(c) => c.area.toLowerCase() === explicitAreaLower
		);
	} else if (ctx.area.kind === 'unspecified') {
		const implicitAreaLower = (implicitArea || '').toLowerCase();
		const inSameArea = allMatchingControllers.filter(
			(c) => c.area.toLowerCase() === implicitAreaLower
		);
		// Prefer same area if found; if none exist in the implicit area (e.g. root view linking to Home in V1/V2/V3),
		// fall back to all matching controllers across areas.
		if (inSameArea.length > 0) {
			candidateControllers = inSameArea;
		}
	}
	// When ctx.area.kind === 'dynamic', keep allMatchingControllers across all areas.

	if (candidateControllers.length === 0) {
		return [];
	}

	// 4. Match target action on candidate controllers
	const targetActionLower = (ctx.actionName || '').toLowerCase();
	const matches = [];

	for (const ctrl of candidateControllers) {
		const matchedActions = targetActionLower
			? ctrl.actions.filter((a) =>
				a.actionNames.some((n) => n.toLowerCase() === targetActionLower)
			)
			: [];

		if (matchedActions.length > 0) {
			// If multiple overloads on this controller match, apply HTTP verb hint if available
			const ranked = filterByHttpVerbHint(matchedActions, ctx.httpMethodHint);
			for (const act of ranked) {
				matches.push(toActionTarget(ctrl, act));
			}
		} else if (ctx.fallbackToController) {
			matches.push(toControllerTarget(ctrl));
		}
	}

	// Sort deterministically by area then controller name then line
	matches.sort((a, b) => a.label.localeCompare(b.label) || a.line - b.line);
	return matches;
}

/**
 * If a controller has multiple overloads of the same action (e.g. [HttpGet] Login and [HttpPost] Login)
 * and the call site gives an HTTP verb hint (<form> -> POST, <a> / RedirectToAction -> GET),
 * narrows down to the matching verb when unambiguous.
 */
function filterByHttpVerbHint(actions, httpMethodHint) {
	if (!httpMethodHint || actions.length <= 1) {
		return actions;
	}

	const exactVerb = actions.filter((a) => a.httpMethods.includes(httpMethodHint));
	if (exactVerb.length > 0) {
		return exactVerb;
	}

	const unrestricted = actions.filter((a) => a.httpMethods.length === 0);
	if (unrestricted.length > 0) {
		return unrestricted;
	}

	return actions;
}

function toActionTarget(ctrl, act) {
	const areaPrefix = ctrl.area ? `[${ctrl.area}] ` : '';
	const verbStr = act.httpMethods.length > 0 ? `[${act.httpMethods.join(', ')}]` : 'Action';
	return {
		filePath: ctrl.filePath,
		line: act.line,
		col: act.col,
		label: `${areaPrefix}${ctrl.className}.${act.methodName}`,
		detail: verbStr,
		kind: 'action'
	};
}

function toControllerTarget(ctrl) {
	const areaPrefix = ctrl.area ? `[${ctrl.area}] ` : '';
	return {
		filePath: ctrl.filePath,
		line: ctrl.classLine,
		col: ctrl.classCol,
		label: `${areaPrefix}${ctrl.className}`,
		detail: 'Controller',
		kind: 'controller'
	};
}

function stripControllerSuffix(name) {
	const trimmed = name.trim();
	if (trimmed.length > 'Controller'.length && /controller$/i.test(trimmed)) {
		return trimmed.slice(0, -'Controller'.length);
	}
	return trimmed;
}

function inferAreaFromPath(filePath) {
	const normalized = filePath.replace(/\\/g, '/');
	const match = /(?:^|\/)Areas\/([^/]+)\//i.exec(normalized);
	return match ? match[1] : '';
}

module.exports = {
	resolveTargets
};
