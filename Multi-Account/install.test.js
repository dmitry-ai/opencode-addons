// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Atomically replace busy WindowIdentity.exe during Multi-Account installation": https://github.com/dmitry-ai/opencode-addons/issues/12
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const installScript = path.join(__dirname, 'install.ps1');
const pwshExe = 'pwsh';
/**
 * @used-by node:test
 * @used-by {@link import('./install.test.js')}
 */
const runBuildHelper = (sourceFile, targetPath) => cp.spawnSync(pwshExe, [
	'-NoProfile',
	'-Command',
	`. '${installScript.replaceAll("'", "''")}'; Invoke-WindowIdentityBuild -SourceFile '${sourceFile.replaceAll("'", "''")}' -TargetPath '${targetPath.replaceAll("'", "''")}'`
], {encoding: 'utf8', timeout: 30000, windowsHide: true});
/**
 * @used-by node:test
 * @used-by {@link import('./install.test.js')}
 */
const waitForMarker = (file, timeoutMs = 5000) => new Promise((resolve, reject) => {
	const deadline = Date.now() + timeoutMs;
	const poll = () => {
		if (fs.existsSync(file)) {
			resolve();
		}
		else if (Date.now() >= deadline) {
			reject(Error('Timed out waiting for holder process marker'));
		}
		else {
			setTimeout(poll, 25);
		}
	};
	poll();
});
test('Invoke-WindowIdentityBuild compiles fresh binary, cleans unlocked .old files, and atomically swaps a running locked exe', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-install-swap-'));
	let running = null;
	try {
		const target = path.join(root, 'WindowIdentity.exe');
		const staleOld = path.join(root, 'WindowIdentity.exe.old.20260101000000-1');
		const marker = path.join(root, 'running.flag');
		fs.writeFileSync(staleOld, 'stale', 'utf8');
		const holderSrc = path.join(root, 'Holder.cs');
		fs.writeFileSync(holderSrc, `using System.IO; using System.Threading; class P { static void Main() { File.WriteAllText(@"${marker}", "ok"); Thread.Sleep(15000); } }\n`, 'utf8');
		const first = runBuildHelper(holderSrc, target);
		assert.equal(first.status, 0, first.stderr || first.stdout);
		assert.equal(fs.existsSync(target), true);
		assert.equal(fs.existsSync(staleOld), false);
		const firstBytes = fs.readFileSync(target);
		running = cp.spawn(target, [], {stdio: 'ignore', windowsHide: true});
		await waitForMarker(marker);
		const nextSrc = path.join(root, 'Next.cs');
		fs.writeFileSync(nextSrc, 'class P { static int Main() { return 0; } }\n', 'utf8');
		const second = runBuildHelper(nextSrc, target);
		assert.equal(second.status, 0, second.stderr || second.stdout);
		const secondBytes = fs.readFileSync(target);
		assert.notEqual(Buffer.compare(firstBytes, secondBytes), 0);
		const backups = fs.readdirSync(root).filter(name => name.startsWith('WindowIdentity.exe.old.'));
		assert.equal(backups.length, 1);
		assert.equal(fs.readdirSync(root).some(name => name.includes('.tmp.')), false);
	}
	finally {
		if (running && !running.killed) {
			try {
				running.kill();
			}
			catch {}
		}
		for (let i = 0; i < 20; i += 1) {
			try {
				fs.rmSync(root, {recursive: true, force: true});
				break;
			}
			catch {
				await new Promise(resolve => setTimeout(resolve, 50));
			}
		}
	}
});
test('Invoke-WindowIdentityBuild leaves existing binary intact and removes temp artifacts on compile error', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-install-fail-'));
	try {
		const target = path.join(root, 'WindowIdentity.exe');
		fs.writeFileSync(target, 'original-binary', 'utf8');
		const brokenSrc = path.join(root, 'Broken.cs');
		fs.writeFileSync(brokenSrc, 'class Broken { invalid syntax }\n', 'utf8');
		const res = runBuildHelper(brokenSrc, target);
		assert.notEqual(res.status, 0);
		assert.match(res.stderr + res.stdout, /WindowIdentity compilation failed/i);
		assert.equal(fs.readFileSync(target, 'utf8'), 'original-binary');
		assert.equal(fs.readdirSync(root).some(name => name.includes('.tmp.')), false);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});