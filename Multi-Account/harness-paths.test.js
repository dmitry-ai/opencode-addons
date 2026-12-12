// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Resolve skillsRoot from the Harness path registry template": https://github.com/dmitry-ai/opencode-addons/issues/4
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {expandTemplate, findRegistryFile, readHarnessVariables, resolveTemplate} = require('./harness-paths');
const {readProfiles} = require('./profiles');
/**
 * @used-by node:test
 * @used-by {@link import('./harness-paths.test.js')}
 */
const withTemp = run => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-harness-paths-'));
	try {
		return run(root);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
};
/**
 * @used-by node:test
 * @used-by {@link import('./harness-paths.test.js')}
 */
const writeRegistry = (root, variables) => {
	const file = path.join(root, 'paths.json');
	fs.writeFileSync(file, JSON.stringify({version: 1, variables}), 'utf8');
	return file;
};
test('expandTemplate resolves nested variables and environment placeholders with forward slashes', () => {
	const variables = {A: '${B}/skills', B: 'C:\\root\\${C}', C: 'harness', E: '%OC_TEST_HOME%/x'};
	assert.equal(expandTemplate('${A}', variables, {}), 'C:/root/harness/skills');
	assert.equal(expandTemplate('${E}', variables, {oc_test_home: 'D:\\home'}), 'D:/home/x');
});
test('expandTemplate rejects cyclic, unknown, and malformed variables naming the variable', () => {
	assert.throws(() => expandTemplate('${A}', {A: '${B}', B: '${A}'}, {}), /Unresolved Harness path variable: A/);
	assert.throws(() => expandTemplate('${MISSING}', {}, {}), /Unresolved Harness path variable: MISSING/);
	assert.throws(() => expandTemplate('${a b}', {}, {}), /Unresolved Harness path variable: a b/);
	assert.throws(() => expandTemplate('%NOPE%', {}, {}), /Unresolved environment variable: %NOPE%/);
});
test('findRegistryFile honours HARNESS_PATHS_FILE and fails when no registry exists', () => {
	withTemp(root => {
		const file = writeRegistry(root, {X: '1'});
		assert.equal(findRegistryFile(root, {HARNESS_PATHS_FILE: file}), file);
		assert.deepEqual(readHarnessVariables({env: {HARNESS_PATHS_FILE: file}}), {X: '1'});
		assert.throws(() => findRegistryFile(root, {HARNESS_PATHS_FILE: path.join(root, 'absent.json')}), /registry is unavailable/);
		assert.throws(() => findRegistryFile(root, {}), /registry is unavailable/);
	});
});
test('findRegistryFile walks ancestors to the sibling harness checkout', () => {
	withTemp(root => {
		const registryDir = path.join(root, 'harness', '\u2c0f', '\u227b', '\u2655', '\u26ef');
		fs.mkdirSync(registryDir, {recursive: true});
		const file = writeRegistry(registryDir, {X: '1'});
		const nested = path.join(root, 'products', 'OpenCode', 'Addons');
		fs.mkdirSync(nested, {recursive: true});
		assert.equal(findRegistryFile(nested, {}), file);
	});
});
test('resolveTemplate keeps plain paths and expands registry templates', () => {
	withTemp(root => {
		const file = writeRegistry(root, {HARNESS_CODE: 'C:/h/code', HARNESS_SKILLS_DIR: '${HARNESS_CODE}/skills'});
		assert.equal(resolveTemplate('D:/plain/skills', {env: {HARNESS_PATHS_FILE: file}}), 'D:/plain/skills');
		assert.equal(resolveTemplate('${HARNESS_SKILLS_DIR}', {env: {HARNESS_PATHS_FILE: file}}), 'C:/h/code/skills');
	});
});
test('readProfiles resolves the profiles.json skillsRoot template from the Harness registry', () => {
	withTemp(root => {
		const file = writeRegistry(root, {HARNESS_CODE: root.replaceAll('\\', '/'), HARNESS_SKILLS_DIR: '${HARNESS_CODE}/skills'});
		const profiles = path.join(root, 'profiles.json');
		fs.writeFileSync(profiles, JSON.stringify({schemaVersion: 1, skillsRoot: '${HARNESS_SKILLS_DIR}', profiles: [{id: 'A0'}, {id: 'A6', userData: 'OpenCode-A6'}]}), 'utf8');
		const loaded = readProfiles({filename: profiles, roaming: root, env: {HARNESS_PATHS_FILE: file}});
		assert.equal(loaded[1].skillsRoot, path.resolve(root, 'skills'));
		assert.equal(loaded[0].skillsRoot, path.resolve(root, 'skills'));
	});
});
test('profiles.json holds no absolute Harness path and resolves against the live registry', () => {
	const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'profiles.json'), 'utf8'));
	assert.equal(config.skillsRoot, '${HARNESS_SKILLS_DIR}');
	const a6 = readProfiles({roaming: os.tmpdir()}).find(item => 'A6' === item.id);
	assert.equal(path.isAbsolute(a6.skillsRoot), true);
	assert.equal(fs.existsSync(path.join(a6.skillsRoot, 'df-analysis', 'SKILL.md')), true);
});
