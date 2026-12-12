// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
const fs = require('node:fs');
const path = require('node:path');
// 2026-12-12 "Resolve skillsRoot from the Harness path registry template": https://github.com/dmitry-ai/opencode-addons/issues/4
const registrySegments = ['\u2c0f', '\u227b', '\u2655', '\u26ef', 'paths.json'];
const tokenPattern = /\$\{([^}]*)\}|%([A-Za-z_][A-Za-z0-9_]*)%/g;
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * @used-by {@link import('./harness-paths.js')}
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link lookupVariable}
 * @used-by {@link resolveTemplate}
 */
const expandTemplate = (raw, variables, env = process.env, seen = []) => raw.replace(tokenPattern, (full, name, envName) => undefined === envName ? lookupVariable(name.trim(), variables, env, seen) : lookupEnv(envName, env)).replaceAll('\\', '/');
/**
 * @used-by {@link import('./harness-paths.js')}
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
 * @used-by {@link import('./harness-paths.js')}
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
 * @used-by {@link import('./harness-paths.js')}
 */
const lookupVariable = (name, variables, env, seen) => {
	if (!variableName.test(name) || seen.includes(name) || 'string' !== typeof variables[name]) {
		throw Error('Unresolved Harness path variable: ' + name);
	}
	return expandTemplate(variables[name], variables, env, [...seen, name]);
};
/**
 * @used-by {@link import('./harness-paths.js')}
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link resolveTemplate}
 */
const readHarnessVariables = ({start = __dirname, env = process.env} = {}) => {
	const registry = JSON.parse(fs.readFileSync(findRegistryFile(start, env), 'utf8').replace(/^\uFEFF/, ''));
	return registry?.variables ?? {};
};
/**
 * @used-by {@link import('./harness-paths.js')}
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link import('./plugins/harness-lifecycle/bridge.js')} (resolveScriptsDir)
 * @used-by {@link import('./profiles.js').readProfiles}
 * @used-by {@link import('./profiles.js')}
 */
const resolveTemplate = (template, options = {}) => /[$%]/.test(template) ? expandTemplate(template, readHarnessVariables(options), options.env ?? process.env) : template;
module.exports = {expandTemplate, findRegistryFile, readHarnessVariables, resolveTemplate};
