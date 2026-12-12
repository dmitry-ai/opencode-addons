// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
const fs = require('node:fs');
const path = require('node:path');
// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
const alwaysOn = /^trigger:\s*always_on\s*$/m;
const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/;
/**
 * @used-by {@link ensureInstructions}
 * @used-by {@link import('./profile-config.js')}
 */
const configFile = configDir => ['opencode.jsonc', 'opencode.json'].map(name => path.join(configDir, name)).find(file => fs.existsSync(file)) ?? path.join(configDir, 'opencode.jsonc');
/**
 * @used-by {@link import('./launcher.js').prepareProfile}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./profile-config.js')}
 * @used-by {@link import('./profile-config.test.js')}
 */
const ensureInstructions = (configDir, ruleFiles, rulesRoot) => {
	let r = 'skipped';
	const file = configFile(configDir);
	const config = ruleFiles.length ? readConfig(file) : null;
	if (config) {
		const prefix = path.resolve(rulesRoot).replaceAll('\\', '/').toLowerCase() + '/';
		const current = Array.isArray(config.instructions) ? config.instructions : [];
		const foreign = current.filter(entry => 'string' !== typeof entry || !entry.replaceAll('\\', '/').toLowerCase().startsWith(prefix));
		const next = [...foreign, ...ruleFiles];
		r = 'unchanged';
		if (JSON.stringify(current) !== JSON.stringify(next)) {
			fs.mkdirSync(configDir, {recursive: true});
			fs.writeFileSync(file, JSON.stringify({...config, instructions: next}, null, 2) + '\n', 'utf8');
			r = 'updated';
		}
	}
	return r;
};
/**
 * @used-by {@link import('./profile-config.js')}
 * @used-by {@link listAlwaysOnRules}
 */
const isAlwaysOn = file => {
	const match = frontmatter.exec(fs.readFileSync(file, 'utf8'));
	return !!match && alwaysOn.test(match[1]);
};
/**
 * @used-by {@link import('./launcher.js').prepareProfile}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./profile-config.js')}
 * @used-by {@link import('./profile-config.test.js')}
 */
const listAlwaysOnRules = rulesRoot => rulesRoot && fs.existsSync(rulesRoot)
	? fs.readdirSync(rulesRoot).filter(name => name.endsWith('.md')).sort().map(name => path.join(path.resolve(rulesRoot), name)).filter(isAlwaysOn).map(file => file.replaceAll('\\', '/'))
	: [];
/**
 * @used-by {@link ensureInstructions}
 * @used-by {@link import('./profile-config.js')}
 */
const readConfig = file => {
	let r = {};
	if (fs.existsSync(file)) {
		try {
			const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
			r = parsed && 'object' === typeof parsed && !Array.isArray(parsed) ? parsed : null;
		}
		catch {
			r = null;
		}
	}
	return r;
};
module.exports = {ensureInstructions, listAlwaysOnRules};
