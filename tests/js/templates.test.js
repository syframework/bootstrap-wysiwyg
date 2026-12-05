/**
 * Neutral template lists (Lot 1.3): `templates-json` files are editor
 * agnostic, the engine loads and normalizes them, and the CKEditor driver
 * maps them onto `addTemplates()`.
 *
 * The format is what makes the HugeRTE switch cheap: the same JSON feeds
 * `addTemplates()` today and the HugeRTE `templates` option tomorrow.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {installCkeditor} from './stubs/ckeditor.js';
import {cleanup, createInstance, createNet, destroyAll, flush, mount, recordEvents} from './helpers.js';

const URL_FR = '/assets/wysiwyg/templates/article/fr.json';

/** A neutral list, as the project ships it. */
function list(overrides = {}) {
	return {
		name: 'bootstrap-article',
		imagesPath: 'img/',
		templates: [
			{title: 'Article exemple', description: 'Structure', image: 'article.gif', content: '<h1>Title</h1>'},
			{title: '2 colonnes', description: 'Grille', image: 'two-columns.gif', content: '<div class="row"></div>'},
		],
		...overrides,
	};
}

let events;
let ck;

beforeEach(() => {
	cleanup();
	ck = installCkeditor();
	events = recordEvents(['ready', 'start', 'error']);
});

afterEach(() => {
	destroyAll();
	events.stop();
	vi.unstubAllGlobals();
});

async function started(overrides = {}, routes = {}) {
	const element = mount('article-content', '<p>page</p>');
	const net = createNet(routes);
	const instance = createInstance(element, overrides, {net});
	await instance.start();
	await flush();
	return {element, net, instance};
}

describe('loading', () => {
	it('does not request anything without templates-json', async () => {
		const {net, instance} = await started();

		expect(net.calls).toHaveLength(0);
		expect(ck.__templates).toHaveLength(0);
		expect(instance.isStarted()).toBe(true);
	});

	it('fetches every list before the editor mounts', async () => {
		const {net} = await started(
			{templatesJson: [URL_FR, '/assets/wysiwyg/templates/article/en.json']},
			{get: () => ({ok: true, status: 200, data: list()})},
		);

		expect(net.calls.map((call) => call.url)).toEqual([
			URL_FR,
			'/assets/wysiwyg/templates/article/en.json',
		]);
		expect(ck.__templates).toHaveLength(2);
	});

	it('keeps editing when a list fails to load', async () => {
		const {instance} = await started(
			{templatesJson: [URL_FR]},
			{get: () => ({ok: false, status: 404, data: {status: 'ko'}})},
		);

		expect(ck.__templates).toHaveLength(0);
		expect(instance.isStarted()).toBe(true);
		expect(events.of('error')).toHaveLength(0);
	});
});

describe('normalization', () => {
	it('registers the list under its JSON name', async () => {
		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: list()})});

		const [registered] = ck.__templates;
		expect(registered.name).toBe('bootstrap-article');
		expect(registered.definition.templates).toEqual([
			{title: 'Article exemple', image: 'article.gif', description: 'Structure', html: '<h1>Title</h1>'},
			{title: '2 colonnes', image: 'two-columns.gif', description: 'Grille', html: '<div class="row"></div>'},
		]);
	});

	it('resolves imagesPath against the file URL', async () => {
		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: list()})});

		expect(ck.__templates[0].definition.imagesPath)
			.toBe(`${window.location.origin}/assets/wysiwyg/templates/article/img/`);
	});

	it('appends the missing trailing slash to imagesPath', async () => {
		await started({templatesJson: [URL_FR]}, {
			get: () => ({ok: true, status: 200, data: list({imagesPath: 'img'})}),
		});

		expect(ck.__templates[0].definition.imagesPath).toMatch(/img\/$/);
	});

	it('falls back to the file name when the list has no name', async () => {
		await started({templatesJson: [URL_FR]}, {
			get: () => ({ok: true, status: 200, data: list({name: undefined})}),
		});

		expect(ck.__templates[0].name).toBe('fr');
	});

	it('skips entries without a title or a content', async () => {
		await started({templatesJson: [URL_FR]}, {
			get: () => ({
				ok: true,
				status: 200,
				data: list({
					templates: [
						{title: '', content: '<p>no title</p>'},
						{title: 'no content'},
						{title: 'kept', content: '<p>kept</p>'},
					],
				}),
			}),
		});

		expect(ck.__templates[0].definition.templates.map((item) => item.title)).toEqual(['kept']);
	});

	it('leaves image empty when the list declares no imagesPath', async () => {
		await started({templatesJson: [URL_FR]}, {
			get: () => ({ok: true, status: 200, data: list({imagesPath: undefined})}),
		});

		const [registered] = ck.__templates;
		expect(registered.definition.imagesPath).toBe('');
		expect(registered.definition.templates[0].image).toBe('');
	});

	it('ignores a payload that is not a template list', async () => {
		const {instance} = await started({templatesJson: [URL_FR]}, {
			get: () => ({ok: true, status: 200, data: {status: 'ok'}}),
		});

		expect(ck.__templates).toHaveLength(0);
		expect(instance.isStarted()).toBe(true);
	});
});

describe('configuration', () => {
	it('names the loaded templates when the consumer does not', async () => {
		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: list()})});

		expect(ck.__calls[0].config.templates).toBe('bootstrap-article');
	});

	it('lets the consumer template names win', async () => {
		await started(
			{templatesJson: [URL_FR], config: {templates: 'custom'}},
			{get: () => ({ok: true, status: 200, data: list()})},
		);

		expect(ck.__calls[0].config.templates).toBe('custom');
	});
});
