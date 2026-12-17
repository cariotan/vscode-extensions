const test = require('node:test');
const assert = require('node:assert/strict');
const {
	extractConfigKey,
	extractAllConfigKeys,
	hasConfigKeyInAppsettings,
	upsertConfigKeyInAppsettings,
	hasConfigKeyInEnsure,
	insertConfigKeyInEnsure,
} = require('../configurator');

test('extractConfigKey matches PageTitles, ErrorMessages, and arbitrary top-level or nested keys', () => {
	assert.deepEqual(
		extractConfigKey('\tViewData["Title"] = Configuration.GetStringOrThrow("PageTitles:AccountLogin");'),
		{ fullKey: 'PageTitles:AccountLogin', section: 'PageTitles', parts: ['PageTitles', 'AccountLogin'] }
	);
	assert.deepEqual(
		extractConfigKey('return _configuration.GetStringOrThrow("ErrorMessages:General Error");'),
		{ fullKey: 'ErrorMessages:General Error', section: 'ErrorMessages', parts: ['ErrorMessages', 'General Error'] }
	);
	assert.deepEqual(
		extractConfigKey('Configuration.GetStringOrThrow("AnyKeyHere")'),
		{ fullKey: 'AnyKeyHere', section: null, parts: ['AnyKeyHere'] }
	);
	assert.deepEqual(
		extractConfigKey('Configuration.GetStringOrThrow("any key here")'),
		{ fullKey: 'any key here', section: null, parts: ['any key here'] }
	);

	// Incomplete keys should not trigger
	assert.equal(extractConfigKey('Configuration.GetStringOrThrow("")'), null);
	assert.equal(extractConfigKey('Configuration.GetStringOrThrow("PageTitles:")'), null);
	assert.equal(extractConfigKey('Configuration.GetStringOrThrow("ErrorMessages:General ")'), null);
	assert.equal(extractConfigKey('Configuration.GetStringOrThrow("any ")'), null);
	assert.equal(extractConfigKey('Configuration.GetStringOrThrow($"Dynamic:{id}")'), null);
});

test('appsettings.json supports top-level keys and colon-nested keys preserving formatting', () => {
	const input = [
		'{',
		'\t"AllowedHosts": "*",',
		'\t"PageTitles": {',
		'\t\t"Home": "Home"',
		'\t}',
		'}',
	].join('\r\n');

	assert.equal(hasConfigKeyInAppsettings(input, 'AllowedHosts'), true);
	assert.equal(hasConfigKeyInAppsettings(input, 'PageTitles:Home'), true);
	assert.equal(hasConfigKeyInAppsettings(input, 'AnyKey'), false);
	assert.equal(hasConfigKeyInAppsettings(input, 'ErrorMessages:General Error'), false);

	const withTopLevel = upsertConfigKeyInAppsettings(input, 'AnyKey', 'SomeValue');
	assert.equal(hasConfigKeyInAppsettings(withTopLevel, 'AnyKey'), true);

	const withError = upsertConfigKeyInAppsettings(withTopLevel, 'ErrorMessages:General Error', 'Oops');
	assert.equal(
		withError,
		[
			'{',
			'\t"AllowedHosts": "*",',
			'\t"PageTitles": {',
			'\t\t"Home": "Home"',
			'\t},',
			'\t"AnyKey": "SomeValue",',
			'\t"ErrorMessages": {',
			'\t\t"General Error": "Oops"',
			'\t}',
			'}',
		].join('\r\n')
	);
});

test('EnsureAppsettingConfigured.cs inserts section keys and top-level keys properly', () => {
	const input = [
		'\t\tRequireString("AllowedHosts");',
		'\t\tRequireString("PageTitles:AccountLogin");',
		'',
		'\t\tif(missingConfig.Count > 0)',
	].join('\r\n');

	assert.equal(hasConfigKeyInEnsure(input, 'AllowedHosts'), true);
	assert.equal(hasConfigKeyInEnsure(input, 'AnyKey'), false);

	const res = insertConfigKeyInEnsure(input, 'AnyKey');
	assert.equal(res.changed, true);
	assert.equal(
		res.content,
		[
			'\t\tRequireString("AllowedHosts");',
			'\t\tRequireString("PageTitles:AccountLogin");',
			'\t\tRequireString("AnyKey");',
			'',
			'\t\tif(missingConfig.Count > 0)',
		].join('\r\n')
	);

	// Duplicate is a no-op
	assert.equal(insertConfigKeyInEnsure(res.content, 'AnyKey').changed, false);
});

test('extractAllConfigKeys extracts all unique valid keys across a multi-line document', () => {
	const doc = [
		'@page',
		'@{',
		'\tViewData["Title"] = Configuration.GetStringOrThrow("PageTitles:Home");',
		'\tvar err = Configuration.GetStringOrThrow("ErrorMessages:General Error");',
		'\tvar dup = Configuration.GetStringOrThrow("PageTitles:Home");',
		'\tvar incomplete = Configuration.GetStringOrThrow("PageTitles:");',
		'}',
	].join('\r\n');

	assert.deepEqual(extractAllConfigKeys(doc), [
		{ fullKey: 'PageTitles:Home', section: 'PageTitles', parts: ['PageTitles', 'Home'] },
		{ fullKey: 'ErrorMessages:General Error', section: 'ErrorMessages', parts: ['ErrorMessages', 'General Error'] },
	]);
});