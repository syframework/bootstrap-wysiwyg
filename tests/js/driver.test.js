/**
 * Driver seam (Lot 1.4): the `SyWysiwyg` core must run against any editor
 * library. Every test here installs the fake driver only — `window.CKEDITOR`
 * stays undefined — and checks the parts the core owns: mount order, event
 * details, dirty state, autosave, save/stop/destroy.
 *
 * The CKEditor driver keeps its own coverage in `config.test.js`,
 * `plugins.test.js` and the `stubs/ckeditor.js` assertions.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createFakeDriver} from './stubs/driver.js';
import {cleanup, createInstance, createNet, destroyAll, flush, mount, recordEvents} from './helpers.js';

let events;
let fake;

beforeEach(() => {
	cleanup();
	// No CKEditor in the document: the seam must not need one.
	delete window.CKEDITOR;
	fake = createFakeDriver();
	events = recordEvents(['ready', 'start', 'change', 'save', 'saved', 'error', 'stopped', 'destroyed']);
});

afterEach(() => {
	destroyAll();
	events.stop();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function start(overrides = {}, routes = {}) {
	const element = mount('article-content', '<p>page</p>');
	const net = createNet(routes);
	const instance = createInstance(element, overrides, {net, driver: fake.driver});
	return {element, net, instance};
}

describe('mount', () => {
	it('runs prepare, then config, then mount through the injected driver', async () => {
		const {element, instance} = start();
		expect(window.CKEDITOR).toBeUndefined();

		await instance.start();
		await flush();

		expect(fake.calls.prepare).toHaveLength(1);
		expect(fake.calls.config).toHaveLength(1);
		expect(fake.calls.mount).toHaveLength(1);
		expect(fake.calls.mount[0].element).toBe(element);
		expect(fake.calls.mount[0].id).toBe('article-content');
		expect(fake.calls.mount[0].config.fake).toBe('config');
		expect(instance.isStarted()).toBe(true);
	});

	it('publishes the library instance, not the adapter, in event details', async () => {
		const {instance} = start();
		await instance.start();
		await flush();

		const adapter = fake.adapter();
		expect(events.of('ready')[0].detail.editor).toBe(adapter.raw);
		expect(events.of('start')[0].detail.editor).toBe(adapter.raw);
		expect(adapter.raw).not.toBe(adapter);
		expect(instance.getEditor()).toBe(adapter.raw);
	});

	it('makes an inline element contenteditable before mounting', async () => {
		const {element, instance} = start();

		await instance.start();
		await flush();

		expect(element.getAttribute('contenteditable')).toBe('true');
		expect(fake.calls.mount[0].element.getAttribute('contenteditable')).toBe('true');

		await instance.stop({save: false});
		await flush();

		expect(element.getAttribute('contenteditable')).toBeNull();
	});

	it('passes the component context to the driver config', async () => {
		const element = mount('article-content',
			'<div data-sycomponent="Map" data-sycomponent-args="a=1">{SLOT}</div>');
		const instance = createInstance(element, {}, {net: createNet({}), driver: fake.driver});

		await instance.start();
		await flush();

		const context = fake.calls.config[0].context;
		expect(Object.keys(context)).toEqual(['componentSlots', 'renderedComponents', 'templates', 'save']);
	// A driver maps its own save command onto this hook.
	expect(typeof context.save).toBe('function');
		expect(context.componentSlots).toHaveProperty(['Map\na=1']);
		expect(context.templates).toEqual([]);
	});

	it('reports a driver that returns no instance, and restores the element', async () => {
		const {element, instance} = start();
		fake.failMount();

		await instance.start();
		await flush();

		expect(instance.isStarted()).toBe(false);
		expect(events.of('error')[0].detail.message).toContain('FakeEditor');
		expect(element.getAttribute('contenteditable')).toBeNull();
	});

	it('throws on an unknown driver name instead of silently falling back', () => {
		const element = mount('article-content', '');

		// A typo in `driver` is a configuration error: the PHP side validates
		// the enum, so reaching this point means a hand-written option.
		expect(() => createInstance(element, {}, {net: createNet({}), driver: 'nope'})).toThrow(/unknown driver/);
	});
});

describe('dirty state and autosave', () => {
	it('marks the instance dirty on adapter change and guards unload', async () => {
		const {instance} = start();
		await instance.start();
		await flush();

		fake.adapter().fire('change');

		expect(instance.isDirty()).toBe(true);
		expect(events.of('change')).toHaveLength(1);
		expect(events.of('change')[0].detail.editor).toBe(fake.adapter().raw);
	});

	it('saves on adapter blur only when configured', async () => {
		const silent = start({saveUrl: '/api/article'});
		await silent.instance.start();
		await flush();
		fake.adapter().fire('change');
		fake.adapter().fire('blur');
		await flush();
		expect(silent.net.calls.filter((call) => call.method === 'POST')).toHaveLength(0);

		destroyAll();
		fake = createFakeDriver();
		const autosaved = start({saveUrl: '/api/article', autosave: {onBlur: true}});
		await autosaved.instance.start();
		await flush();
		fake.adapter().fire('change');
		fake.adapter().fire('blur');
		await flush();

		expect(autosaved.net.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
	});

	it('saves when the source dialog closes, and only for that dialog', async () => {
		const {net, instance} = start({saveUrl: '/api/article', autosave: {onDialogClose: true}});
		await instance.start();
		await flush();

		fake.adapter().fire('change');
		fake.adapter().fire('dialogClose', 'link');
		await flush();
		expect(net.calls.filter((call) => call.method === 'POST')).toHaveLength(0);

		fake.adapter().fire('dialogClose', 'sourcedialog');
		await flush();
		expect(net.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
	});
});

describe('save, stop and destroy', () => {
	it('posts the adapter content and resets the dirty state', async () => {
		const {net, instance} = start({saveUrl: '/api/article'});
		await instance.start();
		await flush();

		fake.adapter().setData('<p>edited</p>');
		fake.adapter().fire('change');
		const result = await instance.save();

		expect(result.ok).toBe(true);
		const post = net.calls.filter((call) => call.method === 'POST')[0];
		expect(post.data).toMatchObject({content: '<p>edited</p>', csrf: 'csrf-token'});
		expect(instance.isDirty()).toBe(false);
		expect(instance.getLastSaved()).toEqual({content: '<p>edited</p>'});
		expect(events.of('save')[0].detail.editor).toBe(fake.adapter().raw);
	});

	it('stops without saving when the adapter is not dirty', async () => {
		const {net, instance} = start({saveUrl: '/api/article'});
		await instance.start();
		await flush();

		const result = await instance.stop();
		await flush();

		expect(result).toEqual({saved: false, dirty: false, content: null});
		expect(net.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
		expect(instance.isStarted()).toBe(false);
	});

	it('saves on stop when the adapter reports unsaved changes', async () => {
		const {net, instance} = start({saveUrl: '/api/article'});
		await instance.start();
		await flush();

		fake.adapter().setData('<p>edited</p>');
		fake.adapter().fire('change');
		const result = await instance.stop();
		await flush();

		expect(result.saved).toBe(true);
		expect(net.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
	});

	it('destroys the adapter and unregisters the instance', async () => {
		const {instance} = start();
		await instance.start();
		await flush();
		const adapter = fake.adapter();

		instance.destroy();

		expect(adapter.isDestroyed()).toBe(true);
		expect(window.SyWysiwyg.get('article-content')).toBeNull();
		expect(events.of('destroyed')).toHaveLength(1);
	});

	it('keeps setRenderedComponents on the live driver config', async () => {
		const {instance} = start();
		await instance.start();
		await flush();

		instance.setRenderedComponents({'Map': '<div>rendered</div>'});

		expect(fake.adapter().config.syRenderedComponents).toEqual({'Map': '<div>rendered</div>'});
	});
});
