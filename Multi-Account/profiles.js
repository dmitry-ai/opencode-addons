// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {resolveTemplate} = require('./harness-paths');
const configFile = path.join(__dirname, 'profiles.json');
// 2026-12-12 "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
// 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
/**
 * @used-by {@link import('./harness-paths.test.js')}
 * @used-by {@link import('./launcher.js').launch}
 * @used-by {@link import('./launcher.js').prepareById}
 * @used-by {@link import('./launcher.js')}
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link import('./profile-config.test.js')}
 * @used-by {@link import('./profiles.js')}
 * @used-by {@link import('./update.js').runUpdate}
 * @used-by {@link import('./update.js')}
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
	// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
	const rulesRoot = resolveTemplate(options.rulesRoot || config.rulesRoot, {env: options.env});
	return config.profiles.map(entry => resolveProfilePaths(entry, {
		home: options.home,
		roaming: options.roaming,
		rulesRoot,
		skillsRoot
	}));
};
// 2026-12-24 "Preserve legacy Electron settings when migrating isolated OpenCode profiles to Rune": https://github.com/dmitry-ai/opencode-addons/issues/22
/**
 * @used-by {@link import('./launcher.test.js')}
 * @used-by {@link import('./profile-config.test.js')}
 * @used-by {@link import('./profiles.js')}
 * @used-by {@link import('./rune-migration.test.js')}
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
	// 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
	const home = options.home || process.env.OPENCODE_ORIGINAL_USERPROFILE || process.env.USERPROFILE || os.homedir();
	const servicePort = isPrimary ? null : (Number.isInteger(entry.servicePort) ? entry.servicePort : 28900 + Number(entry.id.slice(1)));
	const r = {
		...entry,
		shortcutName: entry.shortcutName || `${entry.id}.O`,
		configDir: profileRoot ? path.join(profileRoot, 'config', 'opencode') : path.join(home, '.config', 'opencode'),
		profileRoot,
		rulesRoot: options.rulesRoot ? path.resolve(options.rulesRoot) : null,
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
