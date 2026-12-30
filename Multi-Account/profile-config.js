// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
const alwaysOn = /^trigger:\s*always_on\s*$/m;
const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/;
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
const RETRYABLE_RENAME_CODES = new Set(['EACCES', 'EBUSY', 'EPERM']);
/**
 * @used-by {@link ensureInstructions}
 */
const configFile = configDir => ['opencode.jsonc', 'opencode.json'].map(name => path.join(configDir, name)).find(file => fs.existsSync(file)) ?? path.join(configDir, 'opencode.jsonc');
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link patchInstructionsText}
 */
const detectIndent = source => {
	const match = source.match(/^(?:[ \t]+)/m);
	return match ? match[0] : '  ';
};
/**
 * @used-by {@link import('./launcher.js').prepareProfile}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./profile-config.test.js')}
 */
const ensureInstructions = (configDir, ruleFiles, rulesRoot) => {
	let r = 'skipped';
	if (ruleFiles.length) {
		const file = configFile(configDir);
		const {config, raw, tokens} = readConfig(file);
		const prefix = path.resolve(rulesRoot).replaceAll('\\', '/').toLowerCase() + '/';
		const current = Array.isArray(config.instructions) ? config.instructions : [];
		const foreign = current.filter(entry => 'string' !== typeof entry || !entry.replaceAll('\\', '/').toLowerCase().startsWith(prefix));
		const next = [...foreign, ...ruleFiles];
		r = 'unchanged';
		if (JSON.stringify(current) !== JSON.stringify(next)) {
			fs.mkdirSync(configDir, {recursive: true});
			const output = null === raw ? JSON.stringify({instructions: next}, null, 2) + '\n' : patchInstructionsText(raw, tokens, next);
			// 2026-12-29
			// "Enforce atomic persistence in OpenCode Addons":
			// https://github.com/dmitry-ai/opencode-addons/issues/27
			writeFileAtomic(file, output);
			r = 'updated';
		}
	}
	return r;
};
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link patchInstructionsText}
 */
const findInstructionsSpan = tokens => {
	let depth = 0;
	let span = null;
	for (let i = 0; i < tokens.length; i += 1) {
		const tok = tokens[i];
		if ('{' === tok.text || '[' === tok.text) {
			depth += 1;
		}
		else if ('}' === tok.text || ']' === tok.text) {
			depth -= 1;
		}
		else if (1 === depth && 'string' === tok.type && ':' === tokens[i + 1]?.text && 'instructions' === JSON.parse(tok.text)) {
			const valIdx = i + 2;
			const endIdx = valueEndIndex(tokens, valIdx);
			span = {end: tokens[endIdx].end, start: tokens[valIdx].start};
			i = endIdx;
		}
	}
	return span;
};
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link patchInstructionsText}
 */
const formatArray = (values, indent, eol) => {
	const items = values.map(v => `${indent}${indent}${JSON.stringify(v)}`).join(`,${eol}`);
	return values.length ? `[${eol}${items}${eol}${indent}]` : '[]';
};
/**
 * @used-by {@link listAlwaysOnRules}
 */
const isAlwaysOn = file => {
	const match = frontmatter.exec(fs.readFileSync(file, 'utf8'));
	return !!match && alwaysOn.test(match[1]);
};
/**
 * @used-by {@link import('./launcher.js').prepareProfile}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./profile-config.test.js')}
 */
const listAlwaysOnRules = rulesRoot => rulesRoot && fs.existsSync(rulesRoot)
	? fs.readdirSync(rulesRoot).filter(name => name.endsWith('.md')).sort().map(name => path.join(path.resolve(rulesRoot), name)).filter(isAlwaysOn).map(file => file.replaceAll('\\', '/'))
	: [];
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link ensureInstructions}
 */
const patchInstructionsText = (raw, tokens, values) => {
	const eol = raw.includes('\r\n') ? '\r\n' : '\n';
	const indent = detectIndent(raw);
	const formatted = formatArray(values, indent, eol);
	const existing = findInstructionsSpan(tokens);
	let r;
	if (existing) {
		r = raw.slice(0, existing.start) + formatted + raw.slice(existing.end);
	}
	else {
		const closeTok = tokens[tokens.length - 1];
		const prevTok = tokens[tokens.length - 2];
		const property = `${indent}"instructions": ${formatted}`;
		const beforeClose = raw.slice(0, closeTok.start);
		const afterClose = raw.slice(closeTok.start);
		if ('{' === prevTok.text) {
			const sep = beforeClose.endsWith('\n') ? '' : eol;
			r = `${beforeClose}${sep}${property}${eol}${afterClose}`;
		}
		else {
			const needsComma = ',' !== prevTok.text;
			const head = needsComma ? `${raw.slice(0, prevTok.end)},${raw.slice(prevTok.end, closeTok.start)}` : beforeClose;
			const sep = head.endsWith('\n') ? '' : eol;
			r = `${head}${sep}${property}${eol}${afterClose}`;
		}
	}
	return r;
};
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link ensureInstructions}
 */
const readConfig = file => {
	let r = {config: {}, raw: null, tokens: []};
	if (fs.existsSync(file)) {
		const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
		let parsed;
		let tokens;
		try {
			tokens = tokenizeJsonc(raw);
			parsed = JSON.parse(tokensToJson(tokens));
		}
		catch (error) {
			throw Error(`Invalid OpenCode config JSONC (${file}): ${error.message}`);
		}
		if (!parsed || 'object' !== typeof parsed || Array.isArray(parsed)) {
			throw Error(`Invalid OpenCode config root (expected JSON object): ${file}`);
		}
		r = {config: parsed, raw, tokens};
	}
	return r;
};
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link tokenizeJsonc}
 */
const readStringEnd = (source, start) => {
	let i = start + 1;
	let escaped = false;
	while (i < source.length) {
		const ch = source[i];
		if (escaped) {
			escaped = false;
		}
		else if ('\\' === ch) {
			escaped = true;
		}
		else if ('"' === ch) {
			break;
		}
		i += 1;
	}
	if (i >= source.length) {
		throw SyntaxError('Unterminated JSON string');
	}
	return i + 1;
};
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link readConfig}
 */
const tokenizeJsonc = source => {
	const r = [];
	let i = 0;
	while (i < source.length) {
		const ch = source[i];
		const next = source[i + 1];
		if (' ' === ch || '\t' === ch || '\r' === ch || '\n' === ch) {
			i += 1;
		}
		else if ('/' === ch && '/' === next) {
			const nl = source.indexOf('\n', i + 2);
			i = -1 === nl ? source.length : nl + 1;
		}
		else if ('/' === ch && '*' === next) {
			const end = source.indexOf('*/', i + 2);
			if (-1 === end) {
				throw SyntaxError('Unterminated block comment');
			}
			i = end + 2;
		}
		else if ('"' === ch) {
			const end = readStringEnd(source, i);
			r.push({end, start: i, text: source.slice(i, end), type: 'string'});
			i = end;
		}
		else if ('{}[]:,'.includes(ch)) {
			r.push({end: i + 1, start: i, text: ch, type: 'punct'});
			i += 1;
		}
		else {
			const start = i;
			while (i < source.length && !' \t\r\n{}[]:,"'.includes(source[i]) && !('/' === source[i] && ('/' === source[i + 1] || '*' === source[i + 1]))) {
				i += 1;
			}
			r.push({end: i, start, text: source.slice(start, i), type: 'word'});
		}
	}
	return r;
};
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link readConfig}
 */
const tokensToJson = tokens => tokens.filter((tok, idx) => !(',' === tok.text && ('}' === tokens[idx + 1]?.text || ']' === tokens[idx + 1]?.text))).map(tok => tok.text).join(' ');
// 2026-12-12 "Support comment-preserving JSONC updates in profile-config.js": https://github.com/dmitry-ai/opencode-addons/issues/11
/**
 * @used-by {@link findInstructionsSpan}
 */
const valueEndIndex = (tokens, startIdx) => {
	let r = startIdx;
	if ('{' === tokens[startIdx]?.text || '[' === tokens[startIdx]?.text) {
		let depth = 0;
		for (let i = startIdx; i < tokens.length; i += 1) {
			const t = tokens[i].text;
			if ('{' === t || '[' === t) {
				depth += 1;
			}
			else if ('}' === t || ']' === t) {
				depth -= 1;
				if (0 === depth) {
					r = i;
					break;
				}
			}
		}
	}
	return r;
};
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
/**
 * @used-by {@link import('./rune-migration.js').publishMigratedDb}
 * @used-by {@link import('./rune-migration.js')}
 * @used-by {@link writeFileAtomic}
 */
const renameWithRetry = (fileSystem, temporary, filename, retryMs = 15) => {
	const buf = 0 < retryMs ? new Int32Array(new SharedArrayBuffer(4)) : null;
	for (let attempt = 0; 5 > attempt; attempt += 1) {
		try {
			fileSystem.renameSync(temporary, filename);
			break;
		}
		catch (error) {
			if (4 === attempt || !RETRYABLE_RENAME_CODES.has(error?.code)) {
				throw error;
			}
			if (buf) {
				Atomics.wait(buf, 0, 0, retryMs * (attempt + 1));
			}
		}
	}
};
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
/**
 * @used-by {@link writeFileAtomic}
 */
const writeTempContent = (fileSystem, temporary, content, sync) => {
	if (!sync) {
		fileSystem.writeFileSync(temporary, content);
	}
	else {
		const descriptor = fileSystem.openSync(temporary, 'wx');
		try {
			fileSystem.writeFileSync(descriptor, content);
			fileSystem.fsyncSync(descriptor);
		}
		finally {
			fileSystem.closeSync(descriptor);
		}
	}
};
// 2026-12-29
// "Enforce atomic persistence in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/27
/**
 * @used-by {@link ensureInstructions}
 * @used-by {@link import('./durability.test.js')}
 * @used-by {@link import('./launcher.js').ensureServicePort}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./profile-config.test.js')}
 * @used-by {@link import('./update.js').ensureVerifiedInstaller}
 * @used-by {@link import('./update.js')}
 */
const writeFileAtomic = (filename, content, {backup = false, fs: fileSystem = fs, renameRetryMs = 15, sync = true} = {}) => {
	const dir = path.dirname(filename);
	fileSystem.mkdirSync(dir, {recursive: true});
	// 2026-12-30
	// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
	// https://github.com/dmitry-ai/opencode-addons/issues/28
	if (backup && fileSystem.existsSync(filename)) {
		const prev = fileSystem.readFileSync(filename);
		if (0 < prev.length && -1 === prev.indexOf(0)) {
			const bakTmp = path.join(dir, `.${path.basename(filename)}.bak.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
			try {
				writeTempContent(fileSystem, bakTmp, prev, sync);
				renameWithRetry(fileSystem, bakTmp, filename + '.bak', renameRetryMs);
			}
			finally {
				try {
					fileSystem.rmSync(bakTmp, {force: true});
				}
				catch {}
			}
		}
	}
	const temporary = path.join(dir, `.${path.basename(filename)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
	try {
		writeTempContent(fileSystem, temporary, content, sync);
		renameWithRetry(fileSystem, temporary, filename, renameRetryMs);
	}
	finally {
		try {
			fileSystem.rmSync(temporary, {force: true});
		}
		catch {}
	}
};
module.exports = {ensureInstructions, listAlwaysOnRules, readConfig, renameWithRetry, tokenizeJsonc, writeFileAtomic};