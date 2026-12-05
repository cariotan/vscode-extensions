'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCursorContext } = require('../src/contextParser');

function offsetInside(text, needle) {
	const idx = text.indexOf(needle);
	assert.notEqual(idx, -1, `Could not find "${needle}" in test snippet`);
	return idx + Math.floor(needle.length / 2);
}

test('parses multi-line Razor asp-action with single quotes', () => {
	const code = `
		<a
			asp-action='GoToArea'
			asp-route-uiarea='V1'
			class='btn-action'
		>
			Go back
		</a>
	`;
	const ctx = parseCursorContext(code, offsetInside(code, 'GoToArea'), 'Areas/V2/Views/Home/Index.cshtml');
	assert.ok(ctx);
	assert.equal(ctx.kind, 'action');
	assert.equal(ctx.actionName, 'GoToArea');
	assert.equal(ctx.controllerName, null);
	assert.equal(ctx.area.kind, 'unspecified');
	assert.equal(ctx.httpMethodHint, 'GET');
});

test('parses Razor form with asp-action, asp-controller, and asp-route-area=""', () => {
	const code = `
		<form
			asp-action='Logout'
			asp-controller='Account'
			asp-route-area=''
		>
			<button>Logout</button>
		</form>
	`;

	// Cursor on asp-action
	const ctxAction = parseCursorContext(code, offsetInside(code, 'Logout'), 'Areas/V2/Views/Home/Index.cshtml');
	assert.ok(ctxAction);
	assert.equal(ctxAction.kind, 'action');
	assert.equal(ctxAction.actionName, 'Logout');
	assert.equal(ctxAction.controllerName, 'Account');
	assert.deepEqual(ctxAction.area, { kind: 'explicit', value: '' });
	assert.equal(ctxAction.httpMethodHint, 'POST');

	// Cursor on asp-controller -> still jumps to Logout action!
	const ctxCtrl = parseCursorContext(code, offsetInside(code, 'Account'), 'Areas/V2/Views/Home/Index.cshtml');
	assert.ok(ctxCtrl);
	assert.equal(ctxCtrl.kind, 'action');
	assert.equal(ctxCtrl.actionName, 'Logout');
	assert.equal(ctxCtrl.controllerName, 'Account');
	assert.equal(ctxCtrl.fallbackToController, false);
	assert.deepEqual(ctxCtrl.area, { kind: 'explicit', value: '' });
});

test('parses standalone asp-controller without asp-action -> defaults to Index with controller fallback', () => {
	const code = `<a asp-controller='Timer'>Timer</a>`;
	const ctx = parseCursorContext(code, offsetInside(code, 'Timer'), 'Areas/V2/Views/Home/Index.cshtml');
	assert.ok(ctx);
	assert.equal(ctx.kind, 'action');
	assert.equal(ctx.controllerName, 'Timer');
	assert.equal(ctx.actionName, 'Index');
	assert.equal(ctx.fallbackToController, true);
	assert.equal(ctx.httpMethodHint, 'GET');
});

test('parses inline @Url.Action inside Razor attribute', () => {
	const code = `<altcha-widget challengeurl='@Url.Action("Index", "AltchaChallenge")'></altcha-widget>`;
	const ctx = parseCursorContext(code, offsetInside(code, 'Index'), 'Views/Shared/_AltchaWidget.cshtml');
	assert.ok(ctx);
	assert.equal(ctx.kind, 'action');
	assert.equal(ctx.actionName, 'Index');
	assert.equal(ctx.controllerName, 'AltchaChallenge');
	assert.equal(ctx.source, 'csharp-call');
});

test('parses C# View("Index", model) as view navigation', () => {
	const code = `return View("Index", changeViewModel);`;
	const ctx = parseCursorContext(code, offsetInside(code, 'Index'), 'Views/ChangeView/ChangeViewController.cs');
	assert.ok(ctx);
	assert.equal(ctx.kind, 'view');
	assert.equal(ctx.viewName, 'Index');
});

test('parses C# PartialView("_AltchaWidget") as view navigation', () => {
	const code = `return PartialView("_AltchaWidget");`;
	const ctx = parseCursorContext(code, offsetInside(code, '_AltchaWidget'), 'Views/Account/AccountController.cs');
	assert.ok(ctx);
	assert.equal(ctx.kind, 'view');
	assert.equal(ctx.viewName, '_AltchaWidget');
});

test('parses C# RedirectToAction with controller and dynamic area', () => {
	const code = `return RedirectToAction("Index", "Home", new { area });`;
	const ctxAction = parseCursorContext(code, offsetInside(code, 'Index'), 'Views/ChangeView/ChangeViewController.cs');
	assert.ok(ctxAction);
	assert.equal(ctxAction.kind, 'action');
	assert.equal(ctxAction.actionName, 'Index');
	assert.equal(ctxAction.controllerName, 'Home');
	assert.equal(ctxAction.area.kind, 'dynamic');

	// Cursor on "Home" controller arg -> still jumps to Index action on Home
	const ctxCtrl = parseCursorContext(code, offsetInside(code, 'Home'), 'Views/ChangeView/ChangeViewController.cs');
	assert.ok(ctxCtrl);
	assert.equal(ctxCtrl.actionName, 'Index');
	assert.equal(ctxCtrl.controllerName, 'Home');
});

test('parses C# RedirectToAction with explicit string area and nameof area', () => {
	const code1 = `return RedirectToAction("Index", "Home", new { area = "V2" });`;
	const ctx1 = parseCursorContext(code1, offsetInside(code1, 'Index'), 'TestController.cs');
	assert.deepEqual(ctx1.area, { kind: 'explicit', value: 'V2' });

	const code2 = `return RedirectToAction("Index", "Home", new { area = nameof(V2) });`;
	const ctx2 = parseCursorContext(code2, offsetInside(code2, 'Index'), 'TestController.cs');
	assert.deepEqual(ctx2.area, { kind: 'explicit', value: 'V2' });

	const code3 = `return RedirectToAction("Login", "Account", new { area = "" });`;
	const ctx3 = parseCursorContext(code3, offsetInside(code3, 'Login'), 'TestController.cs');
	assert.deepEqual(ctx3.area, { kind: 'explicit', value: '' });
});

test('parses C# named arguments and Html.ActionLink', () => {
	const code1 = `return RedirectToAction(controllerName: "Account", actionName: "Login");`;
	const ctx1 = parseCursorContext(code1, offsetInside(code1, 'Login'), 'TestController.cs');
	assert.ok(ctx1);
	assert.equal(ctx1.actionName, 'Login');
	assert.equal(ctx1.controllerName, 'Account');

	const code2 = `@Html.ActionLink("Sign In", "Login", "Account")`;
	const ctx2 = parseCursorContext(code2, offsetInside(code2, 'Login'), 'Views/Home/Index.cshtml');
	assert.ok(ctx2);
	assert.equal(ctx2.actionName, 'Login');
	assert.equal(ctx2.controllerName, 'Account');

	// Cursor on link text (arg 0) should NOT trigger
	const ctxText = parseCursorContext(code2, offsetInside(code2, 'Sign In'), 'Views/Home/Index.cshtml');
	assert.equal(ctxText, null);
});

test('returns null for non-MVC strings so F12 is never overridden', () => {
	const code1 = `var msg = "Hello World";`;
	assert.equal(parseCursorContext(code1, offsetInside(code1, 'Hello'), 'Test.cs'), null);

	const code2 = `<div class='btn-action'>Click</div>`;
	assert.equal(parseCursorContext(code2, offsetInside(code2, 'btn-action'), 'Index.cshtml'), null);
});

test('parses Razor <partial name="..." /> when cursor is on name or anywhere inside the partial tag', () => {
	const code = `\t\t\t<partial name='_AltchaWidget' />`;

	// Cursor inside name value
	const ctxVal = parseCursorContext(code, offsetInside(code, '_AltchaWidget'), 'Views/Account/Login.cshtml');
	assert.ok(ctxVal);
	assert.equal(ctxVal.kind, 'view');
	assert.equal(ctxVal.viewName, '_AltchaWidget');
	assert.equal(ctxVal.source, 'tag-helper');
	assert.equal(code.slice(ctxVal.originRange.start, ctxVal.originRange.end), '_AltchaWidget');

	// Cursor on the `partial` tag name itself
	const ctxTag = parseCursorContext(code, offsetInside(code, 'partial'), 'Views/Account/Login.cshtml');
	assert.ok(ctxTag);
	assert.equal(ctxTag.kind, 'view');
	assert.equal(ctxTag.viewName, '_AltchaWidget');
	assert.equal(code.slice(ctxTag.originRange.start, ctxTag.originRange.end), 'partial');

	// Cursor on `name=` attribute name
	const ctxAttrName = parseCursorContext(code, offsetInside(code, 'name='), 'Views/Account/Login.cshtml');
	assert.ok(ctxAttrName);
	assert.equal(ctxAttrName.kind, 'view');
	assert.equal(ctxAttrName.viewName, '_AltchaWidget');

	// Cursor right after closing `/>` should NOT trigger
	const afterTagOffset = code.indexOf('/>') + 2;
	assert.equal(parseCursorContext(code, afterTagOffset, 'Views/Account/Login.cshtml'), null);
});

test('parses <partial> with model, fallback-name, and dynamic name safely', () => {
	const code = `
		<partial
			name="_AltchaWidget"
			fallback-name="_FallbackWidget"
			model="Model.Captcha"
		/>
	`;

	// Cursor on model value should NOT hijack F12
	assert.equal(parseCursorContext(code, offsetInside(code, 'Model.Captcha'), 'Views/Account/Login.cshtml'), null);

	// Cursor on fallback-name value resolves fallback-name
	const ctxFallback = parseCursorContext(code, offsetInside(code, '_FallbackWidget'), 'Views/Account/Login.cshtml');
	assert.ok(ctxFallback);
	assert.equal(ctxFallback.kind, 'view');
	assert.equal(ctxFallback.viewName, '_FallbackWidget');

	// Dynamic @ name should return null
	const dynCode = `<partial name='@Model.PartialName' />`;
	assert.equal(parseCursorContext(dynCode, offsetInside(dynCode, 'PartialName'), 'Views/Account/Login.cshtml'), null);
	assert.equal(parseCursorContext(dynCode, offsetInside(dynCode, 'partial'), 'Views/Account/Login.cshtml'), null);
});

test('parses Html.Partial / Html.PartialAsync in Razor', () => {
	const code = `@await Html.PartialAsync("_AltchaWidget", Model)`;
	const ctx = parseCursorContext(code, offsetInside(code, '_AltchaWidget'), 'Views/Account/Login.cshtml');
	assert.ok(ctx);
	assert.equal(ctx.kind, 'view');
	assert.equal(ctx.viewName, '_AltchaWidget');
	assert.equal(ctx.source, 'csharp-call');
});
