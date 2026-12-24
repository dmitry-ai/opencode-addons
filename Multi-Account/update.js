// 2026-12-24 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {isLinkedWorktreeDir, isUnderTempDir, resolveExecutable} = require('./launcher');
const {readProfiles} = require('./profiles');
const {hasLegacyElectronState, migrateLegacyProfile} = require('./rune-migration');
const allowedDownloadHosts = new Set(['opencode.ai']);
const defaultFeedUrl = 'https://opencode.ai/update/api/latest/desktop/opencode';
const installSubdir = path.join('Programs', 'ai.opencode.desktop');
const pendingInstallerRel = path.join('@opencodedesktop-updater', 'pending', 'opencode-desktop-win-x64.exe');
const processNames = new Set(['opencode-desktop.exe', 'opencode.exe']);
const sha256Pattern = /^[0-9a-f]{64}$/i;
const strippedHostEnv = /^(APPDATA$|LOCALAPPDATA$|USERPROFILE$|OPENCODE_|RUNE_|XDG_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/i;
const versionFileName = 'opencode-cli.version';
/**
 * @used-by {@link ensureVerifiedInstaller}
 * @used-by {@link fetchReleaseManifest}
 * @used-by {@link import('./update.js')}
 */
const assertOfficialUrl = (rawUrl, label) => {
	let parsed;
	try {
		parsed = new URL(String(rawUrl || ''));
	}
	catch {
		throw Error(`Invalid ${label} URL: ${rawUrl}`);
	}
	if ('https:' !== parsed.protocol) {
		throw Error(`Refusing non-HTTPS ${label} URL: ${rawUrl}`);
	}
	if (parsed.username || parsed.password || !allowedDownloadHosts.has(parsed.hostname.toLowerCase())) {
		throw Error(`Refusing untrusted ${label} host: ${parsed.hostname}`);
	}
	return parsed.toString();
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 * @used-by {@link runUpdate}
 */
const assertSafeUpdateTarget = (scriptDir, localAppData, roaming) => {
	if (isLinkedWorktreeDir(scriptDir)) {
		if (!isUnderTempDir(localAppData) || !isUnderTempDir(roaming)) {
			throw Error(`Refusing to update live OpenCode installation (${localAppData}) from a linked worktree (${scriptDir}). Run from canonical main.`);
		}
	}
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 * @used-by {@link runUpdate}
 */
const buildCleanHostEnv = (original = process.env, options = {}) => {
	const realHome = options.home || original.OPENCODE_ORIGINAL_USERPROFILE || original.USERPROFILE || os.homedir();
	const localAppData = options.localAppData || (realHome ? path.join(realHome, 'AppData', 'Local') : original.LOCALAPPDATA || '');
	const roaming = options.roaming || (realHome ? path.join(realHome, 'AppData', 'Roaming') : original.APPDATA || '');
	const r = {};
	for (const [key, val] of Object.entries(original)) {
		if (!strippedHostEnv.test(key)) {
			r[key] = val;
		}
	}
	r.APPDATA = roaming;
	r.LOCALAPPDATA = localAppData;
	r.USERPROFILE = realHome;
	return r;
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 * @used-by {@link runUpdate}
 */
const compareVersions = (left, right) => {
	const a = parseVersionParts(left);
	const b = parseVersionParts(right);
	let r = 0;
	const maxLen = Math.max(a.nums.length, b.nums.length);
	for (let i = 0; maxLen > i; i += 1) {
		const diff = (a.nums[i] ?? 0) - (b.nums[i] ?? 0);
		if (0 !== diff) {
			r = 0 > diff ? -1 : 1;
			break;
		}
	}
	if (0 === r && a.pre !== b.pre) {
		if (!a.pre) {
			r = 1;
		}
		else if (!b.pre) {
			r = -1;
		}
		else {
			r = a.pre < b.pre ? -1 : 1;
		}
	}
	return r;
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link runUpdate}
 */
const defaultRunInstallScript = (scriptPath, env, options = {}) => {
	const pwsh = resolvePwshExecutable(options);
	const res = cp.spawnSync(pwsh, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
		cwd: path.dirname(scriptPath),
		env,
		stdio: 'inherit',
		timeout: 120000,
		windowsHide: false
	});
	if (res.error) {
		throw Error(`Failed to execute install.ps1 via ${pwsh}: ${res.error.message}`);
	}
	if (0 !== res.status) {
		throw Error(`install.ps1 exited with status ${res.status}`);
	}
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link runUpdate}
 */
const defaultRunInstaller = (installerPath, args, env) => {
	const res = cp.spawnSync(installerPath, args, {
		cwd: path.dirname(installerPath),
		env,
		stdio: 'inherit',
		timeout: 300000,
		windowsHide: false
	});
	if (res.error) {
		throw Error(`Failed to run OpenCode installer (${installerPath}): ${res.error.message}`);
	}
	if (0 !== res.status) {
		throw Error(`OpenCode installer exited with status ${res.status}`);
	}
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 * @used-by {@link runUpdate}
 */
const ensureVerifiedInstaller = async ({fetchImpl = globalThis.fetch, localAppData, target, tempDir}) => {
	const url = assertOfficialUrl(target?.url, 'installer download');
	const expectedHash = String(target?.sha256 || '').trim().toLowerCase();
	if (!sha256Pattern.test(expectedHash)) {
		throw Error('Release manifest is missing a valid SHA-256 digest');
	}
	const pendingPath = path.join(localAppData, pendingInstallerRel);
	let r = null;
	if (fs.existsSync(pendingPath) && hashFileSha256(pendingPath) === expectedHash) {
		r = {installerPath: pendingPath, reusedPending: true};
	}
	else {
		if ('function' !== typeof fetchImpl) {
			throw Error('Fetch API is unavailable to download OpenCode installer');
		}
		const response = await fetchImpl(url, {signal: AbortSignal.timeout(120000)});
		if (!response || !response.ok) {
			throw Error(`OpenCode installer download failed with HTTP ${response?.status ?? 'unknown'}`);
		}
		const bytes = Buffer.from(await response.arrayBuffer());
		if (Number.isInteger(target?.size) && 0 < target.size && bytes.length !== target.size) {
			throw Error(`OpenCode installer size mismatch: expected ${target.size} bytes, got ${bytes.length}`);
		}
		const outPath = path.join(tempDir, 'opencode-desktop-win-x64.exe');
		fs.writeFileSync(outPath, bytes);
		const actualHash = hashFileSha256(outPath);
		if (actualHash !== expectedHash) {
			throw Error(`OpenCode installer SHA-256 mismatch: expected ${expectedHash}, got ${actualHash}`);
		}
		r = {installerPath: outPath, reusedPending: false};
	}
	return r;
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 * @used-by {@link runUpdate}
 */
const fetchReleaseManifest = async (options = {}) => {
	const feedUrl = assertOfficialUrl(options.feedUrl || defaultFeedUrl, 'release feed');
	const fetchImpl = options.fetchImpl || globalThis.fetch;
	if ('function' !== typeof fetchImpl) {
		throw Error('Fetch API is unavailable to query OpenCode release feed');
	}
	const response = await fetchImpl(feedUrl, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(15000)});
	if (!response || !response.ok) {
		throw Error(`OpenCode release feed returned HTTP ${response?.status ?? 'unknown'}`);
	}
	const payload = await response.json();
	const version = 'string' === typeof payload?.version ? payload.version.trim() : '';
	const winTarget = payload?.metadata?.targets?.['windows-x64-setup'];
	if (!version || !winTarget) {
		throw Error('OpenCode release manifest is missing version or windows-x64-setup target');
	}
	const url = assertOfficialUrl(winTarget.url, 'installer download');
	const sha256 = String(winTarget.sha256 || '').trim().toLowerCase();
	if (!sha256Pattern.test(sha256)) {
		throw Error('OpenCode release manifest contains an invalid SHA-256 digest');
	}
	return {
		channel: String(payload.channel || 'latest'),
		sha256,
		size: Number.isInteger(winTarget.size) ? winTarget.size : null,
		url,
		version
	};
};
/**
 * @used-by {@link ensureVerifiedInstaller}
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 */
const hashFileSha256 = filePath => crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 * @used-by {@link runUpdate}
 */
const listRunningOpenCodeProcesses = (options = {}) => {
	const spawnFn = options.spawnSync || cp.spawnSync;
	const res = spawnFn('tasklist.exe', ['/FO', 'CSV', '/NH'], {encoding: 'utf8', timeout: 5000, windowsHide: true});
	if (res.error || 0 !== res.status) {
		throw Error(`Cannot verify running OpenCode processes: ${res.error?.message || res.stderr || `exit ${res.status}`}`);
	}
	const pids = new Set();
	for (const line of String(res.stdout || '').split(/\r?\n/)) {
		const match = line.trim().match(/^"([^"]+)","(\d+)"/);
		if (match && processNames.has(match[1].toLowerCase())) {
			pids.add(Number(match[2]));
		}
	}
	return [...pids].sort((a, b) => a - b);
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link runUpdate}
 */
const migratePendingProfiles = async ({cleanEnv, executable, migrateLegacy, profiles}) => {
	const migrated = [];
	const runner = migrateLegacy || migrateLegacyProfile;
	for (const profile of profiles) {
		if ('A0' !== profile.id && false !== profile.enabled && hasLegacyElectronState(profile)) {
			const res = await runner(profile, executable, {env: cleanEnv});
			if (res && ('deferred' === res.status || 'failed' === res.status)) {
				throw Error(`Legacy Electron migration failed for ${profile.id} (${res.reason || res.status}).`);
			}
			if (res && 'migrated' === res.status) {
				migrated.push(profile.id);
			}
		}
	}
	return migrated;
};
/**
 * @used-by Multi-Account/run-update.ps1
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 */
const parseArguments = args => {
	const r = {force: false, json: false, mode: 'apply'};
	for (const arg of args) {
		if ('--check' === arg) {
			r.mode = 'check';
		}
		else if ('--force' === arg) {
			r.force = true;
		}
		else if ('--json' === arg) {
			r.json = true;
		}
		else if ('--help' === arg || '-h' === arg) {
			r.mode = 'help';
		}
		else {
			throw Error(`Unknown argument: ${arg}`);
		}
	}
	if ('check' === r.mode && r.force) {
		throw Error('Cannot combine --check and --force');
	}
	return r;
};
/**
 * @used-by {@link compareVersions}
 * @used-by {@link import('./update.js')}
 */
const parseVersionParts = raw => {
	const cleaned = String(raw || '').trim().replace(/^v/i, '');
	const [core, ...rest] = cleaned.split('-');
	return {
		nums: core.split('.').map(part => {
			const parsed = Number.parseInt(part, 10);
			return Number.isNaN(parsed) ? 0 : parsed;
		}),
		pre: rest.join('-')
	};
};
/**
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 * @used-by {@link runUpdate}
 */
const readInstalledVersion = (options = {}) => {
	const localAppData = options.localAppData || process.env.LOCALAPPDATA || '';
	const versionFile = path.join(localAppData, installSubdir, versionFileName);
	let r = null;
	if (localAppData && fs.existsSync(versionFile)) {
		const trimmed = fs.readFileSync(versionFile, 'utf8').replace(/^\uFEFF/, '').trim();
		if (trimmed) {
			r = trimmed;
		}
	}
	return r;
};
/**
 * @used-by {@link defaultRunInstallScript}
 * @used-by {@link import('./update.js')}
 */
const resolvePwshExecutable = (options = {}) => {
	const programFiles = options.programFiles || process.env.ProgramFiles || 'C:\\Program Files';
	const candidate = path.join(programFiles, 'PowerShell', '7', 'pwsh.exe');
	return fs.existsSync(candidate) ? candidate : 'pwsh.exe';
};
/**
 * @used-by Multi-Account/run-update.ps1
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.test.js')}
 */
const runUpdate = async (options = {}) => {
	const mode = options.mode || 'apply';
	const scriptDir = options.scriptDir || __dirname;
	const cleanEnv = buildCleanHostEnv(options.env || process.env, {
		home: options.home,
		localAppData: options.localAppData,
		roaming: options.roaming
	});
	const localAppData = cleanEnv.LOCALAPPDATA;
	const roaming = cleanEnv.APPDATA;
	if ('check' !== mode) {
		assertSafeUpdateTarget(scriptDir, localAppData, roaming);
	}
	const listProcesses = options.listProcesses || listRunningOpenCodeProcesses;
	const profiles = readProfiles({
		env: cleanEnv,
		filename: options.profilesFile,
		home: cleanEnv.USERPROFILE,
		roaming
	});
	const activePids = listProcesses(options);
	const installedVersion = readInstalledVersion({localAppData});
	const manifest = await fetchReleaseManifest(options);
	const updateAvailable = !installedVersion || 0 > compareVersions(installedVersion, manifest.version);
	const pendingMigrations = profiles.filter(p => 'A0' !== p.id && false !== p.enabled && hasLegacyElectronState(p)).map(p => p.id);
	let r;
	if ('check' === mode) {
		r = {
			activePids,
			channel: manifest.channel,
			installedVersion,
			latestVersion: manifest.version,
			pendingMigrations,
			status: !installedVersion ? 'not-installed' : (updateAvailable ? 'update-available' : 'up-to-date'),
			updateAvailable
		};
	}
	else {
		if (0 < activePids.length) {
			throw Error(`OpenCode is currently running (PID: ${activePids.join(', ')}). Please close all OpenCode windows (A0.O, A6.O, A7.O) and run Upg.O again.`);
		}
		if (!updateAvailable && !options.force) {
			const migratedProfiles = 0 < pendingMigrations.length
				? await migratePendingProfiles({cleanEnv, executable: resolveExecutable({localAppData}), migrateLegacy: options.migrateLegacy, profiles})
				: [];
			r = {
				installedVersion,
				latestVersion: manifest.version,
				migratedProfiles,
				previousVersion: installedVersion,
				reusedPending: false,
				status: 'up-to-date'
			};
		}
		else {
			const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-update-'));
			let reusedPending = false;
			try {
				const verified = await ensureVerifiedInstaller({
					fetchImpl: options.fetchImpl,
					localAppData,
					target: manifest,
					tempDir
				});
				reusedPending = verified.reusedPending;
				const preInstallPids = listProcesses(options);
				if (0 < preInstallPids.length) {
					throw Error(`OpenCode started before installer execution (PID: ${preInstallPids.join(', ')}). Please close all OpenCode windows (A0.O, A6.O, A7.O) and run Upg.O again.`);
				}
				(options.runInstaller || defaultRunInstaller)(verified.installerPath, ['--silent'], cleanEnv);
			}
			finally {
				fs.rmSync(tempDir, {force: true, recursive: true});
			}
			const postInstallPids = listProcesses(options);
			if (0 < postInstallPids.length) {
				throw Error(`OpenCode is running after installer execution (PID: ${postInstallPids.join(', ')}). Close all OpenCode windows and re-run Upg.O --force to finish Multi-Account reconciliation.`);
			}
			const installScript = path.join(scriptDir, 'install.ps1');
			(options.runInstallScript || defaultRunInstallScript)(installScript, cleanEnv, options);
			const postVersion = readInstalledVersion({localAppData});
			if (!postVersion || 0 > compareVersions(postVersion, manifest.version)) {
				throw Error(`OpenCode version verification failed after update: expected ${manifest.version}, found ${postVersion || 'none'}`);
			}
			const executable = resolveExecutable({localAppData});
			const migratedProfiles = await migratePendingProfiles({cleanEnv, executable, migrateLegacy: options.migrateLegacy, profiles});
			r = {
				installedVersion: postVersion,
				latestVersion: manifest.version,
				migratedProfiles,
				previousVersion: installedVersion,
				reusedPending,
				status: 'updated'
			};
		}
	}
	return r;
};
if (module === require.main) {
	Promise.resolve().then(async () => {
		const opts = parseArguments(process.argv.slice(2));
		if ('help' === opts.mode) {
			console.log('node update.js [--check | --force] [--json]\nChecks or updates OpenCode across all Multi-Account profiles and reconciles shortcuts/plugins via install.ps1.');
		}
		else {
			const result = await runUpdate(opts);
			if (opts.json) {
				console.log(JSON.stringify(result, null, '\t'));
			}
			else {
				console.log(`Status: ${result.status}`);
				console.log(`Installed: ${result.installedVersion || 'not installed'}`);
				console.log(`Latest: ${result.latestVersion}`);
				if (Array.isArray(result.activePids) && 0 < result.activePids.length) {
					console.log(`Running OpenCode PIDs: ${result.activePids.join(', ')}`);
				}
				if (Array.isArray(result.migratedProfiles) && 0 < result.migratedProfiles.length) {
					console.log(`Migrated legacy profiles: ${result.migratedProfiles.join(', ')}`);
				}
				if (Array.isArray(result.pendingMigrations) && 0 < result.pendingMigrations.length) {
					console.log(`Pending legacy migrations: ${result.pendingMigrations.join(', ')}`);
				}
			}
		}
	}).catch(error => {
		console.error(`Error: ${error.message}`);
		process.exitCode = 1;
	});
}
module.exports = {
	assertOfficialUrl,
	assertSafeUpdateTarget,
	buildCleanHostEnv,
	compareVersions,
	ensureVerifiedInstaller,
	fetchReleaseManifest,
	hashFileSha256,
	listRunningOpenCodeProcesses,
	parseArguments,
	readInstalledVersion,
	resolvePwshExecutable,
	runUpdate
};