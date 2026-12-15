import { expect, Page } from '@playwright/test';
import { ApiHelpers, test } from '@umbraco/playwright-testhelpers';
import { ContentBuilder, DocumentTypeBuilder } from '@umbraco/json-models-builders';

const pageName = 'E2E Page';

async function cleanUp(umbracoApi: ApiHelpers) {
	await umbracoApi.content.deleteAllContent();
	for (const name of ['E2E Page', 'E2E Other Page', 'E2E Composition', 'E2E Item'])
		await umbracoApi.documentTypes.ensureNameNotExists(name);
	for (const name of ['[Block list] - E2E Nested Content', 'E2E Nested Content'])
		await umbracoApi.dataTypes.ensureNameNotExists(name);
}

function documentType(name: string, alias: string, dataTypeId: number, propertyLabel: string, propertyAlias: string) {
	return new DocumentTypeBuilder()
		.withName(name)
		.withAlias(alias)
		.addGroup()
			.withName('Content')
			.withAlias('content')
			.addCustomProperty(dataTypeId)
				.withLabel(propertyLabel)
				.withAlias(propertyAlias)
			.done()
		.done()
		.build();
}

function reportRows(page: Page) {
	return page.locator('.autoBlockList.overlay .umb-table-body .umb-table-row');
}

test.describe('Converting nested content', () => {
	test.describe('when adding the block list to a composition fails after the page\'s own document type was saved', () => {
		// The page's own document type saves first. Saving "barBL" on the composition then fails,
		// because another document type using the composition already has a "barBL" property.
		test.beforeEach(async ({ page, umbracoApi }) => {
			await cleanUp(umbracoApi);

			await umbracoApi.documentTypes.createDefaultElementType('E2E Item', 'e2eItem');
			const nestedContent = await umbracoApi.dataTypes.save({
				action: 'saveNew',
				id: 0,
				parentId: -1,
				name: 'E2E Nested Content',
				selectedEditor: 'Umbraco.NestedContent',
				preValues: [{ key: 'contentTypes', value: [{ ncAlias: 'e2eItem', ncTabAlias: 'testString', nameTemplate: '' }] }],
			});

			await umbracoApi.documentTypes.save(documentType('E2E Composition', 'e2eComposition', nestedContent.id, 'Bar', 'bar'));
			await umbracoApi.documentTypes.save({
				...documentType('E2E Page', 'e2ePage', nestedContent.id, 'Foo', 'foo'),
				allowAsRoot: true,
				compositeContentTypes: ['e2eComposition'],
			});
			await umbracoApi.documentTypes.save({
				...documentType('E2E Other Page', 'e2eOtherPage', -88, 'Bar BL', 'barBL'),
				compositeContentTypes: ['e2eComposition'],
			});

			await umbracoApi.content.save(new ContentBuilder()
				.withContentTypeAlias('e2ePage')
				.withAction('saveNew')
				.addVariant()
					.withName(pageName)
					.withSave(true)
				.done()
				.build());

			await page.goto('/umbraco#/settings/autoBlockList/overview');
			await page.locator('.umb-table-row', { hasText: pageName }).click();
			await page.getByRole('button', { name: 'Convert', exact: true }).click();
			const converted = page.waitForResponse((response) => response.url().includes('/AutoBlockListApi/ConvertNC'));
			await page.getByRole('button', { name: 'Confirm' }).click();
			await converted;
			await reportRows(page).filter({ hasText: `to document type '${pageName}'` }).waitFor();
		});

		test.afterEach(async ({ umbracoApi }) => {
			await cleanUp(umbracoApi);
		});

		test('marks adding the block list to the page\'s document type as failed', async ({ page }) => {
			const addRow = reportRows(page).filter({ hasText: `to document type '${pageName}'` });

			await expect(addRow.locator('.umb-icon[icon="icon-alert-alt color-red"]')).toBeVisible();
		});

		test('does not start converting the page\'s content', async ({ page }) => {
			await expect(reportRows(page).filter({ hasText: 'to block list content' })).toHaveCount(0);
		});
	});
});
