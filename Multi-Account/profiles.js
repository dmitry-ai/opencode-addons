// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
const fs = require('node:fs');
const path = require('node:path');
const {resolveTemplate} = require('./harness-paths');
const configFile = path.join(__dirname, 'profiles.json');
// 2026-12-12 "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
/**
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link import('./launcher.js').launch}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link import('./profiles.js')}
 */
const readProfiles = (options = {}) => {
	const filename = path.resolve(options.filename || configFile);
	const raw = fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '');
	const config = JSON.parse(raw);
	if (!config || !Array.isArray(config.profiles)) {
		throw Error('Invalid OpenCode profiles configuration: ' + filename);
	}
	// 2026-12-12 "Resolve skillsRoot from the Harness path registry template": https://github.com/dmitry-ai/opencode-addons/issues/4
	const skillsRoot = resolveTemplate(options.skillsRoot || config.skillsRoot, {env: options.env});
	return config.profiles.map(entry => resolveProfilePaths(entry, {
		roaming: options.roaming,
		skillsRoot
	}));
};
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link import('./profiles.js')}
 * @used-by {@link import('./shell-env.test.js')}
 * @used-by {@link readProfiles}
 */
const resolveProfilePaths = (entry, options = {}) => {
	if (!entry || 'string' !== typeof entry.id || !/^A\d+$/.test(entry.id)) {
		throw Error('Invalid OpenCode profile id');
	}
	const isPrimary = 'A0' === entry.id;
	if (!isPrimary && ('string' !== typeof entry.userData || !entry.userData.trim())) {
		throw Error('Secondary OpenCode profile requires userData: ' + entry.id);
	}
	const roaming = path.resolve(options.roaming || process.env.APPDATA || '');
	const profileRoot = isPrimary ? null : path.join(roaming, entry.userData);
	const servicePort = isPrimary ? null : (Number.isInteger(entry.servicePort) ? entry.servicePort : 28900 + Number(entry.id.slice(1)));
	const r = {
		...entry,
		shortcutName: entry.shortcutName || `${entry.id}.O`,
		profileRoot,
		servicePort,
		homeDir: profileRoot ? path.join(profileRoot, 'home') : null,
		desktopDir: profileRoot ? path.join(profileRoot, 'desktop') : null,
		sessionDir: profileRoot ? path.join(profileRoot, 'session') : null,
		documentsDir: profileRoot ? path.join(profileRoot, 'documents') : null,
		xdgDataHome: profileRoot ? path.join(profileRoot, 'data') : null,
		xdgConfigHome: profileRoot ? path.join(profileRoot, 'config') : null,
		xdgCacheHome: profileRoot ? path.join(profileRoot, 'cache') : null,
		xdgStateHome: profileRoot ? path.join(profileRoot, 'state') : null,
		skillsRoot: options.skillsRoot ? path.resolve(options.skillsRoot) : null
	};
	return r;
};
module.exports = {configFile, readProfiles, resolveProfilePaths};
