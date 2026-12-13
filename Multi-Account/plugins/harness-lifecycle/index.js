// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
// 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
// 2026-12-13 "Evict resolved bridge module cache on harness-lifecycle NTFS-junction reload": https://github.com/dmitry-ai/opencode-addons/issues/16
const fs = require('node:fs');
const path = require('node:path');
const maxCacheEntries = 256;
/**
 * @used-by {@link createSetup}
 * @used-by {@link import('./index.js')}
 * @used-by {@link readSessionInfo}
 */
const boundedSet = (map, key, value) => {
	if (map.has(key)) {
		map.delete(key);
	}
	else if (maxCacheEntries <= map.size) {
		const oldest = map.keys().next().value;
		if (undefined !== oldest) {
			map.delete(oldest);
		}
	}
	map.set(key, value);
};
/**
 * @used-by {@link import('../../harness-lifecycle.test.js')}
 * @used-by {@link import('./index.js')}
 */
const createSetup = (options = {}) => async ctx => {
	const env = options.env ?? process.env;
	const identity = resolveRuntimeIdentity(env);
	const controller = new AbortController();
	const runHook = options.runHook || ((script, payload) => invokeHook(script, payload, {env, signal: controller.signal}));
	const sessionCache = new Map();
	const titles = new Map();
	const inFlightStop = new Set();
	const runStopGate = async (sid, {requireSucceeded = false} = {}) => {
		if (sid && !inFlightStop.has(sid)) {
			inFlightStop.add(sid);
			try {
				sessionCache.delete(sid);
				const info = await readSessionInfo(ctx, sid, null);
				const cwd = sessionDirectory(info, ctx);
				const inLocation = !ctx.location?.directory || sameDirectory(cwd, ctx.location.directory);
				const outcomeOk = !requireSucceeded || 'succeeded' === info?.outcome;
				if (info && !info.parentID && outcomeOk && inLocation && isTrackedWorkspace(cwd)) {
					const res = await runHook('check_stop_gate.py', {conversationId: sid, cwd, dbPath: identity.dbPath, error: false, fullyIdle: true, instance: identity.instance, platform: 'opencode', sessionId: sid, terminationReason: 'NO_TOOL_CALL'});
					if ('continue' === res?.decision && 'string' === typeof res.reason && res.reason.trim() && ctx.session?.synthetic) {
						await ctx.session.synthetic({description: 'Harness Stop Gate', sessionID: sid, text: res.reason.trim()});
					}
				}
			}
			catch {}
			finally {
				inFlightStop.delete(sid);
			}
		}
	};
	await ctx.session.hook('context', async event => {
		const sid = 'string' === typeof event?.sessionID ? event.sessionID.trim() : '';
		const info = sid ? await readSessionInfo(ctx, sid, sessionCache) : null;
		const cwd = sessionDirectory(info, ctx);
		if (info && !info.parentID && isTrackedWorkspace(cwd)) {
			let res = {};
			try {
				res = await runHook('check_pre_invocation.py', {conversationId: sid, cwd, dbPath: identity.dbPath, instance: identity.instance, platform: 'opencode', sessionId: sid});
			}
			catch {
				res = {};
			}
			const injected = extractInjectedMessage(res);
			if (injected) {
				event.system.push({text: injected.text, type: 'text'});
				const title = extractJournalTitle(injected.text);
				if (title) {
					boundedSet(titles, sid, title);
					if (ctx.session?.update) {
						try {
							await ctx.session.update({sessionID: sid, title});
						}
						catch {}
					}
				}
				if ('system' === injected.kind && ctx.session?.instructions?.entry?.put) {
					try {
						await ctx.session.instructions.entry.put({key: 'harness-turn-begin', sessionID: sid, value: injected.text});
					}
					catch {}
				}
			}
			if ('terminate' === res?.terminationBehavior) {
				if (injected?.text && ctx.session?.synthetic) {
					try {
						await ctx.session.synthetic({description: 'Harness PreInvocation Blocked', resume: false, sessionID: sid, text: injected.text});
					}
					catch {}
				}
				if (ctx.session?.interrupt) {
					try {
						await ctx.session.interrupt({resume: false, sessionID: sid});
					}
					catch {}
				}
			}
		}
	});
	await ctx.session.hook('title', event => {
		const sid = 'string' === typeof event?.sessionID ? event.sessionID.trim() : '';
		const known = sid ? titles.get(sid) : null;
		if (known) {
			event.result = known;
		}
	});
	let useExperimentalIdle = false;
	try {
		await ctx.session.hook('experimental.idle', async event => {
			const sid = 'string' === typeof event?.sessionID ? event.sessionID.trim() : '';
			const hasBg = Array.isArray(event?.background) && 0 < event.background.length;
			if (sid && !hasBg) {
				await runStopGate(sid);
			}
		});
		useExperimentalIdle = true;
	}
	catch {}
	await ctx.tool.hook('execute.before', async event => {
		const sid = 'string' === typeof event?.sessionID ? event.sessionID.trim() : '';
		const info = sid ? await readSessionInfo(ctx, sid, sessionCache) : null;
		const cwd = sessionDirectory(info, ctx);
		const calls = sid && info && isTrackedWorkspace(cwd) ? mapToolCalls(event.tool, event.input, cwd) : [];
		for (const toolCall of calls) {
			let res = {};
			try {
				res = await runHook('check_rules_and_server_gate.py', {conversationId: sid, cwd, dbPath: identity.dbPath, instance: identity.instance, platform: 'opencode', sessionId: sid, toolCall});
			}
			catch {
				res = {};
			}
			if ('deny' === res?.decision) {
				throw Error(res.reason || 'Blocked by Harness PreToolUse gate');
			}
			if ('shell' === event.tool && 'string' === typeof res?.overwrite?.CommandLine && event.input && 'object' === typeof event.input) {
				event.input = {...event.input, command: res.overwrite.CommandLine};
			}
		}
	});
	if (ctx.event?.subscribe) {
		const types = useExperimentalIdle ? ['session.deleted', 'session.moved'] : ['session.deleted', 'session.idle', 'session.moved'];
		void (async () => {
			try {
				for await (const ev of ctx.event.subscribe({signal: controller.signal, types})) {
					const sid = ev?.data?.sessionID || ev?.data?.id;
					if ('string' === typeof sid && sid.trim()) {
						const cleanSid = sid.trim();
						if ('session.idle' === ev.type) {
							await runStopGate(cleanSid, {requireSucceeded: true});
						}
						else {
							sessionCache.delete(cleanSid);
							titles.delete(cleanSid);
						}
					}
				}
			}
			catch {}
		})();
	}
	return () => {
		controller.abort();
		sessionCache.clear();
		titles.clear();
	};
};
// 2026-12-13 "Evict resolved bridge module cache on harness-lifecycle NTFS-junction reload": https://github.com/dmitry-ai/opencode-addons/issues/16
/**
 * @used-by {@link import('./index.js')}
 * @uses {@link import('./bridge.js').extractInjectedMessage}
 * @uses {@link import('./bridge.js').extractJournalTitle}
 * @uses {@link import('./bridge.js').invokeHook}
 * @uses {@link import('./bridge.js').isTrackedWorkspace}
 * @uses {@link import('./bridge.js').mapToolCalls}
 * @uses {@link import('./bridge.js').resolveRuntimeIdentity}
 * @uses {@link import('./bridge.js').sameDirectory}
 */
const loadBridge = () => {
	let realDir = __dirname;
	try {
		realDir = fs.realpathSync(__dirname);
	}
	catch {}
	const candidates = [path.join(realDir, 'bridge.js'), path.join(__dirname, 'bridge.js')];
	let target = candidates[0];
	for (const candidate of candidates) {
		try {
			const resolved = require.resolve(candidate);
			if (candidates[0] === candidate) {
				target = resolved;
			}
			delete require.cache[resolved];
		}
		catch {}
	}
	return require(target);
};
/**
 * @used-by {@link createSetup}
 * @used-by {@link import('./index.js')}
 */
const readSessionInfo = async (ctx, sessionID, cache) => {
	let r = cache ? (cache.get(sessionID) ?? null) : null;
	if (!r && sessionID && ctx.session?.get) {
		try {
			const res = await ctx.session.get({sessionID});
			const data = res && 'object' === typeof res && res.data ? res.data : res;
			if (data && 'object' === typeof data) {
				r = data;
				if (cache) {
					boundedSet(cache, sessionID, data);
				}
			}
		}
		catch {}
	}
	return r;
};
/**
 * @used-by {@link createSetup}
 * @used-by {@link import('./index.js')}
 */
const sessionDirectory = (info, ctx) => info?.location?.directory || info?.directory || ctx.location?.directory || '';
const {extractInjectedMessage, extractJournalTitle, invokeHook, isTrackedWorkspace, mapToolCalls, resolveRuntimeIdentity, sameDirectory} = loadBridge();
module.exports = {createSetup, id: 'harness.lifecycle', setup: ctx => createSetup()(ctx)};
