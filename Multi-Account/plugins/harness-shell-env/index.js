// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// 2026-12-12 "Restore the real USERPROFILE for OpenCode shell commands": https://github.com/dmitry-ai/opencode-addons/issues/5
module.exports = {
	id: 'harness.shell-env',
	setup: async ctx => {
		await ctx.shell.hook('create.before', event => {
			const home = process.env.OPENCODE_ORIGINAL_USERPROFILE;
			if (home) {
				event.env.USERPROFILE = home;
			}
		});
	}
};
