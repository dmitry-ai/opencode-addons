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
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
test('Assert-CanonicalInstallRoot and top-level install.ps1 reject worktree roots while allowing canonical repo root', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-install-guard-'));
	try {
		const wtDir = path.join(root, '\ua616', 'data', 'worktrees', 'oc-fake', 'Multi-Account');
		fs.mkdirSync(wtDir, {recursive: true});
		const wtCopy = path.join(wtDir, 'install.ps1');
		fs.copyFileSync(installScript, wtCopy);
		const linkedRepo = path.join(root, 'linked', 'Multi-Account');
		fs.mkdirSync(linkedRepo, {recursive: true});
		fs.writeFileSync(path.join(root, 'linked', '.git'), 'gitdir: C:/fake/worktrees/x\n', 'utf8');
		const canonRepo = path.join(root, 'canon', 'Multi-Account');
		fs.mkdirSync(path.join(root, 'canon', '.git'), {recursive: true});
		fs.mkdirSync(canonRepo, {recursive: true});
		const directRes = cp.spawnSync(pwshExe, ['-NoProfile', '-File', wtCopy], {encoding: 'utf8', timeout: 15000, windowsHide: true});
		assert.notEqual(directRes.status, 0);
		assert.match(directRes.stderr + directRes.stdout, /worktree/i);
		const checkRoot = target => cp.spawnSync(pwshExe, [
			'-NoProfile',
			'-Command',
			`. '${installScript.replaceAll("'", "''")}'; Assert-CanonicalInstallRoot -ScriptRoot '${target.replaceAll("'", "''")}'`
		], {encoding: 'utf8', timeout: 15000, windowsHide: true});
		const badLinked = checkRoot(linkedRepo);
		assert.notEqual(badLinked.status, 0);
		assert.match(badLinked.stderr + badLinked.stdout, /worktree/i);
		const okCanon = checkRoot(canonRepo);
		assert.equal(okCanon.status, 0, okCanon.stderr || okCanon.stdout);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
// 2026-12-13 "Prevent Multi-Account installer from dirtying Git working tree": https://github.com/dmitry-ai/opencode-addons/issues/17
test('gitignore ignores WindowIdentity backup files and Test-ProfileIconsUpToDate skips unchanged icons', () => {
	const repoRoot = path.resolve(__dirname, '..');
	const ignoreRes = cp.spawnSync('git', ['--no-optional-locks', '-C', repoRoot, 'check-ignore', 'Multi-Account/WindowIdentity.exe.old.20261212231844810-26036'], {encoding: 'utf8', timeout: 15000, windowsHide: true});
	assert.equal(ignoreRes.status, 0, ignoreRes.stderr || ignoreRes.stdout);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-install-icons-'));
	try {
		const appAsar = path.join(root, 'app.asar');
		const chromeIcon = path.join(root, 'chrome-a6.ico');
		const ico = path.join(root, 'A6.O.ico');
		const png = path.join(root, 'A6.O.png');
		fs.writeFileSync(appAsar, 'asar', 'utf8');
		fs.writeFileSync(chromeIcon, 'ico', 'utf8');
		const past = new Date(Date.now() - 60000);
		const now = new Date();
		const future = new Date(Date.now() + 60000);
		fs.utimesSync(appAsar, past, past);
		fs.utimesSync(chromeIcon, past, past);
		const runCheck = (extra = '') => {
			const res = cp.spawnSync(pwshExe, [
				'-NoProfile',
				'-Command',
				`. '${installScript.replaceAll("'", "''")}'; $r = Test-ProfileIconsUpToDate -OutputDir '${root.replaceAll("'", "''")}' -BaseNames @('A6.O') -SourceFiles @('${appAsar.replaceAll("'", "''")}', '${chromeIcon.replaceAll("'", "''")}') ${extra}; if ($r) { 'TRUE' } else { 'FALSE' }`
			], {encoding: 'utf8', timeout: 15000, windowsHide: true});
			assert.equal(res.status, 0, res.stderr || res.stdout);
			return res.stdout.trim();
		};
		assert.equal(runCheck(), 'FALSE');
		fs.writeFileSync(ico, 'a6ico', 'utf8');
		fs.writeFileSync(png, 'a6png', 'utf8');
		fs.utimesSync(ico, now, now);
		fs.utimesSync(png, now, now);
		assert.equal(runCheck(), 'TRUE');
		assert.equal(runCheck('-RebuildIcons'), 'FALSE');
		fs.utimesSync(appAsar, future, future);
		assert.equal(runCheck(), 'FALSE');
		fs.utimesSync(appAsar, past, past);
		fs.utimesSync(chromeIcon, future, future);
		assert.equal(runCheck(), 'FALSE');
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
test('install.ps1 resolves Rune opencode-desktop.exe, notification-icon.png sources, and A0.O shortcut targets', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-install-rune-'));
	try {
		const localAppData = path.join(root, 'Local');
		const installDir = path.join(localAppData, 'Programs', 'ai.opencode.desktop');
		const desktopDir = path.join(root, 'Desktop');
		const startMenuDir = path.join(root, 'StartMenu');
		fs.mkdirSync(path.join(installDir, 'resources'), {recursive: true});
		fs.mkdirSync(desktopDir, {recursive: true});
		fs.mkdirSync(startMenuDir, {recursive: true});
		const legacyExe = path.join(installDir, 'OpenCode.exe');
		const runeExe = path.join(installDir, 'opencode-desktop.exe');
		const notifIcon = path.join(installDir, 'notification-icon.png');
		const asarFile = path.join(installDir, 'resources', 'app.asar');
		const startLnk = path.join(startMenuDir, 'OpenCode.lnk');
		fs.writeFileSync(legacyExe, 'MZ', 'utf8');
		fs.writeFileSync(asarFile, 'asar', 'utf8');
		fs.writeFileSync(startLnk, 'stub', 'utf8');
		const runPs = cmd => {
			const res = cp.spawnSync(pwshExe, [
				'-NoProfile',
				'-Command',
				`. '${installScript.replaceAll("'", "''")}'; ${cmd}`
			], {encoding: 'utf8', env: {...process.env, LOCALAPPDATA: localAppData}, timeout: 15000, windowsHide: true});
			assert.equal(res.status, 0, res.stderr || res.stdout);
			return res.stdout.trim();
		};
		assert.equal(runPs('Resolve-OpenCodeExecutable').toLowerCase(), legacyExe.toLowerCase());
		fs.writeFileSync(runeExe, 'MZ', 'utf8');
		assert.equal(runPs('Resolve-OpenCodeExecutable').toLowerCase(), runeExe.toLowerCase());
		assert.equal(runPs(`(Get-ProfileIconSourceFiles -DesktopPath '${desktopDir.replaceAll("'", "''")}' -SecondaryProfiles @()) -join '|'`).toLowerCase(), asarFile.toLowerCase());
		fs.writeFileSync(notifIcon, 'png', 'utf8');
		assert.equal(runPs(`(Get-ProfileIconSourceFiles -DesktopPath '${desktopDir.replaceAll("'", "''")}' -SecondaryProfiles @()) -join '|'`).toLowerCase(), notifIcon.toLowerCase());
		const targets = runPs(`(Get-PrimaryShortcutTargets -DesktopPath '${desktopDir.replaceAll("'", "''")}' -ProgramsPath '${startMenuDir.replaceAll("'", "''")}' -ShortcutName 'A0.O') -join '|'`).split('|').map(item => item.toLowerCase());
		assert.deepEqual(targets, [path.join(desktopDir, 'A0.O.lnk').toLowerCase(), startLnk.toLowerCase()]);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
test('build-icon.ps1 resolves notification-icon.png before legacy resources/app.asar', () => {
	const buildScript = path.join(__dirname, 'build-icon.ps1');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-build-icon-'));
	try {
		const localAppData = path.join(root, 'Local');
		const installDir = path.join(localAppData, 'Programs', 'ai.opencode.desktop');
		fs.mkdirSync(installDir, {recursive: true});
		const notifPng = path.join(installDir, 'notification-icon.png');
		const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
		fs.writeFileSync(notifPng, png1x1);
		const res = cp.spawnSync(pwshExe, [
			'-NoProfile',
			'-Command',
			`Add-Type -AssemblyName System.Drawing; . '${buildScript.replaceAll("'", "''")}'; $img = Get-OpenCodeBaseImage -InstallDir '${installDir.replaceAll("'", "''")}'; try { "$($img.Width)x$($img.Height)" } finally { $img.Dispose() }`
		], {encoding: 'utf8', timeout: 15000, windowsHide: true});
		assert.equal(res.status, 0, res.stderr || res.stdout);
		assert.equal(res.stdout.trim(), '1x1');
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
// 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
test('install.ps1 resolves pwsh.exe and builds Upg.O Desktop shortcut spec pointing to run-update.ps1', () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-install-upg-'));
	try {
		const desktopDir = path.join(root, 'Desktop');
		fs.mkdirSync(desktopDir, {recursive: true});
		const runUpdatePs1 = path.join(__dirname, 'run-update.ps1');
		assert.equal(fs.existsSync(runUpdatePs1), true);
		const parseRes = cp.spawnSync(pwshExe, [
			'-NoProfile',
			'-Command',
			`$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${runUpdatePs1.replaceAll("'", "''")}', [ref]$null, [ref]$errors); if (0 -lt $errors.Count) { throw ($errors[0].Message) }`
		], {encoding: 'utf8', timeout: 15000, windowsHide: true});
		assert.equal(parseRes.status, 0, parseRes.stderr || parseRes.stdout);
		const res = cp.spawnSync(pwshExe, [
			'-NoProfile',
			'-Command',
			`. '${installScript.replaceAll("'", "''")}'; $spec = Get-UpdateShortcutSpec -DesktopPath '${desktopDir.replaceAll("'", "''")}' -ScriptRoot '${__dirname.replaceAll("'", "''")}' -IconLocation 'C:\\oc\\opencode-desktop.exe,0'; $spec | ConvertTo-Json -Compress`
		], {encoding: 'utf8', timeout: 15000, windowsHide: true});
		assert.equal(res.status, 0, res.stderr || res.stdout);
		const spec = JSON.parse(res.stdout.trim());
		assert.equal(spec.ShortcutPath.toLowerCase(), path.join(desktopDir, 'Upg.O.lnk').toLowerCase());
		assert.match(spec.TargetPath, /pwsh\.exe$/i);
		assert.ok(spec.Arguments.includes('run-update.ps1'));
		assert.ok(spec.Arguments.includes('-NoProfile'));
		assert.equal(spec.IconLocation, 'C:\\oc\\opencode-desktop.exe,0');
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
});
