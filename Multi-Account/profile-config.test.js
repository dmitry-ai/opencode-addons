// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {prepareById, prepareProfile} = require('./launcher');
const {ensureInstructions, listAlwaysOnRules, writeFileAtomic} = require('./profile-config');
const {readProfiles, resolveProfilePaths} = require('./profiles');
/**
 * @used-by node:test
 * @used-by {@link import('./profile-config.test.js')}
 */
const withTemp = run => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-profile-config-'));
	try {
		return run(root);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
};
/**
 * @used-by node:test
 * @used-by {@link import('./profile-config.test.js')}
 */
const writeRules = root => {
	const rules = path.join(root, 'rules');
	fs.mkdirSync(rules, {recursive: true});
	fs.writeFileSync(path.join(rules, '00-scope.md'), '---\r\ntrigger: always_on\r\ndescription: "scope"\r\n---\r\n# Scope\r\n', 'utf8');
	fs.writeFileSync(path.join(rules, '06-kb.md'), '---\ntrigger: model_decision\n---\n# KB\n', 'utf8');
	fs.writeFileSync(path.join(rules, '12-arch.md'), '---\ntrigger: always_on\n---\n# Arch\n', 'utf8');
	fs.writeFileSync(path.join(rules, 'notes.txt'), '---\ntrigger: always_on\n---\n', 'utf8');
	fs.writeFileSync(path.join(rules, 'plain.md'), '# No frontmatter trigger: always_on\n', 'utf8');
	return rules;
};
/**
 * @used-by node:test
 * @used-by {@link import('./profile-config.test.js')}
 */
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
test('listAlwaysOnRules returns only always_on markdown rules as sorted forward-slash absolute paths', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const expected = ['00-scope.md', '12-arch.md'].map(name => path.join(rules, name).replaceAll('\\', '/'));
		assert.deepEqual(listAlwaysOnRules(rules), expected);
		assert.deepEqual(listAlwaysOnRules(path.join(root, 'absent')), []);
		assert.deepEqual(listAlwaysOnRules(null), []);
	});
});
test('ensureInstructions creates the config and keeps foreign entries, foreign keys, and only replaces Harness entries', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const rulesRoot = rules.replaceAll('\\', '/');
		const files = listAlwaysOnRules(rules);
		const configDir = path.join(root, 'config');
		assert.equal(ensureInstructions(configDir, files, rules), 'updated');
		assert.deepEqual(readJson(path.join(configDir, 'opencode.jsonc')), {instructions: files});
		const configFile = path.join(configDir, 'opencode.jsonc');
		fs.writeFileSync(configFile, JSON.stringify({agents: {title: {model: 'm'}}, instructions: ['CONTRIBUTING.md', `${rulesRoot}/stale.md`]}, null, 2) + '\n', 'utf8');
		assert.equal(ensureInstructions(configDir, files, rules), 'updated');
		assert.deepEqual(readJson(configFile), {agents: {title: {model: 'm'}}, instructions: ['CONTRIBUTING.md', ...files]});
		const before = fs.readFileSync(configFile, 'utf8');
		assert.equal(ensureInstructions(configDir, files, rules), 'unchanged');
		assert.equal(fs.readFileSync(configFile, 'utf8'), before);
	});
});
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
test('ensureInstructions preserves JSONC comments, trailing commas, and string URLs when inserting or updating instructions', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const rulesRoot = rules.replaceAll('\\', '/');
		const files = listAlwaysOnRules(rules);
		const configDir = path.join(root, 'config');
		fs.mkdirSync(configDir);
		const configFile = path.join(configDir, 'opencode.jsonc');
		const commented = '{\n\t// keep my header comment\n\t"$schema": "https://opencode.ai/config.json",\n\t/* block comment with "quotes" and // slashes */\n\t"agents": {\n\t\t"title": {\n\t\t\t"model": "google-ai-plan/gemini-4-hydrogen#low", // inline comment\n\t\t},\n\t},\n}\n';
		fs.writeFileSync(configFile, commented, 'utf8');
		assert.equal(ensureInstructions(configDir, files, rules), 'updated');
		const inserted = fs.readFileSync(configFile, 'utf8');
		assert.equal(inserted.includes('// keep my header comment'), true);
		assert.equal(inserted.includes('/* block comment with "quotes" and // slashes */'), true);
		assert.equal(inserted.includes('"$schema": "https://opencode.ai/config.json"'), true);
		assert.equal(inserted.includes('// inline comment'), true);
		assert.equal(ensureInstructions(configDir, files, rules), 'unchanged');
		assert.equal(fs.readFileSync(configFile, 'utf8'), inserted);
		const withStale = '{\n\t// top note\n\t"model": "google-ai-plan/gemini-4-neon",\n\t/* instructions note */\n\t"instructions": [\n\t\t"https://example.com/a//b/*c*/",\n\t\t"' + rulesRoot + '/stale.md",\n\t],\n\t// footer note\n}\n';
		fs.writeFileSync(configFile, withStale, 'utf8');
		assert.equal(ensureInstructions(configDir, files, rules), 'updated');
		const replaced = fs.readFileSync(configFile, 'utf8');
		assert.equal(replaced.includes('// top note'), true);
		assert.equal(replaced.includes('/* instructions note */'), true);
		assert.equal(replaced.includes('// footer note'), true);
		assert.equal(replaced.includes('https://example.com/a//b/*c*/'), true);
		assert.equal(replaced.includes('stale.md'), false);
		assert.equal(replaced.includes('00-scope.md'), true);
		assert.equal(ensureInstructions(configDir, files, rules), 'unchanged');
		const emptyCommented = '{\n\t// empty config with escaped quote note\n}\n';
		fs.writeFileSync(configFile, emptyCommented, 'utf8');
		assert.equal(ensureInstructions(configDir, files, rules), 'updated');
		const filled = fs.readFileSync(configFile, 'utf8');
		assert.equal(filled.includes('// empty config with escaped quote note'), true);
		assert.equal(filled.includes('\n\n'), false);
		assert.equal(ensureInstructions(configDir, files, rules), 'unchanged');
		const escapedUrl = '{\n\t"note": "keep \\"// not comment\\" and /* literal */"\n}\n';
		fs.writeFileSync(configFile, escapedUrl, 'utf8');
		assert.equal(ensureInstructions(configDir, files, rules), 'updated');
		assert.equal(fs.readFileSync(configFile, 'utf8').includes('"keep \\"// not comment\\" and /* literal */"'), true);
		assert.equal(ensureInstructions(path.join(root, 'other'), [], rules), 'skipped');
		assert.equal(fs.existsSync(path.join(root, 'other')), false);
	});
});
test('ensureInstructions throws on genuinely invalid JSONC syntax or non-object roots without modifying files', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const files = listAlwaysOnRules(rules);
		const configDir = path.join(root, 'config');
		fs.mkdirSync(configDir);
		const configFile = path.join(configDir, 'opencode.jsonc');
		fs.writeFileSync(configFile, '{\n  "model": "x"\n  "broken": true\n}\n', 'utf8');
		assert.throws(() => ensureInstructions(configDir, files, rules), /Invalid OpenCode config/i);
		assert.equal(fs.readFileSync(configFile, 'utf8'), '{\n  "model": "x"\n  "broken": true\n}\n');
		fs.writeFileSync(configFile, '["not", "an", "object"]\n', 'utf8');
		assert.throws(() => ensureInstructions(configDir, files, rules), /Invalid OpenCode config/i);
		fs.writeFileSync(configFile, '{ /* unterminated', 'utf8');
		assert.throws(() => ensureInstructions(configDir, files, rules), /Invalid OpenCode config/i);
	});
});
test('ensureInstructions updates an existing opencode.json when no opencode.jsonc exists', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const files = listAlwaysOnRules(rules);
		const configDir = path.join(root, 'config');
		fs.mkdirSync(configDir);
		fs.writeFileSync(path.join(configDir, 'opencode.json'), '{"model":"x"}', 'utf8');
		assert.equal(ensureInstructions(configDir, files, rules), 'updated');
		assert.deepEqual(readJson(path.join(configDir, 'opencode.json')), {instructions: files, model: 'x'});
		assert.equal(fs.existsSync(path.join(configDir, 'opencode.jsonc')), false);
	});
});
test('prepareProfile gives A0 the Harness rules and a skills junction without replacing a real skills directory', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const skills = path.join(root, 'shared-skills');
		fs.mkdirSync(path.join(skills, 'sample'), {recursive: true});
		fs.writeFileSync(path.join(skills, 'sample', 'SKILL.md'), '# S\n', 'utf8');
		const home = path.join(root, 'home');
		const profile = resolveProfilePaths({id: 'A0'}, {home, roaming: root, rulesRoot: rules, skillsRoot: skills});
		assert.equal(profile.configDir, path.join(home, '.config', 'opencode'));
		prepareProfile(profile);
		assert.equal(fs.existsSync(path.join(profile.configDir, 'skills', 'sample', 'SKILL.md')), true);
		assert.deepEqual(readJson(path.join(profile.configDir, 'opencode.jsonc')).instructions, listAlwaysOnRules(rules));
		const realSkills = path.join(root, 'home2', '.config', 'opencode', 'skills');
		fs.mkdirSync(path.join(realSkills, 'mine'), {recursive: true});
		const second = resolveProfilePaths({id: 'A0'}, {home: path.join(root, 'home2'), roaming: root, rulesRoot: rules, skillsRoot: skills});
		prepareProfile(second);
		assert.equal(fs.existsSync(path.join(realSkills, 'mine')), true);
		assert.equal(fs.lstatSync(realSkills).isSymbolicLink(), false);
	});
});
test('prepareProfile writes the same Harness rules into the A6 profile config', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const profile = resolveProfilePaths({id: 'A6', userData: 'OpenCode-A6'}, {roaming: path.join(root, 'Roaming'), rulesRoot: rules});
		assert.equal(profile.configDir, path.join(profile.xdgConfigHome, 'opencode'));
		prepareProfile(profile);
		assert.deepEqual(readJson(path.join(profile.configDir, 'opencode.jsonc')).instructions, listAlwaysOnRules(rules));
	});
});
test('readProfiles resolves rulesRoot from the Harness registry and prepareById prepares one profile', () => {
	withTemp(root => {
		const rules = writeRules(root);
		const registry = path.join(root, 'paths.json');
		fs.writeFileSync(registry, JSON.stringify({version: 1, variables: {HARNESS_RULES_DIR: rules.replaceAll('\\', '/'), HARNESS_SKILLS_DIR: path.join(root, 'skills').replaceAll('\\', '/')}}), 'utf8');
		const profilesFile = path.join(root, 'profiles.json');
		fs.writeFileSync(profilesFile, JSON.stringify({schemaVersion: 1, skillsRoot: '${HARNESS_SKILLS_DIR}', rulesRoot: '${HARNESS_RULES_DIR}', profiles: [{id: 'A0'}, {id: 'A6', userData: 'OpenCode-A6'}]}), 'utf8');
		const env = {HARNESS_PATHS_FILE: registry};
		const loaded = readProfiles({env, filename: profilesFile, home: path.join(root, 'home'), roaming: path.join(root, 'Roaming')});
		assert.equal(loaded[0].rulesRoot, path.resolve(rules));
		const summary = prepareById('A0', {env, home: path.join(root, 'home'), profilesFile, roaming: path.join(root, 'Roaming')});
		assert.equal(summary.id, 'A0');
		assert.equal(summary.configDir, path.join(root, 'home', '.config', 'opencode'));
		assert.deepEqual(readJson(path.join(summary.configDir, 'opencode.jsonc')).instructions, listAlwaysOnRules(rules));
		assert.throws(() => prepareById('A99', {env, home: root, profilesFile, roaming: root}), /Unknown profile/);
	});
});
test('profiles.json declares the rulesRoot template and the live registry holds the always_on rules', () => {
	const config = readJson(path.join(__dirname, 'profiles.json'));
	assert.equal(config.rulesRoot, '${HARNESS_RULES_DIR}');
	const a0 = readProfiles({home: os.tmpdir(), roaming: os.tmpdir()}).find(item => 'A0' === item.id);
	const files = listAlwaysOnRules(a0.rulesRoot);
	assert.equal(files.some(file => file.endsWith('/00-scope.md')), true);
	assert.equal(files.some(file => file.endsWith('/06-knowledge-base.md')), false);
});
// 2026-12-29
// "Enforce atomic persistence in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/27
test('t01: writeFileAtomic preserves existing file and cleans up temporary file on rename failure', () => {
	withTemp(root => {
		const target = path.join(root, 'opencode.jsonc');
		fs.writeFileSync(target, '{"ok":1}\n', 'utf8');
		assert.throws(() => writeFileAtomic(target, '{"ok":2}\n', {fs: {...fs, renameSync: () => {throw Error('rename failed');}}}), /rename failed/);
		assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":1}\n');
		assert.deepEqual(fs.readdirSync(root), ['opencode.jsonc']);
		assert.throws(() => writeFileAtomic(target, '{"ok":3}\n', {fs: {...fs, renameSync: () => {throw Error('primary error');}, rmSync: () => {throw Error('cleanup error');}}}), /primary error/);
	});
});
