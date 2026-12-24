// 2026-12-24 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-24 "Preserve legacy Electron settings when migrating isolated OpenCode profiles to Rune": https://github.com/dmitry-ai/opencode-addons/issues/22
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {resolveProfilePaths} = require('./profiles');
const {hasLegacyElectronState, isPrimaryRunePipeActive, migrateLegacyProfile, stageLegacyDirectory} = require('./rune-migration');
test('hasLegacyElectronState detects unmigrated secondary profiles and skips A0 or already-migrated profiles', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-mig-detect-'));
	try {
		const a0 = resolveProfilePaths({id: 'A0', userData: null}, {home: root, roaming: root});
		const a7 = resolveProfilePaths({id: 'A7', userData: 'OpenCode-A7'}, {roaming: root});
		assert.equal(hasLegacyElectronState(a0), false);
		assert.equal(hasLegacyElectronState(a7), false);
		fs.mkdirSync(a7.desktopDir, {recursive: true});
		fs.writeFileSync(path.join(a7.desktopDir, 'drafts.sqlite'), 'legacy-db', 'utf8');
		assert.equal(hasLegacyElectronState(a7), true);
		const runeDir = path.join(a7.xdgDataHome, 'rune-opencode');
		fs.mkdirSync(runeDir, {recursive: true});
		fs.writeFileSync(path.join(runeDir, 'opencode.sqlite'), 'rune-db', 'utf8');
		assert.equal(hasLegacyElectronState(a7), false);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
test('isPrimaryRunePipeActive matches only unhashed primary A0 Rune pipes and fails closed on pipe enumeration errors', () => {
	assert.equal(isPrimaryRunePipeActive({listPipes: () => ['rune-instance-1-0105-anomaly.opencode-rune-77f8b2c83a4e6770']}), false);
	assert.equal(isPrimaryRunePipeActive({listPipes: () => ['rune-instance-1-0105-anomaly.opencode-rune']}), true);
	assert.equal(isPrimaryRunePipeActive({listPipes: () => { throw Error('unavailable'); }}), true);
	assert.equal(isPrimaryRunePipeActive({listPipes: () => null}), true);
});
test('stageLegacyDirectory copies drafts.sqlite, opencode.settings, window-state files, and Local Storage', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-mig-stage-'));
	try {
		const a7 = resolveProfilePaths({id: 'A7', userData: 'OpenCode-A7'}, {roaming: root});
		fs.mkdirSync(path.join(a7.sessionDir, 'Local Storage', 'leveldb'), {recursive: true});
		fs.mkdirSync(a7.desktopDir, {recursive: true});
		fs.writeFileSync(path.join(a7.desktopDir, 'drafts.sqlite'), 'drafts', 'utf8');
		fs.writeFileSync(path.join(a7.desktopDir, 'opencode.settings'), '{"zoomLevel":1.25}', 'utf8');
		fs.writeFileSync(path.join(a7.desktopDir, 'window-state-abc.json'), '{}', 'utf8');
		fs.writeFileSync(path.join(a7.desktopDir, 'ignore.log'), 'skip', 'utf8');
		fs.writeFileSync(path.join(a7.sessionDir, 'Local Storage', 'leveldb', '000003.log'), 'ls', 'utf8');
		const dest = path.join(root, 'staged');
		stageLegacyDirectory(a7, dest);
		assert.equal(fs.readFileSync(path.join(dest, 'drafts.sqlite'), 'utf8'), 'drafts');
		assert.equal(fs.readFileSync(path.join(dest, 'opencode.settings'), 'utf8'), '{"zoomLevel":1.25}');
		assert.equal(fs.existsSync(path.join(dest, 'window-state-abc.json')), true);
		assert.equal(fs.existsSync(path.join(dest, 'ignore.log')), false);
		assert.equal(fs.readFileSync(path.join(dest, 'Local Storage', 'leveldb', '000003.log'), 'utf8'), 'ls');
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
test('migrateLegacyProfile runs opencode-desktop.exe in a clean sandbox, installs migrated opencode.sqlite, cleans temp dir, and defers if primary A0 pipe is active', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-mig-run-'));
	try {
		const a7 = resolveProfilePaths({id: 'A7', userData: 'OpenCode-A7'}, {roaming: root});
		fs.mkdirSync(a7.desktopDir, {recursive: true});
		fs.writeFileSync(path.join(a7.desktopDir, 'drafts.sqlite'), 'legacy', 'utf8');
		const runeExe = path.join(root, 'opencode-desktop.exe');
		fs.writeFileSync(runeExe, 'MZ', 'utf8');
		const deferred = await migrateLegacyProfile(a7, runeExe, {listPipes: () => ['rune-instance-1-0105-anomaly.opencode-rune']});
		assert.equal(deferred.status, 'deferred');
		assert.equal(fs.existsSync(path.join(a7.xdgDataHome, 'rune-opencode', 'opencode.sqlite')), false);
		const legacyExe = path.join(root, 'OpenCode.exe');
		const skippedExe = await migrateLegacyProfile(a7, legacyExe, {listPipes: () => []});
		assert.equal(skippedExe.status, 'skipped');
		let seenEnv = null;
		let stagedTempRoot = '';
		const mockSpawn = (_exe, _args, opts) => {
			seenEnv = opts.env;
			stagedTempRoot = path.dirname(opts.env.APPDATA);
			const proc = new EventEmitter();
			proc.killed = false;
			proc.kill = () => {
				proc.killed = true;
				queueMicrotask(() => proc.emit('exit', 0));
			};
			queueMicrotask(() => {
				const outDir = path.join(opts.env.APPDATA, 'rune-opencode.stable');
				fs.mkdirSync(outDir, {recursive: true});
				fs.writeFileSync(path.join(outDir, 'opencode.sqlite'), 'migrated-sqlite-bytes', 'utf8');
			});
			return proc;
		};
		const res = await migrateLegacyProfile(a7, runeExe, {
			listPipes: () => [],
			pollMs: 10,
			settleMs: 10,
			spawn: mockSpawn,
			timeoutMs: 2000
		});
		assert.equal(res.status, 'migrated');
		assert.equal('RUNE_DIRS_ROOT' in seenEnv, false);
		assert.equal('OPENCODE_DESKTOP_TEST_ROOT' in seenEnv, false);
		assert.equal(seenEnv.OPENCODE_NO_LOCAL_SERVER, '1');
		assert.equal(seenEnv.OPENCODE_DISABLE_AUTOUPDATE, '1');
		assert.equal(seenEnv.RUNE_OPEN_INACTIVE, '1');
		assert.equal(fs.readFileSync(path.join(a7.xdgDataHome, 'rune-opencode', 'opencode.sqlite'), 'utf8'), 'migrated-sqlite-bytes');
		assert.equal(fs.existsSync(stagedTempRoot), false);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
test('migrateLegacyProfile omits -shm, stages -wal before atomic opencode.sqlite rename, fails on early exit with no output, and aborts without publishing on terminate timeout', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-mig-hardening-'));
	try {
		const runeExe = path.join(root, 'opencode-desktop.exe');
		fs.writeFileSync(runeExe, 'MZ', 'utf8');
		const a7 = resolveProfilePaths({id: 'A7', userData: 'OpenCode-A7'}, {roaming: root});
		fs.mkdirSync(a7.desktopDir, {recursive: true});
		fs.writeFileSync(path.join(a7.desktopDir, 'drafts.sqlite'), 'legacy', 'utf8');
		const startNoOut = Date.now();
		const noOut = await migrateLegacyProfile(a7, runeExe, {
			listPipes: () => [],
			pollMs: 50,
			settleMs: 50,
			spawn: () => {
				const proc = new EventEmitter();
				proc.killed = false;
				proc.kill = () => { proc.killed = true; };
				queueMicrotask(() => proc.emit('exit', 1));
				return proc;
			},
			timeoutMs: 5000
		});
		assert.equal(noOut.status, 'failed');
		assert.equal(noOut.reason, 'no-output');
		assert.ok(Date.now() - startNoOut < 1500, 'Expected early return when child exits without output');
		assert.equal(fs.existsSync(path.join(a7.xdgDataHome, 'rune-opencode', 'opencode.sqlite')), false);
		const killedPids = [];
		const hung = await migrateLegacyProfile(a7, runeExe, {
			forceGraceMs: 20,
			graceMs: 20,
			killTree: pid => { killedPids.push(pid); },
			listPipes: () => [],
			platform: 'win32',
			pollMs: 10,
			settleMs: 10,
			spawn: (_exe, _args, opts) => {
				const proc = new EventEmitter();
				proc.killed = false;
				proc.pid = 99911;
				proc.kill = () => { proc.killed = true; };
				queueMicrotask(() => {
					const outDir = path.join(opts.env.APPDATA, 'rune-opencode.stable');
					fs.mkdirSync(outDir, {recursive: true});
					fs.writeFileSync(path.join(outDir, 'opencode.sqlite'), 'live-writer', 'utf8');
				});
				return proc;
			},
			timeoutMs: 1000
		});
		assert.equal(hung.status, 'failed');
		assert.equal(hung.reason, 'terminate-timeout');
		assert.ok(killedPids.includes(99911));
		assert.equal(fs.existsSync(path.join(a7.xdgDataHome, 'rune-opencode', 'opencode.sqlite')), false);
		const ok = await migrateLegacyProfile(a7, runeExe, {
			listPipes: () => [],
			pollMs: 10,
			settleMs: 10,
			spawn: (_exe, _args, opts) => {
				const proc = new EventEmitter();
				proc.killed = false;
				proc.kill = () => {
					proc.killed = true;
					queueMicrotask(() => proc.emit('exit', 0));
				};
				queueMicrotask(() => {
					const outDir = path.join(opts.env.APPDATA, 'rune-opencode.stable');
					fs.mkdirSync(outDir, {recursive: true});
					fs.writeFileSync(path.join(outDir, 'opencode.sqlite'), 'main-db', 'utf8');
					fs.writeFileSync(path.join(outDir, 'opencode.sqlite-wal'), 'wal-data', 'utf8');
					fs.writeFileSync(path.join(outDir, 'opencode.sqlite-shm'), 'volatile-shm', 'utf8');
				});
				return proc;
			},
			timeoutMs: 2000
		});
		assert.equal(ok.status, 'migrated');
		const targetDir = path.join(a7.xdgDataHome, 'rune-opencode');
		assert.equal(fs.readFileSync(path.join(targetDir, 'opencode.sqlite'), 'utf8'), 'main-db');
		assert.equal(fs.readFileSync(path.join(targetDir, 'opencode.sqlite-wal'), 'utf8'), 'wal-data');
		assert.equal(fs.existsSync(path.join(targetDir, 'opencode.sqlite-shm')), false);
		assert.equal(fs.readdirSync(targetDir).some(name => name.includes('.tmp.')), false);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
test('migrateLegacyProfile kills Windows process tree before proc.kill and strips mixed-case APPDATA/LOCALAPPDATA/USERPROFILE keys', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-mig-tree-'));
	try {
		const runeExe = path.join(root, 'opencode-desktop.exe');
		fs.writeFileSync(runeExe, 'MZ', 'utf8');
		const a7 = resolveProfilePaths({id: 'A7', userData: 'OpenCode-A7'}, {roaming: root});
		fs.mkdirSync(a7.desktopDir, {recursive: true});
		fs.writeFileSync(path.join(a7.desktopDir, 'drafts.sqlite'), 'legacy', 'utf8');
		const killOrder = [];
		let seenEnv = null;
		const res = await migrateLegacyProfile(a7, runeExe, {
			env: {AppData: 'C:\\mixed\\roaming', LocalAppData: 'C:\\mixed\\local', PATH: 'C:\\Windows', UserProfile: 'C:\\mixed\\home'},
			forceGraceMs: 20,
			graceMs: 20,
			killTree: pid => {
				killOrder.push(`tree:${pid}`);
			},
			listPipes: () => [],
			platform: 'win32',
			pollMs: 10,
			settleMs: 10,
			spawn: (_exe, _args, opts) => {
				seenEnv = opts.env;
				const proc = new EventEmitter();
				proc.killed = false;
				proc.pid = 44556;
				proc.kill = () => {
					killOrder.push('proc.kill');
					proc.killed = true;
					queueMicrotask(() => proc.emit('exit', 0));
				};
				queueMicrotask(() => {
					const outDir = path.join(opts.env.APPDATA, 'rune-opencode.stable');
					fs.mkdirSync(outDir, {recursive: true});
					fs.writeFileSync(path.join(outDir, 'opencode.sqlite'), 'db-tree', 'utf8');
				});
				return proc;
			},
			timeoutMs: 2000
		});
		assert.equal(res.status, 'migrated');
		assert.equal(killOrder[0], 'tree:44556');
		assert.equal('AppData' in seenEnv, false);
		assert.equal('LocalAppData' in seenEnv, false);
		assert.equal('UserProfile' in seenEnv, false);
		assert.ok(seenEnv.APPDATA.endsWith('Roaming'));
		assert.ok(seenEnv.LOCALAPPDATA.endsWith('Local'));
		assert.ok(seenEnv.USERPROFILE.endsWith('home'));
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
