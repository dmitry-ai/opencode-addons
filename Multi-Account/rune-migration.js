// 2026-12-24 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-24 "Preserve legacy Electron settings when migrating isolated OpenCode profiles to Rune": https://github.com/dmitry-ai/opencode-addons/issues/22
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
const {renameWithRetry} = require('./profile-config');
const legacyDesktopFiles = new Set(['drafts.sqlite', 'drafts.sqlite-shm', 'drafts.sqlite-wal', 'opencode.settings']);
const primaryPipePattern = /^rune-instance-\d+-[^-]+-anomaly\.opencode-rune$/i;
const strippedMigrationEnv = /^(APPDATA$|LOCALAPPDATA$|USERPROFILE$|OPENCODE_|RUNE_|XDG_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/i;
/**
 * @used-by {@link migrateLegacyProfile}
 */
const buildMigrationEnv = (roamingDir, localDir, homeDir, original = process.env) => {
	const r = {};
	for (const [key, val] of Object.entries(original)) {
		if (!strippedMigrationEnv.test(key)) {
			r[key] = val;
		}
	}
	r.APPDATA = roamingDir;
	r.LOCALAPPDATA = localDir;
	r.OPENCODE_DISABLE_AUTOUPDATE = '1';
	r.OPENCODE_NO_LOCAL_SERVER = '1';
	r.RUNE_OPEN_INACTIVE = '1';
	r.USERPROFILE = homeDir;
	return r;
};
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
/**
 * @used-by {@link publishMigratedDb}
 */
const fsyncPath = (fileSystem, file) => {
	const fd = fileSystem.openSync(file, 'r+');
	try {
		fileSystem.fsyncSync(fd);
	}
	finally {
		fileSystem.closeSync(fd);
	}
};
// 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
/**
 * @used-by {@link import('./rune-migration.test.js')}
 * @used-by {@link import('./update.js').runUpdate}
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.js')} (migratePendingProfiles)
 * @used-by {@link migrateLegacyProfile}
 */
const hasLegacyElectronState = profile => {
	let r = false;
	if (profile && 'A0' !== profile.id && profile.profileRoot && profile.desktopDir && profile.xdgDataHome) {
		const targetDb = path.join(profile.xdgDataHome, 'rune-opencode', 'opencode.sqlite');
		if (!fs.existsSync(targetDb)) {
			r = fs.existsSync(path.join(profile.desktopDir, 'drafts.sqlite')) || fs.existsSync(path.join(profile.desktopDir, 'opencode.settings'));
		}
	}
	return r;
};
/**
 * @used-by {@link import('./rune-migration.test.js')}
 * @used-by {@link migrateLegacyProfile}
 */
const isPrimaryRunePipeActive = (options = {}) => {
	let r = true;
	try {
		const listPipes = options.listPipes || (() => fs.readdirSync('\\\\.\\pipe\\'));
		const names = listPipes();
		if (Array.isArray(names)) {
			r = names.some(name => primaryPipePattern.test(String(name)));
		}
	}
	catch {
		r = true;
	}
	return r;
};
/**
 * @used-by {@link migrateLegacyProfile}
 * @used-by {@link terminateChild}
 */
const killWindowsTree = pid => {
	try {
		cp.spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {timeout: 5000, windowsHide: true});
	}
	catch {}
};
// 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
/**
 * @used-by {@link import('./launcher.js').launch}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./rune-migration.test.js')}
 * @used-by {@link import('./update.js')}
 * @used-by {@link import('./update.js')} (migratePendingProfiles)
 */
const migrateLegacyProfile = async (profile, executable, options = {}) => {
	let r = {reason: 'not-applicable', status: 'skipped'};
	if (executable && 'opencode-desktop.exe' === path.basename(executable).toLowerCase() && hasLegacyElectronState(profile)) {
		if (isPrimaryRunePipeActive(options)) {
			r = {reason: 'primary-active', status: 'deferred'};
		}
		else {
			const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-rune-migrate-'));
			let proc = null;
			const childState = {exited: false, exitedPromise: Promise.resolve()};
			try {
				const roamingDir = path.join(tempRoot, 'Roaming');
				const localDir = path.join(tempRoot, 'Local');
				const homeDir = path.join(tempRoot, 'home');
				const legacyDir = path.join(roamingDir, 'ai.opencode.desktop');
				fs.mkdirSync(localDir, {recursive: true});
				fs.mkdirSync(homeDir, {recursive: true});
				stageLegacyDirectory(profile, legacyDir);
				const spawnFn = options.spawn || cp.spawn;
				proc = spawnFn(executable, [], {
					cwd: path.dirname(executable),
					env: buildMigrationEnv(roamingDir, localDir, homeDir, options.env || process.env),
					stdio: 'ignore',
					windowsHide: true
				});
				childState.exitedPromise = new Promise(resolve => {
					const done = () => {
						childState.exited = true;
						resolve();
					};
					proc.once('error', done);
					proc.once('exit', done);
				});
				const generatedDir = path.join(roamingDir, 'rune-opencode.stable');
				const generatedDb = path.join(generatedDir, 'opencode.sqlite');
				const pollMs = options.pollMs ?? 150;
				const settleMs = options.settleMs ?? 1500;
				const deadline = Date.now() + (options.timeoutMs ?? 8000);
				while (!childState.exited && !fs.existsSync(generatedDb) && Date.now() < deadline) {
					await Promise.race([childState.exitedPromise, sleep(pollMs)]);
				}
				if (!childState.exited && fs.existsSync(generatedDb)) {
					await Promise.race([childState.exitedPromise, sleep(settleMs)]);
				}
				const terminated = await terminateChild(proc, childState, options);
				if (!terminated) {
					r = {reason: 'terminate-timeout', status: 'failed'};
				}
				else {
					proc = null;
					if (!fs.existsSync(generatedDb)) {
						r = {reason: 'no-output', status: 'failed'};
					}
					else {
						const dbPath = publishMigratedDb(generatedDir, path.join(profile.xdgDataHome, 'rune-opencode'));
						r = {dbPath, status: 'migrated'};
					}
				}
			}
			finally {
				if (proc && !childState.exited) {
					if ('win32' === (options.platform || process.platform) && Number.isInteger(proc.pid)) {
						(options.killTree || killWindowsTree)(proc.pid);
					}
					if (!childState.exited) {
						try {
							proc.kill();
						}
						catch {}
					}
				}
				await removeTempDir(tempRoot);
			}
		}
	}
	return r;
};
/**
 * @used-by {@link import('./durability.test.js')}
 * @used-by {@link migrateLegacyProfile}
 */
const publishMigratedDb = (generatedDir, targetDir, {fs: fileSystem = fs} = {}) => {
	fileSystem.mkdirSync(targetDir, {recursive: true});
	const suffix = `.tmp.${process.pid}.${Date.now()}`;
	const tempFiles = [];
	const backups = [];
	const targetDb = path.join(targetDir, 'opencode.sqlite');
	const targetWal = path.join(targetDir, 'opencode.sqlite-wal');
	const targetShm = path.join(targetDir, 'opencode.sqlite-shm');
	const srcWal = path.join(generatedDir, 'opencode.sqlite-wal');
	const tmpDb = `${targetDb}${suffix}`;
	const tmpWal = fileSystem.existsSync(srcWal) ? `${targetWal}${suffix}` : null;
	// 2026-12-30
	// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
	// https://github.com/dmitry-ai/opencode-addons/issues/28
	const moved = [];
	const unrestoredBackups = new Set();
	try {
		tempFiles.push(tmpDb);
		fileSystem.copyFileSync(path.join(generatedDir, 'opencode.sqlite'), tmpDb);
		fsyncPath(fileSystem, tmpDb);
		if (tmpWal) {
			tempFiles.push(tmpWal);
			fileSystem.copyFileSync(srcWal, tmpWal);
			fsyncPath(fileSystem, tmpWal);
		}
		fileSystem.rmSync(targetShm, {force: true});
		for (const live of [targetDb, targetWal]) {
			if (fileSystem.existsSync(live)) {
				const bak = `${live}.bak${suffix}`;
				tempFiles.push(bak);
				fileSystem.copyFileSync(live, bak);
				fsyncPath(fileSystem, bak);
				backups.push({bak, live});
			}
		}
		if (!tmpWal) {
			fileSystem.rmSync(targetWal, {force: true});
		}
		else {
			renameWithRetry(fileSystem, tmpWal, targetWal);
			moved.push(targetWal);
		}
		renameWithRetry(fileSystem, tmpDb, targetDb);
		moved.push(targetDb);
	}
	catch (error) {
		for (const {bak, live} of backups) {
			if (fileSystem.existsSync(bak)) {
				try {
					renameWithRetry(fileSystem, bak, live);
				}
				catch {
					unrestoredBackups.add(bak);
				}
			}
		}
		for (const live of moved) {
			if (!backups.some(entry => entry.live === live)) {
				try {
					fileSystem.rmSync(live, {force: true});
				}
				catch {}
			}
		}
		throw error;
	}
	finally {
		for (const file of tempFiles) {
			if (!unrestoredBackups.has(file)) {
				try {
					fileSystem.rmSync(file, {force: true});
				}
				catch {}
			}
		}
	}
	return targetDb;
};
/**
 * @used-by {@link migrateLegacyProfile}
 */
const removeTempDir = async dir => {
	for (let attempt = 0; 10 > attempt; attempt += 1) {
		try {
			fs.rmSync(dir, {force: true, recursive: true});
			break;
		}
		catch {
			await sleep(50);
		}
	}
};
/**
 * @used-by {@link migrateLegacyProfile}
 * @used-by {@link removeTempDir}
 * @used-by {@link terminateChild}
 */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/**
 * @used-by {@link import('./rune-migration.test.js')}
 * @used-by {@link migrateLegacyProfile}
 */
const stageLegacyDirectory = (profile, legacyDir) => {
	fs.mkdirSync(legacyDir, {recursive: true});
	if (profile.desktopDir && fs.existsSync(profile.desktopDir)) {
		for (const entry of fs.readdirSync(profile.desktopDir, {withFileTypes: true})) {
			if (entry.isFile() && (legacyDesktopFiles.has(entry.name) || (entry.name.startsWith('window-state-') && entry.name.endsWith('.json')))) {
				fs.copyFileSync(path.join(profile.desktopDir, entry.name), path.join(legacyDir, entry.name));
			}
		}
	}
	const localStorageDir = profile.sessionDir ? path.join(profile.sessionDir, 'Local Storage') : '';
	if (localStorageDir && fs.existsSync(localStorageDir)) {
		fs.cpSync(localStorageDir, path.join(legacyDir, 'Local Storage'), {recursive: true});
	}
};
/**
 * @used-by {@link migrateLegacyProfile}
 */
const terminateChild = async (proc, childState, options = {}) => {
	if (!childState.exited && proc) {
		if ('win32' === (options.platform || process.platform) && Number.isInteger(proc.pid)) {
			(options.killTree || killWindowsTree)(proc.pid);
			await Promise.race([childState.exitedPromise, sleep(options.graceMs ?? 3000)]);
		}
		if (!childState.exited) {
			try {
				proc.kill();
			}
			catch {}
			await Promise.race([childState.exitedPromise, sleep(options.forceGraceMs ?? 2000)]);
		}
	}
	return childState.exited;
};
module.exports = {hasLegacyElectronState, isPrimaryRunePipeActive, migrateLegacyProfile, publishMigratedDb, stageLegacyDirectory};