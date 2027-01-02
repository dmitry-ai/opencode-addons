// 2026-12-24 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
	assertSafeUpdateTarget,
	buildCleanHostEnv,
	compareVersions,
	ensureVerifiedInstaller,
	fetchReleaseManifest,
	hashFileSha256,
	listRunningOpenCodeProcesses,
	parseArguments,
	readInstalledVersion,
	runUpdate
} = require('./update');
/**
 * @used-by node:test
 * @used-by {@link import('./update.test.js')}
 */
const sha256Text = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
test('parseArguments parses valid flags and rejects unknown or conflicting flags', () => {
	assert.deepEqual(parseArguments([]), {force: false, json: false, mode: 'apply'});
	assert.deepEqual(parseArguments(['--check']), {force: false, json: false, mode: 'check'});
	assert.deepEqual(parseArguments(['--check', '--json']), {force: false, json: true, mode: 'check'});
	assert.deepEqual(parseArguments(['--force']), {force: true, json: false, mode: 'apply'});
	assert.deepEqual(parseArguments(['--help']), {force: false, json: false, mode: 'help'});
	assert.throws(() => parseArguments(['--unknown']), /Unknown argument/);
	assert.throws(() => parseArguments(['--check', '--force']), /Cannot combine/i);
});
test('compareVersions orders semver versions and prereleases accurately', () => {
	assert.equal(compareVersions('2.6.7', '2.6.7'), 0);
	assert.equal(compareVersions('v2.6.7', '2.6.7'), 0);
	assert.equal(compareVersions('2.6.7', '2.6.8'), -1);
	assert.equal(compareVersions('2.10.0', '2.6.7'), 1);
	assert.equal(compareVersions('2.6.7-rc.1', '2.6.7'), -1);
	assert.equal(compareVersions('2.6.7', '2.6.7-rc.1'), 1);
});
test('buildCleanHostEnv strips mixed-case host and OpenCode/Rune/XDG vars and restores real USERPROFILE', () => {
	const env = buildCleanHostEnv({
		AppData: 'C:\\stale\\roaming',
		ELECTRON_RUN_AS_NODE: '1',
		LocalAppData: 'C:\\stale\\local',
		NODE_OPTIONS: '--require=x',
		OPENCODE_CONFIG_DIR: 'C:\\isolated\\cfg',
		OPENCODE_DISABLE_AUTOUPDATE: '1',
		OPENCODE_ORIGINAL_USERPROFILE: 'C:\\Users\\real',
		PATH: 'C:\\Windows',
		RUNE_DIRS_ROOT: 'C:\\isolated\\root',
		UserProfile: 'C:\\isolated\\home',
		XDG_DATA_HOME: 'C:\\isolated\\data'
	});
	assert.equal(env.USERPROFILE, 'C:\\Users\\real');
	assert.equal(env.LOCALAPPDATA, path.join('C:\\Users\\real', 'AppData', 'Local'));
	assert.equal(env.APPDATA, path.join('C:\\Users\\real', 'AppData', 'Roaming'));
	assert.equal('AppData' in env, false);
	assert.equal('LocalAppData' in env, false);
	assert.equal('UserProfile' in env, false);
	assert.equal('RUNE_DIRS_ROOT' in env, false);
	assert.equal('OPENCODE_CONFIG_DIR' in env, false);
	assert.equal('OPENCODE_DISABLE_AUTOUPDATE' in env, false);
	assert.equal('XDG_DATA_HOME' in env, false);
	assert.equal('ELECTRON_RUN_AS_NODE' in env, false);
	assert.equal('NODE_OPTIONS' in env, false);
	assert.equal(env.PATH, 'C:\\Windows');
});
test('readInstalledVersion trims BOM/whitespace and returns null when missing', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-upd-ver-'));
	try {
		assert.equal(readInstalledVersion({localAppData: root}), null);
		const installDir = path.join(root, 'Programs', 'ai.opencode.desktop');
		fs.mkdirSync(installDir, {recursive: true});
		fs.writeFileSync(path.join(installDir, 'opencode-cli.version'), '\uFEFF 2.6.7 \r\n', 'utf8');
		assert.equal(readInstalledVersion({localAppData: root}), '2.6.7');
	}
	finally {
		fs.rmSync(root, {force: true, recursive: true});
	}
});
test('fetchReleaseManifest validates official opencode.ai HTTPS manifest and rejects untrusted hosts or malformed payloads', async () => {
	const digest = sha256Text('installer-payload');
	const okFetch = async () => ({
		json: async () => ({
			channel: 'latest',
			metadata: {
				targets: {
					'windows-x64-setup': {
						sha256: digest,
						size: 17,
						url: 'https://opencode.ai/files/bin/2.6.8/opencode-desktop-win-x64.exe'
					}
				}
			},
			version: '2.6.8'
		}),
		ok: true,
		status: 200
	});
	const manifest = await fetchReleaseManifest({fetchImpl: okFetch});
	assert.equal(manifest.version, '2.6.8');
	assert.equal(manifest.sha256, digest);
	assert.equal(manifest.url, 'https://opencode.ai/files/bin/2.6.8/opencode-desktop-win-x64.exe');
	await assert.rejects(() => fetchReleaseManifest({feedUrl: 'http://opencode.ai/update/api/latest/desktop/opencode', fetchImpl: okFetch}), /HTTPS/i);
	await assert.rejects(() => fetchReleaseManifest({feedUrl: 'https://evil.example/update', fetchImpl: okFetch}), /host/i);
	await assert.rejects(() => fetchReleaseManifest({
		fetchImpl: async () => ({
			json: async () => ({
				metadata: {targets: {'windows-x64-setup': {sha256: digest, url: 'https://evil.example/setup.exe'}}},
				version: '2.6.8'
			}),
			ok: true,
			status: 200
		})
	}), /host/i);
	await assert.rejects(() => fetchReleaseManifest({fetchImpl: async () => ({ok: false, status: 503})}), /503/);
});
test('listRunningOpenCodeProcesses extracts OpenCode PIDs and fails closed on tasklist errors', () => {
	const csv = [
		'"opencode-desktop.exe","1042","Console","1","120,000 K"',
		'"node.exe","2000","Console","1","50,000 K"',
		'"OpenCode.exe","3088","Console","1","90,000 K"'
	].join('\r\n');
	assert.deepEqual(listRunningOpenCodeProcesses({
		spawnSync: () => ({status: 0, stdout: csv})
	}), [1042, 3088]);
	assert.deepEqual(listRunningOpenCodeProcesses({
		spawnSync: () => ({status: 0, stdout: 'INFO: No tasks are running which match the specified criteria.\r\n'})
	}), []);
	assert.throws(() => listRunningOpenCodeProcesses({
		spawnSync: () => ({error: Error('denied'), status: null, stdout: ''})
	}), /running/i);
	assert.throws(() => listRunningOpenCodeProcesses({
		spawnSync: () => ({status: 1, stderr: 'access denied', stdout: ''})
	}), /running/i);
});
test('ensureVerifiedInstaller reuses hash-matching pending installer and downloads/verifies when pending is absent or mismatched', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-upd-bin-'));
	try {
		const localAppData = path.join(root, 'Local');
		const tempDir = path.join(root, 'tmp');
		fs.mkdirSync(tempDir, {recursive: true});
		const goodPayload = 'verified-installer-bytes-2.6.8';
		const goodHash = sha256Text(goodPayload);
		const pendingPath = path.join(localAppData, '@opencodedesktop-updater', 'pending', 'opencode-desktop-win-x64.exe');
		fs.mkdirSync(path.dirname(pendingPath), {recursive: true});
		fs.writeFileSync(pendingPath, goodPayload, 'utf8');
		let fetchCalls = 0;
		const reused = await ensureVerifiedInstaller({
			fetchImpl: async () => {
				fetchCalls += 1;
				throw Error('should not fetch');
			},
			localAppData,
			target: {sha256: goodHash, url: 'https://opencode.ai/files/bin/2.6.8/opencode-desktop-win-x64.exe'},
			tempDir
		});
		assert.equal(reused.installerPath, pendingPath);
		assert.equal(reused.reusedPending, true);
		assert.equal(fetchCalls, 0);
		fs.writeFileSync(pendingPath, 'stale-or-corrupt', 'utf8');
		const downloaded = await ensureVerifiedInstaller({
			fetchImpl: async () => {
				fetchCalls += 1;
				return {
					arrayBuffer: async () => Buffer.from(goodPayload, 'utf8'),
					ok: true,
					status: 200
				};
			},
			localAppData,
			target: {sha256: goodHash, url: 'https://opencode.ai/files/bin/2.6.8/opencode-desktop-win-x64.exe'},
			tempDir
		});
		assert.equal(downloaded.reusedPending, false);
		assert.equal(fetchCalls, 1);
		assert.equal(hashFileSha256(downloaded.installerPath), goodHash);
		await assert.rejects(() => ensureVerifiedInstaller({
			fetchImpl: async () => ({
				arrayBuffer: async () => Buffer.from('tampered-bytes', 'utf8'),
				ok: true,
				status: 200
			}),
			localAppData,
			target: {sha256: goodHash, url: 'https://opencode.ai/files/bin/2.6.8/opencode-desktop-win-x64.exe'},
			tempDir
		}), /SHA-256 mismatch/i);
	}
	finally {
		fs.rmSync(root, {force: true, recursive: true});
	}
});
test('runUpdate handles check mode, worktree guard, active-process blocking, full update with install.ps1 reconciliation, migration, and version verification', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-upd-run-'));
	try {
		const home = path.join(root, 'home');
		const localAppData = path.join(root, 'Local');
		const roaming = path.join(root, 'Roaming');
		const installDir = path.join(localAppData, 'Programs', 'ai.opencode.desktop');
		fs.mkdirSync(installDir, {recursive: true});
		fs.writeFileSync(path.join(installDir, 'opencode-cli.version'), '2.6.7\n', 'utf8');
		fs.writeFileSync(path.join(installDir, 'opencode-desktop.exe'), 'MZ', 'utf8');
		const a7Desktop = path.join(roaming, 'OpenCode-A7', 'desktop');
		fs.mkdirSync(a7Desktop, {recursive: true});
		fs.writeFileSync(path.join(a7Desktop, 'drafts.sqlite'), 'legacy', 'utf8');
		const profilesFile = path.join(root, 'profiles.json');
		fs.writeFileSync(profilesFile, JSON.stringify({
			schemaVersion: 1,
			profiles: [
				{id: 'A0', shortcutName: 'A0.O', userData: null},
				{id: 'A7', shortcutName: 'A7.O', userData: 'OpenCode-A7'}
			]
		}), 'utf8');
		const payload = 'setup-2.6.8';
		const digest = sha256Text(payload);
		const manifestFetch = async url => url.includes('/update/api/')
			? {
				json: async () => ({
					channel: 'latest',
					metadata: {targets: {'windows-x64-setup': {sha256: digest, size: payload.length, url: 'https://opencode.ai/files/bin/2.6.8/opencode-desktop-win-x64.exe'}}},
					version: '2.6.8'
				}),
				ok: true,
				status: 200
			}
			: {arrayBuffer: async () => Buffer.from(payload, 'utf8'), ok: true, status: 200};
		const checked = await runUpdate({
			fetchImpl: manifestFetch,
			home,
			listProcesses: () => [5150],
			localAppData,
			mode: 'check',
			profilesFile,
			roaming
		});
		assert.equal(checked.status, 'update-available');
		assert.equal(checked.installedVersion, '2.6.7');
		assert.equal(checked.latestVersion, '2.6.8');
		assert.deepEqual(checked.activePids, [5150]);
		assert.deepEqual(checked.pendingMigrations, ['A7']);
		let worktreePreCheckSideEffects = 0;
		// 2027-01-02 "Remove transitional V2 path fallbacks in OpenCode Addons":
		// https://github.com/dmitry-ai/opencode-addons/issues/31
		assert.throws(() => assertSafeUpdateTarget(
			path.join('C:', 'repo', 'ꘖ', '♺', 'worktrees', 'oc-24', 'Multi-Account'),
			path.join(root, 'Local'),
			''
		), /worktree/i);
		await assert.rejects(() => runUpdate({
			fetchImpl: async () => {
				worktreePreCheckSideEffects += 1;
				return manifestFetch('https://opencode.ai/update/api/latest/desktop/opencode');
			},
			home,
			listProcesses: () => {
				worktreePreCheckSideEffects += 1;
				return [];
			},
			localAppData: 'C:\\Users\\alice\\AppData\\Local',
			mode: 'apply',
			profilesFile,
			roaming,
			scriptDir: path.join('C:', 'repo', 'ꘖ', '♺', 'worktrees', 'oc-24', 'Multi-Account')
		}), /worktree/i);
		assert.equal(worktreePreCheckSideEffects, 0);
		await assert.rejects(() => runUpdate({
			fetchImpl: manifestFetch,
			home,
			listProcesses: () => [5150],
			localAppData,
			mode: 'apply',
			profilesFile,
			roaming
		}), /close all OpenCode windows/i);
		let toctouCalls = 0;
		let toctouInstalled = false;
		await assert.rejects(() => runUpdate({
			fetchImpl: manifestFetch,
			home,
			listProcesses: () => {
				toctouCalls += 1;
				return 1 === toctouCalls ? [] : [6160];
			},
			localAppData,
			mode: 'apply',
			profilesFile,
			roaming,
			runInstaller: () => {
				toctouInstalled = true;
			}
		}), /6160/);
		assert.equal(toctouInstalled, false);
		assert.equal(toctouCalls, 2);
		const events = [];
		let tempInstallerDir = '';
		const updated = await runUpdate({
			fetchImpl: manifestFetch,
			home,
			listProcesses: () => [],
			localAppData,
			migrateLegacy: async profile => {
				events.push(`migrate:${profile.id}`);
				return {dbPath: 'ok', status: 'migrated'};
			},
			mode: 'apply',
			profilesFile,
			roaming,
			runInstallScript: (scriptPath, env) => {
				events.push(`install:${path.basename(scriptPath)}:${env.LOCALAPPDATA === localAppData}`);
			},
			runInstaller: (exePath, args, env) => {
				tempInstallerDir = path.dirname(exePath);
				events.push(`setup:${args.join(' ')}:${'RUNE_DIRS_ROOT' in env}`);
				fs.writeFileSync(path.join(installDir, 'opencode-cli.version'), '2.6.8\n', 'utf8');
			}
		});
		assert.equal(updated.status, 'updated');
		assert.equal(updated.previousVersion, '2.6.7');
		assert.equal(updated.installedVersion, '2.6.8');
		assert.deepEqual(updated.migratedProfiles, ['A7']);
		assert.deepEqual(events, ['setup:--silent:false', 'install:install.ps1:true', 'migrate:A7']);
		assert.equal(fs.existsSync(tempInstallerDir), false);
		let postLaunchCalls = 0;
		let ranInstallAfterSpawn = false;
		await assert.rejects(() => runUpdate({
			fetchImpl: manifestFetch,
			force: true,
			home,
			listProcesses: () => {
				postLaunchCalls += 1;
				return 3 <= postLaunchCalls ? [7272] : [];
			},
			localAppData,
			mode: 'apply',
			profilesFile,
			roaming,
			runInstallScript: () => {
				ranInstallAfterSpawn = true;
			},
			runInstaller: () => {
				fs.writeFileSync(path.join(installDir, 'opencode-cli.version'), '2.6.8\n', 'utf8');
			}
		}), /7272/);
		assert.equal(ranInstallAfterSpawn, false);
		await assert.rejects(() => runUpdate({
			fetchImpl: manifestFetch,
			force: true,
			home,
			listProcesses: () => [],
			localAppData,
			mode: 'apply',
			profilesFile,
			roaming,
			runInstallScript: () => {},
			runInstaller: () => {
				fs.writeFileSync(path.join(installDir, 'opencode-cli.version'), '2.6.7\n', 'utf8');
			}
		}), /version/i);
	}
	finally {
		fs.rmSync(root, {force: true, recursive: true});
	}
});