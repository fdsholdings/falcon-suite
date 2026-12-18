import type { ProviderUi } from '../types.js';
const ui: ProviderUi = {
	id: 'gmcli',
	name: 'Google Messages',
	group: 'messaging',
	cli: 'gmcli',
	baseline: [],
	permissions: 'provider',
	consent_note:
		'Pair your Android phone to save messages and contacts on this Office. Sending is off by default. Anyone with CLI access can enable it.',
	connect: 'Pair Google Messages',
	technical: [
		'gmcli (github.com/fdsouvenir/gmcli, AGPL-3.0) is an independent client. Browser sign-in requires Chrome or Chromium and a display or Xvfb.'
	],
	revoke: () => ({ lead: 'Device pairing in Google Messages on your phone', links: [] }),
	remove_note: () =>
		'Removing deletes this Office’s local message archive and session. Unpair the device on your phone separately.',
	title: (a) => a.provider_id || 'Google Messages',
	tags: (a) => [
		...(a.sync
			? [
					{
						label: a.sync === 'running' ? 'Sync running' : 'Sync stopped',
						note: 'Process status only. Check the connection for the latest archive health.'
					}
				]
			: []),
		...(a.archive_health
			? [
					{
						label: 'Archive: ' + a.archive_health,
						note: a.last_sync_activity
							? 'Last sync activity: ' + a.last_sync_activity
							: 'No sync activity recorded at last check.'
					}
				]
			: [])
	],
	access: {
		labels: {},
		unknown: () => 'Messages and contacts saved on this Office. Phone sending is off by default.'
	}
};
export default ui;
