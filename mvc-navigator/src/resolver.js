'use strict';

const path = require('path');
const {
	findEnclosingControllerAt,
	parseViewFileInfo,
	parsePageFileInfo,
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
 *   kind: 'action' | 'controller' | 'view' | 'page' | 'page-handler' | 'page-model'
 * }>}
 */
function resolveTargets(ctx, currentFilePath, currentFileText, cursorOffset, index) {
	if (!ctx) {
		return [];
	}

	if (ctx.kind === 'view') {
		return resolveViewTargets(ctx, currentFilePath, currentFileText, cursorOffset, index);
	}

	if (ctx.kind === 'page') {
		return resolvePageTargets(ctx, currentFilePath, currentFileText, cursorOffset, index);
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

	let allViews = index.getAllViews();
	if (allViews.length === 0) {
		return [];
	}

	const isLayout = ctx.source === 'razor-layout';
	const viewDetail = isLayout ? 'Razor Layout' : 'Razor View';
	const mapViewTarget = (v) => toViewTarget(v, viewDetail);

	const normalizedCurrent = (currentFilePath || '').replace(/\\/g, '/');
	const currentFileKey = normalizePathKey(currentFilePath);
	if (isLayout) {
		allViews = allViews.filter((v) => normalizePathKey(v.filePath) !== currentFileKey);
		if (allViews.length === 0) {
			return [];
		}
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
		if (directMatches.length > 1 && !cleanedWithExt.startsWith('areas/')) {
			const rootMatches = directMatches.filter((v) => v.area === '');
			if (rootMatches.length > 0) {
				return rootMatches.map(mapViewTarget);
			}
		}
		return directMatches.map(mapViewTarget);
	}

	// 2. Explicit relative path like "../Shared/_AltchaWidget" or "./_SubPartial.cshtml"
	if (normalizedRaw.startsWith('./') || normalizedRaw.startsWith('../')) {
		const withExt = /\.cshtml$/i.test(normalizedRaw) ? normalizedRaw : `${normalizedRaw}.cshtml`;
		const resolvedKey = normalizePathKey(path.resolve(currentDirRaw, withExt));
		const exactRelative = allViews.filter((v) => normalizePathKey(v.filePath) === resolvedKey);
		if (exactRelative.length > 0) {
			return exactRelative.map(mapViewTarget);
		}
	}

	// 3. Subpath like "Partials/_AltchaWidget" or "Shared/_AltchaWidget"
	if (normalizedRaw.includes('/')) {
		const withExt = /\.cshtml$/i.test(normalizedRaw) ? normalizedRaw : `${normalizedRaw}.cshtml`;
		const resolvedKey = normalizePathKey(path.resolve(currentDirRaw, withExt));
		const exactFromCurrent = allViews.filter((v) => normalizePathKey(v.filePath) === resolvedKey);
		if (exactFromCurrent.length > 0) {
			return exactFromCurrent.map(mapViewTarget);
		}

		const suffixLower = `/${withExt.toLowerCase()}`;
		const suffixMatches = allViews.filter((v) => v.normalizedPath.toLowerCase().endsWith(suffixLower));
		if (suffixMatches.length > 0) {
			if (area) {
				const sameArea = suffixMatches.filter((v) => v.area.toLowerCase() === area);
				if (sameArea.length > 0) {
					return sameArea.map(mapViewTarget);
				}
			}
			const rootArea = suffixMatches.filter((v) => v.area === '');
			if (rootArea.length > 0) {
				return rootArea.map(mapViewTarget);
			}
			return suffixMatches.map(mapViewTarget);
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
		return sameDir.map(mapViewTarget);
	}

	// Priority 2: Standard controller view folder in the same area
	if (controllerName) {
		const sameAreaCtrlViews = matchingViews.filter(
			(v) => v.area.toLowerCase() === area && v.controllerFolder.toLowerCase() === controllerName
		);
		if (sameAreaCtrlViews.length > 0) {
			return sameAreaCtrlViews.map(mapViewTarget);
		}
	}

	// Priority 2.5: Ancestor directories within Pages/ (Razor Pages hierarchical layout/partial search)
	if (/(?:^|\/)Pages\//i.test(normalizedCurrent)) {
		const ancestorMatches = findInPagesAncestorDirs(matchingViews, currentDirRaw);
		if (ancestorMatches.length > 0) {
			return ancestorMatches.map(mapViewTarget);
		}
	}

	// Priority 3: Area Shared folder (Areas/<area>/Views/Shared/<view>.cshtml or Areas/<area>/Pages/Shared/<view>.cshtml)
	if (area) {
		const areaShared = matchingViews.filter(
			(v) => v.area.toLowerCase() === area && v.controllerFolder.toLowerCase() === 'shared'
		);
		if (areaShared.length > 0) {
			return preferMatchingViewRoot(areaShared, normalizedCurrent).map(mapViewTarget);
		}
	}

	// Priority 4: Root Shared folder (Views/Shared/<view>.cshtml or Pages/Shared/<view>.cshtml)
	const rootShared = matchingViews.filter(
		(v) => v.area === '' && v.controllerFolder.toLowerCase() === 'shared'
	);
	if (rootShared.length > 0) {
		return preferMatchingViewRoot(rootShared, normalizedCurrent).map(mapViewTarget);
	}

	// Priority 5: Any controller folder matching controllerName regardless of area
	if (controllerName) {
		const anyAreaCtrlViews = matchingViews.filter(
			(v) => v.controllerFolder.toLowerCase() === controllerName
		);
		if (anyAreaCtrlViews.length > 0) {
			return anyAreaCtrlViews.map(mapViewTarget);
		}
	}

	// Fallback: all matching views by name
	return matchingViews.map(mapViewTarget);
}

function findInPagesAncestorDirs(matchingViews, currentDirRaw) {
	let dir = path.dirname(currentDirRaw);
	while (dir && dir !== path.dirname(dir)) {
		const dirNorm = dir.replace(/\\/g, '/');
		if (!/(?:^|\/)Pages(?:\/|$)/i.test(dirNorm)) {
			break;
		}
		const dirKey = normalizePathKey(dir);
		const inDir = matchingViews.filter((v) => normalizePathKey(v.dirPath) === dirKey);
		if (inDir.length > 0) {
			return inDir;
		}
		const sharedKey = normalizePathKey(path.join(dir, 'Shared'));
		const inShared = matchingViews.filter((v) => normalizePathKey(v.dirPath) === sharedKey);
		if (inShared.length > 0) {
			return inShared;
		}
		if (/(?:^|\/)Pages$/i.test(dirNorm)) {
			break;
		}
		dir = path.dirname(dir);
	}
	return [];
}

function preferMatchingViewRoot(candidates, normalizedCurrent) {
	if (candidates.length <= 1) {
		return candidates;
	}
	if (/(?:^|\/)Pages\//i.test(normalizedCurrent)) {
		const inPages = candidates.filter((v) => /(?:^|\/)Pages\//i.test(v.normalizedPath));
		if (inPages.length > 0) {
			return inPages;
		}
	} else if (/(?:^|\/)Views\//i.test(normalizedCurrent)) {
		const inViews = candidates.filter((v) => /(?:^|\/)Views\//i.test(v.normalizedPath));
		if (inViews.length > 0) {
			return inViews;
		}
	}
	return candidates;
}

function toViewTarget(viewInfo, detail = 'Razor View') {
	const areaPrefix = viewInfo.area ? `[${viewInfo.area}] ` : '';
	return {
		filePath: viewInfo.filePath,
		line: 0,
		col: 0,
		label: `${areaPrefix}${viewInfo.controllerFolder}/${viewInfo.viewName}.cshtml`,
		detail,
		kind: 'view'
	};
}

// ---------------------------------------------------------------------------
// Razor Pages Resolution: asp-page / asp-page-handler / RedirectToPage / Url.Page
// ---------------------------------------------------------------------------

function resolvePageTargets(ctx, currentFilePath, currentFileText, _cursorOffset, index) {
	const normalizedCurrent = (currentFilePath || '').replace(/\\/g, '/');
	const currentPageFilePath = normalizedCurrent.toLowerCase().endsWith('.cshtml.cs')
		? currentFilePath.slice(0, -3)
		: currentFilePath;
	const currentPageInfo = parsePageFileInfo(currentPageFilePath);
	const implicitArea = currentPageInfo ? currentPageInfo.area : inferAreaFromPath(currentFilePath);
	const currentPageRoute = currentPageInfo ? currentPageInfo.pageRoute : null;
	const currentPageDir = currentPageRoute
		? path.posix.dirname(currentPageRoute)
		: inferPageDirFromPath(currentFilePath);

	const rawPageName = (ctx.pageName || '').trim().replace(/\\/g, '/');
	const targetHandlerLower = (ctx.handlerName || '').trim().toLowerCase();
	const allPages = index.getAllPages();
	const candidateRoutes = [];

	if (!rawPageName) {
		// Handler-only reference (e.g. asp-page-handler="AddRecord" or RedirectToPage(null, "AddRecord"))
		if (currentPageRoute) {
			candidateRoutes.push(currentPageRoute);
		}
	} else if (rawPageName.startsWith('/')) {
		candidateRoutes.push(normalizePageRoute(rawPageName));
	} else {
		const sameOrUnspecifiedArea =
			ctx.area.kind !== 'explicit' ||
			(ctx.area.value || '').toLowerCase() === (implicitArea || '').toLowerCase();

		if (currentPageDir && sameOrUnspecifiedArea) {
			const relRoute = normalizePageRoute(path.posix.join(currentPageDir, rawPageName));
			candidateRoutes.push(relRoute);
		}

		const rootRoute = normalizePageRoute(`/${rawPageName.replace(/^(?:\.\/)+/, '')}`);
		if (!candidateRoutes.includes(rootRoute)) {
			candidateRoutes.push(rootRoute);
		}
	}

	let matchedPages = [];
	if (allPages.length > 0) {
		for (const candidate of candidateRoutes) {
			const candLower = candidate.toLowerCase();
			const routeMatches = allPages.filter((p) => matchesPageRoute(p.pageRoute.toLowerCase(), candLower));
			if (routeMatches.length === 0) {
				continue;
			}

			const filtered = filterPagesByArea(routeMatches, ctx.area, implicitArea);
			if (filtered.length > 0) {
				matchedPages = filtered;
				break;
			}
		}
	}

	if (matchedPages.length === 0) {
		// Fallback for handler-only references when the .cshtml file is outside Pages/,
		// is a partial view (e.g. Pages/Records/_Form.cshtml), or uses @model to point to a PageModel.
		if (!rawPageName && targetHandlerLower) {
			return resolveFallbackPageHandlerTargets(
				currentFilePath,
				currentPageFilePath,
				currentFileText,
				implicitArea,
				targetHandlerLower,
				ctx.httpMethodHint,
				index
			);
		}
		return [];
	}

	const results = [];

	for (const pageInfo of matchedPages) {
		if (!targetHandlerLower) {
			results.push(toPageTarget(pageInfo));
			continue;
		}

		let pageModels = index.getPageModelsForPage(pageInfo.filePath);
		if (pageModels.length === 0 && !rawPageName) {
			pageModels = findPageModelsByModelDirective(currentFileText, currentFilePath, index);
		}
		const matchedHandlers = [];
		for (const pm of pageModels) {
			for (const h of pm.handlers) {
				if (h.handlerName.toLowerCase() === targetHandlerLower) {
					matchedHandlers.push({ pm, h });
				}
			}
		}

		if (matchedHandlers.length > 0) {
			const ranked = filterPageHandlersByHttpVerbHint(matchedHandlers, ctx.httpMethodHint);
			for (const { pm, h } of ranked) {
				results.push(toPageHandlerTarget(pageInfo, pm, h));
			}
		} else if (pageModels.length > 0) {
			results.push(toPageModelTarget(pageInfo, pageModels[0]));
		} else {
			results.push(toPageTarget(pageInfo));
		}
	}

	results.sort((a, b) => a.label.localeCompare(b.label) || a.line - b.line);
	return results;
}

function resolveFallbackPageHandlerTargets(
	currentFilePath,
	currentPageFilePath,
	currentFileText,
	implicitArea,
	targetHandlerLower,
	httpMethodHint,
	index
) {
	const pseudoPageInfo = { area: implicitArea || '' };

	// 1. Direct sibling .cshtml.cs (e.g. custom Razor Pages RootDirectory outside Pages/)
	let candidateModels = index.getPageModelsForPage(currentPageFilePath);

	// 2. @model Directive in the current .cshtml (e.g. partial view or PageModel in a separate .cs file)
	if (candidateModels.length === 0) {
		candidateModels = findPageModelsByModelDirective(currentFileText, currentFilePath, index);
	}

	// 3. Same-directory PageModels that define the requested handler (e.g. partial inside a page folder)
	let allowModelFallback = candidateModels.length > 0;
	if (candidateModels.length === 0 && currentFilePath) {
		const currentDirKey = normalizePathKey(path.dirname(currentFilePath));
		candidateModels = index
			.getAllPageModels()
			.filter(
				(pm) =>
					normalizePathKey(pm.dirPath) === currentDirKey &&
					pm.handlers.some((h) => h.handlerName.toLowerCase() === targetHandlerLower)
			);
	}

	const matchedHandlers = [];
	for (const pm of candidateModels) {
		for (const h of pm.handlers) {
			if (h.handlerName.toLowerCase() === targetHandlerLower) {
				matchedHandlers.push({ pm, h });
			}
		}
	}

	const results = [];
	if (matchedHandlers.length > 0) {
		const ranked = filterPageHandlersByHttpVerbHint(matchedHandlers, httpMethodHint);
		for (const { pm, h } of ranked) {
			results.push(toPageHandlerTarget(pseudoPageInfo, pm, h));
		}
	} else if (allowModelFallback && candidateModels.length > 0) {
		results.push(toPageModelTarget(pseudoPageInfo, candidateModels[0]));
	}

	results.sort((a, b) => a.label.localeCompare(b.label) || a.line - b.line);
	return results;
}

function findPageModelsByModelDirective(cshtmlText, currentFilePath, index) {
	if (!cshtmlText) {
		return [];
	}
	const modelMatch = /^\s*@model\s+([A-Za-z_][A-Za-z0-9_.]*)/m.exec(cshtmlText);
	if (!modelMatch) {
		return [];
	}
	const fullType = modelMatch[1];
	const simpleNameLower = fullType.slice(fullType.lastIndexOf('.') + 1).toLowerCase();
	const matches = index
		.getAllPageModels()
		.filter((pm) => pm.className.toLowerCase() === simpleNameLower);
	if (matches.length <= 1 || !currentFilePath) {
		return matches;
	}
	const currentDirKey = normalizePathKey(path.dirname(currentFilePath));
	const sameDir = matches.filter((pm) => normalizePathKey(pm.dirPath) === currentDirKey);
	return sameDir.length > 0 ? sameDir : matches;
}

function inferPageDirFromPath(filePath) {
	const normalized = (filePath || '').replace(/\\/g, '/');
	const match = /(?:^|\/)(?:Areas\/[^/]+\/)?Pages\/(.+)$/i.exec(normalized);
	if (!match) {
		return null;
	}
	const relDir = path.posix.dirname(match[1]);
	return relDir === '.' ? '/' : `/${relDir}`;
}

function normalizePageRoute(raw) {
	let cleaned = raw.replace(/\.cshtml$/i, '');
	cleaned = path.posix.normalize(cleaned);
	if (!cleaned.startsWith('/')) {
		cleaned = `/${cleaned}`;
	}
	if (cleaned.length > 1 && cleaned.endsWith('/')) {
		cleaned = cleaned.slice(0, -1);
	}
	return cleaned;
}

function matchesPageRoute(pageRouteLower, candidateRouteLower) {
	if (pageRouteLower === candidateRouteLower) {
		return true;
	}
	if (candidateRouteLower === '/') {
		return pageRouteLower === '/index';
	}
	return pageRouteLower === `${candidateRouteLower}/index`;
}

function filterPagesByArea(pages, areaSpec, implicitArea) {
	if (areaSpec.kind === 'explicit') {
		const explicitLower = (areaSpec.value || '').toLowerCase();
		return pages.filter((p) => p.area.toLowerCase() === explicitLower);
	}
	if (areaSpec.kind === 'unspecified') {
		const implicitLower = (implicitArea || '').toLowerCase();
		const inSameArea = pages.filter((p) => p.area.toLowerCase() === implicitLower);
		if (inSameArea.length > 0) {
			return inSameArea;
		}
	}
	return pages;
}

function filterPageHandlersByHttpVerbHint(entries, httpMethodHint) {
	if (!httpMethodHint || entries.length <= 1) {
		return entries;
	}
	const exact = entries.filter(({ h }) => h.httpMethod === httpMethodHint);
	return exact.length > 0 ? exact : entries;
}

function toPageTarget(pageInfo) {
	const areaPrefix = pageInfo.area ? `[${pageInfo.area}] ` : '';
	return {
		filePath: pageInfo.filePath,
		line: 0,
		col: 0,
		label: `${areaPrefix}${pageInfo.pageRoute}`,
		detail: 'Razor Page',
		kind: 'page'
	};
}

function toPageHandlerTarget(pageInfo, pm, h) {
	const areaPrefix = pageInfo.area ? `[${pageInfo.area}] ` : '';
	return {
		filePath: pm.filePath,
		line: h.line,
		col: h.col,
		label: `${areaPrefix}${pm.className}.${h.methodName}`,
		detail: `[${h.httpMethod}] Handler`,
		kind: 'page-handler'
	};
}

function toPageModelTarget(pageInfo, pm) {
	const areaPrefix = pageInfo.area ? `[${pageInfo.area}] ` : '';
	return {
		filePath: pm.filePath,
		line: pm.classLine,
		col: pm.classCol,
		label: `${areaPrefix}${pm.className}`,
		detail: 'PageModel',
		kind: 'page-model'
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
