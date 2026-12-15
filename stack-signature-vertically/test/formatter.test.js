'use strict';

const assert = require('assert');
const { formatSignatureVertically } = require('../formatter');

let passed = 0;
let failed = 0;

function test(name, fn) {
	try {
		fn();
		passed++;
		console.log(`  PASS  ${name}`);
	} catch (err) {
		failed++;
		console.error(`  FAIL  ${name}`);
		console.error(`        ${err.message}`);
	}
}

console.log('Running stack-signature-vertically formatter tests...\n');

test('User bug: async Task with tuple return type', () => {
	const input = '\tpublic async Task<(bool success, bool requireTwoFactor, string? error)> Login(string username, string password, bool isPersistent, bool lockoutOnFailure)';
	const expected = [
		'\tpublic async Task<(bool success, bool requireTwoFactor, string? error)> Login(',
		'\t\tstring username,',
		'\t\tstring password,',
		'\t\tbool isPersistent,',
		'\t\tbool lockoutOnFailure',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Standalone tuple return type (no Task<> wrapper)', () => {
	const input = '\tpublic (bool success, bool requireTwoFactor, string? error) Login(string username, string password)';
	const expected = [
		'\tpublic (bool success, bool requireTwoFactor, string? error) Login(',
		'\t\tstring username,',
		'\t\tstring password',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Nullable tuple return type', () => {
	const input = '\tpublic (bool success, string? error)? Login(string username, string password)';
	const expected = [
		'\tpublic (bool success, string? error)? Login(',
		'\t\tstring username,',
		'\t\tstring password',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Array of tuples return type', () => {
	const input = '\tpublic (int x, int y)[] GetPoints(int count, int offset)';
	const expected = [
		'\tpublic (int x, int y)[] GetPoints(',
		'\t\tint count,',
		'\t\tint offset',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Explicit interface implementation with tuple return type and generic method', () => {
	const input = '\t(bool ok, string err) IAuthService.Login<T>(string username, string password)';
	const expected = [
		'\t(bool ok, string err) IAuthService.Login<T>(',
		'\t\tstring username,',
		'\t\tstring password',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Tuple parameters inside method signature', () => {
	const input = '\tpublic void Process((int x, int y) point, (string first, string last) name, bool active)';
	const expected = [
		'\tpublic void Process(',
		'\t\t(int x, int y) point,',
		'\t\t(string first, string last) name,',
		'\t\tbool active',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Attributes on same line before method', () => {
	const input = '\t[HttpPost("login")] [Authorize(Roles = "Admin,User")] public IActionResult Login([FromBody] LoginDto dto, CancellationToken ct)';
	const expected = [
		'\t[HttpPost("login")] [Authorize(Roles = "Admin,User")] public IActionResult Login(',
		'\t\t[FromBody] LoginDto dto,',
		'\t\tCancellationToken ct',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Monster C# signature: attribute + tuple return + generic + lambda comparison + verbatim string + where new()', () => {
	const input = '\t[HttpPost("login")] public async Task<(bool ok, string? err)> Login<TUser>([FromBody] (string u, string p) creds, Dictionary<string, (int a, int b)> meta, Func<int, bool> check = x => x < 10 && x > 0, string path = @"C:\\a,b\\") where TUser : new()';
	const expected = [
		'\t[HttpPost("login")] public async Task<(bool ok, string? err)> Login<TUser>(',
		'\t\t[FromBody] (string u, string p) creds,',
		'\t\tDictionary<string, (int a, int b)> meta,',
		'\t\tFunc<int, bool> check = x => x < 10 && x > 0,',
		'\t\tstring path = @"C:\\a,b\\"',
		'\t) where TUser : new()',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Constructor with : base(...) defaults to constructor params', () => {
	const input = '\tpublic MyService(ILogger logger, IRepo repo) : base(logger, "default")';
	const expected = [
		'\tpublic MyService(',
		'\t\tILogger logger,',
		'\t\tIRepo repo',
		'\t) : base(logger, "default")',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Constructor with cursor inside : base(...) formats base(...)', () => {
	const input = '\tpublic MyService(ILogger logger, IRepo repo) : base(logger, "default")';
	const cursorOffset = input.indexOf('"default"');
	const expected = [
		'\tpublic MyService(ILogger logger, IRepo repo) : base(',
		'\t\tlogger,',
		'\t\t"default"',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input, { cursorOffset }), expected);
});

test('Expression-bodied method formats signature, not body call', () => {
	const input = '\tpublic int Add(int a, int b) => Compute(a, b);';
	const expected = [
		'\tpublic int Add(',
		'\t\tint a,',
		'\t\tint b',
		'\t) => Compute(a, b);',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Bitshift and comparison operators in default args', () => {
	const input = '\tvoid Foo(int a = 1 << 4, bool b = x <= 10, int c = 3)';
	const expected = [
		'\tvoid Foo(',
		'\t\tint a = 1 << 4,',
		'\t\tbool b = x <= 10,',
		'\t\tint c = 3',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Double-escaped backslash before closing quote', () => {
	const input = '\tvoid Foo(string path = "\\\\", string msg = "a, b")';
	const expected = [
		'\tvoid Foo(',
		'\t\tstring path = "\\\\",',
		'\t\tstring msg = "a, b"',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Verbatim interpolated strings $@"..." and @$"..."', () => {
	const input = '\tvoid Foo(string a = $@"C:\\a,b\\", string b = @$"x""y,z", int c = 1)';
	const expected = [
		'\tvoid Foo(',
		'\t\tstring a = $@"C:\\a,b\\",',
		'\t\tstring b = @$"x""y,z",',
		'\t\tint c = 1',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('C# raw string literals """..."""', () => {
	const input = '\tvoid Foo(string a = """hello, "world", ok""", int b = 2)';
	const expected = [
		'\tvoid Foo(',
		'\t\tstring a = """hello, "world", ok""",',
		'\t\tint b = 2',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('JS/TS template literals with commas and parens', () => {
	const input = '  function greet(msg = `hello, (world)`, count = 2) {';
	const expected = [
		'  function greet(',
		'    msg = `hello, (world)`,',
		'    count = 2',
		'  ) {',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input, { indentUnit: '  ' }), expected);
});

test('Trailing line comment containing parentheses', () => {
	const input = '\tpublic void Login(string username, string password) // returns (ok)';
	const expected = [
		'\tpublic void Login(',
		'\t\tstring username,',
		'\t\tstring password',
		'\t) // returns (ok)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Inline block comment containing commas', () => {
	const input = '\tpublic void Foo(int a, /* note: a, b */ int b)';
	const expected = [
		'\tpublic void Foo(',
		'\t\tint a,',
		'\t\t/* note: a, b */ int b',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('C-style cast before method call', () => {
	const input = '\tvar x = (MyType)DoWork(a, b, c);';
	const expected = [
		'\tvar x = (MyType)DoWork(',
		'\t\ta,',
		'\t\tb,',
		'\t\tc',
		'\t);',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Control-flow condition before call', () => {
	const input = '\tif (a && b) DoWork(x, y, z);';
	const expected = [
		'\tif (a && b) DoWork(',
		'\t\tx,',
		'\t\ty,',
		'\t\tz',
		'\t);',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Chained calls respect cursor position', () => {
	const input = '\tvar r = Foo(a, b).Bar(c, d);';
	const cursorInBar = input.indexOf('c, d');
	const expected = [
		'\tvar r = Foo(a, b).Bar(',
		'\t\tc,',
		'\t\td',
		'\t);',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input, { cursorOffset: cursorInBar }), expected);
});

test('TypeScript function with function return type', () => {
	const input = '  function foo(a: string, b: number): (x: number, y: number) => void {';
	const expected = [
		'  function foo(',
		'    a: string,',
		'    b: number',
		'  ): (x: number, y: number) => void {',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input, { indentUnit: '  ' }), expected);
});

test('Already-stacked signature header with tuple return type is a no-op', () => {
	const input = '\tpublic async Task<(bool success, bool requireTwoFactor, string? error)> Login(';
	assert.strictEqual(formatSignatureVertically(input), null);
});

test('Empty parameter list is a no-op', () => {
	assert.strictEqual(formatSignatureVertically('\tpublic void Foo()'), null);
	assert.strictEqual(formatSignatureVertically('\tpublic void Foo(   )'), null);
});

test('Standalone tuple literal assignment still works', () => {
	const input = '\tvar tuple = (first, second, third);';
	const expected = [
		'\tvar tuple = (',
		'\t\tfirst,',
		'\t\tsecond,',
		'\t\tthird',
		'\t);',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Record primary constructor with base call', () => {
	const input = '\tpublic record LoginRequest(string Username, string Password) : BaseRequest(Username, Password);';
	const expected = [
		'\tpublic record LoginRequest(',
		'\t\tstring Username,',
		'\t\tstring Password',
		'\t) : BaseRequest(Username, Password);',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

test('Multi-line partially-wrapped signature selection', () => {
	const input = [
		'\tpublic async Task<(bool ok, string? err)> Login(',
		'\t\tstring username, string password,',
		'\t\tbool isPersistent, bool lockoutOnFailure)',
	].join('\n');
	const expected = [
		'\tpublic async Task<(bool ok, string? err)> Login(',
		'\t\tstring username,',
		'\t\tstring password,',
		'\t\tbool isPersistent,',
		'\t\tbool lockoutOnFailure',
		'\t)',
	].join('\n');
	assert.strictEqual(formatSignatureVertically(input), expected);
});

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
	process.exit(1);
}
