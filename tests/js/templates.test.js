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
		imagesPath: 'img/',
		templates: [
			{title: 'Article exemple', description: 'Structure', image: 'article.gif', content: '<h1>Title</h1>'},
			{title: '2 colonnes', description: 'Grille', image: 'two-columns.gif', content: '<div class="row"></div>'},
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
				{title: 'Gardée', description: '', image: '', content: '<p>ok</p>'},
				{title: '', description: '', image: '', content: '<p>sans titre</p>'},
				{title: 'Sans contenu', description: '', image: '', content: ''},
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

	it('lets an explicit consumer list win', async () => {
		const explicit = [{title: 'Perso', description: '', content: '<p>perso</p>'}];

		await started(
			{templatesJson: [URL_FR], config: {templates: explicit}},
			{get: () => ({ok: true, status: 200, data: list()})}
		);

		expect(window.hugerte.__calls[0].init.templates).toEqual(explicit);
	});
});
