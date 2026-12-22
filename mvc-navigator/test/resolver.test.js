'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseCursorContext } = require('../src/contextParser');
const { MvcIndex, parseControllersFromCSharp, parsePageModelsFromCSharp, parsePageFileInfo } = require('../src/controllerIndex');
const { resolveTargets } = require('../src/resolver');

function offsetInside(text, needle) {
	const idx = text.indexOf(needle);
	assert.notEqual(idx, -1, `Could not find "${needle}"`);
	return idx + Math.floor(needle.length / 2);
}

test('extracts area from C# namespace per ControllerNamespaceAreaConvention (even without [Area])', () => {
	const v2Timer = `
using CcTimerDatabase;

namespace V2;

public class TimerController(
	IHubContext<SessionHub> sessionHub
) : Controller
{
	[HttpGet]
	public async Task<IActionResult> Index()
	{
		return View("Index");
	}
}
`;
	const controllers = parseControllersFromCSharp(v2Timer, 'c:/repo/Areas/V2/Views/Timer/TimerController.cs');
	assert.equal(controllers.length, 1);
	assert.equal(controllers[0].controllerName, 'Timer');
	assert.equal(controllers[0].area, 'V2');
	assert.equal(controllers[0].actions.length, 1);
	assert.equal(controllers[0].actions[0].methodName, 'Index');
	assert.deepEqual(controllers[0].actions[0].httpMethods, ['GET']);
});

test('global namespace controller has empty area and skips nested records and [NonAction]', () => {
	const code = `
[Authorize]
public class ChangeViewController(IConfiguration config) : Controller
{
	[HttpGet]
	public async Task<IActionResult> Index()
	{
		return View("Index");
	}

	public record ChangeAreaFormModel
	{
		public string? Area { get; set; }
	}

	[NonAction]
	public void Helper() {}

	[HttpPost]
	[ActionName("SwitchArea")]
	public async Task<IActionResult> ChangeArea() => Ok();
}
`;
	const controllers = parseControllersFromCSharp(code, 'c:/repo/Views/ChangeView/ChangeViewController.cs');
	assert.equal(controllers.length, 1);
	assert.equal(controllers[0].area, '');
	assert.equal(controllers[0].actions.length, 2);
	assert.equal(controllers[0].actions[0].methodName, 'Index');
	assert.equal(controllers[0].actions[1].methodName, 'ChangeArea');
	assert.deepEqual(controllers[0].actions[1].actionNames, ['SwitchArea']);
	assert.deepEqual(controllers[0].actions[1].httpMethods, ['POST']);
});

test('ranks [HttpGet] vs [HttpPost] overloads based on tag context', () => {
	const index = new MvcIndex();
	const accountCtrl = `
public class AccountController : Controller
{
	[HttpGet]
	public IActionResult Login() => View();

	[HttpPost]
	public IActionResult Login(LoginModel model) => RedirectToAction("Login");
}
`;
	index.indexCSharpFile('c:/repo/Views/Account/AccountController.cs', accountCtrl);

	const formHtml = `<form asp-action='Login'><button>Go</button></form>`;
	const formCtx = parseCursorContext(formHtml, offsetInside(formHtml, 'Login'), 'c:/repo/Views/Account/Login.cshtml');
	const formTargets = resolveTargets(formCtx, 'c:/repo/Views/Account/Login.cshtml', formHtml, 0, index);
	assert.equal(formTargets.length, 1);
	assert.equal(formTargets[0].detail, '[POST]');

	const linkHtml = `<a asp-action='Login'>Sign in</a>`;
	const linkCtx = parseCursorContext(linkHtml, offsetInside(linkHtml, 'Login'), 'c:/repo/Views/Account/Register.cshtml');
	const linkTargets = resolveTargets(linkCtx, 'c:/repo/Views/Account/Register.cshtml', linkHtml, 0, index);
	assert.equal(linkTargets.length, 1);
	assert.equal(linkTargets[0].detail, '[GET]');
});

test('treats unattributed action overload as POST (even immediately after a nested public record)', () => {
	const index = new MvcIndex();
	const accountCtrl = `
public class AccountController : Controller
{
	[HttpGet]
	[AllowAnonymous]
	public async Task<IActionResult> TwoFactor(string? returnUrl = null)
	{
		return View("TwoFactor");
	}

	public record TwoFactorFormModel
	{
		[Field(true), NotNull]
		public string? Code { get; set; }

		[Display(Name = "Remember this device")]
		public bool RememberClient { get; set; }
	}
	[AllowAnonymous]
	public async Task<IActionResult> TwoFactor(
		[FromFormTypeName] TwoFactorFormModel form,
		string? returnUrl = null
	)
	{
		return RedirectToAction("Index", "Home");
	}
}
`;
	index.indexCSharpFile('c:/repo/Views/Account/AccountController.cs', accountCtrl);

	const controllers = index.getAllControllers();
	assert.equal(controllers[0].actions.length, 2);

	const formHtml = `
		<form
			asp-action='TwoFactor'
			asp-route-returnUrl='@ViewData["ReturnUrl"]'
		>
		</form>
	`;
	const formCtx = parseCursorContext(formHtml, offsetInside(formHtml, 'TwoFactor'), 'c:/repo/Views/Account/TwoFactor.cshtml');
	const formTargets = resolveTargets(formCtx, 'c:/repo/Views/Account/TwoFactor.cshtml', formHtml, 0, index);
	assert.equal(formTargets.length, 1);
	assert.equal(formTargets[0].detail, 'Action');
	assert.equal(formTargets[0].line, controllers[0].actions[1].line);

	const linkHtml = `<a asp-action='TwoFactor'>2FA</a>`;
	const linkCtx = parseCursorContext(linkHtml, offsetInside(linkHtml, 'TwoFactor'), 'c:/repo/Views/Account/TwoFactor.cshtml');
	const linkTargets = resolveTargets(linkCtx, 'c:/repo/Views/Account/TwoFactor.cshtml', linkHtml, 0, index);
	assert.equal(linkTargets.length, 1);
	assert.equal(linkTargets[0].detail, '[GET]');
	assert.equal(linkTargets[0].line, controllers[0].actions[0].line);
});

test('resolves <partial name="..." /> across co-located, area shared, root shared, relative, and subpath views', () => {
	const index = new MvcIndex();
	index.indexViewFile('c:/repo/Views/Shared/_AltchaWidget.cshtml');
	index.indexViewFile('c:/repo/Views/Shared/Partials/_Footer.cshtml');
	index.indexViewFile('c:/repo/Areas/V2/Views/Shared/_Nav.cshtml');
	index.indexViewFile('c:/repo/Areas/V2/Views/Home/_LocalBanner.cshtml');
	index.indexViewFile('c:/repo/Views/Shared/_LocalBanner.cshtml');

	const v2HomePath = 'c:/repo/Areas/V2/Views/Home/Index.cshtml';

	// 1. Root Shared fallback from an Area view: <partial name='_AltchaWidget' />
	const html1 = `<partial name='_AltchaWidget' />`;
	const ctx1 = parseCursorContext(html1, offsetInside(html1, 'partial'), v2HomePath);
	const targets1 = resolveTargets(ctx1, v2HomePath, html1, 0, index);
	assert.equal(targets1.length, 1);
	assert.match(targets1[0].filePath, /Views[\\/]Shared[\\/]_AltchaWidget\.cshtml$/i);

	// 2. Area Shared takes precedence for area views
	const html2 = `<partial name='_Nav' />`;
	const ctx2 = parseCursorContext(html2, offsetInside(html2, '_Nav'), v2HomePath);
	const targets2 = resolveTargets(ctx2, v2HomePath, html2, 0, index);
	assert.equal(targets2.length, 1);
	assert.match(targets2[0].filePath, /Areas[\\/]V2[\\/]Views[\\/]Shared[\\/]_Nav\.cshtml$/i);

	// 3. Co-located partial in same directory wins over Root Shared
	const html3 = `<partial name='_LocalBanner' />`;
	const ctx3 = parseCursorContext(html3, offsetInside(html3, '_LocalBanner'), v2HomePath);
	const targets3 = resolveTargets(ctx3, v2HomePath, html3, 0, index);
	assert.equal(targets3.length, 1);
	assert.match(targets3[0].filePath, /Areas[\\/]V2[\\/]Views[\\/]Home[\\/]_LocalBanner\.cshtml$/i);

	// 4. Relative path ../Shared/_Nav
	const html4 = `<partial name='../Shared/_Nav' />`;
	const ctx4 = parseCursorContext(html4, offsetInside(html4, '_Nav'), v2HomePath);
	const targets4 = resolveTargets(ctx4, v2HomePath, html4, 0, index);
	assert.equal(targets4.length, 1);
	assert.match(targets4[0].filePath, /Areas[\\/]V2[\\/]Views[\\/]Shared[\\/]_Nav\.cshtml$/i);

	// 5. Subpath Partials/_Footer
	const html5 = `<partial name='Partials/_Footer' />`;
	const ctx5 = parseCursorContext(html5, offsetInside(html5, '_Footer'), v2HomePath);
	const targets5 = resolveTargets(ctx5, v2HomePath, html5, 0, index);
	assert.equal(targets5.length, 1);
	assert.match(targets5[0].filePath, /Views[\\/]Shared[\\/]Partials[\\/]_Footer\.cshtml$/i);

	// 6. App-relative ~/Views/Shared/_AltchaWidget.cshtml
	const html6 = `<partial name='~/Views/Shared/_AltchaWidget.cshtml' />`;
	const ctx6 = parseCursorContext(html6, offsetInside(html6, '_AltchaWidget'), v2HomePath);
	const targets6 = resolveTargets(ctx6, v2HomePath, html6, 0, index);
	assert.equal(targets6.length, 1);
	assert.match(targets6[0].filePath, /Views[\\/]Shared[\\/]_AltchaWidget\.cshtml$/i);
});

test('parses Razor Pages metadata and PageModel handlers', () => {
	assert.deepEqual(parsePageFileInfo('c:/repo/Pages/Index.cshtml')?.pageRoute, '/Index');
	assert.deepEqual(parsePageFileInfo('c:/repo/Areas/Identity/Pages/Account/Login.cshtml')?.area, 'Identity');
	assert.deepEqual(parsePageFileInfo('c:/repo/Areas/Identity/Pages/Account/Login.cshtml')?.pageRoute, '/Account/Login');
	assert.equal(parsePageFileInfo('c:/repo/Pages/Shared/_Layout.cshtml'), null);
	assert.equal(parsePageFileInfo('c:/repo/Views/Home/Index.cshtml'), null);

	const pmCode = `
namespace MyApp.Pages.Orders;

public class EditModel(IOrderService orders) : PageModel
{
	public void OnGet(int id) {}

	public async Task<IActionResult> OnPostAsync() => RedirectToPage("./Index");

	public async Task<IActionResult> OnGetExportAsync() => Page();

	public async Task<IActionResult> OnPostExportAsync() => Page();

	public IActionResult OnPostDelete(int id) => RedirectToPage("./Index");

	[NonHandler]
	public void OnPostIgnored() {}

	public void OnPostageHelper() {}
}
`;
	const models = parsePageModelsFromCSharp(pmCode, 'c:/repo/Pages/Orders/Edit.cshtml.cs');
	assert.equal(models.length, 1);
	assert.equal(models[0].className, 'EditModel');
	assert.equal(models[0].associatedPagePath, 'c:/repo/Pages/Orders/Edit.cshtml');
	assert.deepEqual(
		models[0].handlers.map((h) => `${h.httpMethod}:${h.handlerName}:${h.methodName}`),
		[
			'GET::OnGet',
			'POST::OnPostAsync',
			'GET:Export:OnGetExportAsync',
			'POST:Export:OnPostExportAsync',
			'POST:Delete:OnPostDelete'
		]
	);
});

test('resolves Razor Pages asp-page, asp-page-handler, relative paths, areas, and Pages/Shared partials', () => {
	const index = new MvcIndex();
	index.indexViewFile('c:/repo/Pages/Index.cshtml');
	index.indexViewFile('c:/repo/Pages/Privacy.cshtml');
	index.indexViewFile('c:/repo/Pages/Orders/Index.cshtml');
	index.indexViewFile('c:/repo/Pages/Orders/Edit.cshtml');
	index.indexViewFile('c:/repo/Pages/Shared/_StatusMessage.cshtml');
	index.indexViewFile('c:/repo/Areas/Identity/Pages/Account/Login.cshtml');
	index.indexViewFile('c:/repo/Areas/Identity/Pages/Account/Register.cshtml');

	const editModelCode = `
public class EditModel : PageModel
{
	public IActionResult OnGetExport() => Page();
	public async Task<IActionResult> OnPostExportAsync() => Page();
	public async Task<IActionResult> OnPostDeleteAsync(int id) => RedirectToPage("./Index");
}
`;
	index.indexCSharpFile('c:/repo/Pages/Orders/Edit.cshtml.cs', editModelCode);

	const ordersEditPath = 'c:/repo/Pages/Orders/Edit.cshtml';
	const ordersEditCsPath = 'c:/repo/Pages/Orders/Edit.cshtml.cs';
	const identityLoginPath = 'c:/repo/Areas/Identity/Pages/Account/Login.cshtml';

	// 1. Relative sibling page from Pages/Orders/Edit.cshtml -> ./Index
	const html1 = `<a asp-page="./Index">Back</a>`;
	const ctx1 = parseCursorContext(html1, offsetInside(html1, './Index'), ordersEditPath);
	const targets1 = resolveTargets(ctx1, ordersEditPath, html1, 0, index);
	assert.equal(targets1.length, 1);
	assert.match(targets1[0].filePath, /Pages[\\/]Orders[\\/]Index\.cshtml$/i);

	// 2. Relative parent page ../Privacy
	const html2 = `<a asp-page="../Privacy">Privacy</a>`;
	const ctx2 = parseCursorContext(html2, offsetInside(html2, '../Privacy'), ordersEditPath);
	const targets2 = resolveTargets(ctx2, ordersEditPath, html2, 0, index);
	assert.equal(targets2.length, 1);
	assert.match(targets2[0].filePath, /Pages[\\/]Privacy\.cshtml$/i);

	// 3. Directory index shorthand: "/" -> /Index, "/Orders" -> /Orders/Index
	const html3 = `<a asp-page="/">Home</a>`;
	const ctx3 = parseCursorContext(html3, offsetInside(html3, '/'), ordersEditPath);
	const targets3 = resolveTargets(ctx3, ordersEditPath, html3, 0, index);
	assert.equal(targets3.length, 1);
	assert.match(targets3[0].filePath, /Pages[\\/]Index\.cshtml$/i);

	const html4 = `<a asp-page="/Orders">Orders</a>`;
	const ctx4 = parseCursorContext(html4, offsetInside(html4, '/Orders'), ordersEditPath);
	const targets4 = resolveTargets(ctx4, ordersEditPath, html4, 0, index);
	assert.equal(targets4.length, 1);
	assert.match(targets4[0].filePath, /Pages[\\/]Orders[\\/]Index\.cshtml$/i);

	// 4. Area page via asp-area="Identity"
	const html5 = `<a asp-area="Identity" asp-page="/Account/Login">Login</a>`;
	const ctx5 = parseCursorContext(html5, offsetInside(html5, '/Account/Login'), ordersEditPath);
	const targets5 = resolveTargets(ctx5, ordersEditPath, html5, 0, index);
	assert.equal(targets5.length, 1);
	assert.match(targets5[0].filePath, /Areas[\\/]Identity[\\/]Pages[\\/]Account[\\/]Login\.cshtml$/i);

	// 5. Relative page inside an Area (Identity Login -> Register)
	const html6 = `<a asp-page="./Register">Register</a>`;
	const ctx6 = parseCursorContext(html6, offsetInside(html6, './Register'), identityLoginPath);
	const targets6 = resolveTargets(ctx6, identityLoginPath, html6, 0, index);
	assert.equal(targets6.length, 1);
	assert.match(targets6[0].filePath, /Areas[\\/]Identity[\\/]Pages[\\/]Account[\\/]Register\.cshtml$/i);

	// 6. asp-page-handler on current page disambiguates GET vs POST
	const html7a = `<a asp-page-handler="Export">Export GET</a>`;
	const ctx7a = parseCursorContext(html7a, offsetInside(html7a, 'Export'), ordersEditPath);
	const targets7a = resolveTargets(ctx7a, ordersEditPath, html7a, 0, index);
	assert.equal(targets7a.length, 1);
	assert.equal(targets7a[0].label, 'EditModel.OnGetExport');
	assert.equal(targets7a[0].detail, '[GET] Handler');

	const html7b = `<form asp-page-handler="Export"><button>Export POST</button></form>`;
	const ctx7b = parseCursorContext(html7b, offsetInside(html7b, 'Export'), ordersEditPath);
	const targets7b = resolveTargets(ctx7b, ordersEditPath, html7b, 0, index);
	assert.equal(targets7b.length, 1);
	assert.equal(targets7b[0].label, 'EditModel.OnPostExportAsync');
	assert.equal(targets7b[0].detail, '[POST] Handler');

	// 7. RedirectToPage("./Index") from Pages/Orders/Edit.cshtml.cs -> Pages/Orders/Index.cshtml
	const csRedirectIdx = editModelCode.indexOf('./Index');
	const csCtx = parseCursorContext(editModelCode, csRedirectIdx + 2, ordersEditCsPath);
	const csTargets = resolveTargets(csCtx, ordersEditCsPath, editModelCode, csRedirectIdx + 2, index);
	assert.equal(csTargets.length, 1);
	assert.match(csTargets[0].filePath, /Pages[\\/]Orders[\\/]Index\.cshtml$/i);

	// 8. <partial name="_StatusMessage" /> resolves to Pages/Shared/_StatusMessage.cshtml
	const html8 = `<partial name="_StatusMessage" />`;
	const ctx8 = parseCursorContext(html8, offsetInside(html8, '_StatusMessage'), ordersEditPath);
	const targets8 = resolveTargets(ctx8, ordersEditPath, html8, 0, index);
	assert.equal(targets8.length, 1);
	assert.match(targets8[0].filePath, /Pages[\\/]Shared[\\/]_StatusMessage\.cshtml$/i);
});

test('resolves single-quoted asp-page-handler across standard pages, custom root dirs, partials, and partial PageModels', () => {
	const index = new MvcIndex();

	// 1. Custom root directory outside Pages/ (e.g. Features/Records/Index.cshtml + Index.cshtml.cs)
	const featurePagePath = 'c:/repo/Features/Records/Index.cshtml';
	const featureModelCode = `
public partial class IndexModel
{
	public async Task<IActionResult> OnPostAddRecordAsync() => RedirectToPage();
}
`;
	index.indexViewFile(featurePagePath);
	index.indexCSharpFile('c:/repo/Features/Records/Index.cshtml.cs', featureModelCode);

	const btnHtml = `<button type='submit' asp-page-handler='AddRecord'>Add</button>`;
	const btnCtx = parseCursorContext(btnHtml, offsetInside(btnHtml, 'AddRecord'), featurePagePath);
	assert.ok(btnCtx);
	assert.equal(btnCtx.kind, 'page');
	assert.equal(btnCtx.handlerName, 'AddRecord');
	assert.equal(btnCtx.httpMethodHint, 'POST');

	const btnTargets = resolveTargets(btnCtx, featurePagePath, btnHtml, 0, index);
	assert.equal(btnTargets.length, 1);
	assert.equal(btnTargets[0].label, 'IndexModel.OnPostAddRecordAsync');
	assert.equal(btnTargets[0].detail, '[POST] Handler');
	assert.match(btnTargets[0].filePath, /Features[\\/]Records[\\/]Index\.cshtml\.cs$/i);

	// 2. Partial view under Pages/Records/_AddRecordForm.cshtml using @model
	const pagesIndexPath = 'c:/repo/Pages/Records/Index.cshtml';
	const pagesPartialPath = 'c:/repo/Pages/Records/_AddRecordForm.cshtml';
	const recordsModelCode = `
public class RecordsModel : PageModel
{
	public IActionResult OnPostAddRecord() => Page();
}
`;
	index.indexViewFile(pagesIndexPath);
	index.indexViewFile(pagesPartialPath);
	index.indexCSharpFile('c:/repo/Pages/Records/Index.cshtml.cs', recordsModelCode);

	const partialWithModelHtml = `@model MyApp.Pages.Records.RecordsModel\n<form asp-page-handler='AddRecord'></form>`;
	const partialCtx1 = parseCursorContext(partialWithModelHtml, offsetInside(partialWithModelHtml, 'AddRecord'), pagesPartialPath);
	const partialTargets1 = resolveTargets(partialCtx1, pagesPartialPath, partialWithModelHtml, 0, index);
	assert.equal(partialTargets1.length, 1);
	assert.equal(partialTargets1[0].label, 'RecordsModel.OnPostAddRecord');

	// 3. Partial view under Pages/Records/_AddRecordForm.cshtml without @model -> same-directory PageModel fallback
	const partialNoModelHtml = `<form asp-page-handler='AddRecord'></form>`;
	const partialCtx2 = parseCursorContext(partialNoModelHtml, offsetInside(partialNoModelHtml, 'AddRecord'), pagesPartialPath);
	const partialTargets2 = resolveTargets(partialCtx2, pagesPartialPath, partialNoModelHtml, 0, index);
	assert.equal(partialTargets2.length, 1);
	assert.equal(partialTargets2[0].label, 'RecordsModel.OnPostAddRecord');
});

test('end-to-end against real AspNetCore.Grace workspace files', (t) => {
	const repoRoot = path.resolve(__dirname, '..', '..');
	const v2HomeViewPath = path.join(repoRoot, 'Areas', 'V2', 'Views', 'Home', 'Index.cshtml');
	if (!fs.existsSync(v2HomeViewPath)) {
		t.skip('AspNetCore.Grace workspace not located at parent directory');
		return;
	}
	const index = new MvcIndex();

	// Walk real repo files (excluding bin/obj/node_modules/.git/vscode-mvc-navigator)
	function walk(dir) {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (['bin', 'obj', 'node_modules', '.git', 'vscode-mvc-navigator'].includes(entry.name)) {
				continue;
			}
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.name.endsWith('.cs')) {
				index.indexCSharpFile(full, fs.readFileSync(full, 'utf8'));
			} else if (entry.name.endsWith('.cshtml')) {
				index.indexViewFile(full);
			}
		}
	}
	walk(repoRoot);

	// 1. Areas/V2/Views/Home/Index.cshtml -> asp-action='GoToArea' -> V2 HomeController.GoToArea
	const v2HomeViewText = fs.readFileSync(v2HomeViewPath, 'utf8');

	const goToAreaOffset = offsetInside(v2HomeViewText, 'GoToArea');
	const goToAreaCtx = parseCursorContext(v2HomeViewText, goToAreaOffset, v2HomeViewPath);
	const goToAreaTargets = resolveTargets(goToAreaCtx, v2HomeViewPath, v2HomeViewText, goToAreaOffset, index);
	assert.equal(goToAreaTargets.length, 1);
	assert.match(goToAreaTargets[0].filePath, /Areas[\\/]V2[\\/]Views[\\/]Home[\\/]HomeController\.cs$/i);
	assert.equal(goToAreaTargets[0].label, '[V2] HomeController.GoToArea');

	// 2. Areas/V2/Views/Home/Index.cshtml -> asp-controller='Timer' (no asp-action, no [Area] on TimerController!) -> V2 TimerController.Index
	const timerAttrIdx = v2HomeViewText.indexOf("asp-controller='Timer'");
	const timerOffset = timerAttrIdx + "asp-controller='".length + 2;
	const timerCtx = parseCursorContext(v2HomeViewText, timerOffset, v2HomeViewPath);
	const timerTargets = resolveTargets(timerCtx, v2HomeViewPath, v2HomeViewText, timerOffset, index);
	assert.equal(timerTargets.length, 1);
	assert.match(timerTargets[0].filePath, /Areas[\\/]V2[\\/]Views[\\/]Timer[\\/]TimerController\.cs$/i);
	assert.equal(timerTargets[0].label, '[V2] TimerController.Index');

	// 3. Areas/V2/Views/Home/Index.cshtml -> asp-controller='ChangeView' asp-route-area='' -> root ChangeViewController.Index
	const changeViewAttrIdx = v2HomeViewText.indexOf("asp-controller='ChangeView'");
	const changeViewOffset = changeViewAttrIdx + "asp-controller='".length + 3;
	const changeViewCtx = parseCursorContext(v2HomeViewText, changeViewOffset, v2HomeViewPath);
	const changeViewTargets = resolveTargets(changeViewCtx, v2HomeViewPath, v2HomeViewText, changeViewOffset, index);
	assert.equal(changeViewTargets.length, 1);
	assert.match(changeViewTargets[0].filePath, /Views[\\/]ChangeView[\\/]ChangeViewController\.cs$/i);
	assert.equal(changeViewTargets[0].label, 'ChangeViewController.Index');

	// 4. Areas/V2/Views/Home/Index.cshtml -> asp-controller='Account' on Logout form -> AccountController.Logout
	const logoutCtrlAttrIdx = v2HomeViewText.indexOf("asp-controller='Account'");
	const logoutCtrlOffset = logoutCtrlAttrIdx + "asp-controller='".length + 3;
	const logoutCtrlCtx = parseCursorContext(v2HomeViewText, logoutCtrlOffset, v2HomeViewPath);
	const logoutCtrlTargets = resolveTargets(logoutCtrlCtx, v2HomeViewPath, v2HomeViewText, logoutCtrlOffset, index);
	assert.equal(logoutCtrlTargets.length, 1);
	assert.match(logoutCtrlTargets[0].filePath, /Views[\\/]Account[\\/]AccountController\.cs$/i);
	assert.equal(logoutCtrlTargets[0].label, 'AccountController.Logout');

	// 5. Views/ChangeView/ChangeViewController.cs -> return View("Index", changeViewModel) -> Views/ChangeView/Index.cshtml
	const changeViewCtrlPath = path.join(repoRoot, 'Views', 'ChangeView', 'ChangeViewController.cs');
	const changeViewCtrlText = fs.readFileSync(changeViewCtrlPath, 'utf8');
	const viewIndexIdx = changeViewCtrlText.indexOf('View("Index"');
	const viewIndexOffset = viewIndexIdx + 'View("'.length + 2;
	const viewIndexCtx = parseCursorContext(changeViewCtrlText, viewIndexOffset, changeViewCtrlPath);
	const viewIndexTargets = resolveTargets(viewIndexCtx, changeViewCtrlPath, changeViewCtrlText, viewIndexOffset, index);
	assert.equal(viewIndexTargets.length, 1);
	assert.match(viewIndexTargets[0].filePath, /Views[\\/]ChangeView[\\/]Index\.cshtml$/i);

	// 6. Views/ChangeView/ChangeViewController.cs -> return RedirectToAction("Index", "Home", new { area }) -> V1, V2, V3 HomeController.Index
	const redirIdx = changeViewCtrlText.indexOf('RedirectToAction("Index", "Home"');
	const redirOffset = redirIdx + 'RedirectToAction("'.length + 2;
	const redirCtx = parseCursorContext(changeViewCtrlText, redirOffset, changeViewCtrlPath);
	const redirTargets = resolveTargets(redirCtx, changeViewCtrlPath, changeViewCtrlText, redirOffset, index);
	assert.equal(redirTargets.length, 3);
	const labels = redirTargets.map((t) => t.label);
	assert.deepEqual(labels, ['[V1] HomeController.Index', '[V2] HomeController.Index', '[V3] HomeController.Index']);
});

test('MvcIndex.removePathPrefix and clearViewsAndPages handle folder moves without touching siblings', () => {
	const index = new MvcIndex();
	index.indexViewFile('/app/Pages/Index.cshtml');
	index.indexViewFile('/app/Account/Login.cshtml');
	index.indexViewFile('/app/AccountExtra/Other.cshtml');
	index.indexCSharpFile('/app/Account/LoginModel.cs', 'public class LoginModel : PageModel { public void OnGet() {} }');

	index.removePathPrefix('/app/Account');
	assert.equal(index.getAllPageModels().length, 0);
	const remainingViews = index.getAllViews().map((v) => v.filePath).sort();
	assert.deepEqual(remainingViews, ['/app/AccountExtra/Other.cshtml', '/app/Pages/Index.cshtml']);

	index.indexViewFile('/app/Pages/Account/Login.cshtml');
	assert.equal(index.getAllPages().length, 2);

	index.clearViewsAndPages();
	assert.equal(index.getAllViews().length, 0);
	assert.equal(index.getAllPages().length, 0);
});

test('resolves relative RedirectToPage from standalone PageModel .cs file under Pages/', () => {
	const index = new MvcIndex();
	index.indexViewFile('/app/Pages/Account/Login.cshtml');
	index.indexViewFile('/app/Pages/Account/TwoFactor.cshtml');
	index.indexViewFile('/app/Pages/Index.cshtml');

	const modelPath = '/app/Pages/Account/LoginModel.cs';
	const modelCode = `
public class LoginModel : PageModel
{
	public IActionResult OnPost() => RedirectToPage("TwoFactor");
}
`;
	const offset = modelCode.indexOf('"TwoFactor"') + 3;
	const ctx = parseCursorContext(modelCode, offset, modelPath);
	const targets = resolveTargets(ctx, modelPath, modelCode, offset, index);
	assert.equal(targets.length, 1);
	assert.equal(targets[0].filePath, '/app/Pages/Account/TwoFactor.cshtml');
	assert.equal(targets[0].label, '/Account/TwoFactor');
});

test('resolves Layout = "_Layout" across MVC Views, Areas, Razor Pages, hybrid apps, ancestor dirs, and explicit paths', () => {
	const index = new MvcIndex();
	index.indexViewFile('c:/repo/Views/Shared/_Layout.cshtml');
	index.indexViewFile('c:/repo/Views/Shared/_AuthLayout.cshtml');
	index.indexViewFile('c:/repo/Areas/V2/Views/Shared/_Layout.cshtml');
	index.indexViewFile('c:/repo/Pages/Shared/_Layout.cshtml');
	index.indexViewFile('c:/repo/Pages/Admin/_AdminLayout.cshtml');
	index.indexViewFile('c:/repo/Areas/Identity/Pages/Account/Manage/_Layout.cshtml');

	const layoutSnippet = `@{\n\tLayout = "_Layout";\n}`;

	// 1. MVC root _ViewStart.cshtml -> Views/Shared/_Layout.cshtml (disambiguates from Pages/Shared/_Layout.cshtml)
	const viewsStart = 'c:/repo/Views/_ViewStart.cshtml';
	const ctx1 = parseCursorContext(layoutSnippet, offsetInside(layoutSnippet, '_Layout'), viewsStart);
	const targets1 = resolveTargets(ctx1, viewsStart, layoutSnippet, 0, index);
	assert.equal(targets1.length, 1);
	assert.match(targets1[0].filePath, /Views[\\/]Shared[\\/]_Layout\.cshtml$/i);
	assert.equal(targets1[0].detail, 'Razor Layout');

	// 2. Razor Pages _ViewStart.cshtml -> Pages/Shared/_Layout.cshtml
	const pagesStart = 'c:/repo/Pages/_ViewStart.cshtml';
	const ctx2 = parseCursorContext(layoutSnippet, offsetInside(layoutSnippet, '_Layout'), pagesStart);
	const targets2 = resolveTargets(ctx2, pagesStart, layoutSnippet, 0, index);
	assert.equal(targets2.length, 1);
	assert.match(targets2[0].filePath, /Pages[\\/]Shared[\\/]_Layout\.cshtml$/i);

	// 3. Area _ViewStart.cshtml -> Areas/V2/Views/Shared/_Layout.cshtml
	const v2Start = 'c:/repo/Areas/V2/Views/_ViewStart.cshtml';
	const ctx3 = parseCursorContext(layoutSnippet, offsetInside(layoutSnippet, '_Layout'), v2Start);
	const targets3 = resolveTargets(ctx3, v2Start, layoutSnippet, 0, index);
	assert.equal(targets3.length, 1);
	assert.match(targets3[0].filePath, /Areas[\\/]V2[\\/]Views[\\/]Shared[\\/]_Layout\.cshtml$/i);

	// 4. Area view referencing root-only layout falls back to Views/Shared/_AuthLayout.cshtml
	const authSnippet = `@{ Layout = "_AuthLayout"; }`;
	const v2Login = 'c:/repo/Areas/V2/Views/Account/Login.cshtml';
	const ctx4 = parseCursorContext(authSnippet, offsetInside(authSnippet, '_AuthLayout'), v2Login);
	const targets4 = resolveTargets(ctx4, v2Login, authSnippet, 0, index);
	assert.equal(targets4.length, 1);
	assert.match(targets4[0].filePath, /Views[\\/]Shared[\\/]_AuthLayout\.cshtml$/i);

	// 5. Razor Pages nested page finds ancestor Pages/Admin/_AdminLayout.cshtml
	const adminSnippet = `@{ Layout = "_AdminLayout"; }`;
	const adminUsersPage = 'c:/repo/Pages/Admin/Users/Index.cshtml';
	const ctx5 = parseCursorContext(adminSnippet, offsetInside(adminSnippet, '_AdminLayout'), adminUsersPage);
	const targets5 = resolveTargets(ctx5, adminUsersPage, adminSnippet, 0, index);
	assert.equal(targets5.length, 1);
	assert.match(targets5[0].filePath, /Pages[\\/]Admin[\\/]_AdminLayout\.cshtml$/i);

	// 6. Nested _Layout.cshtml referencing parent Layout = "_Layout" excludes itself and resolves root layout
	const nestedLayoutPath = 'c:/repo/Areas/V2/Views/Shared/_Layout.cshtml';
	const ctx6 = parseCursorContext(layoutSnippet, offsetInside(layoutSnippet, '_Layout'), nestedLayoutPath);
	const targets6 = resolveTargets(ctx6, nestedLayoutPath, layoutSnippet, 0, index);
	assert.equal(targets6.length, 1);
	assert.match(targets6[0].filePath, /^c:[\\/]repo[\\/]Views[\\/]Shared[\\/]_Layout\.cshtml$/i);

	// 7. Explicit app-relative path Layout = "~/Views/Shared/_Layout.cshtml"
	const explicitSnippet = `@{ Layout = "~/Views/Shared/_Layout.cshtml"; }`;
	const ctx7 = parseCursorContext(explicitSnippet, offsetInside(explicitSnippet, '_Layout'), pagesStart);
	const targets7 = resolveTargets(ctx7, pagesStart, explicitSnippet, 0, index);
	assert.equal(targets7.length, 1);
	assert.match(targets7[0].filePath, /^c:[\\/]repo[\\/]Views[\\/]Shared[\\/]_Layout\.cshtml$/i);
});
