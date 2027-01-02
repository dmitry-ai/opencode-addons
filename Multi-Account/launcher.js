// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
const cp = require('node:child_process');
const fs = require('node:fs');
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
const os = require('node:os');
const path = require('node:path');
const {ensureInstructions, listAlwaysOnRules, writeFileAtomic} = require('./profile-config');
const {readProfiles} = require('./profiles');
// 2026-12-24 "Preserve legacy Electron settings when migrating isolated OpenCode profiles to Rune": https://github.com/dmitry-ai/opencode-addons/issues/22
const {migrateLegacyProfile} = require('./rune-migration');
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
const defaultBootLogFile = path.resolve(__dirname, 'state', 'boot-crash.log');
// 2026-12-12 "Activate an open profile window instead of spawning a second OpenCode process": https://github.com/dmitry-ai/opencode-addons/issues/7
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link launch}
 * @uses Multi-Account/WindowIdentity.cs
 */
const activateExistingWindow = ({helper = path.join(__dirname, 'WindowIdentity.exe'), profile, spawnSync = cp.spawnSync}) => {
	let r = false;
	if (fs.existsSync(helper)) {
		r = 0 === spawnSync(helper, ['--activate', profile.id], {timeout: 5000, windowsHide: true}).status;
	}
	return r;
};
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
/**
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link launch}
 */
const appendBootCrashLog = (file, message, fileSystem = fs) => {
	try {
		fileSystem.mkdirSync(path.dirname(file), {recursive: true});
		fileSystem.appendFileSync(file, `[${new Date().toISOString()}] ERROR: ${message}\n`, 'utf8');
	}
	catch {}
};
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link prepareProfile}
 */
const assertSafePrepareTarget = (profile, scriptDir = __dirname) => {
	if (isLinkedWorktreeDir(scriptDir)) {
		const keys = 'A0' === profile?.id ? ['configDir'] : ['configDir', 'homeDir', 'profileRoot', 'xdgConfigHome'];
		const targets = keys.map(key => profile?.[key]).filter(val => 'string' === typeof val && val.trim());
		if (0 === targets.length || targets.some(target => !isUnderTempDir(target))) {
			const bad = targets.find(target => !isUnderTempDir(target)) || profile?.id || 'unknown';
			throw Error(`Refusing to mutate live OpenCode profile (${bad}) from a linked worktree (${scriptDir}). Run from canonical main.`);
		}
	}
};
// 2026-12-12 "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
// 2026-12-27
// "Suppress Windows taskbar progress animation across all OpenCode profiles":
// https://github.com/dmitry-ai/opencode-addons/issues/26
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link launch}
 * @uses Multi-Account/WindowIdentity.cs
 */
const brandProfileWindow = ({helper = path.join(__dirname, 'WindowIdentity.exe'), iconPath, launchVbs = path.join(__dirname, 'launch.vbs'), pid, profile, spawn = cp.spawn}) => {
	if (fs.existsSync(helper)) {
		const args = buildWindowHelperArgs(pid, profile, {iconPath, launchVbs});
		const child = spawn(helper, args, {
			cwd: __dirname,
			detached: true,
			stdio: 'ignore',
			windowsHide: true
		});
		child.unref?.();
	}
};
// 2026-12-27
// "Suppress Windows taskbar progress animation across all OpenCode profiles":
// https://github.com/dmitry-ai/opencode-addons/issues/26
/**
 * @used-by {@link brandProfileWindow}
 * @used-by {@link import('./launcher.test.js')}
 */
const buildWindowHelperArgs = (pid, profile, options = {}) => {
	const iconPath = options.iconPath || path.join(__dirname, `${profile.shortcutName}.ico`);
	const launchVbs = options.launchVbs || path.join(__dirname, 'launch.vbs');
	const shouldBrand = 'A0' !== profile.id && fs.existsSync(iconPath);
	let r;
	if (!shouldBrand) {
		r = ['--pid', String(pid), '--id', profile.id, '--suppress-progress-only'];
	}
	else {
		const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
		const relaunch = `"${wscript}" "${launchVbs}" ${profile.id}`;
		r = ['--pid', String(pid), '--id', profile.id, '--icon', iconPath, '--relaunch', relaunch];
	}
	return r;
};
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
const executableCandidates = ['opencode-desktop.exe', 'OpenCode.exe'];
// 2026-12-24 "Refresh Windows Path from registry in Multi-Account launcher": https://github.com/dmitry-ai/opencode-addons/issues/19
const pwshDefaultDir = 'C:\\Program Files\\PowerShell\\7';
const strippedEnvPattern = /^(USERPROFILE|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|OPENCODE_DESKTOP_TEST_ROOT|RUNE_DIRS_ROOT|OPENCODE_CONFIG_DIR|OPENCODE_DISABLE_AUTOUPDATE|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_CACHE_HOME|XDG_STATE_HOME)$/i;
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link spawnOptions}
 */
const childEnvironment = (profile, original = process.env, options = {}) => {
	const realHome = original.OPENCODE_ORIGINAL_USERPROFILE || original.USERPROFILE || '';
	const r = {...original};
	for (const key of Object.keys(r)) {
		if (strippedEnvPattern.test(key)) {
			delete r[key];
		}
	}
	// 2026-12-24 "Refresh Windows Path from registry in Multi-Account launcher": https://github.com/dmitry-ai/opencode-addons/issues/19
	if ('win32' === (options.platform || process.platform) && (options.execFileSync || options.pwshDir || options.refreshPath || original === process.env)) {
		refreshWindowsPath(r, original, realHome, options);
	}
	if ('A0' === profile.id) {
		r.USERPROFILE = realHome;
	}
	else {
		r.OPENCODE_CONFIG_DIR = profile.configDir;
		r.OPENCODE_DESKTOP_TEST_ROOT = profile.profileRoot;
		r.OPENCODE_DISABLE_AUTOUPDATE = '1';
		r.RUNE_DIRS_ROOT = profile.profileRoot;
		r.USERPROFILE = profile.homeDir;
		r.XDG_CACHE_HOME = profile.xdgCacheHome;
		r.XDG_CONFIG_HOME = profile.xdgConfigHome;
		r.XDG_DATA_HOME = profile.xdgDataHome;
	}
	r.OPENCODE_ORIGINAL_USERPROFILE = realHome;
	r.OPENCODE_ACCOUNT = profile.id;
	// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
	r.OPENCODE_INSTANCE = profile.shortcutName;
	return r;
};
/**
 * @used-by {@link prepareProfile}
 */
const ensureServicePort = (configDir, port) => {
	if (Number.isInteger(port) && 0 < port && 65536 > port) {
		const serviceFile = path.join(configDir, 'service.json');
		let current = {};
		if (fs.existsSync(serviceFile)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(serviceFile, 'utf8').replace(/^\uFEFF/, ''));
				if (parsed && 'object' === typeof parsed && !Array.isArray(parsed)) {
					current = parsed;
				}
			}
			catch {}
		}
		if (current.port !== port) {
			// 2026-12-29
			// "Enforce atomic persistence in OpenCode Addons":
			// https://github.com/dmitry-ai/opencode-addons/issues/27
			writeFileAtomic(serviceFile, JSON.stringify({...current, port}, null, '\t') + '\n');
		}
	}
};
/**
 * @used-by {@link prepareProfile}
 */
const ensureSkillsJunction = (targetDir, sourceDir) => {
	if (sourceDir && fs.existsSync(sourceDir)) {
		const stat = fs.lstatSync(targetDir, {throwIfNoEntry: false});
		if (!stat) {
			fs.symlinkSync(sourceDir, targetDir, 'junction');
		}
		else if (stat.isSymbolicLink()) {
			// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
			let current = '';
			try {
				current = fs.realpathSync(targetDir);
			}
			catch {}
			const wanted = fs.realpathSync(sourceDir);
			if (current.toLowerCase() !== wanted.toLowerCase()) {
				fs.rmSync(targetDir, {recursive: true, force: true});
				fs.symlinkSync(sourceDir, targetDir, 'junction');
			}
		}
	}
};
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
/**
 * @used-by {@link assertSafePrepareTarget}
 * @used-by {@link import('./durability.test.js')}
 * @used-by {@link import('./update.js').assertSafeUpdateTarget}
 * @used-by {@link import('./update.js')}
 */
const isLinkedWorktreeDir = dir => {
	let r = false;
	if ('string' === typeof dir && dir.trim()) {
		let resolved = path.resolve(dir);
		try {
			resolved = fs.realpathSync(resolved);
		}
		catch {}
		// 2027-01-02
		// "Resolve V3 runtime-snapshots and worktrees paths in OpenCode Addons":
		// https://github.com/dmitry-ai/opencode-addons/issues/30
		const norm = resolved.replaceAll('\\', '/').toLowerCase();
		if (norm.includes('/ꘖ/♺/worktrees/') || norm.includes('/ꘖ/data/worktrees/')) {
			r = true;
		}
		else {
			let cur = resolved;
			while (true) {
				const stat = fs.lstatSync(path.join(cur, '.git'), {throwIfNoEntry: false});
				if (stat) {
					r = stat.isFile();
					break;
				}
				const parent = path.dirname(cur);
				if (parent === cur) {
					break;
				}
				cur = parent;
			}
		}
	}
	return r;
};
/**
 * @used-by {@link assertSafePrepareTarget}
 * @used-by {@link import('./update.js').assertSafeUpdateTarget}
 * @used-by {@link import('./update.js')}
 */
const isUnderTempDir = targetPath => {
	let r = false;
	if ('string' === typeof targetPath && targetPath.trim()) {
		const rel = path.relative(path.resolve(os.tmpdir()), path.resolve(targetPath));
		r = '' === rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
	}
	return r;
};
/**
 * @used-by Multi-Account/launch.vbs
 * @used-by {@link import('./durability.test.js')}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./launcher.test.js')}
 */
const launch = async (id, extraArgs = [], options = {}) => {
	// 2026-12-30
	// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
	// https://github.com/dmitry-ai/opencode-addons/issues/28
	const bootLogFile = options.bootLogFile || defaultBootLogFile;
	let r;
	try {
		const profiles = readProfiles({
			filename: options.profilesFile,
			home: options.home,
			roaming: options.roaming
		});
		// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
		const profile = profiles.find(item => item.id === id || item.shortcutName === id);
		if (!profile) {
			throw Error('Unknown profile: ' + id);
		}
		if (false === profile.enabled) {
			throw Error('Profile ' + id + ' is disabled');
		}
		// 2026-12-12 "Activate an open profile window instead of spawning a second OpenCode process": https://github.com/dmitry-ai/opencode-addons/issues/7
		const activated = 'A0' !== profile.id && (options.activate || activateExistingWindow)({profile});
		r = {activated: true, homeDir: profile.homeDir, id: profile.id, profileRoot: profile.profileRoot};
		if (!activated) {
			const cleanArgs = Array.isArray(extraArgs) ? extraArgs.filter(arg => 'string' === typeof arg && arg.length) : [];
			prepareProfile(profile);
			// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
			const executable = resolveExecutable(options);
			// 2026-12-24 "Preserve legacy Electron settings when migrating isolated OpenCode profiles to Rune": https://github.com/dmitry-ai/opencode-addons/issues/22
			if ('A0' !== profile.id) {
				const migration = await (options.migrateLegacy || migrateLegacyProfile)(profile, executable, options.env ? {env: options.env} : undefined);
				if (migration && 'deferred' === migration.status) {
					throw Error(`Cannot migrate legacy OpenCode profile ${profile.id} while primary A0.O is active (${migration.reason || 'primary-active'}). Close A0.O once and relaunch ${profile.shortcutName || profile.id} to migrate settings safely.`);
				}
				else if (migration && 'failed' === migration.status) {
					throw Error(`Legacy OpenCode migration failed for ${profile.id} (${migration.reason || 'unknown'}). Launch aborted to preserve legacy settings.`);
				}
			}
			const spawnFn = options.spawn || cp.spawn;
			const child = spawnFn(executable, cleanArgs, spawnOptions(executable, profile, options.env));
			child.unref?.();
			const brandFn = options.brandWindow || brandProfileWindow;
			brandFn({pid: child.pid, profile});
			r = {
				id: profile.id,
				pid: child.pid,
				profileRoot: profile.profileRoot,
				homeDir: profile.homeDir,
				executable
			};
		}
	}
	catch (error) {
		appendBootCrashLog(bootLogFile, `[${id}] ${error.message}`, options.fs || fs);
		throw error;
	}
	return r;
};
// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
/**
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link import('./profile-config.test.js')}
 */
const prepareById = (id, options = {}) => {
	const profile = readProfiles({
		env: options.env,
		filename: options.profilesFile,
		home: options.home,
		roaming: options.roaming
	// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
	}).find(item => item.id === id || item.shortcutName === id);
	if (!profile) {
		throw Error('Unknown profile: ' + id);
	}
	prepareProfile(profile);
	return {configDir: profile.configDir, id: profile.id, rulesRoot: profile.rulesRoot, skillsRoot: profile.skillsRoot};
};
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link import('./profile-config.test.js')}
 * @used-by {@link import('./shell-env.test.js')}
 * @used-by {@link launch}
 * @used-by {@link prepareById}
 */
const prepareProfile = profile => {
	// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
	assertSafePrepareTarget(profile);
	if ('A0' !== profile.id) {
		for (const dir of ['data', 'config', 'cache', 'state', 'desktop', 'session', 'documents']) {
			fs.mkdirSync(path.join(profile.profileRoot, dir), {recursive: true});
		}
		fs.mkdirSync(path.join(profile.homeDir, '.local', 'state', 'opencode'), {recursive: true});
		for (const homeSub of [path.join('AppData', 'Roaming'), path.join('AppData', 'Local'), 'Documents']) {
			fs.mkdirSync(path.join(profile.homeDir, homeSub), {recursive: true});
		}
		const opencodeConfigDir = path.join(profile.xdgConfigHome, 'opencode');
		fs.mkdirSync(opencodeConfigDir, {recursive: true});
		ensureServicePort(opencodeConfigDir, profile.servicePort);
	}
	// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
	fs.mkdirSync(profile.configDir, {recursive: true});
	// 2026-12-12 "Restore the real USERPROFILE for OpenCode shell commands": https://github.com/dmitry-ai/opencode-addons/issues/5
	// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
	const pluginsDir = path.join(profile.configDir, 'plugins');
	fs.mkdirSync(pluginsDir, {recursive: true});
	for (const pluginName of ['harness-lifecycle', 'harness-shell-env']) {
		ensureSkillsJunction(path.join(pluginsDir, pluginName), path.join(__dirname, 'plugins', pluginName));
	}
	ensureSkillsJunction(path.join(profile.configDir, 'skills'), profile.skillsRoot);
	ensureInstructions(profile.configDir, listAlwaysOnRules(profile.rulesRoot), profile.rulesRoot);
};
// 2026-12-24 "Refresh Windows Path from registry in Multi-Account launcher": https://github.com/dmitry-ai/opencode-addons/issues/19
/**
 * @used-by {@link childEnvironment}
 */
const refreshWindowsPath = (r, original, realHome, options = {}) => {
	const vars = {};
	for (const [k, v] of Object.entries(original)) {
		if ('string' === typeof v) {
			vars[k.toLowerCase()] = v;
		}
	}
	if (realHome) {
		vars.userprofile = realHome;
	}
	const run = options.execFileSync || cp.execFileSync;
	const regKeys = ['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'HKCU\\Environment'];
	const regRaw = regKeys.map(key => {
		try {
			return run('reg.exe', ['query', key, '/v', 'Path'], {encoding: 'utf8', timeout: 5000, windowsHide: true}).match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im)?.[1]?.trim() || '';
		}
		catch {
			return '';
		}
	}).filter(Boolean).join(';').replace(/%([^%]+)%/g, (all, name) => vars[name.toLowerCase()] ?? all);
	const pwshDir = options.pwshDir ?? (fs.existsSync(path.join(pwshDefaultDir, 'pwsh.exe')) ? pwshDefaultDir : '');
	const origRaw = Object.keys(r).filter(k => /^path$/i.test(k)).map(k => {
		const val = r[k];
		delete r[k];
		return val;
	}).filter(Boolean).join(';');
	const seen = new Set();
	r.Path = `${regRaw};${pwshDir};${origRaw}`.split(';').map(s => s.trim()).filter(s => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase())).join(';');
};
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link import('./update.js').runUpdate}
 * @used-by {@link import('./update.js')}
 * @used-by {@link launch}
 */
const resolveExecutable = (options = {}) => {
	let r;
	if (options.executable) {
		if (!fs.existsSync(options.executable)) {
			throw Error('OpenCode is not installed at ' + options.executable);
		}
		r = options.executable;
	}
	else {
		const installDir = path.join(options.localAppData || process.env.LOCALAPPDATA || '', 'Programs', 'ai.opencode.desktop');
		const candidates = executableCandidates.map(name => path.join(installDir, name));
		r = candidates.find(candidate => fs.existsSync(candidate));
		if (!r) {
			throw Error('OpenCode is not installed at ' + candidates[0]);
		}
	}
	return r;
};
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link launch}
 */
const spawnOptions = (executable, profile, original = process.env) => ({
	cwd: path.dirname(executable),
	detached: true,
	env: childEnvironment(profile, original),
	stdio: 'ignore',
	windowsHide: false
});
if (module === require.main) {
	const [first, ...rest] = process.argv.slice(2);
	// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
	// 2026-12-30
	// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
	// https://github.com/dmitry-ai/opencode-addons/issues/28
	const viaLaunch = Boolean(first && '--prepare' !== first);
	const run = '--prepare' === first
		? () => Promise.resolve().then(() => console.log(JSON.stringify(prepareById(rest[0]))))
		: () => first ? launch(first, rest) : Promise.reject(Error('Profile ID argument is required'));
	run().catch(error => {
		if (!viaLaunch) {
			appendBootCrashLog(defaultBootLogFile, error.message);
		}
		console.error(error.message);
		process.exitCode = 1;
	});
}
// 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
// 2026-12-27
// "Suppress Windows taskbar progress animation across all OpenCode profiles":
// https://github.com/dmitry-ai/opencode-addons/issues/26
module.exports = {activateExistingWindow, assertSafePrepareTarget, brandProfileWindow, buildWindowHelperArgs, childEnvironment, ensureServicePort, ensureSkillsJunction, isLinkedWorktreeDir, isUnderTempDir, launch, prepareById, prepareProfile, resolveExecutable, spawnOptions};
