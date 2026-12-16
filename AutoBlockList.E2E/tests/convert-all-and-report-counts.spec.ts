// Specs for convert all and report counts: one Feature per story, one Scenario per criterion.
// S1 a Nested Content page shows its real status, S2 a macro page shows its real status, S3 what's left comes first,
// S4 convert every page that needs it, S5 one run, one line per page, one end, S6 a failed page doesn't stop the run,
// S7 counts and Convert all on the dashboard, S8 confirm Convert all, S9 follow the run and read the report, S10 every run ends.
// S4 AC5 and S10 AC10 are checked by hand.
import { randomUUID } from 'node:crypto';
import { APIRequestContext, expect, Locator, Page, Route } from '@playwright/test';
import { ApiHelpers, JsonHelper, test } from '@umbraco/playwright-testhelpers';

const dashboard = '/umbraco#/settings/autoBlockList/overview';
const autoBlockListApi = '/umbraco/backoffice/api/AutoBlockListApi';
const umbracoApiPath = '/umbraco/backoffice/UmbracoApi';
const Status = { converted: 0, skipped: 1, failed: 2 };

const featuresBLName = '[Block list] - E2E Features';
const dataTypeLine = "Converting 'E2E Features' to Block list";
const documentTypeLine = `Adding data type '${featuresBLName}' to document type 'E2E Text Page'`;
const elementTypeLine = "Adding data type '[Block list] - E2E Links' to document type 'E2E Feature'";
const stoppedLine = 'The conversion stopped before it finished';
const lostLine = 'The connection to the server was lost';
const checkLogs = 'Check logs for further details';
const macroFailed = "A macro wasn't converted. See its line in the report.";
const macroLeft = "The page still has a macro in a place the conversion can't reach. Open the page, replace the macro if you see it, and save the page.";
const loadFailed = 'Failed to load. Try again or check logs for further information.';

const documentTypeNames = ['E2E Text Page', 'E2E Feature List', 'E2E Clash', 'E2E Macro Page', 'E2E Feature', 'E2E FAQ', 'E2E Link', 'E2E Old Feature', 'E2E Rich Block', 'E2E Rich Text', 'E2E Quote', 'E2E Folder'];
const dataTypeNames = ['E2E Features', 'E2E Throw Features', 'E2E Cancel Features', '[Block list] - E2E Cancel Features', 'E2E Vanish Features', '[Block list] - E2E Vanish Features', featuresBLName, 'E2E FAQs', '[Block list] - E2E FAQs', 'E2E Links', '[Block list] - E2E Links', 'E2E Rich Blocks', 'E2E Rich Grid', 'E2E Cancel Rich Text'];
const macroName = 'E2E Quote';
const templateAliases = ['e2eFirst', 'e2eSecond'];

type Report = { task: string; status: number; errorMessage?: string; isItem?: boolean };
type HubMessage = { target: string; args: unknown[] };
type Run = { status: number; reports: Report[]; messages: HubMessage[] };
type Features = { id: number; featureKey: string; faqKey?: string; linkKey?: string };
type TextPageType = { id: number; key: string; alias: string };
type Content = { id: number; name: string; contentTypeKey: string };

async function cleanUp(umbracoApi: ApiHelpers) {
	await umbracoApi.content.deleteAllContent();
	await umbracoApi.content.clearRecycleBin();
	for (const name of documentTypeNames)
		await umbracoApi.documentTypes.ensureNameNotExists(name);
	for (const alias of templateAliases)
		await umbracoApi.templates.ensureNameNotExists(alias);
	for (const name of dataTypeNames)
		await umbracoApi.dataTypes.ensureNameNotExists(name);
	await umbracoApi.macros.ensureNameNotExists(macroName);
	await umbracoApi.languages.ensureCultureNotExists('sv-SE');
}

// ---- Arrange: types and pages, through the backoffice's own routes ----

const udi = (key: string) => `umb://element/${key.replace(/-/g, '')}`;

function property(alias: string, label: string, dataTypeId: number, sortOrder = 0, allowCultureVariant = false) {
	return {
		alias, label, description: '', dataTypeId, sortOrder, labelOnTop: false, allowCultureVariant,
		validation: { mandatory: false, mandatoryMessage: '', pattern: null, patternMessage: '' },
	};
}

async function saveDocumentType(umbracoApi: ApiHelpers, name: string, alias: string, properties: object[], options: { isElement?: boolean; compositions?: string[]; allowCultureVariant?: boolean; templates?: string[] } = {}) {
	const response = await umbracoApi.post(`${umbracoApi.baseUrl}${umbracoApiPath}/ContentType/PostSave`, {
		id: 0, parentId: -1, name, alias, icon: options.isElement ? 'icon-science' : 'icon-document', thumbnail: 'folder.png', description: '',
		isContainer: false, isElement: options.isElement ?? false, allowAsRoot: !options.isElement,
		allowCultureVariant: options.allowCultureVariant ?? false, allowedContentTypes: [], allowedTemplates: options.templates ?? [], defaultTemplate: options.templates?.[0] ?? null,
		compositeContentTypes: options.compositions ?? [],
		groups: [{ name: 'Content', alias: 'content', type: 'Group', sortOrder: 0, properties }],
	});
	const type = await JsonHelper.getBody(response);
	return { id: type.id as number, key: type.key as string, alias };
}

async function saveNestedContent(umbracoApi: ApiHelpers, name: string, elementAliases: string[], id?: number): Promise<number> {
	const dataType = await umbracoApi.dataTypes.save({
		action: id ? 'save' : 'saveNew', id: id ?? 0, parentId: -1, name, selectedEditor: 'Umbraco.NestedContent',
		preValues: [{ key: 'contentTypes', value: elementAliases.map((ncAlias) => ({ ncAlias, ncTabAlias: 'content', nameTemplate: '' })) }],
	});
	return dataType.id;
}

async function saveBlockEditor(umbracoApi: ApiHelpers, name: string, editor: 'Umbraco.BlockList' | 'Umbraco.BlockGrid', elementKeys: string[]): Promise<number> {
	const blocks = elementKeys.map((contentElementTypeKey) => ({ contentElementTypeKey, label: '', allowAtRoot: true, allowInAreas: true }));
	const dataType = await umbracoApi.dataTypes.save({
		action: 'saveNew', id: 0, parentId: -1, name, selectedEditor: editor, preValues: [{ key: 'blocks', value: blocks }],
	});
	return dataType.id;
}

// Turns off "Allow vary by culture" on a document type and its properties, or on one property only. Umbraco keeps the values it had per language.
async function stopVaryingByCulture(umbracoApi: ApiHelpers, type: TextPageType, onlyProperty?: string) {
	const display = await JsonHelper.getBody(await umbracoApi.get(`${umbracoApi.baseUrl}${umbracoApiPath}/ContentType/GetById?id=${type.id}`));
	const groups = display.groups.map((group: any) => ({
		id: group.id, key: group.key, name: group.name, alias: group.alias, type: group.type, sortOrder: group.sortOrder,
		properties: group.properties.map((p: any) => ({ ...property(p.alias, p.label, p.dataTypeId, p.sortOrder, onlyProperty !== undefined && onlyProperty !== p.alias && p.allowCultureVariant), id: p.id })),
	}));
	await umbracoApi.post(`${umbracoApi.baseUrl}${umbracoApiPath}/ContentType/PostSave`, {
		id: display.id, key: display.key, parentId: display.parentId, name: display.name, alias: display.alias, icon: display.icon, thumbnail: display.thumbnail, description: '',
		isContainer: false, isElement: false, allowAsRoot: true, allowCultureVariant: onlyProperty !== undefined, allowedContentTypes: [], allowedTemplates: [], defaultTemplate: null,
		compositeContentTypes: display.compositeContentTypes, groups,
	});
}

// Element types "E2E Feature" (title) and, on request, "E2E FAQ", "E2E Old Feature", and "E2E Link" in a Nested Content
// property "links" inside "E2E Feature" with its "linksBL" beside it. Returns the Nested Content data type "E2E Features".
async function createFeatures(umbracoApi: ApiHelpers, options: { faq?: boolean; oldFeature?: boolean; links?: boolean; dataTypeName?: string } = {}): Promise<Features> {
	const featureProperties: object[] = [property('title', 'Title', -88)];
	let linkKey: string | undefined;
	if (options.links) {
		linkKey = (await saveDocumentType(umbracoApi, 'E2E Link', 'e2eLink', [property('url', 'Url', -88)], { isElement: true })).key;
		const linksId = await saveNestedContent(umbracoApi, 'E2E Links', ['e2eLink']);
		const linksBLId = await saveBlockEditor(umbracoApi, '[Block list] - E2E Links', 'Umbraco.BlockList', [linkKey]);
		featureProperties.push(property('links', 'Links', linksId, 1), property('linksBL', 'Links', linksBLId, 2));
	}
	const featureKey = (await saveDocumentType(umbracoApi, 'E2E Feature', 'e2eFeature', featureProperties, { isElement: true })).key;
	const aliases = ['e2eFeature'];
	let faqKey: string | undefined;
	if (options.faq) {
		faqKey = (await saveDocumentType(umbracoApi, 'E2E FAQ', 'e2eFaq', [property('question', 'Question', -88)], { isElement: true })).key;
		aliases.push('e2eFaq');
	}
	if (options.oldFeature) {
		await saveDocumentType(umbracoApi, 'E2E Old Feature', 'e2eOldFeature', [property('title', 'Title', -88)], { isElement: true });
		aliases.push('e2eOldFeature');
	}
	return { id: await saveNestedContent(umbracoApi, options.dataTypeName ?? 'E2E Features', aliases), featureKey, faqKey, linkKey };
}

// Leaves an "E2E Old Feature" item pointing at an element type that no longer exists, while the data type is still valid.
async function removeOldFeatureType(umbracoApi: ApiHelpers, features: Features) {
	await saveNestedContent(umbracoApi, 'E2E Features', features.faqKey ? ['e2eFeature', 'e2eFaq'] : ['e2eFeature'], features.id);
	await umbracoApi.documentTypes.ensureNameNotExists('E2E Old Feature');
}

// Document type "E2E Text Page" with Features, and with featuresBL when asked (the Block List data type the converter would make).
// sharedFeatures: the page varies by culture, but every culture has the same Features.
async function saveTextPage(umbracoApi: ApiHelpers, features: Features, options: { withBlockList?: boolean; cultures?: boolean; sharedFeatures?: boolean; faqs?: number } = {}): Promise<TextPageType> {
	const variant = options.cultures ?? false;
	const properties: object[] = [property('features', 'Features', features.id, 0, variant && !options.sharedFeatures)];
	if (options.withBlockList) {
		const elementKeys = [features.featureKey, ...(features.faqKey ? [features.faqKey] : [])];
		properties.push(property('featuresBL', 'Features', await saveBlockEditor(umbracoApi, featuresBLName, 'Umbraco.BlockList', elementKeys), 1, variant));
	}
	if (options.faqs !== undefined)
		properties.push(property('faqs', 'FAQs', options.faqs, 2), property('faqsBL', 'FAQs', await saveBlockEditor(umbracoApi, '[Block list] - E2E FAQs', 'Umbraco.BlockList', [features.faqKey!]), 3));
	if (variant && !(await umbracoApi.languages.exists('sv-SE')))
		await umbracoApi.languages.createLanguage('sv-SE');
	return saveDocumentType(umbracoApi, 'E2E Text Page', 'e2eTextPage', properties, { allowCultureVariant: variant });
}

// "E2E Text Page" with Features and two templates, each showing its own alias.
async function textPageWithTemplates(umbracoApi: ApiHelpers): Promise<TextPageType> {
	for (const alias of templateAliases) {
		await umbracoApi.templates.saveTemplate({ id: 0, name: alias, alias, path: '-1,0', virtualPath: `/Views/${alias}.cshtml`, content: '', notifications: [] });
		// Umbraco saves a new template without its content.
		await umbracoApi.templates.edit(alias, `@inherits Umbraco.Cms.Web.Common.Views.UmbracoViewPage\n@{ Layout = null; }\n${alias}`);
	}
	const features = await createFeatures(umbracoApi);
	return saveDocumentType(umbracoApi, 'E2E Text Page', 'e2eTextPage', [property('features', 'Features', features.id)], { templates: templateAliases });
}

// "E2E Text Page" that varies by culture, with a title per culture, and Features per culture or shared.
async function textPageWithTitle(umbracoApi: ApiHelpers, featuresVary: boolean): Promise<TextPageType> {
	const features = await createFeatures(umbracoApi);
	return saveDocumentType(umbracoApi, 'E2E Text Page', 'e2eTextPage', [property('features', 'Features', features.id, 0, featuresVary), property('title', 'Title', -88, 1, true)], { allowCultureVariant: true });
}

// Adding featuresBL to E2E Text Page fails: it gets Features from the composition E2E Feature List, which E2E Clash also
// uses, and E2E Clash already has its own featuresBL, so saving the composition with a second one is refused.
async function saveFailingTextPage(umbracoApi: ApiHelpers, features: Features): Promise<TextPageType> {
	await saveDocumentType(umbracoApi, 'E2E Feature List', 'e2eFeatureList', [property('features', 'Features', features.id)]);
	await saveDocumentType(umbracoApi, 'E2E Clash', 'e2eClash', [property('featuresBL', 'Clash', -88)], { compositions: ['e2eFeatureList'] });
	return saveDocumentType(umbracoApi, 'E2E Text Page', 'e2eTextPage', [], { compositions: ['e2eFeatureList'] });
}

const feature = (title: string, extra: object = {}) => ({ key: randomUUID(), name: title, ncContentTypeAlias: 'e2eFeature', title, ...extra });
const faq = (question: string) => ({ key: randomUUID(), name: question, ncContentTypeAlias: 'e2eFaq', question });
const oldFeature = (title: string) => ({ key: randomUUID(), name: title, ncContentTypeAlias: 'e2eOldFeature', title });
const link = (url: string) => ({ key: randomUUID(), name: url, ncContentTypeAlias: 'e2eLink', url });

// A Block List value with one block per entry, in order.
function blockList(blocks: { contentTypeKey: string; values?: object }[], layoutAlias = 'Umbraco.BlockList') {
	const data = blocks.map(({ contentTypeKey, values }) => ({ contentTypeKey, udi: udi(randomUUID()), ...values }));
	const layout = data.map((block) => layoutAlias === 'Umbraco.BlockGrid'
		? { contentUdi: block.udi, columnSpan: 12, rowSpan: 1, areas: [] }
		: { contentUdi: block.udi });
	return { layout: { [layoutAlias]: layout }, contentData: data, settingsData: [] };
}

type Values = Record<string, unknown>;

// Saves (or publishes) a page, at the root unless a parent is given. Invariant pages take values; culture variant pages take values per culture.
// publish: true publishes every culture; a list of cultures publishes only those and saves the rest.
async function savePage(umbracoApi: ApiHelpers, type: TextPageType, name: string, values: Values = {}, options: { publish?: boolean | string[]; cultures?: Record<string, Values>; existing?: Content; parentId?: number; template?: string } = {}): Promise<Content> {
	const toProperties = (v: Values) => Object.entries(v).map(([alias, value]) => ({ id: 0, alias, value }));
	const publishes = (culture: string) => Array.isArray(options.publish) ? options.publish.includes(culture) : options.publish ?? false;
	const variants = options.cultures
		? Object.entries(options.cultures).map(([culture, v]) => ({ name, culture, segment: null, save: true, publish: publishes(culture), properties: toProperties(v) }))
		: [{ name, culture: null, segment: null, save: true, publish: options.publish === true, properties: toProperties(values) }];
	const action = options.existing ? (options.publish ? 'publish' : 'save') : (options.publish ? 'publishNew' : 'saveNew');
	const saved = await umbracoApi.content.save({
		id: options.existing?.id ?? 0, parentId: options.parentId ?? -1, contentTypeAlias: type.alias, action, expireDate: null, releaseDate: null, templateAlias: options.template ?? null, variants,
	});
	return { id: saved.id, name, contentTypeKey: type.key };
}

async function savePages(umbracoApi: ApiHelpers, type: TextPageType, names: string[], values: Values = {}) {
	const pages: Content[] = [];
	for (const name of names)
		pages.push(await savePage(umbracoApi, type, name, values));
	return pages;
}

// Makes a content template from a page, as "Create content template" in the backoffice does.
async function saveTemplate(umbracoApi: ApiHelpers, page: Content, name: string) {
	await umbracoApi.post(`${umbracoApi.baseUrl}${umbracoApiPath}/Content/CreateBlueprintFromContent?contentId=${page.id}&name=${encodeURIComponent(name)}`);
}

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `Page ${String(i + 1).padStart(2, '0')}`);

// Pages "Page 01" to "Page <count>", created in order, each with two features. Converts all but the last `notConverted`.
async function seedTextPages(page: Page, umbracoApi: ApiHelpers, count: number, notConverted: number) {
	const features = await createFeatures(umbracoApi);
	const type = await saveTextPage(umbracoApi, features);
	const pages = await savePages(umbracoApi, type, numbered(count), { features: [feature('One'), feature('Two')] });
	if (count > notConverted)
		await convert(page, umbracoApi, 'ConvertNC', pages.slice(0, count - notConverted));
	return pages;
}

// ---- Arrange: macros ----

async function createMacro(umbracoApi: ApiHelpers): Promise<string> {
	await umbracoApi.macros.save(macroName);
	const entities = await JsonHelper.getBody(await umbracoApi.get(`${umbracoApi.baseUrl}${umbracoApiPath}/Entity/GetAll?type=Macro&postFilter=`));
	return entities.find((entity: any) => entity.name === macroName).alias;
}

const macroMarkup = (alias: string) => `<p><?UMBRACO_MACRO macroAlias="${alias}" /></p>`;

// Document type "E2E Macro Page" with a rich text "body" (on the given rich text data type, or the default one) and,
// on request, a Block List "blocks" and a Block Grid "grid", each allowing "E2E Rich Block", an element type with a rich text "text".
async function saveMacroPage(umbracoApi: ApiHelpers, options: { blocks?: boolean; cultures?: boolean; richText?: number } = {}) {
	const variant = options.cultures ?? false;
	const properties: object[] = [property('body', 'Body', options.richText ?? -87, 0, variant)];
	let richBlockKey = '';
	if (options.blocks) {
		richBlockKey = (await saveDocumentType(umbracoApi, 'E2E Rich Block', 'e2eRichBlock', [property('text', 'Text', -87)], { isElement: true })).key;
		properties.push(
			property('blocks', 'Blocks', await saveBlockEditor(umbracoApi, 'E2E Rich Blocks', 'Umbraco.BlockList', [richBlockKey]), 1),
			property('grid', 'Grid', await saveBlockEditor(umbracoApi, 'E2E Rich Grid', 'Umbraco.BlockGrid', [richBlockKey]), 2));
	}
	if (variant && !(await umbracoApi.languages.exists('sv-SE')))
		await umbracoApi.languages.createLanguage('sv-SE');
	const type = await saveDocumentType(umbracoApi, 'E2E Macro Page', 'e2eMacroPage', properties, { allowCultureVariant: variant });
	return { type, richBlockKey };
}

// Pages "Page 01" to "Page <count>" with a macro each. Converts all but the last `withMacros`.
async function seedMacroPages(page: Page, umbracoApi: ApiHelpers, count: number, withMacros: number) {
	const alias = await createMacro(umbracoApi);
	const { type } = await saveMacroPage(umbracoApi);
	const pages = await savePages(umbracoApi, type, numbered(count), { body: macroMarkup(alias) });
	if (count > withMacros)
		await convert(page, umbracoApi, 'ConvertMacro', pages.slice(0, count - withMacros));
	return pages;
}

// ---- Read back ----

async function getPage(umbracoApi: ApiHelpers, content: Content) {
	return umbracoApi.content.getContent(String(content.id));
}

function valueOf(display: any, alias: string, culture?: string) {
	const variant = culture ? display.variants.find((v: any) => v.language?.culture === culture) : display.variants[0];
	return variant.tabs.flatMap((tab: any) => tab.properties).find((p: any) => p.alias === alias)?.value;
}

function blocks(value: unknown): any[] {
	const parsed = typeof value === 'string' && value ? JSON.parse(value) : value;
	return (parsed as any)?.contentData ?? [];
}

const updateDate = (display: any) => display.variants[0].updateDate;
const stateOf = (display: any, culture: string) => display.variants.find((v: any) => v.language?.culture === culture).state;
const publishDateOf = (display: any, culture: string) => display.variants.find((v: any) => v.language?.culture === culture).publishDate;

async function ncList(umbracoApi: ApiHelpers, page = 1) {
	return JsonHelper.getBody(await umbracoApi.get(`${umbracoApi.baseUrl}${autoBlockListApi}/GetAllContentWithNC?page=${page}`));
}

async function macroList(umbracoApi: ApiHelpers, page = 1) {
	return JsonHelper.getBody(await umbracoApi.get(`${umbracoApi.baseUrl}${autoBlockListApi}/GetAllContentWithTinyMce?page=${page}`));
}

async function ncCounts(umbracoApi: ApiHelpers) {
	return JsonHelper.getBody(await umbracoApi.get(`${umbracoApi.baseUrl}${autoBlockListApi}/GetNCCounts`));
}

async function macroCounts(umbracoApi: ApiHelpers) {
	return JsonHelper.getBody(await umbracoApi.get(`${umbracoApi.baseUrl}${autoBlockListApi}/GetMacroCounts`));
}

const rowNamed = (list: any, name: string) => list.items.find((item: any) => item.name === name);
const isConverted = (list: any, name: string) => rowNamed(list, name)?.hasBLAssociated;
const listedNames = (list: any): string[] => list.items.map((item: any) => item.name);
const pageLine = (name: string) => `Page '${name}'`;
const lineFor = (run: Run, task: string) => run.reports.find((report) => report.task === task);
const outcome = (report?: Report) => ({ status: report?.status, errorMessage: report?.errorMessage });
const pageLines = (run: Run) => run.reports.filter((report) => report.isItem);
const callsTo = (run: Run, target: string) => run.messages.filter((message) => message.target === target);
const indexOf = (run: Run, target: string) => run.messages.findIndex((message) => message.target === target);

// ---- Act: convert through the real routes ----

// Posts to a convert route and follows the run over the package's SignalR hub, as the converting overlay does,
// so a spec can read every hub message without the dashboard. Resolves once the server sends Done, or at once on a 4xx,
// which the server answers before any run starts. A null page is posted as null.
async function convert(page: Page, umbracoApi: ApiHelpers, route: string, contents?: (Content | null)[]): Promise<Run> {
	const xsrf = await umbracoApi.getCsrfToken();
	await page.goto('/umbraco', { waitUntil: 'domcontentloaded' });
	await page.addScriptTag({ url: '/umbraco/lib/signalr/signalr.min.js' });
	return page.evaluate(async ({ url, contents, xsrf }) => {
		const signalR = (window as any).signalR;
		const messages: { target: string; args: unknown[] }[] = [];
		const connection = new signalR.HubConnectionBuilder().withUrl('/umbraco/AutoBlockList/SyncHub').build();
		for (const target of ['SetTotal', 'SetTitle', 'SetSubTitle', 'UpdateStep', 'CurrentTask', 'UpdateItem', 'AddReport'])
			connection.on(target, (...args: unknown[]) => messages.push({ target, args }));
		const done = new Promise<void>((resolve) => connection.on('Done', (...args: unknown[]) => {
			messages.push({ target: 'Done', args });
			resolve();
		}));
		await connection.start();
		const response = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-UMB-XSRF-TOKEN': xsrf },
			body: JSON.stringify({ contents, connectionId: connection.connectionId }),
		});
		if (response.status < 400 || response.status >= 500)
			await done;
		await connection.stop();
		const reports = messages.filter((m) => m.target === 'AddReport').map((m) => m.args[0]);
		return { status: response.status, reports, messages };
	}, { url: `${autoBlockListApi}/${route}`, contents: contents?.map((content) => content && { id: content.id, name: content.name, contentTypeKey: content.contentTypeKey }), xsrf }) as Promise<Run>;
}

// ---- The dashboard ----

const box = (page: Page, title: string) => page.locator('.umb-box').filter({ has: page.locator(`.umb-box-header[title="${title}"]`) });
const contentBox = (page: Page) => box(page, 'Content');
const macrosBox = (page: Page) => box(page, 'Macros');
const description = (target: ReturnType<typeof box>) => target.locator('.umb-box-header-description');
const rows = (target: ReturnType<typeof box>) => target.locator('.umb-table-body .umb-table-row');
const overlayTitle = (page: Page) => page.locator('.umb-overlay__title');
const overlaySubtitle = (page: Page) => page.locator('.umb-overlay__subtitle');
const converting = (page: Page) => page.locator('.autoBlockList.overlay');
const reportRows = (page: Page) => converting(page).locator('.umb-table-body .umb-table-row');
const reportCounts = (page: Page) => converting(page).locator('.autoBlockList-report-counts');
const notifications = (page: Page) => page.locator('.umb-notifications__notifications');
// True when the button's icon and label sit side by side on one line and nothing is cut off.
// The label is a bare text node, so it's measured through a Range.
const oneLine = (button: Locator) => button.evaluate((el) => {
	const content = el.querySelector('.umb-button__content')!;
	const label = [...content.childNodes].find((x) => x.nodeType === Node.TEXT_NODE && x.textContent!.trim())!;
	const range = document.createRange();
	range.selectNodeContents(label);
	const lines = [...range.getClientRects()].filter((x) => x.width > 0);
	const icon = content.querySelector('.umb-button__icon')!.getBoundingClientRect();
	const middle = (x: DOMRect) => x.top + x.height / 2;
	return el.scrollWidth <= el.clientWidth && lines.length === 1 && Math.abs(middle(icon) - middle(lines[0])) < 4;
});
const confirmButton = (page: Page) => page.locator('.umb-overlay').getByRole('button', { name: 'Confirm' });

async function openDashboard(page: Page) {
	await page.goto(dashboard);
	await rows(contentBox(page)).first().or(contentBox(page).locator('.umb-empty-state')).waitFor();
}

async function convertAllInDashboard(page: Page, target: (page: Page) => ReturnType<typeof box> = contentBox) {
	await openDashboard(page);
	await target(page).getByRole('button', { name: 'Convert all' }).click();
	await confirmButton(page).click();
}

async function selectAndConvert(page: Page, names: string[]) {
	await openDashboard(page);
	for (const name of names)
		await rows(contentBox(page)).filter({ hasText: name }).click();
	await contentBox(page).getByRole('button', { name: 'Convert', exact: true }).click();
	await confirmButton(page).click();
}

async function waitForReport(page: Page) {
	await reportRows(page).first().waitFor();
}

async function reportTasks(page: Page): Promise<string[]> {
	await waitForReport(page);
	return reportRows(page).locator('.umb-table__name span:first-child').allTextContents();
}

// Watches for a convert request posted from the page.
function trackConvertRequests(page: Page) {
	const posted: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST' && /\/AutoBlockListApi\/Convert/.test(request.url()))
			posted.push(request.url());
	});
	return posted;
}

// Lets the convert request reach the server so the run goes on, but answers the page with the given status at once,
// as a proxy that drops a long request does.
async function dropConvertRequest(page: Page, status: number) {
	await page.route(/\/AutoBlockListApi\/Convert/, async (route: Route) => {
		runRequests.push(route.fetch().catch(() => null));
		await route.fulfill({ status, body: '' });
	});
}

// Answers the convert or remove-all request with an error without passing it on, so the server never runs and never sends Done.
async function failRunRequest(page: Page, status: number) {
	await page.route(/\/AutoBlockListApi\/(Convert|RemoveAll)/, (route: Route) => route.fulfill({ status, contentType: 'application/json', body: '{}' }));
}

// Closes the hub connection after the first message of the given kind, and refuses every reconnect, so the run is lost to the page.
async function loseHubAfterFirst(page: Page, target: string) {
	let lost = false;
	await page.route(/\/umbraco\/AutoBlockList\/SyncHub\/negotiate/, (route) => lost ? route.fulfill({ status: 503 }) : route.continue());
	await page.routeWebSocket(/\/umbraco\/AutoBlockList\/SyncHub/, (ws) => {
		if (lost) {
			ws.close();
			return;
		}
		const server = ws.connectToServer();
		server.onMessage((message) => {
			ws.send(message);
			if (typeof message === 'string' && message.includes(`"target":"${target}"`)) {
				lost = true;
				ws.close();
			}
		});
	});
}

async function refuseHub(page: Page) {
	await page.route(/\/umbraco\/AutoBlockList\/SyncHub/, (route) => route.fulfill({ status: 503 }));
}

// A spec can end while its run still goes on the server: the page can be gone, the request dropped or the hub lost.
// Umbraco's content cache throws when a second save lands while the run saves, and that wedges the site's database
// for every spec after it. So clean-up waits for the real answer of every run request the spec sent (a dropped request
// is answered to the page at once, so its real answer is kept apart), then for the demo site to count no running convert request.
let runRequests: Promise<unknown>[] = [];

async function waitForRunsToEnd(request: APIRequestContext) {
	await Promise.allSettled(runRequests);
	await expect.poll(async () => (await request.get('/e2e/active-runs')).text(), { timeout: 20_000, message: 'a convert run is still going on the server' }).toBe('0');
}

test.beforeEach(async ({ page, umbracoApi }) => {
	runRequests = [];
	page.on('request', (req) => {
		if (req.method() === 'POST' && /\/AutoBlockListApi\/(Convert|RemoveAll)/.test(req.url()))
			runRequests.push(req.response().catch(() => null));
	});
	await cleanUp(umbracoApi);
});

test.afterEach(async ({ request, umbracoApi }) => {
	await waitForRunsToEnd(request);
	await cleanUp(umbracoApi);
});

test.describe('Feature: a Nested Content page shows its real status', () => {
	test.describe('Scenario: document type not converted yet', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
			await savePage(umbracoApi, type, 'Home', { features: [feature('One'), feature('Two')] });
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: items copied', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi);
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			await savePage(umbracoApi, type, 'Home', {
				features: [feature('One'), feature('Two')],
				featuresBL: blockList([{ contentTypeKey: features.featureKey, values: { title: 'One' } }, { contentTypeKey: features.featureKey, values: { title: 'Two' } }]),
			});
			list = await ncList(umbracoApi);
		});

		test('shows the page as converted', async () => {
			expect(isConverted(list, 'Home')).toBe(true);
		});
	});

	test.describe('Scenario: item added after converting', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
			const items = [feature('One'), feature('Two')];
			const home = await savePage(umbracoApi, type, 'Home', { features: items });
			await convert(page, umbracoApi, 'ConvertNC', [home]);
			await ncList(umbracoApi);
			const converted = await getPage(umbracoApi, home);
			await savePage(umbracoApi, type, 'Home', { features: [...items, feature('Three')], featuresBL: valueOf(converted, 'featuresBL') }, { existing: home });
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: more blocks than items', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi);
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			await savePage(umbracoApi, type, 'Home', {
				features: [feature('One'), feature('Two')],
				featuresBL: blockList([1, 2, 3].map(() => ({ contentTypeKey: features.featureKey }))),
			});
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: element types in another order', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi, { faq: true });
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			await savePage(umbracoApi, type, 'Home', {
				features: [feature('One'), faq('Why?')],
				featuresBL: blockList([{ contentTypeKey: features.faqKey! }, { contentTypeKey: features.featureKey }]),
			});
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: values aren\'t compared', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi);
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			await savePage(umbracoApi, type, 'Home', {
				features: [feature('One'), feature('Two')],
				featuresBL: blockList([{ contentTypeKey: features.featureKey, values: { title: 'Other' } }, { contentTypeKey: features.featureKey, values: { title: 'Else' } }]),
			});
			list = await ncList(umbracoApi);
		});

		test('shows the page as converted', async () => {
			expect(isConverted(list, 'Home')).toBe(true);
		});
	});

	test.describe('Scenario: empty Nested Content, no Block List value', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { withBlockList: true });
			await savePage(umbracoApi, type, 'Products');
			list = await ncList(umbracoApi);
		});

		test('shows the page as converted', async () => {
			expect(isConverted(list, 'Products')).toBe(true);
		});
	});

	test.describe('Scenario: empty Nested Content, empty Block List', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { withBlockList: true });
			await savePage(umbracoApi, type, 'Products', { features: [], featuresBL: blockList([]) });
			list = await ncList(umbracoApi);
		});

		test('shows the page as converted', async () => {
			expect(isConverted(list, 'Products')).toBe(true);
		});
	});

	test.describe('Scenario: empty Nested Content, blocks added by an editor', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi);
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			await savePage(umbracoApi, type, 'Products', { featuresBL: blockList([{ contentTypeKey: features.featureKey, values: { title: 'New' } }]) });
			list = await ncList(umbracoApi);
		});

		test('shows the page as converted', async () => {
			expect(isConverted(list, 'Products')).toBe(true);
		});
	});

	test.describe('Scenario: document type stopped varying by culture', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { cultures: true });
			await savePage(umbracoApi, type, 'Home', {}, { cultures: { 'en-US': { features: [feature('One')] }, 'sv-SE': { features: [feature('Ett')] } } });
			await stopVaryingByCulture(umbracoApi, type);
			await convert(page, umbracoApi, 'ConvertAllNC');
			list = await ncList(umbracoApi);
		});

		test('shows the page as converted, whatever its old language values hold', async () => {
			expect(isConverted(list, 'Home')).toBe(true);
		});
	});

	test.describe('Scenario: Nested Content inside an item', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi, { links: true });
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			await savePage(umbracoApi, type, 'Home', {
				features: [feature('One', { links: [link('a'), link('b')] }), feature('Two')],
				featuresBL: blockList([
					{ contentTypeKey: features.featureKey, values: { linksBL: blockList([{ contentTypeKey: features.linkKey! }]) } },
					{ contentTypeKey: features.featureKey },
				]),
			});
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: one culture behind', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi);
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true, cultures: true });
			const items = [feature('One'), feature('Two')];
			await savePage(umbracoApi, type, 'Home', {}, {
				cultures: {
					'en-US': { features: items, featuresBL: blockList(items.map(() => ({ contentTypeKey: features.featureKey }))) },
					'sv-SE': { features: [feature('Ett'), feature('Två')], featuresBL: blockList([]) },
				},
			});
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: one of two properties behind', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi, { faq: true });
			const faqsId = await saveNestedContent(umbracoApi, 'E2E FAQs', ['e2eFaq']);
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true, faqs: faqsId });
			await savePage(umbracoApi, type, 'Home', {
				features: [feature('One'), feature('Two')],
				featuresBL: blockList([{ contentTypeKey: features.featureKey }, { contentTypeKey: features.featureKey }]),
				faqs: [faq('Why?')],
				faqsBL: blockList([]),
			});
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: Nested Content from a composition', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const features = await createFeatures(umbracoApi);
			await saveDocumentType(umbracoApi, 'E2E Feature List', 'e2eFeatureList', [property('features', 'Features', features.id)]);
			const type = await saveDocumentType(umbracoApi, 'E2E Text Page', 'e2eTextPage', [], { compositions: ['e2eFeatureList'] });
			await savePage(umbracoApi, type, 'Home', { features: [feature('One'), feature('Two')] });
			list = await ncList(umbracoApi);
		});

		test('lists the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: a trashed page isn\'t listed', () => {
			let list: any;
			test.beforeEach(async ({ umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
				const contact = await savePage(umbracoApi, type, 'Contact us', { features: [feature('One')] });
				await umbracoApi.post(`${umbracoApi.baseUrl}${umbracoApiPath}/Content/DeleteById?id=${contact.id}`);
				list = await ncList(umbracoApi);
			});

			test('leaves the page out', async () => {
				expect(listedNames(list)).not.toContain('Contact us');
			});
		});

		test.describe('Scenario: a content template isn\'t listed', () => {
			let list: any;
			test.beforeEach(async ({ umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
				const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One')] });
				await saveTemplate(umbracoApi, home, 'Text page template');
				list = await ncList(umbracoApi);
			});

			test('lists only the page', async () => {
				expect(listedNames(list)).toEqual(['Home']);
			});
		});
	});
});

test.describe('Feature: a macro page shows its real status', () => {
	async function homeWithBody(umbracoApi: ApiHelpers, body: string) {
		const { type } = await saveMacroPage(umbracoApi);
		await savePage(umbracoApi, type, 'Home', { body });
		return macroList(umbracoApi);
	}

	test.describe('Scenario: macro in rich text', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			list = await homeWithBody(umbracoApi, macroMarkup(await createMacro(umbracoApi)));
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: macro holder left', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			list = await homeWithBody(umbracoApi, '<div class="umb-macro-holder mceNonEditable"><!-- left over --></div>');
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: macro alias attribute left', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			list = await homeWithBody(umbracoApi, '<div data-macro-alias="quote"></div>');
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: commented macro left', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			list = await homeWithBody(umbracoApi, '<!--?umb_macro macroAlias="quote" -->');
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: macro in a Block List block', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			const { type, richBlockKey } = await saveMacroPage(umbracoApi, { blocks: true });
			await savePage(umbracoApi, type, 'Home', { blocks: blockList([{ contentTypeKey: richBlockKey, values: { text: macroMarkup(alias) } }]) });
			list = await macroList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: macro in a Block Grid block', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			const { type, richBlockKey } = await saveMacroPage(umbracoApi, { blocks: true });
			await savePage(umbracoApi, type, 'Home', { grid: blockList([{ contentTypeKey: richBlockKey, values: { text: macroMarkup(alias) } }], 'Umbraco.BlockGrid') });
			list = await macroList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: macro in one culture only', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			const { type } = await saveMacroPage(umbracoApi, { cultures: true });
			await savePage(umbracoApi, type, 'Home', {}, { cultures: { 'en-US': { body: '<p>Hello</p>' }, 'sv-SE': { body: macroMarkup(alias) } } });
			list = await macroList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: document type stopped varying by culture', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			const { type } = await saveMacroPage(umbracoApi, { cultures: true });
			await savePage(umbracoApi, type, 'Home', {}, { cultures: { 'en-US': { body: macroMarkup(alias) }, 'sv-SE': { body: macroMarkup(alias) } } });
			await stopVaryingByCulture(umbracoApi, type);
			await convert(page, umbracoApi, 'ConvertAllMacro');
			list = await macroList(umbracoApi);
		});

		test('shows the page as converted, whatever its old language values hold', async () => {
			expect(isConverted(list, 'Home')).toBe(true);
		});
	});

	test.describe('Scenario: every macro converted', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			list = await homeWithBody(umbracoApi, `<umb-rte-block data-content-udi="${udi(randomUUID())}"></umb-rte-block>`);
		});

		test('shows the page as converted', async () => {
			expect(isConverted(list, 'Home')).toBe(true);
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: no macro and no block', () => {
			let list: any;
			test.beforeEach(async ({ umbracoApi }) => {
				const { type } = await saveMacroPage(umbracoApi);
				await savePage(umbracoApi, type, 'Products', { body: '<p>Plain text</p>' });
				list = await macroList(umbracoApi);
			});

			test('leaves the page out', async () => {
				expect(listedNames(list)).not.toContain('Products');
			});
		});

		test.describe('Scenario: a trashed page isn\'t listed', () => {
			let list: any;
			test.beforeEach(async ({ umbracoApi }) => {
				const alias = await createMacro(umbracoApi);
				const { type } = await saveMacroPage(umbracoApi);
				const contact = await savePage(umbracoApi, type, 'Contact us', { body: macroMarkup(alias) });
				await umbracoApi.post(`${umbracoApi.baseUrl}${umbracoApiPath}/Content/DeleteById?id=${contact.id}`);
				list = await macroList(umbracoApi);
			});

			test('leaves the page out', async () => {
				expect(listedNames(list)).not.toContain('Contact us');
			});
		});

		test.describe('Scenario: a content template isn\'t listed', () => {
			let list: any;
			test.beforeEach(async ({ umbracoApi }) => {
				const alias = await createMacro(umbracoApi);
				const { type } = await saveMacroPage(umbracoApi);
				const home = await savePage(umbracoApi, type, 'Home', { body: macroMarkup(alias) });
				await saveTemplate(umbracoApi, home, 'Macro page template');
				list = await macroList(umbracoApi);
			});

			test('lists only the page', async () => {
				expect(listedNames(list)).toEqual(['Home']);
			});
		});
	});
});

test.describe('Feature: what\'s left comes first', () => {
	test.describe('Scenario: not converted first, Nested Content', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 1);
			list = await ncList(umbracoApi);
		});

		test('lists the page that isn\'t converted first', async () => {
			expect(list.items[0].name).toBe('Page 16');
		});
	});

	test.describe('Scenario: oldest first within a group, Nested Content', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
			await savePages(umbracoApi, type, ['Zebra', 'Apple'], { features: [feature('One')] });
			list = await ncList(umbracoApi);
		});

		test('lists the older page first', async () => {
			expect(listedNames(list)).toEqual(['Zebra', 'Apple']);
		});
	});

	test.describe('Scenario: not converted first, macros', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 16, 1);
			list = await macroList(umbracoApi);
		});

		test('lists the page that isn\'t converted first', async () => {
			expect(list.items[0].name).toBe('Page 16');
		});
	});

	test.describe('Scenario: oldest first within a group, macros', () => {
		let list: any;
		test.beforeEach(async ({ umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			const { type } = await saveMacroPage(umbracoApi);
			await savePages(umbracoApi, type, ['Zebra', 'Apple'], { body: macroMarkup(alias) });
			list = await macroList(umbracoApi);
		});

		test('lists the older page first', async () => {
			expect(listedNames(list)).toEqual(['Zebra', 'Apple']);
		});
	});

	test.describe('Scenario: Nested Content pages counted from 1', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 16);
			list = await ncList(umbracoApi, 2);
		});

		test('holds one page on page 2', async () => {
			expect(list.items).toHaveLength(1);
		});
	});

	test.describe('Scenario: Nested Content counts', () => {
		let counts: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 3);
			counts = await ncCounts(umbracoApi);
		});

		test('counts 3 of 16', async () => {
			expect(counts).toEqual({ needConverting: 3, total: 16 });
		});
	});

	test.describe('Scenario: macro counts', () => {
		let counts: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 8, 5);
			counts = await macroCounts(umbracoApi);
		});

		test('counts 5 of 8', async () => {
			expect(counts).toEqual({ needConverting: 5, total: 8 });
		});
	});

	test.describe('Scenario: counts and Converted column agree', () => {
		let rowsNotConverted: number;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 3);
			const items = [...(await ncList(umbracoApi, 1)).items, ...(await ncList(umbracoApi, 2)).items];
			rowsNotConverted = items.filter((item: any) => !item.hasBLAssociated).length;
		});

		test('shows exactly 3 rows as not converted', async () => {
			expect(rowsNotConverted).toBe(3);
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: nothing to list', () => {
			let counts: any;
			test.beforeEach(async ({ umbracoApi }) => {
				counts = await ncCounts(umbracoApi);
			});

			test('counts 0 of 0', async () => {
				expect(counts).toEqual({ needConverting: 0, total: 0 });
			});
		});
	});
});

test.describe('Feature: convert every page that needs it', () => {
	test.describe('Scenario: every Nested Content page, across list pages', () => {
		let counts: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 16);
			await convert(page, umbracoApi, 'ConvertAllNC');
			counts = await ncCounts(umbracoApi);
		});

		test('leaves nothing to convert', async () => {
			expect(counts.needConverting).toBe(0);
		});
	});

	test.describe('Scenario: converted pages untouched', () => {
		let before: string;
		let after: string;
		let counts: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
			const [home] = await savePages(umbracoApi, type, ['Home', 'Products'], { features: [feature('One')] });
			await convert(page, umbracoApi, 'ConvertNC', [home]);
			before = updateDate(await getPage(umbracoApi, home));
			await convert(page, umbracoApi, 'ConvertAllNC');
			after = updateDate(await getPage(umbracoApi, home));
			counts = await ncCounts(umbracoApi);
		});

		test('leaves the converted page\'s last-edited date as it was', async () => {
			expect(after).toBe(before);
		});

		test('converts the page that wasn\'t converted', async () => {
			expect(counts.needConverting).toBe(0);
		});
	});

	test.describe('Scenario: id order', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
			await savePages(umbracoApi, type, ['Products', 'Contact us'], { features: [feature('One')] });
			run = await convert(page, umbracoApi, 'ConvertAllNC');
		});

		test('converts the older page first', async () => {
			expect(pageLines(run).map((line) => line.task)).toEqual([pageLine('Products'), pageLine('Contact us')]);
		});
	});

	test.describe('Scenario: total is what needs converting', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 3);
			run = await convert(page, umbracoApi, 'ConvertAllNC');
		});

		test('sends a total of 3', async () => {
			expect(callsTo(run, 'SetTotal').map((call) => call.args[0])).toEqual([3]);
		});
	});

	test.describe('Scenario: every macro page', () => {
		let counts: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 5, 5);
			await convert(page, umbracoApi, 'ConvertAllMacro');
			counts = await macroCounts(umbracoApi);
		});

		test('leaves no macro to convert', async () => {
			expect(counts.needConverting).toBe(0);
		});
	});

	test.describe('Scenario: macro in a block that gets its rich text from a composition', () => {
		let counts: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			await saveDocumentType(umbracoApi, 'E2E Rich Text', 'e2eRichText', [property('text', 'Text', -87)], { isElement: true });
			const richBlockKey = (await saveDocumentType(umbracoApi, 'E2E Rich Block', 'e2eRichBlock', [], { isElement: true, compositions: ['e2eRichText'] })).key;
			const blocksId = await saveBlockEditor(umbracoApi, 'E2E Rich Blocks', 'Umbraco.BlockList', [richBlockKey]);
			const type = await saveDocumentType(umbracoApi, 'E2E Macro Page', 'e2eMacroPage', [property('blocks', 'Blocks', blocksId)]);
			await savePage(umbracoApi, type, 'Home', { blocks: blockList([{ contentTypeKey: richBlockKey, values: { text: macroMarkup(alias) } }]) });
			await convert(page, umbracoApi, 'ConvertAllMacro');
			counts = await macroCounts(umbracoApi);
		});

		test('leaves no macro to convert', async () => {
			expect(counts).toEqual({ needConverting: 0, total: 1 });
		});
	});

	test.describe('Scenario: converted macro pages untouched', () => {
		let before: string;
		let after: string;
		let counts: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const [home] = await seedMacroPages(page, umbracoApi, 2, 1);
			before = updateDate(await getPage(umbracoApi, home));
			await convert(page, umbracoApi, 'ConvertAllMacro');
			after = updateDate(await getPage(umbracoApi, home));
			counts = await macroCounts(umbracoApi);
		});

		test('leaves the converted page\'s last-edited date as it was', async () => {
			expect(after).toBe(before);
		});

		test('converts the page that wasn\'t converted', async () => {
			expect(counts.needConverting).toBe(0);
		});
	});

	test.describe('Scenario: answers once it\'s done', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 3, 3);
			run = await convert(page, umbracoApi, 'ConvertAllNC');
		});

		test('answers 200', async () => {
			expect(run.status).toBe(200);
		});
	});

	test.describe('Scenario: saved and published', () => {
		let display: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
			const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One'), feature('Two')] }, { publish: true });
			await convert(page, umbracoApi, 'ConvertAllNC');
			display = await getPage(umbracoApi, home);
		});

		// The draft holds the blocks (S5 AC10), so a page with no pending changes has them in its published version too.
		test('publishes the converted page', async () => {
			expect(display.variants[0].state).toBe('Published');
		});

		test('copies the two items', async () => {
			expect(blocks(valueOf(display, 'featuresBL'))).toHaveLength(2);
		});
	});

	// Umbraco saves the draft when a publish check fails, so the dashboard shows the page as converted.
	test.describe('Scenario: saved but not published, under an unpublished parent', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
			const folder = await savePage(umbracoApi, await saveDocumentType(umbracoApi, 'E2E Folder', 'e2eFolder', []), 'Folder', {}, { publish: true });
			await savePage(umbracoApi, type, 'Home', { features: [feature('One')] }, { publish: true, parentId: folder.id });
			await umbracoApi.post(`${umbracoApi.baseUrl}${umbracoApiPath}/Content/PostUnpublish`, { id: folder.id, cultures: [] });
			run = await convert(page, umbracoApi, 'ConvertAllNC');
		});

		test('converts the page and says why it isn\'t published', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.converted, errorMessage: "Saved, but not published: its parent page isn't published." });
		});
	});

	test.describe('Scenario: item edited after converting', () => {
		let run: Run;
		let copied: any[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			const features = await createFeatures(umbracoApi, { links: true });
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			// Saving an item in the backoffice stores every property of its element type, so it then holds linksBL beside links.
			// Here linksBL is stale: two blocks, while links holds one item.
			const stale = blockList([{ contentTypeKey: features.linkKey!, values: { url: 'a' } }, { contentTypeKey: features.linkKey!, values: { url: 'b' } }]);
			const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One', { links: [link('a')], linksBL: stale })] });
			run = await convert(page, umbracoApi, 'ConvertAllNC');
			copied = blocks(blocks(valueOf(await getPage(umbracoApi, home), 'featuresBL'))[0]?.linksBL);
		});

		test('converts the page', async () => {
			expect(lineFor(run, pageLine('Home'))?.status).toBe(Status.converted);
		});

		test('copies links over the stale linksBL', async () => {
			expect(copied).toHaveLength(1);
		});
	});

	test.describe('Scenario: item emptied after converting', () => {
		let converted: any[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			const features = await createFeatures(umbracoApi, { links: true });
			const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
			const stale = blockList([{ contentTypeKey: features.linkKey!, values: { url: 'a' } }]);
			const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One', { links: [], linksBL: stale })] });
			await convert(page, umbracoApi, 'ConvertAllNC');
			converted = blocks(valueOf(await getPage(umbracoApi, home), 'featuresBL'));
		});

		test('copies the item', async () => {
			expect(converted).toHaveLength(1);
		});

		test('leaves out the stale linksBL', async () => {
			expect(blocks(converted[0]?.linksBL)).toHaveLength(0);
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: nothing to convert', () => {
			let run: Run;
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 2, 0);
				run = await convert(page, umbracoApi, 'ConvertAllNC');
			});

			test('sends a total of 0', async () => {
				expect(callsTo(run, 'SetTotal').map((call) => call.args[0])).toEqual([0]);
			});
		});

		// Products' Nested Content is stored as "[]", so there's nothing to copy over the block an editor added.
		test.describe('Scenario: Nested Content stored as an empty list', () => {
			let converted: any[];
			test.beforeEach(async ({ page, umbracoApi }) => {
				const features = await createFeatures(umbracoApi);
				const type = await saveTextPage(umbracoApi, features, { withBlockList: true });
				const products = await savePage(umbracoApi, type, 'E2E Empty Products', { featuresBL: blockList([{ contentTypeKey: features.featureKey, values: { title: 'New' } }]) });
				await convert(page, umbracoApi, 'ConvertNC', [products]);
				converted = blocks(valueOf(await getPage(umbracoApi, products), 'featuresBL'));
			});

			test('keeps the block', async () => {
				expect(converted.map((block) => block.title)).toEqual(['New']);
			});
		});

		test.describe('Scenario: a published page with unpublished changes', () => {
			let run: Run;
			let display: any;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
				const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One')] }, { publish: true });
				await savePage(umbracoApi, type, 'Home', { features: [feature('One'), feature('Unfinished')] }, { existing: home });
				run = await convert(page, umbracoApi, 'ConvertAllNC');
				display = await getPage(umbracoApi, home);
			});

			test('keeps the changes unpublished', async () => {
				expect(display.variants[0].state).toBe('PublishedPendingChanges');
			});

			test('copies the items to the draft', async () => {
				expect(blocks(valueOf(display, 'featuresBL'))).toHaveLength(2);
			});

			test('converts the page and says why it isn\'t published', async () => {
				expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.converted, errorMessage: 'Saved, but not published: it has unpublished changes.' });
			});
		});

		test.describe('Scenario: one published culture with unpublished changes', () => {
			let run: Run;
			let display: any;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { cultures: true });
				const english = { features: [feature('One')] };
				const home = await savePage(umbracoApi, type, 'Home', {}, { publish: true, cultures: { 'en-US': english, 'sv-SE': { features: [feature('Ett')] } } });
				await savePage(umbracoApi, type, 'Home', {}, { existing: home, cultures: { 'en-US': english, 'sv-SE': { features: [feature('Ett'), feature('Ofärdig')] } } });
				run = await convert(page, umbracoApi, 'ConvertAllNC');
				display = await getPage(umbracoApi, home);
			});

			test('keeps the changes unpublished', async () => {
				expect(stateOf(display, 'sv-SE')).toBe('PublishedPendingChanges');
			});

			test('converts the page and says why it isn\'t published', async () => {
				expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.converted, errorMessage: 'Saved, but not published: it has unpublished changes.' });
			});
		});

		// Umbraco marks a change to a shared value on the default language only, and that one isn't published here.
		test.describe('Scenario: unpublished changes to a value all cultures share', () => {
			let run: Run;
			let before: string;
			let after: string;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { cultures: true, sharedFeatures: true });
				const home = await savePage(umbracoApi, type, 'Home', {}, { publish: ['sv-SE'], cultures: { 'sv-SE': { features: [feature('One')] } } });
				await savePage(umbracoApi, type, 'Home', {}, { existing: home, cultures: { 'sv-SE': { features: [feature('One'), feature('Unfinished')] } } });
				before = publishDateOf(await getPage(umbracoApi, home), 'sv-SE');
				run = await convert(page, umbracoApi, 'ConvertAllNC');
				after = publishDateOf(await getPage(umbracoApi, home), 'sv-SE');
			});

			test('doesn\'t publish the page', async () => {
				expect(after).toBe(before);
			});

			test('converts the page and says why it isn\'t published', async () => {
				expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.converted, errorMessage: 'Saved, but not published: it has unpublished changes.' });
			});
		});

		// Umbraco shows a page as published after only its template changed.
		test.describe('Scenario: another template picked but not published', () => {
			let run: Run;
			let live: string;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await textPageWithTemplates(umbracoApi);
				const values = { features: [feature('One')] };
				const home = await savePage(umbracoApi, type, 'Home', values, { publish: true, template: 'e2eFirst' });
				await savePage(umbracoApi, type, 'Home', values, { existing: home, template: 'e2eSecond' });
				run = await convert(page, umbracoApi, 'ConvertAllNC');
				await page.goto('/');
				live = await page.innerText('body');
			});

			test('keeps the template on the live page', async () => {
				expect(live).toBe('e2eFirst');
			});

			test('converts the page and says why it isn\'t published', async () => {
				expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.converted, errorMessage: 'Saved, but not published: it has unpublished changes.' });
			});
		});

		test.describe('Scenario: a published page with a template and nothing left to publish', () => {
			let display: any;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await textPageWithTemplates(umbracoApi);
				const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One')] }, { publish: true, template: 'e2eSecond' });
				await convert(page, umbracoApi, 'ConvertAllNC');
				display = await getPage(umbracoApi, home);
			});

			test('publishes the converted page', async () => {
				expect(display.variants[0].state).toBe('Published');
			});
		});

		// Umbraco forgets that a page has unpublished changes when a property on its document type stops varying by culture.
		for (const { change, name, items } of [
			{ change: 'a value', name: 'Home', items: ['One', 'Unfinished'] },
			{ change: 'the name', name: 'Unfinished', items: ['One'] },
		]) {
			test.describe(`Scenario: unpublished changes to ${change}, then the document type stops varying by culture`, () => {
				let run: Run;
				let display: any;
				test.beforeEach(async ({ page, umbracoApi }) => {
					const type = await textPageWithTitle(umbracoApi, false);
					const home = await savePage(umbracoApi, type, 'Home', {}, { publish: true, cultures: { 'en-US': { features: [feature('One')], title: 'Hi' } } });
					await savePage(umbracoApi, type, name, {}, { existing: home, cultures: { 'en-US': { features: items.map((item) => feature(item)), title: 'Hi' } } });
					await stopVaryingByCulture(umbracoApi, type);
					run = await convert(page, umbracoApi, 'ConvertAllNC');
					display = await getPage(umbracoApi, home);
				});

				test('keeps the changes unpublished', async () => {
					expect(display.variants[0].state).toBe('PublishedPendingChanges');
				});

				test('converts the page and says why it isn\'t published', async () => {
					expect(outcome(lineFor(run, pageLine(name)))).toEqual({ status: Status.converted, errorMessage: 'Saved, but not published: it has unpublished changes.' });
				});
			});
		}

		test.describe('Scenario: unpublished changes in one culture, then another property stops varying by culture', () => {
			let run: Run;
			let display: any;
			test.beforeEach(async ({ page, umbracoApi }) => {
				await umbracoApi.languages.createLanguage('sv-SE');
				const type = await textPageWithTitle(umbracoApi, true);
				const english = { features: [feature('One')], title: 'Hi' };
				const home = await savePage(umbracoApi, type, 'Home', {}, { publish: true, cultures: { 'en-US': english, 'sv-SE': { features: [feature('Ett')], title: 'Hej' } } });
				await savePage(umbracoApi, type, 'Home', {}, { existing: home, cultures: { 'en-US': english, 'sv-SE': { features: [feature('Ett'), feature('Ofärdig')], title: 'Hej' } } });
				await stopVaryingByCulture(umbracoApi, type, 'title');
				run = await convert(page, umbracoApi, 'ConvertAllNC');
				display = await getPage(umbracoApi, home);
			});

			test('keeps the changes unpublished', async () => {
				expect(stateOf(display, 'sv-SE')).toBe('PublishedPendingChanges');
			});

			test('converts the page and says why it isn\'t published', async () => {
				expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.converted, errorMessage: 'Saved, but not published: it has unpublished changes.' });
			});
		});

		test.describe('Scenario: an unpublished culture stays unpublished', () => {
			let display: any;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { cultures: true });
				const home = await savePage(umbracoApi, type, 'Home', {}, {
					publish: ['en-US'],
					cultures: { 'en-US': { features: [feature('One')] }, 'sv-SE': { features: [feature('Ett')] } },
				});
				await convert(page, umbracoApi, 'ConvertAllNC');
				display = await getPage(umbracoApi, home);
			});

			test('leaves sv-SE a draft', async () => {
				expect(stateOf(display, 'sv-SE')).toBe('Draft');
			});

			test('publishes en-US', async () => {
				expect(stateOf(display, 'en-US')).toBe('Published');
			});

			// en-US was published before the run too, so this shows the run did convert it.
			test('copies the en-US item', async () => {
				expect(blocks(valueOf(display, 'featuresBL', 'en-US'))).toHaveLength(1);
			});
		});

		// Publishing without a mandatory language would unpublish the whole page, so the conversion is only saved.
		test.describe('Scenario: a mandatory language isn\'t published', () => {
			let run: Run;
			let display: any;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { cultures: true });
				const home = await savePage(umbracoApi, type, 'Home', {}, {
					publish: ['en-US'],
					cultures: { 'en-US': { features: [feature('One')] }, 'sv-SE': { features: [feature('Ett')] } },
				});
				// sv-SE is made mandatory after Home went live, which Umbraco allows.
				const id = await umbracoApi.languages.getLanguageId('sv-SE');
				await umbracoApi.post(`${umbracoApi.baseUrl}${umbracoApiPath}/Language/SaveLanguage`, { id, culture: 'sv-SE', isMandatory: true, fallbackLanguageId: 1 });
				run = await convert(page, umbracoApi, 'ConvertAllNC');
				display = await getPage(umbracoApi, home);
			});

			test('keeps en-US published, with the conversion in its draft', async () => {
				expect(stateOf(display, 'en-US')).toBe('PublishedPendingChanges');
			});

			test('converts the page and says why it isn\'t published', async () => {
				expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.converted, errorMessage: "Saved, but not published: a mandatory language isn't published." });
			});
		});
	});
});

test.describe('Feature: one run, one line per page, one end', () => {
	async function threePages(umbracoApi: ApiHelpers) {
		const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
		return savePages(umbracoApi, type, ['Home', 'Products', 'Contact us'], { features: [feature('One'), feature('Two')] });
	}

	test.describe('Scenario: total sent first', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', await threePages(umbracoApi));
		});

		test('sends SetTotal(3) before any report line', async () => {
			expect({ total: callsTo(run, 'SetTotal')[0]?.args[0], first: indexOf(run, 'SetTotal') < indexOf(run, 'AddReport') }).toEqual({ total: 3, first: true });
		});
	});

	test.describe('Scenario: a page listed twice', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const home = (await threePages(umbracoApi))[0];
			run = await convert(page, umbracoApi, 'ConvertNC', [home, home]);
		});

		test('counts the page once', async () => {
			expect(callsTo(run, 'SetTotal').map((call) => call.args[0])).toEqual([1]);
		});

		test('reports one line for the page', async () => {
			expect(pageLines(run).map((line) => line.task)).toEqual([pageLine('Home')]);
		});
	});

	test.describe('Scenario: progress after each page', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', await threePages(umbracoApi));
		});

		test('sends 1, 2 and 3 to SetSubTitle', async () => {
			expect(callsTo(run, 'SetSubTitle').map((call) => call.args[0])).toEqual([1, 2, 3]);
		});
	});

	test.describe('Scenario: Done once', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', await threePages(umbracoApi));
		});

		test('sends Done exactly once', async () => {
			expect(callsTo(run, 'Done')).toHaveLength(1);
		});
	});

	test.describe('Scenario: Done last', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', await threePages(umbracoApi));
		});

		test('ends the run with Done', async () => {
			expect(run.messages.at(-1)?.target).toBe('Done');
		});
	});

	test.describe('Scenario: Done has no payload', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', (await threePages(umbracoApi)).slice(0, 1));
		});

		test('sends Done with no argument', async () => {
			expect(callsTo(run, 'Done')[0].args).toEqual([]);
		});
	});

	test.describe('Scenario: page line', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', (await threePages(umbracoApi)).slice(0, 1));
		});

		test('reports the page as converted, marked as a page line', async () => {
			const line = lineFor(run, pageLine('Home'));
			expect({ status: line?.status, isItem: line?.isItem }).toEqual({ status: Status.converted, isItem: true });
		});
	});

	test.describe('Scenario: other lines aren\'t page lines', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', (await threePages(umbracoApi)).slice(0, 1));
		});

		test('marks only the page line as a page line', async () => {
			expect(pageLines(run).map((line) => line.task)).toEqual([pageLine('Home')]);
		});
	});

	test.describe('Scenario: data type once per run', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', await threePages(umbracoApi));
		});

		test('reports the data type once', async () => {
			expect(run.reports.filter((report) => report.task === dataTypeLine)).toHaveLength(1);
		});
	});

	test.describe('Scenario: document type once per run', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', await threePages(umbracoApi));
		});

		test('reports the document type once', async () => {
			expect(run.reports.filter((report) => report.task === documentTypeLine)).toHaveLength(1);
		});
	});

	test.describe('Scenario: element type once per run', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const features = await createFeatures(umbracoApi, { links: true });
			const textPage = await saveTextPage(umbracoApi, features);
			const otherPage = await saveDocumentType(umbracoApi, 'E2E Feature List', 'e2eFeatureList', [property('features', 'Features', features.id)]);
			const pages = [await savePage(umbracoApi, textPage, 'Home', { features: [feature('One')] }), await savePage(umbracoApi, otherPage, 'Products', { features: [feature('Two')] })];
			run = await convert(page, umbracoApi, 'ConvertNC', pages);
		});

		test('reports the element type once for page types sharing it', async () => {
			expect(run.reports.filter((report) => report.task === elementTypeLine)).toHaveLength(1);
		});
	});

	test.describe('Scenario: items copied', () => {
		let titles: string[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			const [home] = await threePages(umbracoApi);
			await convert(page, umbracoApi, 'ConvertNC', [home]);
			titles = blocks(valueOf(await getPage(umbracoApi, home), 'featuresBL')).map((block) => block.title);
		});

		test('copies the two items in order', async () => {
			expect(titles).toEqual(['One', 'Two']);
		});
	});

	test.describe('Scenario: macro page line', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const [home] = await seedMacroPages(page, umbracoApi, 1, 1);
			run = await convert(page, umbracoApi, 'ConvertMacro', [home]);
		});

		test('reports the page as converted, marked as a page line', async () => {
			const line = lineFor(run, pageLine('Page 01'));
			expect({ status: line?.status, isItem: line?.isItem }).toEqual({ status: Status.converted, isItem: true });
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: nothing to copy', () => {
			let run: Run;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { withBlockList: true });
				run = await convert(page, umbracoApi, 'ConvertNC', [await savePage(umbracoApi, type, 'Products')]);
			});

			test('reports the page as skipped', async () => {
				expect(outcome(lineFor(run, pageLine('Products')))).toEqual({ status: Status.skipped, errorMessage: 'No nested content to copy' });
			});
		});

		test.describe('Scenario: no macros to convert', () => {
			let run: Run;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const { type } = await saveMacroPage(umbracoApi);
				const products = await savePage(umbracoApi, type, 'Products', { body: `<umb-rte-block data-content-udi="${udi(randomUUID())}"></umb-rte-block>` });
				run = await convert(page, umbracoApi, 'ConvertMacro', [products]);
			});

			test('reports the page as skipped', async () => {
				expect(outcome(lineFor(run, pageLine('Products')))).toEqual({ status: Status.skipped, errorMessage: 'No macros to convert' });
			});
		});

		// The block's element type is gone, so its text is no longer a known rich text property, but the macro is still in the value.
		test.describe('Scenario: a macro the conversion can\'t reach', () => {
			let run: Run;
			let body: string;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const alias = await createMacro(umbracoApi);
				const { type, richBlockKey } = await saveMacroPage(umbracoApi, { blocks: true });
				const unreachable = blockList([{ contentTypeKey: richBlockKey, values: { text: macroMarkup(alias) } }]);
				await savePage(umbracoApi, type, 'Home', { blocks: unreachable });
				const products = await savePage(umbracoApi, type, 'Products', { body: macroMarkup(alias), blocks: unreachable });
				await umbracoApi.documentTypes.ensureNameNotExists('E2E Rich Block');
				run = await convert(page, umbracoApi, 'ConvertAllMacro');
				body = JSON.stringify(valueOf(await getPage(umbracoApi, products), 'body'));
			});

			test('reports the page as failed, since it stays on the list', async () => {
				expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: macroLeft });
			});

			test('reports a page with another macro that does convert as failed too', async () => {
				expect(outcome(lineFor(run, pageLine('Products')))).toEqual({ status: Status.failed, errorMessage: macroLeft });
			});

			test('doesn\'t save that page', async () => {
				expect(body).not.toContain('umb-rte-block');
			});
		});

		test.describe('Scenario: block values only formatted differently', () => {
			let run: Run;
			let before: string;
			let after: string;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const { type, richBlockKey } = await saveMacroPage(umbracoApi, { blocks: true });
				const compactList = JSON.stringify(blockList([{ contentTypeKey: richBlockKey, values: { text: '<p>Hello</p>' } }]));
				const compactGrid = JSON.stringify(blockList([{ contentTypeKey: richBlockKey, values: { text: '<p>Hello</p>' } }], 'Umbraco.BlockGrid'));
				const products = await savePage(umbracoApi, type, 'E2E Pretty Products', { blocks: compactList, grid: compactGrid });
				before = updateDate(await getPage(umbracoApi, products));
				await page.waitForTimeout(1500); // the last-edited date has a resolution of one second
				run = await convert(page, umbracoApi, 'ConvertMacro', [products]);
				after = updateDate(await getPage(umbracoApi, products));
			});

			test('reports the page as skipped', async () => {
				expect(outcome(lineFor(run, pageLine('E2E Pretty Products')))).toEqual({ status: Status.skipped, errorMessage: 'No macros to convert' });
			});

			test('leaves the last-edited date as it was', async () => {
				expect(after).toBe(before);
			});
		});

		test.describe('Scenario: skipped pages aren\'t saved', () => {
			let before: string;
			let after: string;
			test.beforeEach(async ({ page, umbracoApi }) => {
				const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi), { withBlockList: true });
				const products = await savePage(umbracoApi, type, 'Products');
				before = updateDate(await getPage(umbracoApi, products));
				await page.waitForTimeout(1500); // the last-edited date has a resolution of one second
				await convert(page, umbracoApi, 'ConvertNC', [products]);
				after = updateDate(await getPage(umbracoApi, products));
			});

			test('leaves the last-edited date as it was', async () => {
				expect(after).toBe(before);
			});
		});
	});
});

test.describe('Feature: a failed page doesn\'t stop the run', () => {
	async function homeWithOldFeature(umbracoApi: ApiHelpers) {
		const features = await createFeatures(umbracoApi, { oldFeature: true });
		const type = await saveTextPage(umbracoApi, features);
		const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One'), oldFeature('Gone')] });
		await removeOldFeatureType(umbracoApi, features);
		return home;
	}

	async function textPageType(umbracoApi: ApiHelpers) {
		return saveTextPage(umbracoApi, await createFeatures(umbracoApi));
	}

	// Saves "Home" with an item whose "links" is text, then makes "links" Nested Content, as changing a property's
	// data type does: the saved text stays, and copying the item fails on it. With faqs, Home also has an FAQ that copies.
	async function homeWithUnreadableItem(umbracoApi: ApiHelpers, options: { faqs?: boolean } = {}) {
		const title = property('title', 'Title', -88);
		const features: Features = {
			featureKey: (await saveDocumentType(umbracoApi, 'E2E Feature', 'e2eFeature', [title, property('links', 'Links', -88, 1)], { isElement: true })).key,
			id: await saveNestedContent(umbracoApi, 'E2E Features', ['e2eFeature']),
		};
		if (options.faqs)
			features.faqKey = (await saveDocumentType(umbracoApi, 'E2E FAQ', 'e2eFaq', [property('question', 'Question', -88)], { isElement: true })).key;
		const type = await saveTextPage(umbracoApi, features, options.faqs ? { faqs: await saveNestedContent(umbracoApi, 'E2E FAQs', ['e2eFaq']) } : {});
		const home = await savePage(umbracoApi, type, 'Home', { features: [feature('One', { links: 'not a list' })], ...(options.faqs ? { faqs: [faq('Why?')] } : {}) });
		await umbracoApi.documentTypes.ensureNameNotExists('E2E Feature');
		await saveDocumentType(umbracoApi, 'E2E Link', 'e2eLink', [property('url', 'Url', -88)], { isElement: true });
		await saveDocumentType(umbracoApi, 'E2E Feature', 'e2eFeature', [title, property('links', 'Links', await saveNestedContent(umbracoApi, 'E2E Links', ['e2eLink']), 1)], { isElement: true });
		return home;
	}

	async function failingPages(umbracoApi: ApiHelpers) {
		const type = await saveFailingTextPage(umbracoApi, await createFeatures(umbracoApi));
		return savePages(umbracoApi, type, ['Home', 'Products'], { features: [feature('One')] });
	}

	test.describe('Scenario: missing element type', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', [await homeWithOldFeature(umbracoApi)]);
		});

		test('fails the page and names the element type', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: `Element type 'e2eOldFeature' not found. ${checkLogs}` });
		});
	});

	test.describe('Scenario: not saved when an element type is missing', () => {
		let copied: any[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			const home = await homeWithOldFeature(umbracoApi);
			await convert(page, umbracoApi, 'ConvertNC', [home]);
			copied = blocks(valueOf(await getPage(umbracoApi, home), 'featuresBL'));
		});

		test('leaves featuresBL empty', async () => {
			expect(copied).toHaveLength(0);
		});
	});

	test.describe('Scenario: save cancelled', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await textPageType(umbracoApi);
			run = await convert(page, umbracoApi, 'ConvertNC', [await savePage(umbracoApi, type, 'E2E Cancel', { features: [feature('One')] })]);
		});

		test('fails the page', async () => {
			expect(outcome(lineFor(run, pageLine('E2E Cancel')))).toEqual({ status: Status.failed, errorMessage: 'A save handler on the site cancelled the save.' });
		});
	});

	test.describe('Scenario: save throws', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await textPageType(umbracoApi);
			run = await convert(page, umbracoApi, 'ConvertNC', [await savePage(umbracoApi, type, 'E2E Throw', { features: [feature('One')] })]);
		});

		test('fails the page', async () => {
			expect(outcome(lineFor(run, pageLine('E2E Throw')))).toEqual({ status: Status.failed, errorMessage: checkLogs });
		});
	});

	test.describe('Scenario: a Nested Content property fails', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', [await homeWithUnreadableItem(umbracoApi)]);
		});

		test('fails the page and names the property', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: `Property 'Features' wasn't converted. ${checkLogs}` });
		});
	});

	test.describe('Scenario: not saved when a property fails', () => {
		let copied: any[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			const home = await homeWithUnreadableItem(umbracoApi, { faqs: true });
			await convert(page, umbracoApi, 'ConvertNC', [home]);
			copied = blocks(valueOf(await getPage(umbracoApi, home), 'faqsBL'));
		});

		test('leaves faqsBL empty', async () => {
			expect(copied).toHaveLength(0);
		});
	});

	test.describe('Scenario: other lines stay as they were', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await textPageType(umbracoApi);
			run = await convert(page, umbracoApi, 'ConvertNC', [await savePage(umbracoApi, type, 'E2E Cancel', { features: [feature('One')] })]);
		});

		test('keeps the data type line converted', async () => {
			expect(lineFor(run, dataTypeLine)?.status).toBe(Status.converted);
		});
	});

	test.describe('Scenario: the next page still converts', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await textPageType(umbracoApi);
			run = await convert(page, umbracoApi, 'ConvertNC', await savePages(umbracoApi, type, ['E2E Cancel', 'Home'], { features: [feature('One')] }));
		});

		test('converts the page after the failed one', async () => {
			expect(lineFor(run, pageLine('Home'))?.status).toBe(Status.converted);
		});
	});

	test.describe('Scenario: a failed page shows as not converted', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await convert(page, umbracoApi, 'ConvertNC', [await homeWithOldFeature(umbracoApi)]);
			list = await ncList(umbracoApi);
		});

		test('shows the page as not converted', async () => {
			expect(isConverted(list, 'Home')).toBe(false);
		});
	});

	test.describe('Scenario: the run still answers 200', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', [await homeWithOldFeature(umbracoApi)]);
		});

		test('answers 200', async () => {
			expect(run.status).toBe(200);
		});
	});

	test.describe('Scenario: document type fails', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', (await failingPages(umbracoApi)).slice(0, 1));
		});

		test('fails the document type line', async () => {
			expect(lineFor(run, documentTypeLine)?.status).toBe(Status.failed);
		});
	});

	test.describe('Scenario: data type fails', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi, { dataTypeName: 'E2E Throw Features' }));
			run = await convert(page, umbracoApi, 'ConvertNC', [await savePage(umbracoApi, type, 'Home', { features: [feature('One')] })]);
		});

		test('fails the data type line', async () => {
			expect(outcome(lineFor(run, "Converting 'E2E Throw Features' to Block list"))).toEqual({ status: Status.failed, errorMessage: checkLogs });
		});

		test('sends the data type line before the page line', async () => {
			const tasks = run.reports.map((report) => report.task);
			const dataTypeIndex = tasks.indexOf("Converting 'E2E Throw Features' to Block list");
			expect(dataTypeIndex).toBeGreaterThanOrEqual(0);
			expect(dataTypeIndex).toBeLessThan(tasks.indexOf(pageLine('Home')));
		});
	});

	test.describe('Scenario: a step throws', () => {
		let run: Run;
		let pages: Content[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi, { dataTypeName: 'E2E Vanish Features' }));
			pages = await savePages(umbracoApi, type, ['Home', 'Products'], { features: [feature('One')] });
			run = await convert(page, umbracoApi, 'ConvertNC', pages);
		});

		test('fails the page and names the document type', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: `Document type 'E2E Text Page' wasn't converted. ${checkLogs}` });
		});

		test('stops the run before the later page', async () => {
			expect(lineFor(run, pageLine('Products'))).toBeUndefined();
		});

		test('answers 200 and sends Done once', async () => {
			expect([run.status, callsTo(run, 'Done').length]).toEqual([200, 1]);
		});
	});

	test.describe('Scenario: data type save is cancelled', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi, { dataTypeName: 'E2E Cancel Features' }));
			run = await convert(page, umbracoApi, 'ConvertNC', [await savePage(umbracoApi, type, 'Home', { features: [feature('One')] })]);
		});

		test('fails the data type line', async () => {
			expect(outcome(lineFor(run, "Converting 'E2E Cancel Features' to Block list"))).toEqual({ status: Status.failed, errorMessage: checkLogs });
		});

		test('sends the data type line before the page line', async () => {
			const tasks = run.reports.map((report) => report.task);
			const dataTypeIndex = tasks.indexOf("Converting 'E2E Cancel Features' to Block list");
			expect(dataTypeIndex).toBeGreaterThanOrEqual(0);
			expect(dataTypeIndex).toBeLessThan(tasks.indexOf(pageLine('Home')));
		});

		test('fails the page and names the document type', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: `Document type 'E2E Text Page' wasn't converted. ${checkLogs}` });
		});
	});

	test.describe('Scenario: the run answers 200 when a document type fails', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', (await failingPages(umbracoApi)).slice(0, 1));
		});

		test('answers 200', async () => {
			expect(run.status).toBe(200);
		});
	});

	test.describe('Scenario: the page names its document type', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', (await failingPages(umbracoApi)).slice(0, 1));
		});

		test('fails the page and names the document type', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: `Document type 'E2E Text Page' wasn't converted. ${checkLogs}` });
		});
	});

	test.describe('Scenario: later pages aren\'t converted', () => {
		let copied: any[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			const pages = await failingPages(umbracoApi);
			await convert(page, umbracoApi, 'ConvertNC', pages);
			copied = blocks(valueOf(await getPage(umbracoApi, pages[1]), 'featuresBL'));
		});

		test('leaves the later page\'s featuresBL empty', async () => {
			expect(copied).toHaveLength(0);
		});
	});

	test.describe('Scenario: later pages aren\'t counted', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', await failingPages(umbracoApi));
		});

		test('has no page line for the later page', async () => {
			expect(lineFor(run, pageLine('Products'))).toBeUndefined();
		});
	});

	test.describe('Scenario: macro page save cancelled', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			const { type } = await saveMacroPage(umbracoApi);
			run = await convert(page, umbracoApi, 'ConvertMacro', [await savePage(umbracoApi, type, 'E2E Cancel', { body: macroMarkup(alias) })]);
		});

		test('fails the page', async () => {
			expect(outcome(lineFor(run, pageLine('E2E Cancel')))).toEqual({ status: Status.failed, errorMessage: 'A save handler on the site cancelled the save.' });
		});
	});

	test.describe('Scenario: macro deleted', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const { type } = await saveMacroPage(umbracoApi);
			run = await convert(page, umbracoApi, 'ConvertMacro', [await savePage(umbracoApi, type, 'Home', { body: macroMarkup('e2eGone') })]);
		});

		test('fails the page', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: macroFailed });
		});
	});

	test.describe('Scenario: macro holder with no alias', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const { type } = await saveMacroPage(umbracoApi);
			run = await convert(page, umbracoApi, 'ConvertMacro', [await savePage(umbracoApi, type, 'Home', { body: '<div class="umb-macro-holder mceNonEditable"><!-- left over --></div>' })]);
		});

		test('fails the page', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: macroFailed });
		});
	});

	test.describe('Scenario: rich text data type save cancelled', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			const richText = await umbracoApi.dataTypes.save({ action: 'saveNew', id: 0, parentId: -1, name: 'E2E Cancel Rich Text', selectedEditor: 'Umbraco.TinyMCE', preValues: [] });
			const { type } = await saveMacroPage(umbracoApi, { richText: richText.id });
			run = await convert(page, umbracoApi, 'ConvertMacro', [await savePage(umbracoApi, type, 'Home', { body: macroMarkup(alias) })]);
		});

		test('fails the page', async () => {
			expect(outcome(lineFor(run, pageLine('Home')))).toEqual({ status: Status.failed, errorMessage: macroFailed });
		});
	});

	test.describe('Scenario: not saved when a macro fails', () => {
		let alias: string;
		let body: string;
		test.beforeEach(async ({ page, umbracoApi }) => {
			alias = await createMacro(umbracoApi);
			const { type } = await saveMacroPage(umbracoApi);
			const home = await savePage(umbracoApi, type, 'Home', { body: macroMarkup(alias) + macroMarkup('e2eGone') });
			await convert(page, umbracoApi, 'ConvertMacro', [home]);
			body = JSON.stringify(valueOf(await getPage(umbracoApi, home), 'body'));
		});

		test('keeps the macro that converted', async () => {
			expect(body).toContain(alias);
		});

		test('adds no block to the body', async () => {
			expect(body).not.toContain('umb-rte-block');
		});
	});

	test.describe('Scenario: Done after a document type fails', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', (await failingPages(umbracoApi)).slice(0, 1));
		});

		test('sends Done once', async () => {
			expect(callsTo(run, 'Done')).toHaveLength(1);
		});
	});

	test.describe('Scenario: later pages stay listed', () => {
		let list: any;
		test.beforeEach(async ({ page, umbracoApi }) => {
			await convert(page, umbracoApi, 'ConvertNC', await failingPages(umbracoApi));
			list = await ncList(umbracoApi);
		});

		test('shows the later page as not converted', async () => {
			expect(isConverted(list, 'Products')).toBe(false);
		});
	});
});

test.describe('Feature: counts and Convert all on the dashboard', () => {
	test.describe('Scenario: Content count', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 3);
			await openDashboard(page);
		});

		test('starts the description with the count', async ({ page }) => {
			await expect(description(contentBox(page))).toHaveText(/^3 of 16 pages still need converting\./);
		});
	});

	test.describe('Scenario: Macros count', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 8, 5);
			await openDashboard(page);
		});

		test('starts the description with the count', async ({ page }) => {
			await expect(description(macrosBox(page))).toHaveText(/^5 of 8 pages still have macros\./);
		});
	});

	test.describe('Scenario: Convert all on Content', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 1, 1);
			await openDashboard(page);
		});

		test('shows a Convert all button', async ({ page }) => {
			await expect(contentBox(page).getByRole('button', { name: 'Convert all' })).toBeVisible();
		});

		test('shows the Convert all button whole, on one line', async ({ page }) => {
			await expect(oneLine(contentBox(page).getByRole('button', { name: 'Convert all' }))).resolves.toBe(true);
		});
	});

	test.describe('Scenario: lists still loading', () => {
		let release: () => void;

		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 3, 1);
			const gate = new Promise<void>((resolve) => { release = resolve; });
			await page.route(/\/AutoBlockListApi\/GetAllContentWithNC/, async (route: Route) => {
				await gate;
				await route.continue();
			});
			const counts = page.waitForResponse(/\/AutoBlockListApi\/GetNCCounts/);
			await page.goto(dashboard);
			await counts;
			await expect(contentBox(page).locator('.umb-load-indicator')).toHaveCount(1);
		});

		test.afterEach(() => release());

		test('hides Convert all on Content while the list loads', async ({ page }) => {
			await expect(description(contentBox(page))).not.toHaveText(/still need converting/);
			await expect(contentBox(page).getByRole('button', { name: 'Convert all' })).toHaveCount(0);
		});

		test('shows Convert all and the count once the list has loaded', async ({ page }) => {
			release();
			await expect(contentBox(page).getByRole('button', { name: 'Convert all' })).toBeVisible();
			await expect(description(contentBox(page))).toHaveText(/^1 of 3 pages still need converting\./);
		});
	});

	test.describe('Scenario: Convert all on Macros', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 1, 1);
			await openDashboard(page);
		});

		test('shows a Convert all button', async ({ page }) => {
			await expect(macrosBox(page).getByRole('button', { name: 'Convert all' })).toBeVisible();
		});

		test('shows the Convert all button whole, on one line', async ({ page }) => {
			await expect(oneLine(macrosBox(page).getByRole('button', { name: 'Convert all' }))).resolves.toBe(true);
		});
	});

	test.describe('Scenario: not converted rows first', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 1);
			await openDashboard(page);
		});

		test('lists the page that isn\'t converted first', async ({ page }) => {
			await expect(rows(contentBox(page)).first()).toContainText('Page 16');
		});
	});

	test.describe('Scenario: next page', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 16);
			await openDashboard(page);
			await contentBox(page).getByRole('button', { name: 'Next' }).click();
		});

		test('lists one page', async ({ page }) => {
			await expect(rows(contentBox(page))).toHaveCount(1);
		});
	});

	test.describe('Scenario: selected Convert as today', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 1, 1);
			await openDashboard(page);
			await rows(contentBox(page)).first().click();
			await contentBox(page).getByRole('button', { name: 'Convert', exact: true }).click();
		});

		test('opens the existing confirm dialog', async ({ page }) => {
			await expect(page.locator('.umb-overlay')).toContainText('Create data types associated with this document type.');
		});
	});

	test.describe('Scenario: coming back starts on page 1', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 16, 16);
			await openDashboard(page);
			await contentBox(page).getByRole('button', { name: 'Next' }).click();
			await page.goto('/umbraco#/settings');
			await openDashboard(page);
		});

		test('shows page 1', async ({ page }) => {
			await expect(rows(contentBox(page))).toHaveCount(15);
		});
	});

	test.describe('Scenario: coming back clears the selection', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 1, 1);
			await openDashboard(page);
			await rows(contentBox(page)).first().click();
			await page.goto('/umbraco#/settings');
			await openDashboard(page);
		});

		test('selects no row', async ({ page }) => {
			await expect(rows(contentBox(page)).and(page.locator('.-selected'))).toHaveCount(0);
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: every page converted', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 2, 0);
				await openDashboard(page);
			});

			test('says every page is converted', async ({ page }) => {
				await expect(description(contentBox(page))).toHaveText(/^Every page is converted\./);
			});
		});

		test.describe('Scenario: no Convert all when nothing\'s left', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 2, 0);
				await openDashboard(page);
			});

			test('shows no Convert all button', async ({ page }) => {
				await expect(contentBox(page).getByRole('button', { name: 'Convert all' })).toHaveCount(0);
			});
		});

		test.describe('Scenario: no Nested Content at all', () => {
			test.beforeEach(async ({ page }) => {
				await openDashboard(page);
			});

			test('shows the empty state', async ({ page }) => {
				await expect(contentBox(page)).toContainText('There are no nested contents that needs to be converted.');
			});
		});

		test.describe('Scenario: a page of the list fails to load stops the indicator', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 16, 16);
				await page.route(/GetAllContentWithNC\?page=2/, (route) => route.fulfill({ status: 500, body: '{}' }));
				await openDashboard(page);
				await contentBox(page).getByRole('button', { name: 'Next' }).click();
			});

			test('hides the load indicator', async ({ page }) => {
				await expect(contentBox(page).locator('.umb-load-indicator')).toHaveCount(0);
			});
		});

		test.describe('Scenario: the rows shown stay', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 16, 16);
				await page.route(/GetAllContentWithNC\?page=2/, (route) => route.fulfill({ status: 500, body: '{}' }));
				await openDashboard(page);
				await contentBox(page).getByRole('button', { name: 'Next' }).click();
			});

			test('keeps page 1\'s rows', async ({ page }) => {
				await expect(rows(contentBox(page))).toHaveCount(15);
			});
		});

		test.describe('Scenario: error notification', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedMacroPages(page, umbracoApi, 16, 16);
				await page.route(/GetAllContentWithTinyMce\?page=2/, (route) => route.fulfill({ status: 500, body: '{}' }));
				await openDashboard(page);
				await macrosBox(page).getByRole('button', { name: 'Next' }).click();
			});

			test('shows the load error', async ({ page }) => {
				await expect(notifications(page)).toContainText(loadFailed);
			});
		});

		test.describe('Scenario: one list fails to load', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 2, 2);
				await page.route(/GetAllContentWithTinyMce\?page=1/, (route) => route.fulfill({ status: 500, body: '{}' }));
				await openDashboard(page);
			});

			test('still lists the other box\'s pages', async ({ page }) => {
				await expect(rows(contentBox(page))).toHaveCount(2);
			});
		});
	});
});

test.describe('Feature: confirm Convert all', () => {
	const dialog = (page: Page) => page.locator('.umb-overlay');

	test.describe('Scenario: Content title', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 3, 3);
			await openDashboard(page);
			await contentBox(page).getByRole('button', { name: 'Convert all' }).click();
		});

		test('opens a dialog titled Convert all pages', async ({ page }) => {
			await expect(overlayTitle(page)).toHaveText('Convert all pages');
		});
	});

	test.describe('Scenario: Content count', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 3, 3);
			await openDashboard(page);
			await contentBox(page).getByRole('button', { name: 'Convert all' }).click();
		});

		test('says how many pages it converts', async ({ page }) => {
			await expect(dialog(page)).toContainText('This converts the 3 pages that still need converting, one at a time. Pages already converted are left as they are.');
		});
	});

	test.describe('Scenario: Macros title', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 5, 5);
			await openDashboard(page);
			await macrosBox(page).getByRole('button', { name: 'Convert all' }).click();
		});

		test('opens a dialog titled Convert all macros', async ({ page }) => {
			await expect(overlayTitle(page)).toHaveText('Convert all macros');
		});
	});

	test.describe('Scenario: Macros count', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 5, 5);
			await openDashboard(page);
			await macrosBox(page).getByRole('button', { name: 'Convert all' }).click();
		});

		test('says how many pages it converts', async ({ page }) => {
			await expect(dialog(page)).toContainText('This converts the 5 pages that still have macros, one at a time.');
		});
	});

	test.describe('Scenario: Confirm starts the run', () => {
		let posted: string[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedTextPages(page, umbracoApi, 3, 3);
			posted = trackConvertRequests(page);
			await convertAllInDashboard(page);
			await waitForReport(page);
		});

		test('posts ConvertAllNC', async () => {
			expect(posted.map((url) => url.split('/').pop())).toEqual(['ConvertAllNC']);
		});
	});

	test.describe('Scenario: Confirm starts the macro run', () => {
		let posted: string[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			await seedMacroPages(page, umbracoApi, 5, 5);
			posted = trackConvertRequests(page);
			await convertAllInDashboard(page, macrosBox);
			await waitForReport(page);
		});

		test('posts ConvertAllMacro', async () => {
			expect(posted.map((url) => url.split('/').pop())).toEqual(['ConvertAllMacro']);
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: Cancel closes the dialog', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 3, 3);
				await openDashboard(page);
				await contentBox(page).getByRole('button', { name: 'Convert all' }).click();
				await dialog(page).getByRole('button', { name: 'Cancel' }).click();
			});

			test('closes the dialog', async ({ page }) => {
				await expect(dialog(page)).toHaveCount(0);
			});
		});

		test.describe('Scenario: Cancel converts nothing', () => {
			let posted: string[];
			test.beforeEach(async ({ page, umbracoApi }) => {
				await seedTextPages(page, umbracoApi, 3, 3);
				posted = trackConvertRequests(page);
				await openDashboard(page);
				await contentBox(page).getByRole('button', { name: 'Convert all' }).click();
				await dialog(page).getByRole('button', { name: 'Cancel' }).click();
			});

			test('posts no convert request', async () => {
				expect(posted).toHaveLength(0);
			});
		});
	});
});

test.describe('Feature: follow the run and read the report', () => {
	// Home converts, Products has nothing to copy, and one of Contact us's items uses a missing element type.
	async function threeOutcomes(umbracoApi: ApiHelpers, extraFailing: string[] = []) {
		const features = await createFeatures(umbracoApi, { oldFeature: true });
		const type = await saveTextPage(umbracoApi, features);
		await savePage(umbracoApi, type, 'Home', { features: [feature('One')] });
		await savePage(umbracoApi, type, 'Products');
		for (const name of ['Contact us', ...extraFailing])
			await savePage(umbracoApi, type, name, { features: [oldFeature('Gone')] });
		await removeOldFeatureType(umbracoApi, features);
	}

	test.describe('Scenario: title while running', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await page.routeWebSocket(/\/umbraco\/AutoBlockList\/SyncHub/, (ws) => {
				const server = ws.connectToServer();
				let held = false;
				server.onMessage((message) => {
					if (held)
						return;
					ws.send(message);
					if (typeof message === 'string' && message.includes('"target":"SetTitle"') && message.includes('Home'))
						held = true;
				});
			});
			await convertAllInDashboard(page);
		});

		test('titles the overlay with the page being converted', async ({ page }) => {
			await expect(overlayTitle(page)).toHaveText("Converting 'Home'");
		});
	});

	test.describe('Scenario: progress', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await page.routeWebSocket(/\/umbraco\/AutoBlockList\/SyncHub/, (ws) => {
				const server = ws.connectToServer();
				let held = false;
				server.onMessage((message) => {
					if (held)
						return;
					ws.send(message);
					if (typeof message === 'string' && message.includes('"target":"SetSubTitle"'))
						held = true;
				});
			});
			await convertAllInDashboard(page);
		});

		test('says 1 of 3 converted', async ({ page }) => {
			await expect(overlaySubtitle(page)).toHaveText('1 of 3 converted');
		});
	});

	test.describe('Scenario: progress for selected pages', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await page.routeWebSocket(/\/umbraco\/AutoBlockList\/SyncHub/, (ws) => {
				const server = ws.connectToServer();
				let held = false;
				server.onMessage((message) => {
					if (held)
						return;
					ws.send(message);
					if (typeof message === 'string' && message.includes('"target":"SetSubTitle"'))
						held = true;
				});
			});
			await selectAndConvert(page, ['Home', 'Products']);
		});

		test('says 1 of 2 converted', async ({ page }) => {
			await expect(overlaySubtitle(page)).toHaveText('1 of 2 converted');
		});
	});

	test.describe('Scenario: can\'t close early', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await page.routeWebSocket(/\/umbraco\/AutoBlockList\/SyncHub/, (ws) => {
				const server = ws.connectToServer();
				server.onMessage((message) => {
					if (typeof message === 'string' && message.includes('"target":"Done"'))
						return;
					ws.send(message);
				});
			});
			await convertAllInDashboard(page);
			await converting(page).waitFor();
			await page.keyboard.press('Escape');
			await page.locator('.umb-overlay-backdrop').click({ position: { x: 5, y: 5 }, force: true });
		});

		test('keeps the overlay open', async ({ page }) => {
			await expect(converting(page)).toBeVisible();
		});
	});

	test.describe('Scenario: report title', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await convertAllInDashboard(page);
			await waitForReport(page);
		});

		test('titles the report with how many pages are done', async ({ page }) => {
			await expect(page.locator('.umb-overlay-header')).toContainText(/Conversion report\s*3 of 3 done/);
		});
	});

	test.describe('Scenario: counts', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await convertAllInDashboard(page);
			await waitForReport(page);
		});

		test('counts the page lines by status', async ({ page }) => {
			await expect(reportCounts(page)).toHaveText(/1 converted.*1 skipped.*1 failed/s);
		});
	});

	test.describe('Scenario: failed first', () => {
		let tasks: string[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await convertAllInDashboard(page);
			tasks = await reportTasks(page);
		});

		test('lists the failed line, then the skipped line, then the rest', async () => {
			expect(tasks.slice(0, 2)).toEqual([pageLine('Contact us'), pageLine('Products')]);
		});

		test('keeps the converted lines in the order they came, step lines before their page line', async () => {
			expect(tasks.slice(2).at(-1)).toBe(pageLine('Home'));
		});
	});

	test.describe('Scenario: error notification', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi, ['About us']);
			await convertAllInDashboard(page);
			await waitForReport(page);
		});

		test('says how many pages failed', async ({ page }) => {
			await expect(notifications(page)).toContainText('2 pages failed to convert. See the report.');
		});
	});

	test.describe('Scenario: success notification', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await selectAndConvert(page, ['Home']);
			await waitForReport(page);
		});

		test('says everything converted', async ({ page }) => {
			await expect(notifications(page)).toContainText('successfully converted everything.');
		});
	});

	test.describe('Scenario: no counts for Remove all', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await createFeatures(umbracoApi);
			await openDashboard(page);
			await page.locator('.umb-box').filter({ hasText: 'Removal - Nested Content' }).getByRole('button', { name: 'Remove all' }).click();
			await confirmButton(page).click();
			await waitForReport(page);
		});

		test('shows no counts', async ({ page }) => {
			await expect(reportCounts(page)).toHaveCount(0);
		});
	});

	test.describe('Scenario: Confirm closes the overlay', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await convertAllInDashboard(page);
			await waitForReport(page);
			await confirmButton(page).click();
		});

		test('closes the overlay', async ({ page }) => {
			await expect(converting(page)).toHaveCount(0);
		});
	});

	test.describe('Scenario: the list reloads', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await convertAllInDashboard(page);
			await waitForReport(page);
			await confirmButton(page).click();
		});

		test('shows Home as converted', async ({ page }) => {
			await expect(rows(contentBox(page)).filter({ hasText: 'Home' }).locator('.umb-icon[icon="icon-check color-green"]')).toHaveCount(1);
		});
	});

	// The copied block holds the macro, so Home is a macro page from then on.
	test.describe('Scenario: the macro list reloads after converting selected Nested Content', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			const alias = await createMacro(umbracoApi);
			await saveDocumentType(umbracoApi, 'E2E Rich Block', 'e2eRichBlock', [property('text', 'Text', -87)], { isElement: true });
			const type = await saveDocumentType(umbracoApi, 'E2E Text Page', 'e2eTextPage', [property('features', 'Features', await saveNestedContent(umbracoApi, 'E2E Features', ['e2eRichBlock']))]);
			await savePage(umbracoApi, type, 'Home', { features: [{ key: randomUUID(), name: 'One', ncContentTypeAlias: 'e2eRichBlock', text: macroMarkup(alias) }] });
			await selectAndConvert(page, ['Home']);
			await waitForReport(page);
			await confirmButton(page).click();
		});

		test('lists the page the count includes', async ({ page }) => {
			await expect(description(macrosBox(page))).toHaveText(/^1 of 1 pages still have macros\./);
			await expect(rows(macrosBox(page))).toHaveCount(1);
		});
	});

	test.describe('Scenario: the counts reload', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threeOutcomes(umbracoApi);
			await convertAllInDashboard(page);
			await waitForReport(page);
			await confirmButton(page).click();
		});

		test('counts what\'s left', async ({ page }) => {
			await expect(description(contentBox(page))).toHaveText(/^1 of 3 pages still need converting\./);
		});
	});

	test.describe('Sad path', () => {
		test.describe('Scenario: Confirm waits', () => {
			test.beforeEach(async ({ page, umbracoApi }) => {
				await threeOutcomes(umbracoApi);
				await page.routeWebSocket(/\/umbraco\/AutoBlockList\/SyncHub/, (ws) => {
					const server = ws.connectToServer();
					server.onMessage((message) => {
						if (typeof message === 'string' && message.includes('"target":"Done"'))
							return;
						ws.send(message);
					});
				});
				await convertAllInDashboard(page);
				await converting(page).waitFor();
			});

			test('disables Confirm', async ({ page }) => {
				await expect(confirmButton(page)).toBeDisabled();
			});
		});
	});
});

test.describe('Feature: every run ends', () => {
	async function threePages(umbracoApi: ApiHelpers) {
		const type = await saveTextPage(umbracoApi, await createFeatures(umbracoApi));
		await savePages(umbracoApi, type, ['Home', 'Products', 'Contact us'], { features: [feature('One')] });
	}

	async function removeAllNestedContent(page: Page) {
		await openDashboard(page);
		await page.locator('.umb-box').filter({ hasText: 'Removal - Nested Content' }).getByRole('button', { name: 'Remove all' }).click();
		await confirmButton(page).click();
		await waitForReport(page);
	}

	test.describe('Scenario: Remove all ends in the report', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			test.setTimeout(120_000);
			await threePages(umbracoApi);
			await removeAllNestedContent(page);
		});

		test('shows the report with the removal line', async ({ page }) => {
			await expect(reportRows(page).first()).toContainText('Removing nested content data type');
		});

		test('keeps its own notification', async ({ page }) => {
			await expect(notifications(page)).toContainText('successfully removed all nested content');
		});
	});

	test.describe('Scenario: refused request ends the run', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await failRunRequest(page, 400);
			await convertAllInDashboard(page);
		});

		test('shows the report',async ({ page }) => {
			await expect(reportRows(page).first()).toBeVisible();
		});
	});

	test.describe('Scenario: refused request says why', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await failRunRequest(page, 400);
			await convertAllInDashboard(page);
		});

		test('puts the stopped line first, with the server error', async ({ page }) => {
			await expect(reportRows(page).first()).toContainText(/The conversion stopped before it finished\s*The server returned an error\. Pages not listed here weren't converted\. Check logs for further details/);
		});
	});

	test.describe('Scenario: stopped notification', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await failRunRequest(page, 400);
			await convertAllInDashboard(page);
			await waitForReport(page);
		});

		test('says the conversion stopped', async ({ page }) => {
			await expect(notifications(page)).toContainText('The conversion stopped before it finished. See the report.');
		});
	});

	test.describe('Scenario: connection lost ends the run', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			test.setTimeout(120_000);
			await threePages(umbracoApi);
			await loseHubAfterFirst(page, 'SetSubTitle');
			await convertAllInDashboard(page);
		});

		test('shows the report', async ({ page }) => {
			await expect(reportRows(page).first()).toBeVisible({ timeout: 90_000 });
		});
	});

	test.describe('Scenario: connection lost says why', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			test.setTimeout(120_000);
			await threePages(umbracoApi);
			await loseHubAfterFirst(page, 'SetSubTitle');
			await convertAllInDashboard(page);
			await reportRows(page).first().waitFor({ timeout: 90_000 });
		});

		test('puts the lost connection first, and says the run may go on', async ({ page }) => {
			await expect(reportRows(page).first()).toContainText(/The connection to the server was lost\s*The conversion may still be running\. Reload the dashboard to see what's left before you start again\./);
		});

		test('says so in the notification', async ({ page }) => {
			await expect(notifications(page)).toContainText('The connection to the server was lost. See the report.');
		});
	});

	test.describe('Scenario: proxy drops the request', () => {
		let tasks: string[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await dropConvertRequest(page, 502);
			await convertAllInDashboard(page);
			tasks = await reportTasks(page);
		});

		test('shows the report without the stopped or lost line', async () => {
			expect(tasks.filter((task) => task === stoppedLine || task === lostLine)).toEqual([]);
		});
	});

	test.describe('Scenario: can\'t connect', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await refuseHub(page);
			await convertAllInDashboard(page);
		});

		test('says it couldn\'t connect', async ({ page }) => {
			await expect(converting(page)).toContainText("Couldn't connect to the server to follow the conversion. Nothing was converted.");
		});
	});

	test.describe('Scenario: can\'t connect sends nothing', () => {
		let posted: string[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await refuseHub(page);
			posted = trackConvertRequests(page);
			await convertAllInDashboard(page);
			await converting(page).getByText("Couldn't connect").waitFor();
		});

		test('posts no convert request', async () => {
			expect(posted).toHaveLength(0);
		});
	});

	test.describe('Scenario: can\'t connect can close', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await refuseHub(page);
			await convertAllInDashboard(page);
		});

		test('offers Close', async ({ page }) => {
			await expect(page.locator('.umb-overlay').getByRole('button', { name: 'Close' })).toBeVisible();
		});
	});

	test.describe('Scenario: refused Remove all', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await failRunRequest(page, 400);
			await removeAllNestedContent(page);
		});

		test('puts the stopped line first, about the removal', async ({ page }) => {
			await expect(reportRows(page).first()).toContainText(/The removal stopped before it finished\s*The server returned an error\. Items not listed here weren't removed\. Check logs for further details/);
		});

		test('says so in the notification', async ({ page }) => {
			await expect(notifications(page)).toContainText('The removal stopped before it finished. See the report.');
		});
	});

	test.describe('Scenario: Remove all can\'t read what to remove', () => {
		test.beforeEach(async ({ page }) => {
			await page.route(/\/AutoBlockListApi\/RemoveAll/, (route) => route.continue({ headers: { ...route.request().headers(), 'x-e2e-fail-read': 'true' } }));
		});

		for (const [route, task] of [['RemoveAllMacro', 'Removing macros'], ['RemoveAllNC', 'Removing nested content data types']])
			test(`${route} sends a failed line, then Done`, async ({ page, umbracoApi }) => {
				const run = await convert(page, umbracoApi, route);
				expect(run.messages).toEqual([
					{ target: 'AddReport', args: [{ task, status: Status.failed, errorMessage: checkLogs, isItem: false }] },
					{ target: 'Done', args: [] },
				]);
			});

		test('says removing failed', async ({ page }) => {
			await removeAllNestedContent(page);
			await expect(notifications(page)).toContainText('Removing failed. See the report.');
		});
	});

	test.describe('Scenario: connection lost during Remove all', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			test.setTimeout(120_000);
			await threePages(umbracoApi);
			await loseHubAfterFirst(page, 'CurrentTask');
			await removeAllNestedContent(page);
		});

		test('puts the lost connection first, and says the removal may go on', async ({ page }) => {
			await expect(reportRows(page).first()).toContainText(/The connection to the server was lost\s*The removal may still be running\. Check Settings to see what's left before you start again\./);
		});
	});

	// Umbraco's loadJs answers the same whether the script loaded or not.
	test.describe('Scenario: SignalR script doesn\'t load', () => {
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await page.route(/\/lib\/signalr\/signalr\.min\.js/, (route) => route.abort());
			await convertAllInDashboard(page);
		});

		test('says it couldn\'t connect', async ({ page }) => {
			await expect(converting(page)).toContainText("Couldn't connect to the server to follow the conversion. Nothing was converted.");
		});

		test('offers Close', async ({ page }) => {
			await expect(page.locator('.umb-overlay').getByRole('button', { name: 'Close' })).toBeVisible();
		});
	});

	// Azure App Service, which Umbraco Cloud runs on, cuts off a request after 230 seconds and answers 500.
	test.describe('Scenario: host cuts off the request', () => {
		let tasks: string[];
		test.beforeEach(async ({ page, umbracoApi }) => {
			await threePages(umbracoApi);
			await dropConvertRequest(page, 500);
			await convertAllInDashboard(page);
			tasks = await reportTasks(page);
		});

		test('shows the report without the stopped or lost line', async () => {
			expect(tasks.filter((task) => task === stoppedLine || task === lostLine)).toEqual([]);
		});
	});

	// Only Done ends a run, so the server sends it even when the run fails outside a page.
	// A null page throws in the convert route itself, before the runner starts.
	test.describe('Scenario: the server fails outside a page', () => {
		let run: Run;
		test.beforeEach(async ({ page, umbracoApi }) => {
			run = await convert(page, umbracoApi, 'ConvertNC', [null]);
		});

		test('sends the stopped line, then Done', async () => {
			expect(run.messages).toEqual([
				{ target: 'AddReport', args: [{ task: stoppedLine, status: Status.failed, errorMessage: `Pages not listed here weren't converted. ${checkLogs}`, isItem: false }] },
				{ target: 'Done', args: [] },
			]);
		});

		test('answers 500', async () => {
			expect(run.status).toBe(500);
		});
	});
});
