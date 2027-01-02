// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
const fs = require('node:fs');
const path = require('node:path');
// 2026-12-12 "Resolve skillsRoot from the Harness path registry template": https://github.com/dmitry-ai/opencode-addons/issues/4
const registrySegments = ['Ⰿ', '≻', '♕', '⛯', 'paths.json'];
const tokenPattern = /\$\{([^}]*)\}|%([A-Za-z_][A-Za-z0-9_]*)%/g;
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link lookupVariable}
 * @used-by {@link resolveTemplate}
 */
const expandTemplate = (raw, variables, env = process.env, seen = []) => raw.replace(tokenPattern, (full, name, envName) => undefined === envName ? lookupVariable(name.trim(), variables, env, seen) : lookupEnv(envName, env)).replaceAll('\\', '/');
/**
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link readHarnessVariables}
 */
const findRegistryFile = (start, env) => {
	let r = env.HARNESS_PATHS_FILE ? path.resolve(env.HARNESS_PATHS_FILE) : '';
	for (let dir = path.resolve(start); !r; dir = path.dirname(dir)) {
		const candidate = path.join(dir, 'harness', ...registrySegments);
		if (fs.existsSync(candidate)) {
			r = candidate;
		}
		else if (path.dirname(dir) === dir) {
			break;
		}
	}
	if (!r || !fs.existsSync(r)) {
		throw Error('Harness paths.json registry is unavailable');
	}
	return r;
};
/**
 * @used-by {@link expandTemplate}
 */
const lookupEnv = (name, env) => {
	const hit = Object.entries(env).find(([key, value]) => key.toUpperCase() === name.toUpperCase() && value);
	if (!hit) {
		throw Error('Unresolved environment variable: %' + name + '%');
	}
	return hit[1];
};
/**
 * @used-by {@link expandTemplate}
 */
const lookupVariable = (name, variables, env, seen) => {
	if (!variableName.test(name) || seen.includes(name) || 'string' !== typeof variables[name]) {
		throw Error('Unresolved Harness path variable: ' + name);
	}
	return expandTemplate(variables[name], variables, env, [...seen, name]);
};
// 2026-12-30
// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
// https://github.com/dmitry-ai/opencode-addons/issues/28
/**
 * @used-by {@link readHarnessVariables}
 */
const readLkgPathsFile = regFile => {
	const parseJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
	const parseRegistry = file => {
		const parsed = parseJson(file);
		if (!parsed || 'object' !== typeof parsed || Array.isArray(parsed) || !parsed.variables || 'object' !== typeof parsed.variables || Array.isArray(parsed.variables)) {
			throw Error(`Invalid Harness paths.json structure: ${file}`);
		}
		return parsed;
	};
	let r = null;
	let primaryError = null;
	try {
		r = parseRegistry(regFile);
	}
	catch (error) {
		primaryError = error;
	}
	if (null === r) {
		const regDir = path.dirname(path.resolve(regFile));
		const storeDirs = [
			// 2027-01-02
			// "Resolve V3 runtime-snapshots and worktrees paths in OpenCode Addons":
			// https://github.com/dmitry-ai/opencode-addons/issues/30
			path.resolve(regDir, '../../../..', 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots'),
			path.resolve(regDir, '..', 'ꘖ', 'Ⰿ', '♙', 'runtime-snapshots'),
			path.resolve(regDir, '../../../..', 'ꘖ', 'data', 'runtime-snapshots'),
			path.resolve(regDir, '..', 'ꘖ', 'data', 'runtime-snapshots')
		];
		for (const storeDir of storeDirs) {
			const releasesDir = path.join(storeDir, 'releases');
			if (fs.existsSync(releasesDir)) {
				const order = [];
				try {
					const ptr = parseJson(path.join(storeDir, 'current.json'));
					for (const key of ['current', 'previous']) {
						if ('string' === typeof ptr?.[key] && ptr[key].trim()) {
							order.push(ptr[key].trim());
						}
					}
				}
				catch {}
				const entries = [];
				try {
					for (const d of fs.readdirSync(releasesDir, {withFileTypes: true})) {
						if (d.isDirectory()) {
							try {
								entries.push({mtime: fs.statSync(path.join(releasesDir, d.name)).mtimeMs, name: d.name});
							}
							catch {}
						}
					}
				}
				catch {}
				entries.sort((a, b) => b.mtime - a.mtime);
				for (const name of [...new Set([...order, ...entries.map(e => e.name)])]) {
					const cand = path.join(releasesDir, name, 'paths.json');
					if (fs.existsSync(cand)) {
						try {
							r = parseRegistry(cand);
							break;
						}
						catch {}
					}
				}
				if (null !== r) {
					break;
				}
			}
		}
	}
	if (null === r) {
		throw primaryError || Error('Harness paths.json registry is unreadable');
	}
	return r;
};
/**
 * @used-by {@link import('./durability.test.js')}
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link resolveTemplate}
 */
const readHarnessVariables = ({start = __dirname, env = process.env} = {}) => {
	// 2026-12-30
	// "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
	// https://github.com/dmitry-ai/opencode-addons/issues/28
	const registry = readLkgPathsFile(findRegistryFile(start, env));
	return registry?.variables ?? {};
};
/**
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link import('./plugins/harness-lifecycle/bridge.js')} (resolveScriptsDir)
 * @used-by {@link import('./profiles.js').readProfiles}
 * @used-by {@link import('./profiles.js')}
 */
const resolveTemplate = (template, options = {}) => /[$%]/.test(template) ? expandTemplate(template, readHarnessVariables(options), options.env ?? process.env) : template;
module.exports = {expandTemplate, findRegistryFile, readHarnessVariables, resolveTemplate};
