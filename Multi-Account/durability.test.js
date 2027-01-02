// 2026-12-30 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {readHarnessVariables} = require('./harness-paths');
const {isLinkedWorktreeDir, launch} = require('./launcher');
const {writeFileAtomic} = require('./profile-config');
const runeMigration = require('./rune-migration');
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
/**
 * @used-by {@link import('./durability.test.js')}
 */
const makeTemp = context => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-dur-'));
	context.after(() => fs.rmSync(dir, {force: true, recursive: true}));
	return dir;
};
test('t01', context => {
	const dir = makeTemp(context);
	const target = path.join(dir, 'service.json');
	let synced = 0;
	let renameTries = 0;
	const proxyFs = {
		...fs,
		fsyncSync: fd => {synced += 1; return fs.fsyncSync(fd);},
		renameSync: (src, dst) => {
			renameTries += 1;
			if (1 === renameTries) {
				const err = Error('busy');
				err.code = 'EBUSY';
				throw err;
			}
			return fs.renameSync(src, dst);
		}
	};
	writeFileAtomic(target, '{"port":1}\n', {fs: proxyFs, renameRetryMs: 1});
	assert.equal(1, synced);
	assert.equal(2, renameTries);
	writeFileAtomic(target, '{"port":2}\n', {backup: true, fs: proxyFs, renameRetryMs: 1});
	assert.equal('{"port":1}\n', fs.readFileSync(target + '.bak', 'utf8'));
	assert.equal('{"port":2}\n', fs.readFileSync(target, 'utf8'));
});
// 2027-01-02 "Remove transitional V2 path fallbacks in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/31
test('t02', context => {
	const root = makeTemp(context);
	const harnessRoot = path.join(root, 'harness');
	const regFile = path.join(harnessRoot, 'Ⰿ', '≻', '♕', '⛯', 'paths.json');
	const relFile = path.join(harnessRoot, 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots', 'releases', 'rev1', 'paths.json');
	const ptrFile = path.join(harnessRoot, 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots', 'current.json');
	fs.mkdirSync(path.dirname(regFile), {recursive: true});
	fs.mkdirSync(path.dirname(relFile), {recursive: true});
	writeFileAtomic(regFile, Buffer.alloc(128, 0));
	writeFileAtomic(relFile, JSON.stringify({variables: {HARNESS_RULES: 'C:/rules'}}));
	writeFileAtomic(ptrFile, JSON.stringify({current: 'rev1'}));
	const vars = readHarnessVariables({env: {HARNESS_PATHS_FILE: regFile}});
	assert.equal('C:/rules', vars.HARNESS_RULES);
});
test('t03', context => {
	const dir = makeTemp(context);
	const gen = path.join(dir, 'gen');
	const dst = path.join(dir, 'dst');
	fs.mkdirSync(gen, {recursive: true});
	fs.mkdirSync(dst, {recursive: true});
	fs.writeFileSync(path.join(gen, 'opencode.sqlite'), 'new-db');
	fs.writeFileSync(path.join(gen, 'opencode.sqlite-wal'), 'new-wal');
	fs.writeFileSync(path.join(dst, 'opencode.sqlite'), 'old-db');
	fs.writeFileSync(path.join(dst, 'opencode.sqlite-wal'), 'old-wal');
	assert.equal('function', typeof runeMigration.publishMigratedDb);
	const proxyFs = {
		...fs,
		renameSync: (src, target) => {
			if (target.endsWith('opencode.sqlite') && src.includes('.tmp.')) {
				throw Error('simulated db rename crash');
			}
			return fs.renameSync(src, target);
		}
	};
	assert.throws(() => runeMigration.publishMigratedDb(gen, dst, {fs: proxyFs}), /simulated db rename crash/);
	assert.equal('old-db', fs.readFileSync(path.join(dst, 'opencode.sqlite'), 'utf8'));
	assert.equal('old-wal', fs.readFileSync(path.join(dst, 'opencode.sqlite-wal'), 'utf8'));
});
test('t04', async context => {
	const dir = makeTemp(context);
	const bad = path.join(dir, 'profiles.json');
	const bootLog = path.join(dir, 'boot-crash.log');
	fs.writeFileSync(bad, Buffer.alloc(32, 0));
	await assert.rejects(() => launch('A0', [], {bootLogFile: bootLog, profilesFile: bad, roaming: dir}));
	assert.equal(true, fs.existsSync(bootLog));
	assert.match(fs.readFileSync(bootLog, 'utf8'), /ERROR:/);
});
// 2027-01-02 "Remove transitional V2 path fallbacks in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/31
test('t05', context => {
	const root = makeTemp(context);
	const harnessRoot = path.join(root, 'harness');
	const regFile = path.join(harnessRoot, 'Ⰿ', '≻', '♕', '⛯', 'paths.json');
	const relBad = path.join(harnessRoot, 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots', 'releases', 'rev2', 'paths.json');
	const relGood = path.join(harnessRoot, 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots', 'releases', 'rev1', 'paths.json');
	const ptrFile = path.join(harnessRoot, 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots', 'current.json');
	fs.mkdirSync(path.dirname(regFile), {recursive: true});
	fs.mkdirSync(path.dirname(relBad), {recursive: true});
	fs.mkdirSync(path.dirname(relGood), {recursive: true});
	writeFileAtomic(regFile, 'null');
	writeFileAtomic(relBad, 'null');
	writeFileAtomic(relGood, JSON.stringify({variables: {HARNESS_RULES: 'C:/prev-rules'}}));
	writeFileAtomic(ptrFile, JSON.stringify({current: 'rev2', previous: 'rev1'}));
	const vars = readHarnessVariables({env: {HARNESS_PATHS_FILE: regFile}});
	assert.equal('C:/prev-rules', vars.HARNESS_RULES);
});
test('t06', context => {
	const dir = makeTemp(context);
	const gen = path.join(dir, 'gen');
	const dst = path.join(dir, 'dst');
	fs.mkdirSync(gen, {recursive: true});
	fs.mkdirSync(dst, {recursive: true});
	fs.writeFileSync(path.join(gen, 'opencode.sqlite'), 'new-db');
	fs.writeFileSync(path.join(gen, 'opencode.sqlite-wal'), 'new-wal');
	fs.writeFileSync(path.join(dst, 'opencode.sqlite'), 'old-db');
	fs.writeFileSync(path.join(dst, 'opencode.sqlite-wal'), 'old-wal');
	const proxyFs = {
		...fs,
		renameSync: (src, target) => {
			if (src.includes('.bak.tmp.') || (target.endsWith('opencode.sqlite') && src.includes('.tmp.'))) {
				throw Error('simulated locked rollback');
			}
			return fs.renameSync(src, target);
		}
	};
	assert.throws(() => runeMigration.publishMigratedDb(gen, dst, {fs: proxyFs}), /simulated locked rollback/);
	const leftovers = fs.readdirSync(dst).filter(name => name.includes('.bak.tmp.'));
	assert.equal(true, 0 < leftovers.length);
});
test('t07', async context => {
	const dir = makeTemp(context);
	const profilesFile = path.join(dir, 'profiles.json');
	const bootLog = path.join(dir, 'boot-crash.log');
	fs.writeFileSync(profilesFile, JSON.stringify({profiles: [{enabled: true, id: 'A0', shortcutName: 'A0.O'}]}));
	await assert.rejects(() => launch('A0', [], {activate: () => false, bootLogFile: bootLog, executable: path.join(dir, 'missing.exe'), home: dir, profilesFile, roaming: dir}));
	assert.match(fs.readFileSync(bootLog, 'utf8'), /ERROR: \[A0\]/);
});
// 2027-01-02
// "Resolve V3 runtime-snapshots and worktrees paths in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/30
test('t08', context => {
	const root = makeTemp(context);
	const harnessRoot = path.join(root, 'harness');
	const regFile = path.join(harnessRoot, 'Ⰿ', '≻', '♕', '⛯', 'paths.json');
	const relFile = path.join(harnessRoot, 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots', 'releases', 'v3rev', 'paths.json');
	const ptrFile = path.join(harnessRoot, 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots', 'current.json');
	fs.mkdirSync(path.dirname(regFile), {recursive: true});
	fs.mkdirSync(path.dirname(relFile), {recursive: true});
	writeFileAtomic(regFile, Buffer.alloc(128, 0));
	writeFileAtomic(relFile, JSON.stringify({variables: {HARNESS_RULES: 'C:/rules-v3'}}));
	writeFileAtomic(ptrFile, JSON.stringify({current: 'v3rev'}));
	const vars = readHarnessVariables({env: {HARNESS_PATHS_FILE: regFile}});
	assert.equal('C:/rules-v3', vars.HARNESS_RULES);
	assert.equal(true, isLinkedWorktreeDir(path.join(root, 'ꘖ', '♺', 'worktrees', 'wt1')));
});
// 2027-01-02 "Remove transitional V2 path fallbacks in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/31
test('t09', context => {
	const root = makeTemp(context);
	const harnessRoot = path.join(root, 'harness');
	const regFile = path.join(harnessRoot, 'Ⰿ', '≻', '♕', '⛯', 'paths.json');
	const relFile = path.join(harnessRoot, 'ꘖ', 'data', 'runtime-snapshots', 'releases', 'old', 'paths.json');
	fs.mkdirSync(path.dirname(regFile), {recursive: true});
	fs.mkdirSync(path.dirname(relFile), {recursive: true});
	writeFileAtomic(regFile, Buffer.alloc(128, 0));
	writeFileAtomic(relFile, JSON.stringify({variables: {HARNESS_RULES: 'C:/old'}}));
	assert.throws(() => readHarnessVariables({env: {HARNESS_PATHS_FILE: regFile}}));
	assert.equal(false, isLinkedWorktreeDir(path.join(root, 'ꘖ', 'data', 'worktrees', 'wt1')));
});