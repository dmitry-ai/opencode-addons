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
test('harness-shell-env copies the original USERPROFILE and configures Cygwin bash and PowerShell 7 on Windows', async () => {
	await withHome('C:\\Users\\real', async () => {
		const [hook] = await registerHook();
		// 2026-12-17 "Configure Cygwin SHELL and strip WindowsPowerShell from PATH in harness-shell-env": https://github.com/dmitry-ai/opencode-addons/issues/18
		const event = {command: 'echo', env: {PATH: 'C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\;C:\\tools\\cygwin\\bin', USERPROFILE: 'C:\\profile\\home'}};
		hook.callback(event);
		assert.equal(event.env.USERPROFILE, 'C:\\Users\\real');
		if ('win32' === process.platform) {
			assert.equal(event.env.SHELL, 'C:\\tools\\cygwin\\bin\\bash.exe');
			assert.equal(event.env.PATH, 'C:\\tools\\cygwin\\bin;C:\\Program Files\\PowerShell\\7;C:\\Windows');
			assert.equal('Path' in event.env, false);
		}
		else {
			assert.equal(event.env.PATH, 'C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\;C:\\tools\\cygwin\\bin');
		}
	});
});
// 2026-12-17 "Configure Cygwin SHELL and strip WindowsPowerShell from PATH in harness-shell-env": https://github.com/dmitry-ai/opencode-addons/issues/18
test('harness-shell-env leaves USERPROFILE untouched without an original USERPROFILE and normalizes Path case on Windows', async () => {
	// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
	const savedAcc = process.env.OPENCODE_ACCOUNT;
	const savedInst = process.env.OPENCODE_INSTANCE;
	delete process.env.OPENCODE_ACCOUNT;
	delete process.env.OPENCODE_INSTANCE;
	try {
		await withHome(undefined, async () => {
			const [hook] = await registerHook();
			const event = {command: 'echo', env: {Path: 'C:\\Windows\\system32\\windowspowershell\\v1.0;C:\\Apps', USERPROFILE: 'C:\\profile\\home'}};
			hook.callback(event);
			assert.equal(event.env.USERPROFILE, 'C:\\profile\\home');
			assert.equal('OPENCODE_ACCOUNT' in event.env, false);
			assert.equal('OPENCODE_INSTANCE' in event.env, false);
			if ('win32' === process.platform) {
				assert.equal(event.env.SHELL, 'C:\\tools\\cygwin\\bin\\bash.exe');
				assert.equal(event.env.PATH, 'C:\\tools\\cygwin\\bin;C:\\Program Files\\PowerShell\\7;C:\\Apps');
				assert.equal('Path' in event.env, false);
			}
		});
	}
	finally {
		if (undefined === savedAcc) {
			delete process.env.OPENCODE_ACCOUNT;
		}
		else {
			process.env.OPENCODE_ACCOUNT = savedAcc;
		}
		if (undefined === savedInst) {
			delete process.env.OPENCODE_INSTANCE;
		}
		else {
			process.env.OPENCODE_INSTANCE = savedInst;
		}
	}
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
		// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
		fs.rmSync(link, {recursive: true, force: true});
		const gone = path.join(tempRoot, 'gone');
		fs.mkdirSync(gone);
		fs.symlinkSync(gone, link, 'junction');
		fs.rmSync(gone, {recursive: true, force: true});
		prepareProfile(profile);
		assert.equal(fs.realpathSync(link).toLowerCase(), fs.realpathSync(source).toLowerCase());
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
test('harness-shell-env propagates OPENCODE_ACCOUNT and OPENCODE_INSTANCE while preserving OPENCODE_SESSION_ID', async () => {
	const savedAcc = process.env.OPENCODE_ACCOUNT;
	const savedInst = process.env.OPENCODE_INSTANCE;
	const savedRoot = process.env.OPENCODE_DESKTOP_TEST_ROOT;
	process.env.OPENCODE_ACCOUNT = 'A6';
	delete process.env.OPENCODE_INSTANCE;
	delete process.env.OPENCODE_DESKTOP_TEST_ROOT;
	try {
		await withHome('C:\\Users\\real', async () => {
			const [hook] = await registerHook();
			const event = {command: 'echo', env: {OPENCODE_SESSION_ID: 'ses_abc', USERPROFILE: 'C:\\profile\\home'}};
			hook.callback(event);
			assert.equal(event.env.USERPROFILE, 'C:\\Users\\real');
			assert.equal(event.env.OPENCODE_ACCOUNT, 'A6');
			assert.equal(event.env.OPENCODE_INSTANCE, 'A6.O');
			assert.equal(event.env.OPENCODE_SESSION_ID, 'ses_abc');
		});
	}
	finally {
		if (undefined === savedAcc) {
			delete process.env.OPENCODE_ACCOUNT;
		}
		else {
			process.env.OPENCODE_ACCOUNT = savedAcc;
		}
		if (undefined === savedInst) {
			delete process.env.OPENCODE_INSTANCE;
		}
		else {
			process.env.OPENCODE_INSTANCE = savedInst;
		}
		if (undefined === savedRoot) {
			delete process.env.OPENCODE_DESKTOP_TEST_ROOT;
		}
		else {
			process.env.OPENCODE_DESKTOP_TEST_ROOT = savedRoot;
		}
	}
});
test('prepareProfile links both Harness plugins for primary A0.O and secondary A6.O profiles', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-primary-'));
	try {
		const primary = resolveProfilePaths({id: 'A0', shortcutName: 'A0.O'}, {home: tempRoot, roaming: tempRoot});
		assert.doesNotThrow(() => prepareProfile(primary));
		const shellLink = path.join(primary.configDir, 'plugins', 'harness-shell-env');
		const lifeLink = path.join(primary.configDir, 'plugins', 'harness-lifecycle');
		assert.equal(fs.realpathSync(shellLink).toLowerCase(), fs.realpathSync(path.join(__dirname, 'plugins', 'harness-shell-env')).toLowerCase());
		assert.equal(fs.realpathSync(lifeLink).toLowerCase(), fs.realpathSync(path.join(__dirname, 'plugins', 'harness-lifecycle')).toLowerCase());
		const secondary = resolveProfilePaths({id: 'A6', shortcutName: 'A6.O', userData: 'OpenCode-A6'}, {home: tempRoot, roaming: path.join(tempRoot, 'Roaming')});
		prepareProfile(secondary);
		assert.equal(fs.realpathSync(path.join(secondary.configDir, 'plugins', 'harness-lifecycle')).toLowerCase(), fs.realpathSync(path.join(__dirname, 'plugins', 'harness-lifecycle')).toLowerCase());
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
// 2026-12-17 "Configure Cygwin SHELL and strip WindowsPowerShell from PATH in harness-shell-env": https://github.com/dmitry-ai/opencode-addons/issues/18
test('opencode-addons contains zero legacy powershell.exe or WindowsPowerShell\\v1.0 references', () => {
	const cp = require('node:child_process');
	const repoRoot = path.resolve(__dirname, '..');
	const files = cp.execFileSync('git', ['-C', repoRoot, '--no-optional-locks', 'ls-files'], {encoding: 'utf8'}).trim().split(/\r?\n/).filter(Boolean);
	const forbidden = /WindowsPowerShell\\v1\.0|powershell\.exe/i;
	const hits = [];
	for (const rel of files) {
		if ('Multi-Account/shell-env.test.js' === rel) {
			continue;
		}
		const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
		if (forbidden.test(content)) {
			hits.push(rel);
		}
	}
	assert.deepEqual(hits, []);
});
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
test('harness-shell-env strips secondary Rune and XDG isolation vars while preserving Harness identity and A0 env', async () => {
	const savedAcc = process.env.OPENCODE_ACCOUNT;
	const savedInst = process.env.OPENCODE_INSTANCE;
	try {
		process.env.OPENCODE_ACCOUNT = 'A7';
		process.env.OPENCODE_INSTANCE = 'A7.O';
		await withHome('C:\\Users\\real', async () => {
			const [hook] = await registerHook();
			const event = {
				command: 'gh status',
				env: {
					OPENCODE_CONFIG_DIR: 'C:\\Roaming\\OpenCode-A7\\config\\opencode',
					OPENCODE_DESKTOP_TEST_ROOT: 'C:\\Roaming\\OpenCode-A7',
					OPENCODE_DISABLE_AUTOUPDATE: '1',
					OPENCODE_SESSION_ID: 'ses_777',
					RUNE_DIRS_ROOT: 'C:\\Roaming\\OpenCode-A7',
					USERPROFILE: 'C:\\Roaming\\OpenCode-A7\\home',
					XDG_CACHE_HOME: 'C:\\Roaming\\OpenCode-A7\\cache',
					XDG_CONFIG_HOME: 'C:\\Roaming\\OpenCode-A7\\config',
					XDG_DATA_HOME: 'C:\\Roaming\\OpenCode-A7\\data'
				}
			};
			hook.callback(event);
			assert.equal(event.env.USERPROFILE, 'C:\\Users\\real');
			assert.equal(event.env.OPENCODE_ACCOUNT, 'A7');
			assert.equal(event.env.OPENCODE_INSTANCE, 'A7.O');
			assert.equal(event.env.OPENCODE_DESKTOP_TEST_ROOT, 'C:\\Roaming\\OpenCode-A7');
			assert.equal(event.env.OPENCODE_SESSION_ID, 'ses_777');
			for (const key of ['RUNE_DIRS_ROOT', 'OPENCODE_CONFIG_DIR', 'OPENCODE_DISABLE_AUTOUPDATE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
				assert.equal(key in event.env, false, `${key} should be stripped for secondary profile shells`);
			}
		});
		process.env.OPENCODE_ACCOUNT = 'A0';
		process.env.OPENCODE_INSTANCE = 'A0.O';
		await withHome('C:\\Users\\real', async () => {
			const [hook] = await registerHook();
			const event = {command: 'gh status', env: {USERPROFILE: 'C:\\Users\\real', XDG_CONFIG_HOME: 'C:\\Custom\\xdg'}};
			hook.callback(event);
			assert.equal(event.env.XDG_CONFIG_HOME, 'C:\\Custom\\xdg');
		});
	}
	finally {
		if (undefined === savedAcc) {
			delete process.env.OPENCODE_ACCOUNT;
		}
		else {
			process.env.OPENCODE_ACCOUNT = savedAcc;
		}
		if (undefined === savedInst) {
			delete process.env.OPENCODE_INSTANCE;
		}
		else {
			process.env.OPENCODE_INSTANCE = savedInst;
		}
	}
});
