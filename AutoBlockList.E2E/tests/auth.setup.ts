import { test as setup } from '@umbraco/playwright-testhelpers';
import { STORAGE_STATE } from '../playwright.config';

setup('log in to the backoffice', async ({ page, umbracoApi }) => {
	await umbracoApi.login();

	// The intro tour opens on every backoffice load until it's disabled, and covers the page.
	await umbracoApi.post(`${umbracoApi.baseUrl}/umbraco/backoffice/UmbracoApi/CurrentUser/PostSetUserTour`, { alias: 'umbIntroIntroduction', disabled: true, completed: false });

	await page.context().storageState({ path: STORAGE_STATE });
});
