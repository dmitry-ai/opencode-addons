// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
let cachedLazyFlag = null;
const cachedScriptsDirs = new Map();
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
const isolationEnvKeys = new Set(['OPENCODE_CONFIG_DIR', 'OPENCODE_DISABLE_AUTOUPDATE', 'RUNE_DIRS_ROOT', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']);
const trackedMarkers = ['\ua616', '\ua66e', '.agents', path.join('_', '\ua616'), path.join('_', '\ua66e')];
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link import('./index.js')} (loadBridge)
 */
const extractInjectedMessage = response => {
	const steps = Array.isArray(response?.injectSteps) ? response.injectSteps : [];
	let r = null;
	for (const step of steps) {
		const sysMsg = step?.systemMessage?.systemMessage;
		const errMsg = step?.errorMessage?.userMessage;
		if ('string' === typeof sysMsg && sysMsg.trim()) {
			r = {kind: 'system', text: sysMsg.trim()};
			break;
		}
		if ('string' === typeof errMsg && errMsg.trim()) {
			r = {kind: 'error', text: errMsg.trim()};
			break;
		}
	}
	return r;
};
/**
 * @used-by {@link import('../../harness-lifecycle.test.js')}
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link import('./index.js')} (loadBridge)
 */
const extractJournalTitle = text => {
	const match = 'string' === typeof text ? text.match(/\bjournal_title=([^)]+?)(?:,\s*[a-z_]+=|\))/) : null;
	return match ? match[1].trim() : null;
};
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link mapToolCalls}
 * @used-by {@link mapToolCall}
 */
const extractPatchTargets = (patchText, cwd) => {
	const seen = new Set();
	const r = [];
	if ('string' === typeof patchText) {
		const re = /^\*\*\*\s+(?:(?:Add|Delete|Update)\s+File|Move\s+to):\s+(.+)$/gm;
		let m = re.exec(patchText);
		while (null !== m) {
			const rel = m[1].trim();
			if (rel) {
				const full = path.isAbsolute(rel) ? rel : (cwd ? path.join(cwd, rel) : rel);
				const key = full.toLowerCase();
				if (!seen.has(key)) {
					seen.add(key);
					r.push(full);
				}
			}
			m = re.exec(patchText);
		}
	}
	if (0 === r.length && cwd) {
		r.push(cwd);
	}
	return r;
};
/**
 * @used-by {@link import('../../harness-lifecycle.test.js')}
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link import('./index.js')} (loadBridge)
 */
const invokeHook = async (scriptName, payload, options = {}) => {
	const opts = options && 'object' === typeof options ? options : {};
	const env = opts.env ?? process.env;
	const identity = resolveRuntimeIdentity(env);
	// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
	const baseCmd = opts.signal?.aborted ? null : resolveHookCommand(scriptName, identity.configDir, env, [], opts);
	let r = {};
	if (baseCmd) {
		const childEnv = {...env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1'};
		if (env.OPENCODE_ORIGINAL_USERPROFILE) {
			childEnv.USERPROFILE = env.OPENCODE_ORIGINAL_USERPROFILE;
		}
		// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
		if ('A0' !== identity.account) {
			stripProfileIsolationEnv(childEnv);
		}
		if (!childEnv.OPENCODE_ACCOUNT) {
			childEnv.OPENCODE_ACCOUNT = identity.account;
		}
		if (!childEnv.OPENCODE_INSTANCE) {
			childEnv.OPENCODE_INSTANCE = identity.instance;
		}
		const prefix = opts.spawn ? (cachedLazyFlag ?? []) : await resolvePythonPrefixArgs(childEnv, opts.signal);
		const cmd = {args: [...prefix, ...baseCmd.args], exe: baseCmd.exe};
		if (!opts.signal?.aborted) {
			const spawnFn = opts.spawn || cp.spawn;
			const timeoutMs = opts.timeoutMs ?? 15000;
			r = await spawnHookJson(spawnFn, cmd, payload, childEnv, timeoutMs, opts.signal);
		}
	}
	return r;
};
/**
 * @used-by {@link import('../../harness-lifecycle.test.js')}
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link import('./index.js')} (loadBridge)
 */
const isTrackedWorkspace = dir => {
	let r = false;
	if ('string' === typeof dir && dir.trim()) {
		let cur = path.resolve(dir);
		while (true) {
			if (trackedMarkers.some(marker => fs.existsSync(path.join(cur, marker)))) {
				r = true;
				break;
			}
			const parent = path.dirname(cur);
			if (parent === cur) {
				break;
			}
			cur = parent;
		}
	}
	return r;
};
/**
 * @used-by {@link import('../../harness-lifecycle.test.js')}
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link mapToolCalls}
 */
const mapToolCall = (tool, input, cwd = '') => {
	const raw = input && 'object' === typeof input ? input : {};
	let r = null;
	if ('shell' === tool) {
		r = {args: {CommandLine: 'string' === typeof raw.command ? raw.command : '', Cwd: 'string' === typeof raw.workdir && raw.workdir.trim() ? raw.workdir : cwd}, name: 'run_command'};
	}
	else if ('read' === tool) {
		const args = {Path: 'string' === typeof raw.path ? raw.path : ''};
		const start = Number.isInteger(raw.offset) && 0 < raw.offset ? raw.offset : null;
		if (null !== start) {
			args.StartLine = start;
		}
		if (Number.isInteger(raw.limit) && 0 < raw.limit) {
			const base = null === start ? 1 : start;
			args.StartLine = base;
			args.EndLine = base + raw.limit - 1;
		}
		r = {args, name: 'read_file'};
	}
	else if ('write' === tool) {
		r = {args: {Content: 'string' === typeof raw.content ? raw.content : '', Path: 'string' === typeof raw.path ? raw.path : ''}, name: 'write_file'};
	}
	else if ('edit' === tool) {
		r = {args: {Path: 'string' === typeof raw.path ? raw.path : '', Replacement: 'string' === typeof raw.newString ? raw.newString : '', Target: 'string' === typeof raw.oldString ? raw.oldString : ''}, name: 'edit_file'};
	}
	else if ('patch' === tool) {
		const text = 'string' === typeof raw.patchText ? raw.patchText : '';
		const targets = extractPatchTargets(text, cwd);
		r = 0 < targets.length ? {args: {Path: targets[0], Replacement: text, Target: null}, name: 'edit_file'} : null;
	}
	else if ('subagent' === tool) {
		const sub = {Prompt: 'string' === typeof raw.prompt ? raw.prompt : '', TypeName: 'string' === typeof raw.agent ? raw.agent : ''};
		if ('string' === typeof raw.model && raw.model.trim()) {
			sub.Model = raw.model.trim();
		}
		const args = {Prompt: sub.Prompt, Subagents: [sub], TypeName: sub.TypeName};
		if ('string' === typeof raw.description && raw.description.trim()) {
			args.Description = raw.description.trim();
		}
		if ('string' === typeof raw.sessionID && raw.sessionID.trim()) {
			args.SessionID = raw.sessionID.trim();
		}
		r = {args, name: 'invoke_subagent'};
	}
	else if ('question' === tool) {
		r = {args: {questions: normalizeQuestions(raw.questions)}, name: 'ask_question'};
	}
	else if ('string' === typeof tool && tool.startsWith('mcp_')) {
		r = {args: {...raw}, name: tool};
	}
	return r;
};
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
/**
 * @used-by {@link import('../../harness-lifecycle.test.js')}
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link import('./index.js')} (loadBridge)
 */
const mapToolCalls = (tool, input, cwd = '') => {
	let r;
	if ('patch' !== tool) {
		const single = mapToolCall(tool, input, cwd);
		r = single ? [single] : [];
	}
	else {
		const raw = input && 'object' === typeof input ? input : {};
		const text = 'string' === typeof raw.patchText ? raw.patchText : '';
		r = extractPatchTargets(text, cwd).map(targetPath => ({args: {Path: targetPath, Replacement: text, Target: null}, name: 'edit_file'}));
	}
	return r;
};
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link mapToolCall}
 */
const normalizeQuestions = rawQuestions => (Array.isArray(rawQuestions) ? rawQuestions : []).map(item => {
	const obj = item && 'object' === typeof item ? item : {};
	const opts = (Array.isArray(obj.options) ? obj.options : []).map(opt => {
		let r = '';
		if ('string' === typeof opt) {
			r = opt;
		}
		else if (opt && 'object' === typeof opt) {
			const label = 'string' === typeof opt.label ? opt.label.trim() : '';
			const desc = 'string' === typeof opt.description ? opt.description.trim() : '';
			r = label && desc ? `${label}: ${desc}` : (label || desc);
		}
		return r;
	}).filter(Boolean);
	return {options: opts, question: 'string' === typeof obj.question ? obj.question : ''};
});
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link invokeHook}
 */
const resolveHookCommand = (scriptName, configDir, env = process.env, prefixArgs = [], options = {}) => {
	const safeEnv = env && 'object' === typeof env ? env : {};
	const runner = path.join(configDir, 'harness_hook_runner.py');
	let r = null;
	if (fs.existsSync(runner)) {
		r = {args: [...prefixArgs, runner, scriptName], exe: 'python'};
	}
	else if (true === options?.allowDirectFallback || '1' === String(safeEnv.HARNESS_LIFECYCLE_DIRECT_FALLBACK || '').trim()) {
		const scriptsDir = resolveScriptsDir(safeEnv);
		const direct = scriptsDir ? path.join(scriptsDir, scriptName) : '';
		if (direct && fs.existsSync(direct)) {
			r = {args: [...prefixArgs, direct], exe: 'python'};
		}
	}
	return r;
};
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link invokeHook}
 */
const resolvePythonPrefixArgs = (childEnv, signal) => {
	let r;
	if (null !== cachedLazyFlag) {
		r = Promise.resolve(cachedLazyFlag);
	}
	else if (signal?.aborted) {
		r = Promise.resolve([]);
	}
	else {
		r = new Promise(resolve => {
			let settled = false;
			let stdout = '';
			let timer = null;
			let child = null;
			const finish = value => {
				if (!settled) {
					settled = true;
					if (timer) {
						clearTimeout(timer);
					}
					if (signal) {
						signal.removeEventListener('abort', onAbort);
					}
					resolve(value);
				}
			};
			const onAbort = () => {
				try {
					child?.kill();
				}
				catch {}
				finish([]);
			};
			try {
				child = cp.spawn('python', ['-c', 'import sys; print(1 if (3,15)<=sys.version_info[:2] else 0)'], {env: childEnv, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true});
			}
			catch {
				finish([]);
			}
			if (!settled && child) {
				if (signal) {
					signal.addEventListener('abort', onAbort, {once: true});
				}
				timer = setTimeout(onAbort, 3000);
				timer.unref?.();
				child.stdout?.setEncoding?.('utf8');
				child.stdout?.on('data', chunk => {
					stdout += chunk;
				});
				child.on('error', () => finish([]));
				child.on('close', code => {
					let value = [];
					if (0 === code) {
						value = '1' === stdout.trim() ? ['-X', 'lazy_imports=all'] : [];
						cachedLazyFlag = value;
					}
					finish(value);
				});
			}
		});
	}
	return r;
};
/**
 * @used-by {@link import('../../harness-lifecycle.test.js')}
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link import('./index.js')} (loadBridge)
 * @used-by {@link invokeHook}
 */
const resolveRuntimeIdentity = (env = process.env) => {
	const safeEnv = env && 'object' === typeof env ? env : {};
	const testRoot = 'string' === typeof safeEnv.OPENCODE_DESKTOP_TEST_ROOT && safeEnv.OPENCODE_DESKTOP_TEST_ROOT.trim() ? safeEnv.OPENCODE_DESKTOP_TEST_ROOT.trim() : '';
	const home = 'string' === typeof safeEnv.OPENCODE_ORIGINAL_USERPROFILE && safeEnv.OPENCODE_ORIGINAL_USERPROFILE.trim()
		? safeEnv.OPENCODE_ORIGINAL_USERPROFILE.trim()
		: ('string' === typeof safeEnv.USERPROFILE && safeEnv.USERPROFILE.trim() ? safeEnv.USERPROFILE.trim() : os.homedir());
	const rawAcc = 'string' === typeof safeEnv.OPENCODE_ACCOUNT && safeEnv.OPENCODE_ACCOUNT.trim() ? safeEnv.OPENCODE_ACCOUNT.trim() : (testRoot ? 'A6' : 'A0');
	const account = rawAcc.includes('.') ? rawAcc.split('.')[0] : rawAcc;
	const instance = 'string' === typeof safeEnv.OPENCODE_INSTANCE && safeEnv.OPENCODE_INSTANCE.trim()
		? safeEnv.OPENCODE_INSTANCE.trim()
		: (rawAcc.includes('.') ? rawAcc : `${account}.O`);
	const configDir = testRoot ? path.join(testRoot, 'config', 'opencode') : path.join(home, '.config', 'opencode');
	const dbPath = testRoot ? path.join(testRoot, 'data', 'opencode', 'opencode.db') : path.join(home, '.local', 'share', 'opencode', 'opencode.db');
	return {account, configDir, dbPath, instance};
};
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link resolveHookCommand}
 * @uses {@link import('../../harness-paths.js').resolveTemplate}
 */
const resolveScriptsDir = env => {
	const key = String(env.HARNESS_PATHS_FILE || '');
	let r = cachedScriptsDirs.get(key) ?? '';
	if (!r) {
		try {
			const realDir = fs.realpathSync(__dirname);
			const helperPath = path.join(realDir, '..', '..', 'harness-paths.js');
			const {resolveTemplate} = require(helperPath);
			r = resolveTemplate('${HARNESS_SCRIPTS_DIR}', {env});
			if (r) {
				cachedScriptsDirs.set(key, r);
			}
		}
		catch {
			r = '';
		}
	}
	return r;
};
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link import('./index.js')} (loadBridge)
 */
const sameDirectory = (left, right) => {
	let r = false;
	if ('string' === typeof left && left.trim() && 'string' === typeof right && right.trim()) {
		r = path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
	}
	return r;
};
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link invokeHook}
 */
const spawnHookJson = (spawnFn, cmd, payload, childEnv, timeoutMs, signal) => new Promise(resolve => {
	let settled = false;
	let stdout = '';
	let timer = null;
	let child = null;
	const finish = value => {
		if (!settled) {
			settled = true;
			if (timer) {
				clearTimeout(timer);
			}
			if (signal) {
				signal.removeEventListener('abort', onAbort);
			}
			resolve(value);
		}
	};
	const killChild = () => {
		try {
			child?.kill();
		}
		catch {}
	};
	const onAbort = () => {
		killChild();
		finish({});
	};
	if (signal?.aborted) {
		finish({});
	}
	else {
		try {
			child = spawnFn(cmd.exe, cmd.args, {env: childEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true});
		}
		catch {
			finish({});
		}
		if (!settled && child) {
			if (signal) {
				signal.addEventListener('abort', onAbort, {once: true});
			}
			timer = setTimeout(onAbort, timeoutMs);
			timer.unref?.();
			child.stdout?.setEncoding?.('utf8');
			child.stdout?.on('data', chunk => {
				stdout += chunk;
			});
			child.stdin?.on?.('error', () => {});
			child.on('error', () => finish({}));
			child.on('close', () => {
				let parsed = {};
				if (stdout.trim()) {
					try {
						const obj = JSON.parse(stdout);
						if (obj && 'object' === typeof obj && !Array.isArray(obj)) {
							parsed = obj;
						}
					}
					catch {}
				}
				finish(parsed);
			});
			try {
				child.stdin?.end(JSON.stringify(payload));
			}
			catch {
				killChild();
				finish({});
			}
		}
	}
});
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
/**
 * @used-by {@link import('./bridge.js')}
 * @used-by {@link invokeHook}
 */
const stripProfileIsolationEnv = env => {
	for (const key of Object.keys(env)) {
		if (isolationEnvKeys.has(key.toUpperCase())) {
			delete env[key];
		}
	}
};
module.exports = {extractInjectedMessage, extractJournalTitle, invokeHook, isTrackedWorkspace, mapToolCall, mapToolCalls, resolveHookCommand, resolveRuntimeIdentity, sameDirectory};
