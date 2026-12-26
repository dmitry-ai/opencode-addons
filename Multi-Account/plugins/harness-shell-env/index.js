// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Restore the real USERPROFILE for OpenCode shell commands": https://github.com/dmitry-ai/opencode-addons/issues/5
// 2026-12-17 "Configure Cygwin SHELL and strip WindowsPowerShell from PATH in harness-shell-env": https://github.com/dmitry-ai/opencode-addons/issues/18
const CYGWIN_BIN = 'C:\\tools\\cygwin\\bin';
const CYGWIN_BASH = `${CYGWIN_BIN}\\bash.exe`;
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
const ISOLATION_ENV_KEYS = new Set(['OPENCODE_CONFIG_DIR', 'OPENCODE_DISABLE_AUTOUPDATE', 'RUNE_DIRS_ROOT', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']);
const PWSH_BIN = 'C:\\Program Files\\PowerShell\\7';
/**
 * @used-by {@link applyWindowsShell}
 */
const normalizePathEntry = value => value.replace(/[\\/]+$/, '').toLowerCase();
/**
 * @used-by {@link import('./index.js')}
 */
const applyWindowsShell = env => {
	env.SHELL = CYGWIN_BASH;
	const raw = env.PATH ?? env.Path ?? '';
	const head = [CYGWIN_BIN, PWSH_BIN];
	const headSet = new Set(head.map(normalizePathEntry));
	const rest = raw.split(';').filter(entry => entry && !entry.toLowerCase().includes('windowspowershell') && !headSet.has(normalizePathEntry(entry)));
	env.PATH = [...head, ...rest].join(';');
	delete env.Path;
};
// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
/**
 * @used-by {@link import('./index.js')}
 */
const stripProfileIsolationEnv = env => {
	for (const key of Object.keys(env)) {
		if (ISOLATION_ENV_KEYS.has(key.toUpperCase())) {
			delete env[key];
		}
	}
};
/**
 * @uses {@link applyWindowsShell}
 * @uses {@link stripProfileIsolationEnv}
 */
module.exports = {
	id: 'harness.shell-env',
	setup: async ctx => {
		await ctx.shell.hook('create.before', event => {
			const home = process.env.OPENCODE_ORIGINAL_USERPROFILE;
			// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
			const rawAcc = process.env.OPENCODE_ACCOUNT;
			const account = rawAcc ? (rawAcc.includes('.') ? rawAcc.split('.')[0] : rawAcc) : '';
			if (home) {
				event.env.USERPROFILE = home;
				// 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
				if ('A0' !== account) {
					stripProfileIsolationEnv(event.env);
				}
			}
			// 2026-12-17 "Configure Cygwin SHELL and strip WindowsPowerShell from PATH in harness-shell-env": https://github.com/dmitry-ai/opencode-addons/issues/18
			if ('win32' === process.platform) {
				applyWindowsShell(event.env);
			}
			if (!rawAcc) {
				if (process.env.OPENCODE_INSTANCE) {
					event.env.OPENCODE_INSTANCE = process.env.OPENCODE_INSTANCE;
				}
			}
			else {
				event.env.OPENCODE_ACCOUNT = account;
				event.env.OPENCODE_INSTANCE = process.env.OPENCODE_INSTANCE || (rawAcc.includes('.') ? rawAcc : `${account}.O`);
			}
		});
	}
};
