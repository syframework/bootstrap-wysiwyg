/**
 * Components and editor wiring: `preserve-empty` (the schema entry HugeRTE
 * needs for empty `<span>` / `<i>`), `mode: classic` and the `wysiwyg:ready`
 * payload.
 */

import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {installHugerte} from './stubs/hugerte.js';
import {cleanup, createInstance, createNet, destroyAll, flush, mount, recordEvents} from './helpers.js';

beforeEach(() => {
	cleanup();
	delete window.hugerte;
	installHugerte();
});

afterEach(() => {
	destroyAll();
});

async function startWith(overrides, element = mount()) {
	const instance = createInstance(element, overrides, {net: createNet({})});
	await instance.start();
	await flush();
	return {instance, element};
}

describe('components', () => {
	it('accepts rendered components from an adapter before start', async () => {
		const element = mount('sy-content', '<div data-sycomponent="A">{SLOT}</div>');
		const instance = createInstance(element, {}, {net: createNet({})});
		instance.setRenderedComponents({A: '<strong>rendered</strong>'});

		await instance.start();
		await flush();

		expect(window.hugerte.__calls[0].init.sy.rendered).toEqual({
			A: '<strong>rendered</strong>',
		});
	});

	it('captures rendered components and stores their source slots', async () => {
		const element = mount(
			'article-content',
			'<div data-sycomponent="A" data-sycomponent-args="{}"><span>rendered</span></div>'
		);
		const net = createNet({
			get: () => ({
				ok: true,
				status: 200,
				data: {
					status: 'ok',
					content: '<div data-sycomponent="A" data-sycomponent-args="{}">{SLOT}</div>',
				},
			}),
		});
		const instance = createInstance(element, {
			loadUrl: '/api/article',
			components: {enabled: true, allowlist: ['A']},
			extraPlugins: ['sycomponent'],
			assets: {
				engine: '/assets/js/wysiwyg.js',
				editorJs: '/hugerte.min.js',
				plugins: '/assets/js/plugins',
			},
		}, {net});

		await instance.start();
		await flush();

		expect(element.innerHTML).toContain('{SLOT}');
		const init = window.hugerte.__calls[0].init;
		// `strict` is part of the contract: off unless the consumer opts in.
		expect(init.sy.components).toEqual({enabled: true, allowlist: ['A'], strict: false});
		expect(init.sy.slots).toEqual({'A\n{}': '{SLOT}'});
		expect(init.sy.rendered).toEqual({'A\n{}': '<span>rendered</span>'});
	});
});

describe('preserve-empty', () => {
	it('declares every listed tag as extended valid elements', async () => {
		await startWith({preserveEmpty: ['span', 'i']});

		expect(window.hugerte.__calls[0].init.extended_valid_elements).toBe('span[*],i[*]');
	});

	it('lets an explicit extended_valid_elements win', async () => {
		await startWith({preserveEmpty: ['span', 'i'], config: {extended_valid_elements: 'span[class]'}});

		expect(window.hugerte.__calls[0].init.extended_valid_elements).toBe('span[class]');
	});
});

describe('mode', () => {
	it('mounts an inline editor in inline mode', async () => {
		await startWith({mode: 'inline'});

		expect(window.hugerte.__calls[0].init.inline).toBe(true);
	});

	it('mounts a classic editor in classic mode', async () => {
		const textarea = document.createElement('textarea');
		textarea.id = 'article-content';
		document.body.appendChild(textarea);

		await startWith({mode: 'classic'}, textarea);

		expect(window.hugerte.__calls[0].init.inline).toBe(false);
	});
});

describe('wysiwyg:ready', () => {
	it('carries elementId and the editor instance', async () => {
		const events = recordEvents(['ready', 'start']);

		await startWith({}, mount('article-content'));

		const ready = events.of('ready')[0].detail;
		expect(ready.elementId).toBe('article-content');
		expect(ready.editor).toBe(window.hugerte.__instances['article-content']);

		events.stop();
	});
});
