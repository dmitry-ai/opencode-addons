// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const bridge = require('./plugins/harness-lifecycle/bridge');
const plugin = require('./plugins/harness-lifecycle');
/**
 * @used-by node:test
 * @used-by {@link import('./harness-lifecycle.test.js')}
 */
const createMockContext = ({directory, rejectExperimentalIdle = false, rejectSynthetic = false, sessions = {}}) => {
	const calls = {entries: [], gets: [], hooks: [], interrupts: [], synthetics: [], updates: []};
	const sessionHooks = {};
	const toolHooks = {};
	const queue = [];
	let wake = null;
	let aborted = false;
	const emitEvent = item => {
		queue.push(item);
		if (wake) {
			const fn = wake;
			wake = null;
			fn();
		}
	};
	const ctx = {
		event: {
			subscribe: ({signal, types}) => {
				calls.hooks.push({domain: 'event', types});
				signal?.addEventListener('abort', () => {
					aborted = true;
					if (wake) {
						const fn = wake;
						wake = null;
						fn();
					}
				});
				return (async function* () {
					while (!aborted) {
						if (0 < queue.length) {
							yield queue.shift();
						}
						else {
							await new Promise(resolve => {
								wake = resolve;
							});
						}
					}
				})();
			}
		},
		location: {directory},
		session: {
			get: async ({sessionID}) => {
				calls.gets.push(sessionID);
				return sessions[sessionID] ? {data: sessions[sessionID]} : Promise.reject(Error('Not found'));
			},
			hook: async (name, cb) => {
				if (rejectExperimentalIdle && 'experimental.idle' === name) {
					throw Error('Unsupported hook');
				}
				calls.hooks.push({domain: 'session', name});
				sessionHooks[name] = cb;
				return {dispose: async () => {}};
			},
			instructions: {
				entry: {
					put: async payload => {
						calls.entries.push(payload);
					}
				}
			},
			interrupt: async payload => {
				calls.interrupts.push(payload);
				return {interrupted: true};
			},
			synthetic: async payload => {
				calls.synthetics.push(payload);
				if (rejectSynthetic) {
					throw Error('Session reverted');
				}
				return {};
			},
			update: async payload => {
				calls.updates.push(payload);
			}
		},
		tool: {
			hook: async (name, cb) => {
				calls.hooks.push({domain: 'tool', name});
				toolHooks[name] = cb;
				return {dispose: async () => {}};
			}
		}
	};
	return {aborted: () => aborted, calls, ctx, emitEvent, sessionHooks, toolHooks};
};
/**
 * @used-by node:test
 * @used-by {@link import('./harness-lifecycle.test.js')}
 */
const withTemp = async run => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-lifecycle-'));
	try {
		return await run(root);
	}
	finally {
		fs.rmSync(root, {recursive: true, force: true});
	}
};
test('bridge maps OpenCode tools to canonical Harness PreToolUse calls and skips non-gated tools', () => {
	assert.deepEqual(bridge.mapToolCall('shell', {command: 'git status', workdir: 'C:/repo'}, 'C:/root'), {args: {CommandLine: 'git status', Cwd: 'C:/repo'}, name: 'run_command'});
	assert.deepEqual(bridge.mapToolCall('read', {limit: 50, offset: 1, path: 'C:/repo/a.py'}, 'C:/root'), {args: {EndLine: 50, Path: 'C:/repo/a.py', StartLine: 1}, name: 'read_file'});
	assert.deepEqual(bridge.mapToolCall('read', {limit: 50, offset: 10, path: 'C:/repo/a.py'}, 'C:/root'), {args: {EndLine: 59, Path: 'C:/repo/a.py', StartLine: 10}, name: 'read_file'});
	assert.deepEqual(bridge.mapToolCall('read', {limit: 20, path: 'C:/repo/a.py'}, 'C:/root'), {args: {EndLine: 20, Path: 'C:/repo/a.py', StartLine: 1}, name: 'read_file'});
	assert.deepEqual(bridge.mapToolCall('write', {content: 'x', path: 'C:/repo/a.py'}, 'C:/root'), {args: {Content: 'x', Path: 'C:/repo/a.py'}, name: 'write_file'});
	assert.deepEqual(bridge.mapToolCall('edit', {newString: 'b', oldString: 'a', path: 'C:/repo/a.py'}, 'C:/root'), {args: {Path: 'C:/repo/a.py', Replacement: 'b', Target: 'a'}, name: 'edit_file'});
	const patchCall = bridge.mapToolCall('patch', {patchText: '*** Begin Patch\n*** Update File: scripts/a.py\n@@\n-a\n+b\n*** End Patch'}, 'C:/repo');
	assert.equal(patchCall.name, 'edit_file');
	assert.equal(patchCall.args.Path.replaceAll('\\', '/'), 'C:/repo/scripts/a.py');
	// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
	assert.equal(patchCall.args.Target, null);
	assert.deepEqual(bridge.mapToolCall('subagent', {agent: 'arch-auditor', description: 'audit', model: 'google-ai-plan/gemini-4-neon', prompt: 'review'}, 'C:/root'), {args: {Description: 'audit', Prompt: 'review', Subagents: [{Model: 'google-ai-plan/gemini-4-neon', Prompt: 'review', TypeName: 'arch-auditor'}], TypeName: 'arch-auditor'}, name: 'invoke_subagent'});
	assert.deepEqual(bridge.mapToolCall('question', {questions: [{options: [{description: 'first choice', label: 'A'}, 'B'], question: 'q'}]}, 'C:/root'), {args: {questions: [{options: ['A: first choice', 'B'], question: 'q'}]}, name: 'ask_question'});
	assert.equal(bridge.mapToolCall('glob', {pattern: '**/*.js'}, 'C:/root'), null);
	assert.equal(bridge.mapToolCall('grep', {pattern: 'foo'}, 'C:/root'), null);
});
test('bridge detects deeply nested tracked workspaces, extracts multi-turn titles, and resolves A0.O/A6.O runtime paths', async () => {
	await withTemp(async root => {
		const untracked = path.join(root, 'plain');
		const tracked = path.join(root, 'tracked');
		const deep = path.join(tracked, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l');
		fs.mkdirSync(untracked, {recursive: true});
		fs.mkdirSync(path.join(tracked, '\ua616'), {recursive: true});
		fs.mkdirSync(deep, {recursive: true});
		assert.equal(bridge.isTrackedWorkspace(untracked), false);
		assert.equal(bridge.isTrackedWorkspace(tracked), true);
		assert.equal(bridge.isTrackedWorkspace(deep), true);
		assert.equal(bridge.extractJournalTitle('turn-begin initialized (turn_key=x, journal_title=448, 449, scratch_answer=y).'), '448, 449');
		assert.equal(bridge.extractJournalTitle('turn-begin initialized (turn_key=x, journal_title=448).'), '448');
		const a0 = bridge.resolveRuntimeIdentity({USERPROFILE: 'C:\\Users\\alice'});
		assert.equal(a0.account, 'A0');
		assert.equal(a0.instance, 'A0.O');
		assert.equal(a0.dbPath.replaceAll('\\', '/'), 'C:/Users/alice/.local/share/opencode/opencode.db');
		const a6 = bridge.resolveRuntimeIdentity({OPENCODE_ACCOUNT: 'A6', OPENCODE_DESKTOP_TEST_ROOT: 'C:\\Users\\alice\\AppData\\Roaming\\OpenCode-A6', OPENCODE_ORIGINAL_USERPROFILE: 'C:\\Users\\alice', USERPROFILE: 'C:\\Users\\alice\\AppData\\Roaming\\OpenCode-A6\\home'});
		assert.equal(a6.account, 'A6');
		assert.equal(a6.instance, 'A6.O');
		assert.equal(a6.dbPath.replaceAll('\\', '/'), 'C:/Users/alice/AppData/Roaming/OpenCode-A6/data/opencode/opencode.db');
		const linkDir = path.join(root, 'linked-plugin');
		fs.symlinkSync(path.join(__dirname, 'plugins', 'harness-lifecycle'), linkDir, 'junction');
		const linkedBridge = require(path.join(linkDir, 'bridge.js'));
		const fakeScripts = path.join(root, 'scripts');
		fs.mkdirSync(fakeScripts, {recursive: true});
		fs.writeFileSync(path.join(fakeScripts, 'check_stop_gate.py'), '# stub\n', 'utf8');
		const pathsFile = path.join(root, 'paths.json');
		fs.writeFileSync(pathsFile, JSON.stringify({variables: {HARNESS_SCRIPTS_DIR: fakeScripts.replaceAll('\\', '/')}}), 'utf8');
		// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
		const noRunner = path.join(root, 'no-runner');
		assert.equal(linkedBridge.resolveHookCommand('check_stop_gate.py', noRunner, {HARNESS_PATHS_FILE: pathsFile}), null);
		assert.equal(linkedBridge.resolveHookCommand('check_stop_gate.py', noRunner, {HARNESS_LIFECYCLE_DIRECT_FALLBACK: '0', HARNESS_PATHS_FILE: pathsFile}, [], {allowDirectFallback: '1'}), null);
		assert.equal(linkedBridge.resolveHookCommand('check_stop_gate.py', noRunner, null, [], null), null);
		const byOpt = linkedBridge.resolveHookCommand('check_stop_gate.py', noRunner, {HARNESS_PATHS_FILE: pathsFile}, [], {allowDirectFallback: true});
		assert.equal(byOpt?.exe, 'python');
		const cmd = linkedBridge.resolveHookCommand('check_stop_gate.py', noRunner, {HARNESS_LIFECYCLE_DIRECT_FALLBACK: '1', HARNESS_PATHS_FILE: pathsFile});
		assert.equal(cmd?.exe, 'python');
		assert.equal(cmd?.args.at(-1).replaceAll('\\', '/'), path.join(fakeScripts, 'check_stop_gate.py').replaceAll('\\', '/'));
	});
});
test('bridge invokeHook runs asynchronously, guards EPIPE and pre-aborted signals, and stays dormant without runner', async () => {
	await withTemp(async root => {
		let dormantSpawns = 0;
		const dormantRes = await bridge.invokeHook('check_stop_gate.py', {}, {
			env: {OPENCODE_ORIGINAL_USERPROFILE: root, USERPROFILE: root},
			spawn: () => {
				dormantSpawns += 1;
				return new EventEmitter();
			}
		});
		assert.deepEqual(dormantRes, {});
		assert.equal(dormantSpawns, 0);
		const cfgDir = path.join(root, '.config', 'opencode');
		fs.mkdirSync(cfgDir, {recursive: true});
		fs.writeFileSync(path.join(cfgDir, 'harness_hook_runner.py'), '# stub\n', 'utf8');
		let seenEnv = null;
		let seenStdin = '';
		const mockSpawn = (exe, args, opts) => {
			seenEnv = opts.env;
			const proc = new EventEmitter();
			proc.stdout = new EventEmitter();
			proc.stdin = new EventEmitter();
			proc.stdin.end = data => {
				seenStdin = String(data);
				queueMicrotask(() => {
					proc.stdin.emit('error', Object.assign(Error('EPIPE'), {code: 'EPIPE'}));
					proc.stdout.emit('data', '{"decision":"allow"}');
					proc.emit('close', 0);
				});
			};
			proc.kill = () => {};
			return proc;
		};
		const res = await bridge.invokeHook('check_rules_and_server_gate.py', {platform: 'opencode'}, {
			env: {OPENCODE_ORIGINAL_USERPROFILE: root, USERPROFILE: path.join(root, 'isolated')},
			spawn: mockSpawn
		});
		assert.deepEqual(res, {decision: 'allow'});
		assert.equal(seenEnv.USERPROFILE, root);
		assert.equal(seenEnv.OPENCODE_ACCOUNT, 'A0');
		assert.equal(seenEnv.OPENCODE_INSTANCE, 'A0.O');
		assert.deepEqual(JSON.parse(seenStdin), {platform: 'opencode'});
		const preAborted = new AbortController();
		preAborted.abort();
		let preSpawned = false;
		const preRes = await bridge.invokeHook('check_stop_gate.py', {}, {
			env: {OPENCODE_ORIGINAL_USERPROFILE: root, USERPROFILE: root},
			signal: preAborted.signal,
			spawn: () => {
				preSpawned = true;
				return new EventEmitter();
			}
		});
		assert.deepEqual(preRes, {});
		assert.equal(preSpawned, false);
		let killedOnStdinThrow = false;
		const badStdinRes = await bridge.invokeHook('check_stop_gate.py', {}, {
			env: {OPENCODE_ORIGINAL_USERPROFILE: root, USERPROFILE: root},
			spawn: () => {
				const proc = new EventEmitter();
				proc.stdout = new EventEmitter();
				proc.stdin = new EventEmitter();
				proc.stdin.end = () => {
					throw Error('broken pipe');
				};
				proc.kill = () => {
					killedOnStdinThrow = true;
				};
				return proc;
			}
		});
		assert.deepEqual(badStdinRes, {});
		assert.equal(killedOnStdinThrow, true);
		const ac = new AbortController();
		let killed = false;
		const hangSpawn = () => {
			const proc = new EventEmitter();
			proc.stdout = new EventEmitter();
			proc.stdin = new EventEmitter();
			proc.stdin.end = () => {};
			proc.kill = () => {
				killed = true;
			};
			return proc;
		};
		const pending = bridge.invokeHook('check_stop_gate.py', {}, {
			env: {OPENCODE_ORIGINAL_USERPROFILE: root, USERPROFILE: root},
			signal: ac.signal,
			spawn: hangSpawn
		});
		ac.abort();
		assert.deepEqual(await pending, {});
		assert.equal(killed, true);
	});
});
test('harness-lifecycle runs PreInvocation, updates title, enforces PreToolUse for primary and child sessions, scopes StopGate, and evicts caches', async () => {
	await withTemp(async root => {
		const other = path.join(root, 'other');
		fs.mkdirSync(path.join(root, '\ua616'), {recursive: true});
		fs.mkdirSync(path.join(other, '\ua616'), {recursive: true});
		const hookInvocations = [];
		const runHook = async (script, payload) => {
			hookInvocations.push({payload, script});
			let r = {};
			if ('check_pre_invocation.py' === script) {
				r = {injectSteps: [{systemMessage: {systemMessage: 'Harness PreInvocation: turn-begin initialized (turn_key=abcd, conversation_id=ses_prim, journal_title=448, 449, scratch_answer=x, answer_prepare_cmd=y).'}}]};
			}
			else if ('check_rules_and_server_gate.py' === script) {
				r = 'write_file' === payload.toolCall.name
					? {decision: 'deny', reason: 'REJECTED (EXEC-5-ISSUE-FIRST-GATE): open parent issue required'}
					: {decision: 'allow', overwrite: {CommandLine: 'pytest -x tests/test_a.py'}};
			}
			else if ('check_stop_gate.py' === script) {
				r = {decision: 'continue', reason: 'FILE-3 Stop Gate: run answer-prepare'};
			}
			return r;
		};
		const sessions = {
			ses_child: {id: 'ses_child', location: {directory: root}, parentID: 'ses_prim'},
			ses_other: {id: 'ses_other', location: {directory: other}, parentID: null},
			ses_prim: {id: 'ses_prim', location: {directory: root}, parentID: null}
		};
		const mock = createMockContext({directory: root, sessions});
		const cleanup = await plugin.createSetup({env: {OPENCODE_ACCOUNT: 'A0', USERPROFILE: root}, runHook})(mock.ctx);
		const ctxEvent = {agent: 'build', messages: [], options: {}, sessionID: 'ses_prim', system: [], tools: {}};
		await mock.sessionHooks.context(ctxEvent);
		assert.equal(ctxEvent.system.length, 1);
		assert.match(ctxEvent.system[0].text, /journal_title=448, 449/);
		assert.equal(mock.calls.entries.length, 1);
		assert.deepEqual(mock.calls.updates, [{sessionID: 'ses_prim', title: '448, 449'}]);
		const childEvent = {agent: 'general', messages: [], options: {}, sessionID: 'ses_child', system: [], tools: {}};
		await mock.sessionHooks.context(childEvent);
		assert.equal(childEvent.system.length, 0);
		const missingEvent = {agent: 'build', messages: [], options: {}, sessionID: 'ses_unknown', system: [], tools: {}};
		await mock.sessionHooks.context(missingEvent);
		assert.equal(missingEvent.system.length, 0);
		const titleEvent = {result: undefined, sessionID: 'ses_prim'};
		await mock.sessionHooks.title(titleEvent);
		assert.equal(titleEvent.result, '448, 449');
		await assert.rejects(() => mock.toolHooks['execute.before']({id: 'c1', input: {content: 'x', path: path.join(root, 'a.py')}, sessionID: 'ses_prim', tool: 'write'}), /EXEC-5-ISSUE-FIRST-GATE/);
		await assert.rejects(() => mock.toolHooks['execute.before']({id: 'c1b', input: {content: 'x', path: path.join(root, 'a.py')}, sessionID: 'ses_child', tool: 'write'}), /EXEC-5-ISSUE-FIRST-GATE/);
		await assert.doesNotReject(() => mock.toolHooks['execute.before']({id: 'c1u', input: {content: 'x', path: path.join(root, 'a.py')}, sessionID: 'ses_unknown', tool: 'write'}));
		const shellEvent = {id: 'c2', input: {command: 'pytest tests/test_a.py', workdir: root}, sessionID: 'ses_prim', tool: 'shell'};
		await mock.toolHooks['execute.before'](shellEvent);
		assert.equal(shellEvent.input.command, 'pytest -x tests/test_a.py');
		await mock.sessionHooks['experimental.idle']({background: [{id: 'bg1'}], sessionID: 'ses_prim'});
		await mock.sessionHooks['experimental.idle']({background: [], sessionID: 'ses_child'});
		await mock.sessionHooks['experimental.idle']({background: [], sessionID: 'ses_other'});
		await mock.sessionHooks['experimental.idle']({background: [], sessionID: 'ses_unknown'});
		assert.equal(mock.calls.synthetics.length, 0);
		await mock.sessionHooks['experimental.idle']({background: [], sessionID: 'ses_prim'});
		assert.equal(mock.calls.synthetics.length, 1);
		assert.equal(mock.calls.synthetics[0].sessionID, 'ses_prim');
		assert.match(mock.calls.synthetics[0].text, /FILE-3 Stop Gate/);
		mock.emitEvent({data: {sessionID: 'ses_prim'}, type: 'session.deleted'});
		await new Promise(resolve => setTimeout(resolve, 20));
		const afterDeleteTitle = {result: undefined, sessionID: 'ses_prim'};
		await mock.sessionHooks.title(afterDeleteTitle);
		assert.equal(afterDeleteTitle.result, undefined);
		cleanup();
		assert.equal(mock.aborted(), true);
		assert.equal(hookInvocations.some(item => 'check_pre_invocation.py' === item.script && 'opencode' === item.payload.platform && 'A0.O' === item.payload.instance), true);
	});
});
test('harness-lifecycle catches synthetic rejections and falls back to session.idle when experimental.idle is unavailable', async () => {
	await withTemp(async root => {
		fs.mkdirSync(path.join(root, '\ua616'), {recursive: true});
		const sessions = {ses_prim: {id: 'ses_prim', location: {directory: root}, outcome: 'succeeded', parentID: null}};
		const runHook = async () => ({decision: 'continue', reason: 'FILE-3 Stop Gate: run answer-prepare'});
		const mock = createMockContext({directory: root, rejectExperimentalIdle: true, rejectSynthetic: true, sessions});
		const cleanup = await plugin.createSetup({env: {OPENCODE_ACCOUNT: 'A0', USERPROFILE: root}, runHook})(mock.ctx);
		mock.emitEvent({data: {sessionID: 'ses_prim'}, type: 'session.idle'});
		await new Promise(resolve => setTimeout(resolve, 25));
		assert.equal(mock.calls.synthetics.length, 1);
		assert.equal(mock.calls.synthetics[0].sessionID, 'ses_prim');
		cleanup();
	});
});
test('harness-lifecycle emits synthetic error and interrupts on PreInvocation terminate and stays no-op outside tracked workspaces', async () => {
	await withTemp(async root => {
		const tracked = path.join(root, 'tracked');
		const untracked = path.join(root, 'untracked');
		fs.mkdirSync(path.join(tracked, '\ua616'), {recursive: true});
		fs.mkdirSync(untracked, {recursive: true});
		let called = 0;
		const runHook = async () => {
			called += 1;
			return {injectSteps: [{errorMessage: {userMessage: 'Binding mismatch'}}], terminationBehavior: 'terminate'};
		};
		const sessions = {
			ses_bad: {id: 'ses_bad', location: {directory: tracked}, parentID: null},
			ses_plain: {id: 'ses_plain', location: {directory: untracked}, parentID: null}
		};
		const mock = createMockContext({directory: untracked, sessions});
		const cleanup = await plugin.createSetup({env: {USERPROFILE: root}, runHook})(mock.ctx);
		await mock.sessionHooks.context({agent: 'build', messages: [], options: {}, sessionID: 'ses_plain', system: [], tools: {}});
		assert.equal(called, 0);
		const badEv = {agent: 'build', messages: [], options: {}, sessionID: 'ses_bad', system: [], tools: {}};
		await mock.sessionHooks.context(badEv);
		assert.equal(called, 1);
		assert.equal(mock.calls.synthetics.length, 1);
		assert.equal(mock.calls.synthetics[0].resume, false);
		assert.equal(mock.calls.synthetics[0].text, 'Binding mismatch');
		assert.equal(mock.calls.interrupts.length, 1);
		assert.equal(mock.calls.interrupts[0].sessionID, 'ses_bad');
		assert.equal(mock.calls.interrupts[0].resume, false);
		cleanup();
	});
});
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
test('bridge extracts every multi-file patch target including Delete, Move to, deduplication, and headerless cwd fallback', async () => {
	await withTemp(async root => {
		const patchText = '*** Begin Patch\n*** Update File: benign.txt\n*** Move to: scripts/renamed.py\n*** Delete File: old.py\n*** Update File: benign.txt\n*** Add File: \ua66e/\u227a/1-20/1.md\n*** End Patch';
		const calls = bridge.mapToolCalls('patch', {patchText}, root);
		assert.equal(calls.length, 4);
		for (const c of calls) {
			assert.equal(c.name, 'edit_file');
			assert.equal(c.args.Target, null);
		}
		assert.equal(calls[2].args.Path.replaceAll('\\', '/').endsWith('/old.py'), true);
		assert.equal(calls[3].args.Path.replaceAll('\\', '/').endsWith('/\ua66e/\u227a/1-20/1.md'), true);
		const fallback = bridge.mapToolCalls('patch', {patchText: 'raw diff without headers'}, root);
		assert.equal(fallback.length, 1);
		assert.equal(fallback[0].args.Path, root);
	});
});
test('harness-lifecycle gates all multi-file patch targets, filters failed/interrupted session.idle fallback, and evicts sessionCache and titles on session.moved', async () => {
	await withTemp(async root => {
		fs.mkdirSync(path.join(root, '\ua616'), {recursive: true});
		const gatedPaths = [];
		const runHook = async (script, payload) => {
			let r = {};
			if ('check_pre_invocation.py' === script) {
				r = {injectSteps: [{systemMessage: {systemMessage: 'Harness PreInvocation (journal_title=99).'}}]};
			}
			else if ('check_rules_and_server_gate.py' === script) {
				gatedPaths.push(payload.toolCall.args.Path);
				r = String(payload.toolCall.args.Path).includes('secret.py') ? {decision: 'deny', reason: 'BLOCKED second file'} : {decision: 'allow'};
			}
			else if ('check_stop_gate.py' === script) {
				r = {decision: 'continue', reason: 'StopGate'};
			}
			return r;
		};
		const sessions = {
			ses_fail: {id: 'ses_fail', location: {directory: root}, outcome: 'failed', parentID: null},
			ses_int: {id: 'ses_int', location: {directory: root}, outcome: 'interrupted', parentID: null},
			ses_ok: {id: 'ses_ok', location: {directory: root}, outcome: 'succeeded', parentID: null}
		};
		const mock = createMockContext({directory: root, rejectExperimentalIdle: true, sessions});
		const cleanup = await plugin.createSetup({env: {OPENCODE_ACCOUNT: 'A0', USERPROFILE: root}, runHook})(mock.ctx);
		await mock.sessionHooks.context({agent: 'build', messages: [], options: {}, sessionID: 'ses_ok', system: [], tools: {}});
		const beforeMoveTitle = {result: undefined, sessionID: 'ses_ok'};
		await mock.sessionHooks.title(beforeMoveTitle);
		assert.equal(beforeMoveTitle.result, '99');
		const getsBeforeMove = mock.calls.gets.filter(id => 'ses_ok' === id).length;
		const patchText = '*** Begin Patch\n*** Update File: first.txt\n*** Update File: secret.py\n*** End Patch';
		await assert.rejects(() => mock.toolHooks['execute.before']({id: 'p1', input: {patchText}, sessionID: 'ses_ok', tool: 'patch'}), /BLOCKED second file/);
		assert.equal(gatedPaths.length, 2);
		assert.equal(mock.calls.gets.filter(id => 'ses_ok' === id).length, getsBeforeMove);
		mock.emitEvent({data: {sessionID: 'ses_ok'}, type: 'session.moved'});
		await new Promise(resolve => setTimeout(resolve, 25));
		const movedTitle = {result: undefined, sessionID: 'ses_ok'};
		await mock.sessionHooks.title(movedTitle);
		assert.equal(movedTitle.result, undefined);
		await mock.toolHooks['execute.before']({id: 'r1', input: {path: path.join(root, 'first.txt')}, sessionID: 'ses_ok', tool: 'read'});
		assert.equal(mock.calls.gets.filter(id => 'ses_ok' === id).length, getsBeforeMove + 1);
		mock.emitEvent({data: {sessionID: 'ses_fail'}, type: 'session.idle'});
		mock.emitEvent({data: {sessionID: 'ses_int'}, type: 'session.idle'});
		await new Promise(resolve => setTimeout(resolve, 25));
		assert.equal(mock.calls.synthetics.length, 0);
		mock.emitEvent({data: {sessionID: 'ses_ok'}, type: 'session.idle'});
		await new Promise(resolve => setTimeout(resolve, 25));
		assert.equal(mock.calls.synthetics.length, 1);
		cleanup();
	});
});
// 2026-12-13 "Evict resolved bridge module cache on harness-lifecycle NTFS-junction reload": https://github.com/dmitry-ai/opencode-addons/issues/16
test('harness-lifecycle reloads fresh bridge.js exports when re-required through an NTFS junction', async () => {
	await withTemp(async root => {
		const realDir = path.join(root, 'real-plugin');
		const linkDir = path.join(root, 'link-plugin');
		const tracked = path.join(root, 'tracked');
		fs.mkdirSync(realDir, {recursive: true});
		fs.mkdirSync(path.join(tracked, '\ua616'), {recursive: true});
		fs.copyFileSync(path.join(__dirname, 'plugins', 'harness-lifecycle', 'index.js'), path.join(realDir, 'index.js'));
		fs.copyFileSync(path.join(__dirname, 'plugins', 'harness-lifecycle', 'bridge.js'), path.join(realDir, 'bridge.js'));
		fs.symlinkSync(realDir, linkDir, 'junction');
		const junctionIndex = path.join(linkDir, 'index.js');
		const realBridge = path.join(realDir, 'bridge.js');
		const junctionBridge = path.join(linkDir, 'bridge.js');
		const runContextTitle = async mod => {
			const sessions = {ses_hot: {id: 'ses_hot', location: {directory: tracked}, parentID: null}};
			const mock = createMockContext({directory: tracked, sessions});
			const runHook = async () => ({injectSteps: [{systemMessage: {systemMessage: 'Harness PreInvocation (journal_title=448).'}}]});
			const cleanup = await mod.createSetup({env: {OPENCODE_ACCOUNT: 'A0', USERPROFILE: root}, runHook})(mock.ctx);
			try {
				await mock.sessionHooks.context({agent: 'build', messages: [], options: {}, sessionID: 'ses_hot', system: [], tools: {}});
			}
			finally {
				cleanup();
			}
			return mock.calls.updates[0]?.title;
		};
		try {
			const firstMod = require(junctionIndex);
			assert.equal(await runContextTitle(firstMod), '448');
			const updatedBridge = fs.readFileSync(realBridge, 'utf8').replace('return match ? match[1].trim() : null;', "return match ? 'reloaded-' + match[1].trim() : null;");
			fs.writeFileSync(realBridge, updatedBridge, 'utf8');
			delete require.cache[require.resolve(junctionIndex)];
			const secondMod = require(junctionIndex);
			assert.equal(await runContextTitle(secondMod), 'reloaded-448');
		}
		finally {
			for (const candidate of [junctionIndex, junctionBridge, realBridge, path.join(realDir, 'index.js')]) {
				try {
					delete require.cache[require.resolve(candidate)];
				}
				catch {}
			}
		}
	});
});
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
test('bridge invokeHook strips secondary Rune and XDG isolation vars while preserving Harness identity and A0 env', async () => {
	await withTemp(async root => {
		const a7Root = path.join(root, 'OpenCode-A7');
		const a7CfgDir = path.join(a7Root, 'config', 'opencode');
		const a0CfgDir = path.join(root, '.config', 'opencode');
		fs.mkdirSync(a7CfgDir, {recursive: true});
		fs.mkdirSync(a0CfgDir, {recursive: true});
		fs.writeFileSync(path.join(a7CfgDir, 'harness_hook_runner.py'), '# stub\n', 'utf8');
		fs.writeFileSync(path.join(a0CfgDir, 'harness_hook_runner.py'), '# stub\n', 'utf8');
		const captured = [];
		const mockSpawn = (_exe, _args, opts) => {
			captured.push(opts.env);
			const proc = new EventEmitter();
			proc.stdout = new EventEmitter();
			proc.stdin = new EventEmitter();
			proc.stdin.end = () => {
				queueMicrotask(() => {
					proc.stdout.emit('data', '{"decision":"allow"}');
					proc.emit('close', 0);
				});
			};
			proc.kill = () => {};
			return proc;
		};
		await bridge.invokeHook('check_rules_and_server_gate.py', {platform: 'opencode'}, {
			env: {
				OPENCODE_ACCOUNT: 'A7',
				OPENCODE_CONFIG_DIR: a7CfgDir,
				OPENCODE_DESKTOP_TEST_ROOT: a7Root,
				OPENCODE_DISABLE_AUTOUPDATE: '1',
				OPENCODE_INSTANCE: 'A7.O',
				OPENCODE_ORIGINAL_USERPROFILE: root,
				RUNE_DIRS_ROOT: a7Root,
				USERPROFILE: path.join(a7Root, 'home'),
				XDG_CACHE_HOME: path.join(a7Root, 'cache'),
				XDG_CONFIG_HOME: path.join(a7Root, 'config'),
				XDG_DATA_HOME: path.join(a7Root, 'data')
			},
			spawn: mockSpawn
		});
		const secEnv = captured[0];
		assert.equal(secEnv.USERPROFILE, root);
		assert.equal(secEnv.OPENCODE_ACCOUNT, 'A7');
		assert.equal(secEnv.OPENCODE_INSTANCE, 'A7.O');
		assert.equal(secEnv.OPENCODE_DESKTOP_TEST_ROOT, a7Root);
		for (const key of ['RUNE_DIRS_ROOT', 'OPENCODE_CONFIG_DIR', 'OPENCODE_DISABLE_AUTOUPDATE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
			assert.equal(key in secEnv, false, `${key} should be stripped for secondary profile lifecycle hooks`);
		}
		await bridge.invokeHook('check_rules_and_server_gate.py', {platform: 'opencode'}, {
			env: {
				OPENCODE_ACCOUNT: 'A0',
				OPENCODE_INSTANCE: 'A0.O',
				OPENCODE_ORIGINAL_USERPROFILE: root,
				USERPROFILE: root,
				XDG_CONFIG_HOME: 'C:\\Custom\\xdg'
			},
			spawn: mockSpawn
		});
		assert.equal(captured[1].XDG_CONFIG_HOME, 'C:\\Custom\\xdg');
	});
});
