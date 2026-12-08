import { describe, expect, it } from 'vitest';
import {
	formatStatus,
	isProdAutoDeployEnabled,
	parseToggleArgs,
	updateVercelAutoDeploy,
} from '../../scripts/prod-deploy-toggle.mjs';

const pausedVercel = `${JSON.stringify(
	{
		framework: null,
		git: { deploymentEnabled: { main: false } },
		buildCommand: 'npx --yes bun@1.4.5 run vercel-build',
		installCommand: 'npx --yes bun@1.4.5 install --frozen-lockfile',
	},
	null,
	'\t',
)}\n`;

describe('prod-deploy-toggle', () => {
	it('parses valid CLI arguments and rejects invalid ones', () => {
		expect(parseToggleArgs(['status'])).toEqual({ action: 'status', pr: false, help: false });
		expect(parseToggleArgs(['pause'])).toEqual({ action: 'pause', pr: false, help: false });
		expect(parseToggleArgs(['resume', '--pr'])).toEqual({ action: 'resume', pr: true, help: false });
		expect(parseToggleArgs(['--help'])).toEqual({ action: 'status', pr: false, help: true });
		expect(() => parseToggleArgs([])).toThrow('Missing command');
		expect(() => parseToggleArgs(['status', '--pr'])).toThrow('--pr can only be used with pause or resume');
		expect(() => parseToggleArgs(['unknown'])).toThrow('Unexpected argument');
	});

	it('reads and toggles git.deploymentEnabled.main while preserving other fields', () => {
		expect(isProdAutoDeployEnabled(pausedVercel)).toBe(false);
		expect(isProdAutoDeployEnabled('{"framework":null}')).toBe(true);

		const resumed = updateVercelAutoDeploy(pausedVercel, true);
		expect(resumed.changed).toBe(true);
		expect(isProdAutoDeployEnabled(resumed.content)).toBe(true);
		expect(JSON.parse(resumed.content)).toEqual({
			framework: null,
			git: { deploymentEnabled: { main: true } },
			buildCommand: 'npx --yes bun@1.4.5 run vercel-build',
			installCommand: 'npx --yes bun@1.4.5 install --frozen-lockfile',
		});

		expect(updateVercelAutoDeploy(resumed.content, true).changed).toBe(false);

		const pausedAgain = updateVercelAutoDeploy(resumed.content, false);
		expect(pausedAgain.changed).toBe(true);
		expect(pausedAgain.content).toBe(pausedVercel);
	});

	it('formats local and origin/main status lines', () => {
		const text = formatStatus(true, false);
		expect(text).toContain('Local vercel.json:');
		expect(text).toContain('ON');
		expect(text).toContain('origin/main vercel.json:');
		expect(text).toContain('PAUSED');
		expect(formatStatus(false, null)).not.toContain('origin/main');
	});
});
