// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Restore the real USERPROFILE for OpenCode shell commands": https://github.com/dmitry-ai/opencode-addons/issues/5
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {prepareProfile} = require('./launcher');
const {resolveProfilePaths} = require('./profiles');
const plugin = require('./plugins/harness-shell-env');
/**
 * @used-by node:test
 * @used-by {@link import('./shell-env.test.js')}
 */
const withHome = async (value, run) => {
	const saved = process.env.OPENCODE_ORIGINAL_USERPROFILE;
	if (undefined === value) {
		delete process.env.OPENCODE_ORIGINAL_USERPROFILE;
	}
	else {
		process.env.OPENCODE_ORIGINAL_USERPROFILE = value;
	}
	try {
		await run();
	}
	finally {
		if (undefined === saved) {
			delete process.env.OPENCODE_ORIGINAL_USERPROFILE;
		}
		else {
			process.env.OPENCODE_ORIGINAL_USERPROFILE = saved;
		}
	}
};
/**
 * @used-by node:test
 * @used-by {@link import('./shell-env.test.js')}
 */
const registerHook = async () => {
	const hooks = [];
	await plugin.setup({shell: {hook: async (name, callback) => hooks.push({callback, name})}});
	return hooks;
};
test('harness-shell-env registers one create.before shell hook under a stable id', async () => {
	const hooks = await registerHook();
	assert.equal(plugin.id, 'harness.shell-env');
	assert.deepEqual(hooks.map(hook => hook.name), ['create.before']);
});
test('harness-shell-env copies the original USERPROFILE into the shell environment', async () => {
	await withHome('C:\\Users\\real', async () => {
		const [hook] = await registerHook();
		const event = {command: 'echo', env: {PATH: 'C:\\Windows', USERPROFILE: 'C:\\profile\\home'}};
		hook.callback(event);
		assert.equal(event.env.USERPROFILE, 'C:\\Users\\real');
		assert.equal(event.env.PATH, 'C:\\Windows');
	});
});
test('harness-shell-env leaves the shell environment untouched without an original USERPROFILE', async () => {
	await withHome(undefined, async () => {
		const [hook] = await registerHook();
		const event = {command: 'echo', env: {USERPROFILE: 'C:\\profile\\home'}};
		hook.callback(event);
		assert.deepEqual(event.env, {USERPROFILE: 'C:\\profile\\home'});
	});
});
test('prepareProfile links the shell plugin for secondary profiles and repairs a wrong link', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-plugin-'));
	try {
		const roaming = path.join(tempRoot, 'Roaming');
		const profile = resolveProfilePaths({id: 'A6', userData: 'OpenCode-A6'}, {roaming});
		const link = path.join(profile.xdgConfigHome, 'opencode', 'plugins', 'harness-shell-env');
		const source = path.join(__dirname, 'plugins', 'harness-shell-env');
		prepareProfile(profile);
		assert.equal(fs.realpathSync(link).toLowerCase(), fs.realpathSync(source).toLowerCase());
		assert.equal(fs.existsSync(path.join(link, 'index.js')), true);
		fs.rmSync(link, {recursive: true, force: true});
		const wrong = path.join(tempRoot, 'wrong');
		fs.mkdirSync(wrong);
		fs.symlinkSync(wrong, link, 'junction');
		prepareProfile(profile);
		assert.equal(fs.realpathSync(link).toLowerCase(), fs.realpathSync(source).toLowerCase());
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
test('prepareProfile does not touch the primary profile plugins', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-primary-'));
	try {
		const primary = resolveProfilePaths({id: 'A0'}, {home: tempRoot, roaming: tempRoot});
		assert.doesNotThrow(() => prepareProfile(primary));
		assert.equal(fs.existsSync(path.join(primary.configDir, 'plugins')), false);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
