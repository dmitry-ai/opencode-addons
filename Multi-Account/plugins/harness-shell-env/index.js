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
			// 2026-12-12 "Add Harness lifecycle hook plugin and unified A0.O/A6.O plugin installation": https://github.com/dmitry-ai/opencode-addons/issues/13
			const rawAcc = process.env.OPENCODE_ACCOUNT;
			if (!rawAcc) {
				if (process.env.OPENCODE_INSTANCE) {
					event.env.OPENCODE_INSTANCE = process.env.OPENCODE_INSTANCE;
				}
			}
			else {
				const account = rawAcc.includes('.') ? rawAcc.split('.')[0] : rawAcc;
				event.env.OPENCODE_ACCOUNT = account;
				event.env.OPENCODE_INSTANCE = process.env.OPENCODE_INSTANCE || (rawAcc.includes('.') ? rawAcc : `${account}.O`);
			}
		});
	}
};
