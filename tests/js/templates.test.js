/**
 * Neutral template lists: `templates-json` files are editor agnostic, the
 * engine loads and normalizes them, and the HugeRTE driver flattens them onto
 * its `templates` option.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {installHugerte} from './stubs/hugerte.js';
import {cleanup, createInstance, createNet, destroyAll, flush, mount, recordEvents} from './helpers.js';

const URL_FR = '/assets/wysiwyg/templates/article/fr.json';

/** A neutral list, as the project ships it. */
function list(overrides = {}) {
	return {
		name: 'bootstrap-article',
		templates: [
			{title: 'Article exemple', description: 'Structure', content: '<h1>Title</h1>'},
			{title: '2 colonnes', description: 'Grille', content: '<div class="row"></div>'},
		],
		...overrides,
	};
}

let events;

beforeEach(() => {
	cleanup();
	delete window.hugerte;
	installHugerte();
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
		expect(window.hugerte.__calls[0].init.templates).toBeUndefined();
		expect(instance.isStarted()).toBe(true);
	});

	it('fetches every list before the editor mounts', async () => {
		const {net} = await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: list()})});

		expect(net.calls).toHaveLength(1);
		expect(net.calls[0].url).toBe(URL_FR);
		expect(window.hugerte.__calls).toHaveLength(1);
	});

	it('keeps editing when a list fails to load', async () => {
		const {instance} = await started({templatesJson: [URL_FR]}, {get: () => ({ok: false, status: 404, data: null})});

		expect(instance.isStarted()).toBe(true);
		expect(window.hugerte.__calls[0].init.templates).toBeUndefined();
	});
});

describe('normalization', () => {
	it('skips entries without a title or a content', async () => {
		const payload = list({
			templates: [
				{title: 'Gardée', description: '', content: '<p>ok</p>'},
				{title: '', description: '', content: '<p>sans titre</p>'},
				{title: 'Sans contenu', description: '', content: ''},
			],
		});

		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: payload})});

		expect(window.hugerte.__calls[0].init.templates).toEqual([
			{title: 'Gardée', description: '', content: '<p>ok</p>'},
		]);
	});

	it('ignores a payload that is not a template list', async () => {
		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: {unexpected: true}})});

		expect(window.hugerte.__calls[0].init.templates).toBeUndefined();
	});
});

describe('configuration', () => {
	it('flattens every loaded list into the editor templates', async () => {
		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: list()})});

		expect(window.hugerte.__calls[0].init.templates).toEqual([
			{title: 'Article exemple', description: 'Structure', content: '<h1>Title</h1>'},
			{title: '2 colonnes', description: 'Grille', content: '<div class="row"></div>'},
		]);
	});

	/**
	 * The dialog renders its preview server-side: it needs the list URL and
	 * the index, which the flattened `config.templates` must not carry (the
	 * editor would serialize them into the inserted snippet).
	 */
	it('keeps the list origin for the dialog preview only', async () => {
		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: list()})});

		const init = window.hugerte.__calls[0].init;

		expect(init.templates).toEqual([
			{title: 'Article exemple', description: 'Structure', content: '<h1>Title</h1>'},
			{title: '2 colonnes', description: 'Grille', content: '<div class="row"></div>'},
		]);
		expect(init.sy.templates).toEqual([
			{title: 'Article exemple', description: 'Structure', content: '<h1>Title</h1>', list: URL_FR, index: 0},
			{title: '2 colonnes', description: 'Grille', content: '<div class="row"></div>', list: URL_FR, index: 1},
		]);
	});

	it('passes the preview endpoint to the dialog', async () => {
		const {net} = await started(
			{templatesJson: [URL_FR], templatesPreviewUrl: '/editor/place/template-preview'},
			{get: () => ({ok: true, status: 200, data: list()})}
		);

		expect(net.calls).toHaveLength(1);
		expect(window.hugerte.__calls[0].init.sy.previewUrl).toBe('/editor/place/template-preview');
	});

	/** No endpoint declared: the dialog keeps the raw snippet. */
	it('leaves the preview endpoint empty when the consumer sets none', async () => {
		await started({templatesJson: [URL_FR]}, {get: () => ({ok: true, status: 200, data: list()})});

		expect(window.hugerte.__calls[0].init.sy.previewUrl).toBeNull();
	});

	it('does not add a list origin to an explicit consumer list', async () => {
		const explicit = [{title: 'Perso', description: '', content: '<p>perso</p>'}];

		await started(
			{templatesJson: [URL_FR], config: {templates: explicit}},
			{get: () => ({ok: true, status: 200, data: list()})}
		);

		expect(window.hugerte.__calls[0].init.sy.templates).toEqual(explicit);
	});

	it('lets an explicit consumer list win', async () => {
		const explicit = [{title: 'Perso', description: '', content: '<p>perso</p>'}];

		await started(
			{templatesJson: [URL_FR], config: {templates: explicit}},
			{get: () => ({ok: true, status: 200, data: list()})}
		);

		expect(window.hugerte.__calls[0].init.templates).toEqual(explicit);
	});
});
