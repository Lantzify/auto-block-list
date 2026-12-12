import { defineConfig, devices } from '@playwright/test';
import 'dotenv/config';

// Umbraco's helpers read URL, not Playwright's baseURL.
process.env.URL ??= 'https://localhost:6830';

export const STORAGE_STATE = 'playwright/.auth/user.json';

export default defineConfig({
	testDir: './tests',
	workers: 1,
	use: { baseURL: process.env.URL, ignoreHTTPSErrors: true },
	webServer: {
		command: 'node scripts/start-site.js',
		url: `${process.env.URL}/umbraco`,
		ignoreHTTPSErrors: true,
		// Never reuse a running site: tests delete content, and must run against a fresh build.
		reuseExistingServer: false,
		timeout: 300_000,
	},
	projects: [
		{ name: 'setup', testMatch: '**/*.setup.ts' },
		{
			name: 'e2e',
			testMatch: '**/*.spec.ts',
			dependencies: ['setup'],
			use: { ...devices['Desktop Chrome'], storageState: STORAGE_STATE },
		},
	],
});
