// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
const assert = require('node:assert/strict');
// 2026-12-27
// "Suppress Windows taskbar progress animation across all OpenCode profiles":
// https://github.com/dmitry-ai/opencode-addons/issues/26
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
// 2026-12-27
// "Suppress Windows taskbar progress animation across all OpenCode profiles":
// https://github.com/dmitry-ai/opencode-addons/issues/26
const {activateExistingWindow, assertSafePrepareTarget, brandProfileWindow, buildWindowHelperArgs, childEnvironment, launch, prepareById, prepareProfile, resolveExecutable, spawnOptions} = require('./launcher');
const {readProfiles, resolveProfilePaths} = require('./profiles');
test('profiles.json resolves A0 and A6 with OpenCode-A6 isolation paths', () => {
	const roaming = path.join(os.tmpdir(), 'oc-test-roaming');
	const profiles = readProfiles({roaming});
	const a0 = profiles.find(item => 'A0' === item.id);
	const a6 = profiles.find(item => 'A6' === item.id);
	assert.equal(a0.shortcutName, 'A0.O');
	assert.equal(a0.profileRoot, null);
	assert.equal(a0.servicePort, null);
	assert.equal(a6.shortcutName, 'A6.O');
	assert.equal(a6.userData, 'OpenCode-A6');
	assert.equal(a6.servicePort, 28906);
	assert.equal(a6.profileRoot, path.join(roaming, 'OpenCode-A6'));
	assert.equal(a6.homeDir, path.join(roaming, 'OpenCode-A6', 'home'));
	assert.equal(a6.xdgConfigHome, path.join(roaming, 'OpenCode-A6', 'config'));
	assert.equal(a6.xdgDataHome, path.join(roaming, 'OpenCode-A6', 'data'));
	assert.equal(a6.xdgStateHome, path.join(roaming, 'OpenCode-A6', 'state'));
	assert.equal(a6.desktopDir, path.join(roaming, 'OpenCode-A6', 'desktop'));
});
test('resolveProfilePaths throws when secondary profile omits userData', () => {
	assert.throws(() => resolveProfilePaths({id: 'A6'}, {roaming: 'C:/Roaming'}), /userData/i);
});
test('childEnvironment isolates OPENCODE_DESKTOP_TEST_ROOT and USERPROFILE while preserving HOME', () => {
	const roaming = 'C:\\Users\\test\\AppData\\Roaming';
	const profile = resolveProfilePaths({id: 'A6', userData: 'OpenCode-A6'}, {roaming});
	const env = childEnvironment(profile, {
		ELECTRON_RUN_AS_NODE: '1',
		HOME: 'C:\\tools\\shell\\home',
		NODE_OPTIONS: '--require=bad.js',
		PATH: 'C:\\Windows',
		USERPROFILE: 'C:\\Users\\test'
	});
	assert.equal(env.OPENCODE_DESKTOP_TEST_ROOT, path.join(roaming, 'OpenCode-A6'));
	assert.equal(env.USERPROFILE, path.join(roaming, 'OpenCode-A6', 'home'));
	assert.equal(env.OPENCODE_ORIGINAL_USERPROFILE, 'C:\\Users\\test');
	assert.equal(env.OPENCODE_ACCOUNT, 'A6');
	assert.equal(env.HOME, 'C:\\tools\\shell\\home');
	assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
	assert.equal(env.NODE_OPTIONS, undefined);
});
test('prepareProfile creates OpenCode-A6 XDG, state, and shared skills junction idempotently', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-prep-'));
	try {
		const roaming = path.join(tempRoot, 'Roaming');
		const skillsSource = path.join(tempRoot, 'shared-skills');
		fs.mkdirSync(path.join(skillsSource, 'sample-skill'), {recursive: true});
		fs.writeFileSync(path.join(skillsSource, 'sample-skill', 'SKILL.md'), '# Sample\n', 'utf8');
		const profile = resolveProfilePaths({id: 'A6', userData: 'OpenCode-A6'}, {roaming, skillsRoot: skillsSource});
		prepareProfile(profile);
		for (const dir of ['data', 'config', 'cache', 'state', 'desktop', 'session', 'documents']) {
			assert.equal(fs.existsSync(path.join(profile.profileRoot, dir)), true);
		}
		assert.equal(fs.existsSync(path.join(profile.homeDir, '.local', 'state', 'opencode')), true);
		assert.equal(fs.existsSync(path.join(profile.homeDir, 'AppData', 'Roaming')), true);
		assert.equal(fs.existsSync(path.join(profile.homeDir, 'AppData', 'Local')), true);
		assert.equal(fs.existsSync(path.join(profile.homeDir, 'Documents')), true);
		const svcCfg = JSON.parse(fs.readFileSync(path.join(profile.xdgConfigHome, 'opencode', 'service.json'), 'utf8'));
		assert.equal(svcCfg.port, 28906);
		const linkedSkill = path.join(profile.xdgConfigHome, 'opencode', 'skills', 'sample-skill', 'SKILL.md');
		assert.equal(fs.existsSync(linkedSkill), true);
		prepareProfile(profile);
		assert.equal(fs.existsSync(linkedSkill), true);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
test('launch rejects unknown or disabled profiles and spawns OpenCode.exe with isolated environment', async () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-launch-'));
	try {
		const roaming = path.join(tempRoot, 'Roaming');
		const profilesFile = path.join(tempRoot, 'profiles.json');
		const fakeExe = path.join(tempRoot, 'OpenCode.exe');
		fs.writeFileSync(fakeExe, 'MZ', 'utf8');
		fs.writeFileSync(profilesFile, JSON.stringify({
			schemaVersion: 1,
			profiles: [
				{id: 'A0', shortcutName: 'A0.O', userData: null},
				{id: 'A6', shortcutName: 'A6.O', userData: 'OpenCode-A6', email: 'admin6@mage2.pro', chromeShortcut: '6'},
				{id: 'A7', shortcutName: 'A7.O', userData: 'OpenCode-A7', enabled: false}
			]
		}), 'utf8');
		await assert.rejects(() => launch('A99', [], {profilesFile, roaming}), /Unknown profile/);
		await assert.rejects(() => launch('A7', [], {profilesFile, roaming}), /disabled/);
		const spawned = [];
		const branded = [];
		// 2026-12-12 "Stub activate option in launcher spawn unit test": https://github.com/dmitry-ai/opencode-addons/issues/9
		const result = await launch('A6', ['C:\\work\\repo'], {
			activate: () => false,
			executable: fakeExe,
			profilesFile,
			roaming,
			spawn: (exe, args, opts) => {
				spawned.push({exe, args, opts});
				return {pid: 4242, unref: () => {}};
			},
			brandWindow: payload => {
				branded.push(payload);
			}
		});
		assert.equal(result.id, 'A6');
		assert.equal(result.pid, 4242);
		assert.equal(spawned.length, 1);
		assert.equal(spawned[0].exe, fakeExe);
		assert.deepEqual(spawned[0].args, ['C:\\work\\repo']);
		assert.equal(spawned[0].opts.env.OPENCODE_DESKTOP_TEST_ROOT, path.join(roaming, 'OpenCode-A6'));
		assert.equal(spawned[0].opts.env.USERPROFILE, path.join(roaming, 'OpenCode-A6', 'home'));
		assert.equal(spawned[0].opts.detached, true);
		assert.equal(branded.length, 1);
		assert.equal(branded[0].pid, 4242);
		assert.equal(branded[0].profile.id, 'A6');
		const opts = spawnOptions(fakeExe, resolveProfilePaths({id: 'A6', userData: 'OpenCode-A6'}, {roaming}), {USERPROFILE: 'C:\\Users\\test'});
		assert.equal(opts.cwd, tempRoot);
		assert.equal(opts.windowsHide, false);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
test('launch.vbs validates profile argument and install scripts are present', () => {
	assert.equal(fs.existsSync(path.join(__dirname, 'launch.vbs')), true);
	assert.equal(fs.existsSync(path.join(__dirname, 'WindowIdentity.cs')), true);
	assert.equal(fs.existsSync(path.join(__dirname, 'build-icon.ps1')), true);
	assert.equal(fs.existsSync(path.join(__dirname, 'install.ps1')), true);
	assert.equal(fs.existsSync(path.join(__dirname, 'shortcut.ps1')), true);
});
// 2026-12-12 "Activate an open profile window instead of spawning a second OpenCode process": https://github.com/dmitry-ai/opencode-addons/issues/7
test('activateExistingWindow reports success only for helper status 0 and an existing helper', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-activate-'));
	try {
		const helper = path.join(tempRoot, 'WindowIdentity.exe');
		const profile = {id: 'A6'};
		const calls = [];
		const spawnSync = status => (exe, args, opts) => {
			calls.push({args, exe, opts});
			return {status};
		};
		assert.equal(activateExistingWindow({helper, profile, spawnSync: spawnSync(0)}), false);
		fs.writeFileSync(helper, 'MZ', 'utf8');
		assert.equal(activateExistingWindow({helper, profile, spawnSync: spawnSync(0)}), true);
		assert.equal(activateExistingWindow({helper, profile, spawnSync: spawnSync(3)}), false);
		assert.equal(activateExistingWindow({helper, profile, spawnSync: spawnSync(1)}), false);
		assert.equal(activateExistingWindow({helper, profile, spawnSync: () => ({error: Error('boom'), status: null})}), false);
		assert.deepEqual(calls[0].args, ['--activate', 'A6']);
		assert.equal(calls[0].exe, helper);
		assert.equal(calls[0].opts.windowsHide, true);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
test('launch activates an existing secondary window without spawning and never activates A0', async () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-launch-activate-'));
	try {
		const roaming = path.join(tempRoot, 'Roaming');
		const profilesFile = path.join(tempRoot, 'profiles.json');
		const fakeExe = path.join(tempRoot, 'OpenCode.exe');
		fs.writeFileSync(fakeExe, 'MZ', 'utf8');
		fs.writeFileSync(profilesFile, JSON.stringify({schemaVersion: 1, profiles: [{id: 'A0'}, {id: 'A6', userData: 'OpenCode-A6'}]}), 'utf8');
		const spawned = [];
		const activated = [];
		const options = reuse => ({
			activate: ({profile}) => {
				activated.push(profile.id);
				return reuse;
			},
			brandWindow: () => spawned.push('brand'),
			executable: fakeExe,
			home: path.join(tempRoot, 'home'),
			profilesFile,
			roaming,
			spawn: () => {
				spawned.push('spawn');
				return {pid: 1, unref: () => {}};
			}
		});
		const reused = await launch('A6', [], options(true));
		assert.equal(reused.activated, true);
		assert.equal(reused.id, 'A6');
		assert.deepEqual(spawned, []);
		await launch('A6', [], options(false));
		assert.deepEqual(spawned, ['spawn', 'brand']);
		spawned.length = 0;
		activated.length = 0;
		await launch('A0', [], options(true));
		assert.deepEqual(activated, []);
		assert.deepEqual(spawned, ['spawn', 'brand']);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
test('childEnvironment sets OPENCODE_INSTANCE and launch/prepareById accept A0.O and A6.O shortcut aliases', async () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-alias-'));
	try {
		const home = path.join(tempRoot, 'home');
		const roaming = path.join(tempRoot, 'Roaming');
		const profilesFile = path.join(tempRoot, 'profiles.json');
		const fakeExe = path.join(tempRoot, 'OpenCode.exe');
		fs.writeFileSync(fakeExe, 'MZ', 'utf8');
		fs.writeFileSync(profilesFile, JSON.stringify({
			schemaVersion: 1,
			profiles: [
				{id: 'A0', shortcutName: 'A0.O', userData: null},
				{id: 'A6', shortcutName: 'A6.O', userData: 'OpenCode-A6'}
			]
		}), 'utf8');
		const env = childEnvironment(resolveProfilePaths({id: 'A6', shortcutName: 'A6.O', userData: 'OpenCode-A6'}, {home, roaming}), {USERPROFILE: home});
		assert.equal(env.OPENCODE_ACCOUNT, 'A6');
		assert.equal(env.OPENCODE_INSTANCE, 'A6.O');
		const prepA0 = prepareById('A0.O', {home, profilesFile, roaming});
		const prepA6 = prepareById('A6.O', {home, profilesFile, roaming});
		assert.equal(prepA0.id, 'A0');
		assert.equal(prepA6.id, 'A6');
		const launched = await launch('A6.O', [], {
			activate: () => true,
			executable: fakeExe,
			home,
			profilesFile,
			roaming
		});
		assert.equal(launched.id, 'A6');
		assert.equal(launched.activated, true);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
test('assertSafePrepareTarget blocks live host profile roots from worktrees and linked .git files while allowing temp and canonical roots', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-guard-js-'));
	try {
		const linkedDir = path.join(root, 'linked', 'Multi-Account');
		fs.mkdirSync(linkedDir, {recursive: true});
		fs.writeFileSync(path.join(root, 'linked', '.git'), 'gitdir: C:/fake/worktrees/x\n', 'utf8');
		const canonDir = path.join(root, 'canon', 'Multi-Account');
		fs.mkdirSync(path.join(root, 'canon', '.git'), {recursive: true});
		fs.mkdirSync(canonDir, {recursive: true});
		// 2027-01-02 "Remove transitional V2 path fallbacks in OpenCode Addons":
		// https://github.com/dmitry-ai/opencode-addons/issues/31
		const wtScript = path.join('C:', 'repo', 'ꘖ', '♺', 'worktrees', 'oc-14', 'Multi-Account');
		const tmpSub = path.join(os.tmpdir(), 'oc-unit-1');
		assert.throws(() => assertSafePrepareTarget({configDir: 'C:\\Users\\alice\\.config\\opencode', id: 'A0'}, wtScript), /worktree/i);
		assert.throws(() => assertSafePrepareTarget({configDir: 'C:\\Users\\alice\\.config\\opencode', id: 'A0'}, linkedDir), /worktree/i);
		assert.throws(() => assertSafePrepareTarget({configDir: path.join(tmpSub, 'cfg'), homeDir: path.join(tmpSub, 'home'), id: 'A6', profileRoot: 'C:\\Users\\alice\\AppData\\Roaming\\OpenCode-A6', xdgConfigHome: path.join(tmpSub, 'xdg')}, wtScript), /worktree/i);
		assert.throws(() => assertSafePrepareTarget({configDir: path.join(tmpSub, 'cfg'), homeDir: 'C:\\Users\\alice\\AppData\\Roaming\\OpenCode-A6\\home', id: 'A6', profileRoot: path.join(tmpSub, 'root'), xdgConfigHome: path.join(tmpSub, 'xdg')}, linkedDir), /worktree/i);
		assert.doesNotThrow(() => assertSafePrepareTarget({configDir: path.join(tmpSub, 'cfg'), homeDir: path.join(tmpSub, 'home'), id: 'A6', profileRoot: path.join(tmpSub, 'root'), xdgConfigHome: path.join(tmpSub, 'xdg')}, linkedDir));
		assert.doesNotThrow(() => assertSafePrepareTarget({configDir: 'C:\\Users\\alice\\.config\\opencode', id: 'A0'}, canonDir));
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
// 2026-12-24 "Register OpenCode Multi-Account profile A7.O for Antigravity A7": https://github.com/dmitry-ai/opencode-addons/issues/20
test('profiles.json resolves A7 with OpenCode-A7 isolation paths and tracked A7.O icon assets', () => {
	const roaming = path.join(os.tmpdir(), 'oc-test-roaming');
	const profiles = readProfiles({roaming});
	const a7 = profiles.find(item => 'A7' === item.id);
	assert.ok(a7);
	assert.equal(a7.shortcutName, 'A7.O');
	assert.equal(a7.userData, 'OpenCode-A7');
	assert.equal(a7.email, 'admin7@mage2.pro');
	assert.equal(a7.chromeShortcut, '7');
	assert.equal(a7.servicePort, 28907);
	assert.equal(a7.profileRoot, path.join(roaming, 'OpenCode-A7'));
	assert.equal(a7.homeDir, path.join(roaming, 'OpenCode-A7', 'home'));
	assert.equal(a7.xdgConfigHome, path.join(roaming, 'OpenCode-A7', 'config'));
	assert.equal(a7.xdgDataHome, path.join(roaming, 'OpenCode-A7', 'data'));
	assert.equal(a7.xdgStateHome, path.join(roaming, 'OpenCode-A7', 'state'));
	assert.equal(a7.desktopDir, path.join(roaming, 'OpenCode-A7', 'desktop'));
	assert.equal(fs.existsSync(path.join(__dirname, 'A7.O.ico')), true);
	assert.equal(fs.existsSync(path.join(__dirname, 'A7.O.png')), true);
});
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
test('resolveExecutable prefers opencode-desktop.exe over legacy OpenCode.exe and rejects missing binaries', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-exe-'));
	try {
		const installDir = path.join(tempRoot, 'Programs', 'ai.opencode.desktop');
		fs.mkdirSync(installDir, {recursive: true});
		assert.throws(() => resolveExecutable({localAppData: tempRoot}), /opencode-desktop\.exe/);
		const legacyExe = path.join(installDir, 'OpenCode.exe');
		fs.writeFileSync(legacyExe, 'MZ', 'utf8');
		assert.equal(resolveExecutable({localAppData: tempRoot}), legacyExe);
		const runeExe = path.join(installDir, 'opencode-desktop.exe');
		fs.writeFileSync(runeExe, 'MZ', 'utf8');
		assert.equal(resolveExecutable({localAppData: tempRoot}), runeExe);
		assert.equal(resolveExecutable({executable: legacyExe, localAppData: tempRoot}), legacyExe);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
test('childEnvironment isolates Rune 2.6.7 and XDG vars for secondary profiles while keeping A0 clean and omitting XDG_STATE_HOME', () => {
	const roaming = 'C:\\Users\\test\\AppData\\Roaming';
	const inherited = {
		ELECTRON_RUN_AS_NODE: '1',
		HOME: 'C:\\tools\\shell\\home',
		NODE_OPTIONS: '--require=bad.js',
		OPENCODE_CONFIG_DIR: 'C:\\stale\\cfg',
		OPENCODE_DESKTOP_TEST_ROOT: 'C:\\stale\\root',
		OPENCODE_DISABLE_AUTOUPDATE: '1',
		RUNE_DIRS_ROOT: 'C:\\stale\\rune',
		USERPROFILE: 'C:\\Users\\test',
		XDG_CACHE_HOME: 'C:\\stale\\cache',
		XDG_CONFIG_HOME: 'C:\\stale\\config',
		XDG_DATA_HOME: 'C:\\stale\\data',
		XDG_STATE_HOME: 'C:\\stale\\state'
	};
	const a7 = resolveProfilePaths({id: 'A7', userData: 'OpenCode-A7'}, {roaming});
	const secEnv = childEnvironment(a7, inherited);
	assert.equal(secEnv.RUNE_DIRS_ROOT, path.join(roaming, 'OpenCode-A7'));
	assert.equal(secEnv.OPENCODE_DISABLE_AUTOUPDATE, '1');
	assert.equal(secEnv.XDG_CONFIG_HOME, path.join(roaming, 'OpenCode-A7', 'config'));
	assert.equal(secEnv.XDG_DATA_HOME, path.join(roaming, 'OpenCode-A7', 'data'));
	assert.equal(secEnv.XDG_CACHE_HOME, path.join(roaming, 'OpenCode-A7', 'cache'));
	assert.equal(secEnv.OPENCODE_CONFIG_DIR, path.join(roaming, 'OpenCode-A7', 'config', 'opencode'));
	assert.equal(secEnv.OPENCODE_DESKTOP_TEST_ROOT, path.join(roaming, 'OpenCode-A7'));
	assert.equal(secEnv.USERPROFILE, path.join(roaming, 'OpenCode-A7', 'home'));
	assert.equal(secEnv.XDG_STATE_HOME, undefined);
	const a0 = resolveProfilePaths({id: 'A0', userData: null}, {home: 'C:\\Users\\test', roaming});
	const priEnv = childEnvironment(a0, inherited);
	assert.equal(priEnv.USERPROFILE, 'C:\\Users\\test');
	assert.equal(priEnv.RUNE_DIRS_ROOT, undefined);
	assert.equal(priEnv.OPENCODE_DISABLE_AUTOUPDATE, undefined);
	assert.equal(priEnv.OPENCODE_DESKTOP_TEST_ROOT, undefined);
	assert.equal(priEnv.OPENCODE_CONFIG_DIR, undefined);
	assert.equal(priEnv.XDG_CONFIG_HOME, undefined);
	assert.equal(priEnv.XDG_DATA_HOME, undefined);
	assert.equal(priEnv.XDG_CACHE_HOME, undefined);
	assert.equal(priEnv.XDG_STATE_HOME, undefined);
});
test('launch discovers opencode-desktop.exe via localAppData and spawns with Rune isolation env', async () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-rune-launch-'));
	try {
		const roaming = path.join(tempRoot, 'Roaming');
		const localAppData = path.join(tempRoot, 'Local');
		const installDir = path.join(localAppData, 'Programs', 'ai.opencode.desktop');
		fs.mkdirSync(installDir, {recursive: true});
		const runeExe = path.join(installDir, 'opencode-desktop.exe');
		fs.writeFileSync(runeExe, 'MZ', 'utf8');
		const profilesFile = path.join(tempRoot, 'profiles.json');
		fs.writeFileSync(profilesFile, JSON.stringify({
			schemaVersion: 1,
			profiles: [{id: 'A7', shortcutName: 'A7.O', userData: 'OpenCode-A7', servicePort: 28907}]
		}), 'utf8');
		const spawned = [];
		const res = await launch('A7', [], {
			activate: () => false,
			brandWindow: () => {},
			localAppData,
			profilesFile,
			roaming,
			spawn: (exe, args, opts) => {
				spawned.push({args, exe, opts});
				return {pid: 7777, unref: () => {}};
			}
		});
		assert.equal(res.executable, runeExe);
		assert.equal(spawned[0].exe, runeExe);
		assert.equal(spawned[0].opts.env.RUNE_DIRS_ROOT, path.join(roaming, 'OpenCode-A7'));
		assert.equal(spawned[0].opts.env.OPENCODE_DISABLE_AUTOUPDATE, '1');
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
// 2026-12-24 "Refresh Windows Path from registry in Multi-Account launcher": https://github.com/dmitry-ai/opencode-addons/issues/19
test('childEnvironment refreshes Windows Path from registry, expands vars, and consolidates Path case variants', () => {
	const roaming = 'C:\\Users\\test\\AppData\\Roaming';
	const profile = resolveProfilePaths({id: 'A7', userData: 'OpenCode-A7'}, {roaming});
	const queries = [];
	const execFileSync = (exe, args) => {
		queries.push({args, exe});
		return args[1].startsWith('HKLM\\')
			? '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\r\n    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;C:\\tools\\git\\cmd\r\n'
			: '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;C:\\tools\\git\\cmd\r\n';
	};
	const env = childEnvironment(profile, {
		PATH: 'C:\\Legacy;c:\\tools\\git\\cmd',
		Path: 'C:\\Extra',
		SystemRoot: 'C:\\Windows',
		USERPROFILE: 'C:\\Users\\test'
	}, {execFileSync, platform: 'win32', pwshDir: 'C:\\Program Files\\PowerShell\\7'});
	assert.equal(queries.length, 2);
	assert.equal(queries[0].exe, 'reg.exe');
	assert.equal('PATH' in env, false);
	assert.equal(env.Path, 'C:\\Windows\\system32;C:\\tools\\git\\cmd;C:\\Users\\test\\bin;C:\\Program Files\\PowerShell\\7;C:\\Legacy;C:\\Extra');
});
// 2026-12-24 "Preserve legacy Electron settings when migrating isolated OpenCode profiles to Rune": https://github.com/dmitry-ai/opencode-addons/issues/22
test('launch invokes migrateLegacy before spawning opencode-desktop.exe for secondary profiles and skips A0', async () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-launch-mig-'));
	try {
		const home = path.join(tempRoot, 'home');
		const roaming = path.join(tempRoot, 'Roaming');
		const localAppData = path.join(tempRoot, 'Local');
		const installDir = path.join(localAppData, 'Programs', 'ai.opencode.desktop');
		fs.mkdirSync(installDir, {recursive: true});
		const runeExe = path.join(installDir, 'opencode-desktop.exe');
		fs.writeFileSync(runeExe, 'MZ', 'utf8');
		const profilesFile = path.join(tempRoot, 'profiles.json');
		fs.writeFileSync(profilesFile, JSON.stringify({
			schemaVersion: 1,
			profiles: [
				{id: 'A0', shortcutName: 'A0.O', userData: null},
				{id: 'A7', shortcutName: 'A7.O', userData: 'OpenCode-A7', servicePort: 28907}
			]
		}), 'utf8');
		const order = [];
		await launch('A7', [], {
			activate: () => false,
			brandWindow: () => {},
			home,
			localAppData,
			migrateLegacy: async (profile, exe) => {
				order.push(`migrate:${profile.id}:${path.basename(exe)}`);
				return {status: 'skipped'};
			},
			profilesFile,
			roaming,
			spawn: () => {
				order.push('spawn:A7');
				return {pid: 8888, unref: () => {}};
			}
		});
		await launch('A0', [], {
			activate: () => false,
			brandWindow: () => {},
			home,
			localAppData,
			migrateLegacy: async profile => {
				order.push(`migrate:${profile.id}`);
				return {status: 'skipped'};
			},
			profilesFile,
			roaming,
			spawn: () => {
				order.push('spawn:A0');
				return {pid: 8889, unref: () => {}};
			}
		});
		assert.deepEqual(order, ['migrate:A7:opencode-desktop.exe', 'spawn:A7', 'spawn:A0']);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
test('launch refuses to spawn secondary Rune profile when migration is deferred or failed and forwards options.env', async () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-launch-mig-block-'));
	try {
		const home = path.join(tempRoot, 'home');
		const roaming = path.join(tempRoot, 'Roaming');
		const localAppData = path.join(tempRoot, 'Local');
		const installDir = path.join(localAppData, 'Programs', 'ai.opencode.desktop');
		fs.mkdirSync(installDir, {recursive: true});
		fs.writeFileSync(path.join(installDir, 'opencode-desktop.exe'), 'MZ', 'utf8');
		const profilesFile = path.join(tempRoot, 'profiles.json');
		fs.writeFileSync(profilesFile, JSON.stringify({
			schemaVersion: 1,
			profiles: [{id: 'A7', shortcutName: 'A7.O', userData: 'OpenCode-A7', servicePort: 28907}]
		}), 'utf8');
		let spawnCount = 0;
		const seenOpts = [];
		const customEnv = {CUSTOM_FLAG: 'yes', USERPROFILE: home};
		await assert.rejects(() => launch('A7', [], {
			activate: () => false,
			brandWindow: () => {},
			env: customEnv,
			home,
			localAppData,
			migrateLegacy: async (_profile, _exe, opts) => {
				seenOpts.push(opts);
				return {reason: 'primary-active', status: 'deferred'};
			},
			profilesFile,
			roaming,
			spawn: () => {
				spawnCount += 1;
				return {pid: 1, unref: () => {}};
			}
		}), /A0\.O/i);
		await assert.rejects(() => launch('A7', [], {
			activate: () => false,
			brandWindow: () => {},
			env: customEnv,
			home,
			localAppData,
			migrateLegacy: async () => ({reason: 'no-output', status: 'failed'}),
			profilesFile,
			roaming,
			spawn: () => {
				spawnCount += 1;
				return {pid: 2, unref: () => {}};
			}
		}), /migration failed/i);
		assert.equal(spawnCount, 0);
		assert.equal(seenOpts[0]?.env, customEnv);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
// 2026-12-27
// "Suppress Windows taskbar progress animation across all OpenCode profiles":
// https://github.com/dmitry-ai/opencode-addons/issues/26
test('brandProfileWindow attaches WindowIdentity.exe in progress-only mode for A0 and branded mode for secondary profiles', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-brand-args-'));
	try {
		const helper = path.join(tempRoot, 'WindowIdentity.exe');
		const iconPath = path.join(tempRoot, 'A7.O.ico');
		const launchVbs = path.join(tempRoot, 'launch.vbs');
		const spawned = [];
		const spawn = (exe, args, opts) => {
			spawned.push({args, exe, opts});
			return {unref: () => {}};
		};
		const a0 = {id: 'A0', shortcutName: 'A0.O'};
		const a7 = {id: 'A7', shortcutName: 'A7.O'};
		brandProfileWindow({helper, launchVbs, pid: 1001, profile: a0, spawn});
		assert.equal(spawned.length, 0);
		fs.writeFileSync(helper, 'MZ', 'utf8');
		brandProfileWindow({helper, launchVbs, pid: 1001, profile: a0, spawn});
		assert.equal(spawned.length, 1);
		assert.equal(spawned[0].exe, helper);
		assert.deepEqual(spawned[0].args, ['--pid', '1001', '--id', 'A0', '--suppress-progress-only']);
		brandProfileWindow({helper, iconPath, launchVbs, pid: 1002, profile: a7, spawn});
		assert.equal(spawned.length, 2);
		assert.deepEqual(spawned[1].args, ['--pid', '1002', '--id', 'A7', '--suppress-progress-only']);
		fs.writeFileSync(iconPath, 'ICO', 'utf8');
		brandProfileWindow({helper, iconPath, launchVbs, pid: 1003, profile: a7, spawn});
		assert.equal(spawned.length, 3);
		assert.equal(spawned[2].args[0], '--pid');
		assert.equal(spawned[2].args[1], '1003');
		assert.equal(spawned[2].args[2], '--id');
		assert.equal(spawned[2].args[3], 'A7');
		assert.equal(spawned[2].args[4], '--icon');
		assert.equal(spawned[2].args[5], iconPath);
		assert.equal(spawned[2].args[6], '--relaunch');
		assert.match(spawned[2].args[7], /launch\.vbs" A7$/);
		assert.deepEqual(buildWindowHelperArgs(2001, a0, {iconPath, launchVbs}), ['--pid', '2001', '--id', 'A0', '--suppress-progress-only']);
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
// 2026-12-27
// "Suppress Windows taskbar progress animation across all OpenCode profiles":
// https://github.com/dmitry-ai/opencode-addons/issues/26
test('WindowIdentity.exe supports --suppress-progress-only without --icon and --clear-progress on a real HWND', () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-wi-progress-'));
	try {
		const targetExe = path.join(tempRoot, 'WindowIdentity.exe');
		const sourceFile = path.join(__dirname, 'WindowIdentity.cs');
		const installScript = path.join(__dirname, 'install.ps1');
		const buildRes = cp.spawnSync('pwsh', [
			'-NoProfile',
			'-Command',
			`. '${installScript.replaceAll("'", "''")}'; Invoke-WindowIdentityBuild -SourceFile '${sourceFile.replaceAll("'", "''")}' -TargetPath '${targetExe.replaceAll("'", "''")}'`
		], {encoding: 'utf8', timeout: 30000, windowsHide: true});
		assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);
		const badClear = cp.spawnSync(targetExe, ['--clear-progress', '0'], {encoding: 'utf8', timeout: 10000, windowsHide: true});
		assert.notEqual(badClear.status, 0);
		const realHwndRes = cp.spawnSync('pwsh', [
			'-NoProfile',
			'-Command',
			"Add-Type -AssemblyName System.Windows.Forms; $f = [System.Windows.Forms.Form]::new(); $h = $f.Handle; try { $p = Start-Process -FilePath '" + targetExe.replaceAll("'", "''") + "' -ArgumentList '--clear-progress', $h.ToInt64() -Wait -PassThru -WindowStyle Hidden; Write-Output $p.ExitCode } finally { $f.Dispose() }"
		], {encoding: 'utf8', timeout: 15000, windowsHide: true});
		assert.equal(realHwndRes.status, 0, realHwndRes.stderr || realHwndRes.stdout);
		assert.equal(realHwndRes.stdout.trim(), '0');
		const suppressRes = cp.spawnSync(targetExe, ['--pid', '99999999', '--id', 'A0TestSuppress', '--suppress-progress-only'], {encoding: 'utf8', timeout: 10000, windowsHide: true});
		assert.equal(suppressRes.status, 0, suppressRes.stderr || suppressRes.stdout);
		const corruptIcon = path.join(tempRoot, 'corrupt.ico');
		fs.writeFileSync(corruptIcon, 'not-an-ico', 'utf8');
		const degradeRes = cp.spawnSync('pwsh', [
			'-NoProfile',
			'-Command',
			"Add-Type -AssemblyName System.Windows.Forms; $f = [System.Windows.Forms.Form]::new(); $f.Width = 300; $f.Height = 300; $f.ShowInTaskbar = $false; $f.Opacity = 0; $f.Show(); try { $p = Start-Process -FilePath '" + targetExe.replaceAll("'", "''") + "' -ArgumentList '--pid', $PID, '--id', 'A99CorruptTest', '--icon', '" + corruptIcon.replaceAll("'", "''") + "' -PassThru -WindowStyle Hidden; Start-Sleep -Milliseconds 400; $alive = -not $p.HasExited; if ($alive) { $p.Kill() }; Write-Output $alive } finally { $f.Close(); $f.Dispose() }"
		], {encoding: 'utf8', timeout: 15000, windowsHide: true});
		assert.equal(degradeRes.status, 0, degradeRes.stderr || degradeRes.stdout);
		assert.equal(degradeRes.stdout.trim(), 'True');
	}
	finally {
		fs.rmSync(tempRoot, {recursive: true, force: true});
	}
});
