/**
 * HugeRTE driver (Lot 2): the same lifecycle, driven by the real library.
 * `hugerte.init()` returns a promise of editors, so the adapter
 * queues the engine subscriptions until the instance exists.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {installHugerte} from './stubs/hugerte.js';
import {cleanup, createInstance, createNet, destroyAll, flush, mount, recordEvents} from './helpers.js';

let events;
let hugerte;

beforeEach(() => {
	cleanup();
	delete window.hugerte;
	hugerte = installHugerte();
	events = recordEvents(['ready', 'start', 'change', 'save', 'saved', 'error', 'stopped', 'destroyed']);
});

afterEach(() => {
	destroyAll();
	events.stop();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function start(overrides = {}, routes = {}) {
	const element = mount('article-content', '<p>page</p>');
	const net = createNet(routes);
	const instance = createInstance(element, {driver: 'hugerte', ...overrides}, {net});
	return {element, net, instance};
}

describe('mount', () => {
	it('initialises HugeRTE on the element and publishes its instance', async () => {
		const {element, instance} = start();

		await instance.start();
		await flush();

		expect(hugerte.__calls).toHaveLength(1);
		expect(hugerte.__calls[0].init.target).toBe(element);
		expect(hugerte.__calls[0].init.inline).toBe(true);

		const editor = hugerte.__instances['article-content'];
		expect(events.of('ready')[0].detail.editor).toBe(editor);
		expect(events.of('start')[0].detail.editor).toBe(editor);
		expect(instance.isStarted()).toBe(true);
		expect(instance.getEditor()).toBe(editor);
	});

	it('mounts a classic editor when the mode asks for it', async () => {
		const {instance} = start({mode: 'classic'});

		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.inline).toBe(false);
	});

	it('is picked by auto-detection', async () => {
		const element = mount('article-content', '<p>page</p>');
		const instance = createInstance(element, {}, {net: createNet({})});

		await instance.start();
		await flush();

		expect(hugerte.__calls).toHaveLength(1);
		expect(instance.isStarted()).toBe(true);
	});

	it('reports a rejected init as a retryable start error', async () => {
		window.hugerte.init = () => Promise.reject(new Error('plugin failed to load'));
		const {instance} = start();

		await instance.start();
		await flush();

		expect(instance.isStarted()).toBe(false);
		expect(events.of('error')[0].detail.message).toBe('plugin failed to load');
		expect(events.of('ready')).toHaveLength(0);
	});
});

describe('configuration', () => {
	it('declares the empty elements the schema would drop', async () => {
		const {instance} = start({preserveEmpty: ['span', 'i']});

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.extended_valid_elements).toBe('span[*],i[*]');
		expect(init.promotion).toBe(false);
		expect(init.branding).toBe(false);
	});

	it('keeps the consumer configuration authoritative', async () => {
		const {instance} = start({
			preserveEmpty: ['span'],
			config: {valid_elements: 'p[class]', promotion: true, plugins: 'code'},
		});

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.valid_elements).toBe('p[class]');
		expect(init.promotion).toBe(true);
		expect(init.extended_valid_elements).toBe('span[*]');
		expect(init.plugins).toBe('code');
	});

	it('derives base_url and theme_url from the editor script', async () => {
		const {instance} = start({
			assets: {
				engine: '/assets/js/wysiwyg.js',
				editorJs: 'https://cdn.jsdelivr.net/npm/hugerte@1.0.15/hugerte.min.js',
				plugins: '/assets/js/plugins',
			},
		});

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.base_url).toBe('https://cdn.jsdelivr.net/npm/hugerte@1.0.15');
		expect(init.theme_url).toBe('https://cdn.jsdelivr.net/npm/hugerte@1.0.15/themes/silver/theme.min.js');
	});

	it('keeps an explicit base_url and theme_url', async () => {
		const {instance} = start({
			config: {base_url: '/assets/hugerte', theme_url: '/assets/hugerte/themes/silver/theme.min.js'},
		});

		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.base_url).toBe('/assets/hugerte');
		expect(hugerte.__calls[0].init.theme_url).toBe('/assets/hugerte/themes/silver/theme.min.js');
	});

	it('turns align-classes into HugeRTE formats, never inline styles', async () => {
		const {instance} = start({
			alignClasses: ['text-start', 'text-center', 'text-end', 'text-justify'],
		});

		await instance.start();
		await flush();

		const formats = hugerte.__calls[0].init.formats;
		expect(formats.alignleft).toEqual({selector: 'p,h1,h2,h3,h4,h5,h6,td,th,div,ul,ol,li', classes: 'text-start'});
		expect(formats.aligncenter.classes).toBe('text-center');
		expect(formats.alignright.classes).toBe('text-end');
		expect(formats.alignjustify.classes).toBe('text-justify');
		expect(JSON.stringify(formats)).not.toContain('text-align');
	});

	it('keeps the consumer formats and skips the mapping', async () => {
		const {instance} = start({
			alignClasses: ['text-start'],
			config: {formats: {alignleft: {selector: 'p', classes: 'ma-classe'}}},
		});

		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.formats).toEqual({alignleft: {selector: 'p', classes: 'ma-classe'}});
	});

	it('wires the save button onto the engine save', async () => {
		const {instance, net} = start({saveUrl: '/editor/article/save'});

		await instance.start();
		await flush();

		const callback = hugerte.__calls[0].init.save_onsavecallback;
		expect(typeof callback).toBe('function');

		callback();
		await flush();

		expect(net.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
		expect(net.calls.find((call) => call.method === 'POST').url).toBe('/editor/article/save');
	});

	it('flattens the neutral template lists', async () => {
		const list = {
			name: 'bootstrap-article',
			templates: [
				{title: 'Article', description: 'Structure', content: '<h1>Title</h1>'},
				{title: '2 colonnes', description: '', content: '<div class="row"></div>'},
			],
		};
		const {instance} = start(
			{templatesJson: ['/assets/wysiwyg/templates/article/fr.json']},
			{get: () => ({ok: true, status: 200, data: list})},
		);

		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.templates).toEqual([
			{title: 'Article', description: 'Structure', content: '<h1>Title</h1>'},
			{title: '2 colonnes', description: '', content: '<div class="row"></div>'},
		]);
	});
});

describe('sy plugins (Lot 3)', () => {
	it('registers syplugins with the versioned asset URL when components are on', async () => {
		const {instance} = start({
			components: {enabled: true, allowlist: ['Contact']},
			config: {toolbar: 'bold | link'},
		});

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.plugins).toContain('syplugins');
		expect(init.external_plugins.syplugins).toContain('/assets/js/plugins/hugerte/syplugins.js');
		expect(init.sy.components.enabled).toBe(true);
		expect(init.sy.slots).toEqual({});
		// No translations on this page: no dead « Traduire » button.
		expect(init.toolbar).toBe('bold | link');
	});

	it('builds the image class list on top of the mandatory class', async () => {
		const {instance} = start({
			imageClass: 'img-fluid',
			imageClasses: [
				{title: 'Pleine largeur', class: ''},
				{title: 'Arrondie', class: 'rounded'},
				{title: 'Arrondie et ombre', class: 'rounded shadow'},
			],
		});
		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.image_class_list).toEqual([
			{title: 'Pleine largeur', value: 'img-fluid'},
			{title: 'Arrondie', value: 'img-fluid rounded'},
			{title: 'Arrondie et ombre', value: 'img-fluid rounded shadow'},
		]);
	});

	it('never overrides an explicit image_class_list', async () => {
		const {instance} = start({
			imageClass: 'img-fluid',
			imageClasses: [{title: 'Arrondie', class: 'rounded'}],
			config: {image_class_list: [{title: 'Perso', value: 'perso'}]},
		});
		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.image_class_list).toEqual([{title: 'Perso', value: 'perso'}]);
	});

	it('builds the link class list from the neutral option', async () => {
		const {instance} = start({
			linkClasses: [
				{title: 'Aucune', class: ''},
				{title: 'Bouton', class: 'btn btn-primary'},
			],
		});
		await instance.start();
		await flush();

		// No mandatory class: an empty entry strips the attribute.
		expect(hugerte.__calls[0].init.link_class_list).toEqual([
			{title: 'Aucune', value: ''},
			{title: 'Bouton', value: 'btn btn-primary'},
		]);
	});

	it('never overrides an explicit link_class_list', async () => {
		const {instance} = start({
			linkClasses: [{title: 'Bouton', class: 'btn btn-primary'}],
			config: {link_class_list: [{title: 'Perso', value: 'perso'}]},
		});
		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.link_class_list).toEqual([{title: 'Perso', value: 'perso'}]);
	});

	it('names the contexts the theme should show, ours included', async () => {
		const {instance} = start({
			spacing: {scales: ['0', '1'], groups: [{title: 'Marge', prefix: 'm'}]},
			config: {plugins: 'link image table lists'},
		});
		await instance.start();
		await flush();

		// Without `syspacing` in that option the theme never calls our
		// context menu, and an unknown name empties the whole menu.
		expect(hugerte.__calls[0].init.contextmenu).toBe('link image table lists syspacing');
	});

	it('only names the contexts of the plugins actually loaded', async () => {
		const {instance} = start({
			spacing: {scales: ['0'], groups: [{title: 'Marge', prefix: 'm'}]},
			config: {plugins: 'image'},
		});
		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.contextmenu).toBe('image syspacing');
	});

	it('leaves contextmenu alone without the spacing option', async () => {
		const {instance} = start({config: {plugins: 'link image'}});
		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.contextmenu).toBeUndefined();
	});

	it('caps the in-content overlays below the consumer chrome', async () => {
		document.head.querySelectorAll('#sy-wysiwyg-chrome').forEach((el) => el.remove());
		const {instance} = start();
		await instance.start();
		await flush();

		const style = document.head.querySelector('#sy-wysiwyg-chrome');
		expect(style).toBeTruthy();
		expect(style.textContent).toContain('div.mce-resizehandle{z-index:990');
		expect(style.textContent).toContain('.mce-resize-backdrop{z-index:980');
		// One stylesheet per page, even with several instances.
		expect(document.head.querySelectorAll('#sy-wysiwyg-chrome').length).toBe(1);
	});

	it('adds the sytranslate button only when there is something to edit', async () => {
		const withDict = start({
			translations: {greeting: 'Bonjour'},
			config: {toolbar: 'bold | link'},
		});
		await withDict.instance.start();
		await flush();

		const withUrl = start({
			translateUrl: '/editor/content/translate',
			config: {toolbar: 'bold | link'},
		});
		await withUrl.instance.start();
		await flush();

		expect(hugerte.__calls[0].init.toolbar).toBe('bold | link | sytranslate');
		expect(hugerte.__calls[1].init.toolbar).toBe('bold | link | sytranslate');
	});

	it('passes the translations, the endpoint and the labels', async () => {
		const {instance} = start({
			translations: {greeting: 'Bonjour'},
			translateUrl: '/editor/content/translate',
			translateLang: 'fr',
			translateLabels: {add: 'Traduire'},
			config: {plugins: 'lists link'},
		});

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.sy.translations).toEqual({greeting: 'Bonjour'});
		expect(init.sy.translateUrl).toBe('/editor/content/translate');
		expect(init.sy.translateLang).toBe('fr');
		expect(init.sy.labels).toEqual({add: 'Traduire'});
		expect(init.plugins).toBe('lists link syplugins');
	});

	it('forwards every language of the translation dialog', async () => {
		// What `Place\EditorConfig` ships: the whole map, and the languages
		// `LANGS` names. Nested data keys must survive the option merge.
		const byLang = {fr: {hello: 'bonjour'}, en: {hello: 'hello'}};
		const languages = [{code: 'fr', name: 'Français'}, {code: 'es', name: 'Español'}];
		const {instance} = start({
			translateUrl: '/editor/place/translate?id=7',
			translationsByLang: byLang,
			translateLanguages: languages,
			config: {toolbar: 'bold'},
		});

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.sy.translationsByLang).toEqual(byLang);
		expect(init.sy.translateLanguages).toEqual(languages);
	});

	it('forwards the delete capability of the endpoint', async () => {
		// One consumer deletes on an empty value (the place editor), the CMS
		// stores it: the plugin must not guess on its own.
		const withDelete = start({translateUrl: '/editor/place/translate', translateDelete: true});
		await withDelete.instance.start();
		await flush();
		const without = start({translateUrl: '/api/content-translation'});
		await without.instance.start();
		await flush();

		expect(hugerte.__calls[0].init.sy.translateDelete).toBe(true);
		expect(hugerte.__calls[1].init.sy.translateDelete).toBe(false);
	});

	it('maps the theme onto the HugeRTE skin', async () => {
		// HugeRTE reads `skin` once, at init: the theme has to be known when the
		// config is built, which is what `sy/project` resolves server side.
		const dark = start({theme: 'dark'});
		await dark.instance.start();
		await flush();

		const light = start({theme: 'light'});
		await light.instance.start();
		await flush();

		const consumer = start({theme: 'dark', config: {skin: 'mine'}});
		await consumer.instance.start();
		await flush();

		expect(hugerte.__calls[0].init.skin).toBe('oxide-dark');
		// Light is HugeRTE's own default: the engine writes nothing.
		expect(hugerte.__calls[1].init.skin).toBeUndefined();
		// A consumer skin keeps the last word.
		expect(hugerte.__calls[2].init.skin).toBe('mine');
	});

	it('resolves the auto theme from the system preference', async () => {
		vi.stubGlobal('matchMedia', (query) => ({matches: true, media: query}));
		const dark = start({theme: 'auto'});
		await dark.instance.start();
		await flush();

		vi.stubGlobal('matchMedia', (query) => ({matches: false, media: query}));
		const light = start({theme: 'auto'});
		await light.instance.start();
		await flush();

		expect(hugerte.__calls[0].init.skin).toBe('oxide-dark');
		expect(hugerte.__calls[1].init.skin).toBeUndefined();
	});

	it('keeps the light skin where the browser cannot answer', async () => {
		// No `matchMedia` at all — an old browser, some embedded webviews. The
		// guard has to answer `false`, not throw on a missing method: a throw
		// here leaves the editor unmounted.
		vi.stubGlobal('matchMedia', undefined);
		const auto = start({theme: 'auto'});
		await auto.instance.start();
		await flush();

		expect(hugerte.__calls[0].init.skin).toBeUndefined();
	});

	it('hands the session token to the plugin', async () => {
		// The translation endpoints compare it on write, like the save path:
		// a plugin that posts without a token is the one write that would not.
		const withToken = start({csrf: 'token-1', translateUrl: '/api/content-translation'});
		await withToken.instance.start();
		await flush();
		const without = start({csrf: '', translateUrl: '/api/content-translation'});
		await without.instance.start();
		await flush();

		expect(hugerte.__calls[0].init.sy.csrf).toBe('token-1');
		expect(hugerte.__calls[1].init.sy.csrf).toBe('');
	});

	it('defaults the multi-language options to empty', async () => {
		// A consumer that names no language keeps the single `value` field.
		const {instance} = start({translateUrl: '/editor/place/translate?id=7', config: {toolbar: 'bold'}});

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.sy.translationsByLang).toEqual({});
		expect(init.sy.translateLanguages).toEqual([]);
	});

	it('keeps a consumer external_plugins entry', async () => {
		const {instance} = start({
			components: {enabled: true},
			config: {external_plugins: {syplugins: '/custom/sy.js'}},
		});

		await instance.start();
		await flush();

		expect(hugerte.__calls[0].init.external_plugins.syplugins).toBe('/custom/sy.js');
	});

	it('does not load the plugin without a sy feature', async () => {
		const {instance} = start();

		await instance.start();
		await flush();

		const init = hugerte.__calls[0].init;
		expect(init.sy).toBeUndefined();
		expect(init.external_plugins).toBeUndefined();
		expect(init.plugins).toBeUndefined();
	});
});

describe('events and dirty state', () => {
	it('marks the instance dirty on the HugeRTE change event', async () => {
		const {instance} = start();
		await instance.start();
		await flush();

		hugerte.__instances['article-content'].fire('change');

		expect(instance.isDirty()).toBe(true);
		expect(events.of('change')[0].detail.editor).toBe(hugerte.__instances['article-content']);
	});

	it('saves on blur only when configured', async () => {
		const {net, instance} = start({saveUrl: '/api/article', autosave: {onBlur: true}});
		await instance.start();
		await flush();

		const editor = hugerte.__instances['article-content'];
		editor.fire('change');
		editor.fire('blur');
		await flush();

		expect(net.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
	});

	it('saves when a HugeRTE window closes', async () => {
		const {net, instance} = start({saveUrl: '/api/article', autosave: {onDialogClose: true}});
		await instance.start();
		await flush();

		const editor = hugerte.__instances['article-content'];
		editor.fire('change');
		editor.fire('CloseWindow');
		await flush();

		expect(net.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
	});

	it('resets the HugeRTE dirty flag after a save', async () => {
		const {instance} = start({saveUrl: '/api/article'});
		await instance.start();
		await flush();

		const editor = hugerte.__instances['article-content'];
		const reset = vi.spyOn(editor, 'setDirty');
		editor.setContent('<p>edited</p>');
		editor.fire('change');
		await instance.save();

		expect(reset).toHaveBeenCalledWith(false);
		expect(instance.isDirty()).toBe(false);
	});
});

describe('content', () => {
	it('loads the server content and posts it back', async () => {
		const {net, instance} = start(
			{loadUrl: '/api/article', saveUrl: '/api/article'},
			{get: () => ({ok: true, status: 200, data: {status: 'ok', content: '<p>server</p>'}})},
		);
		await instance.start();
		await flush();

		expect(instance.getData()).toBe('<p>server</p>');

		await instance.save();

		const post = net.calls.filter((call) => call.method === 'POST')[0];
		expect(post.data.content).toBe('<p>server</p>');
	});

	it('applies image-class and strips the dialog dimensions', async () => {
		const {instance} = start({imageClass: 'img-fluid', imageStripStyle: true});
		await instance.start();
		await flush();

		const editor = hugerte.__instances['article-content'];
		editor.setContent('<p><img src="/a.png" width="300" height="200" style="width: 300px; border: 0" class="rounded"></p>');

		expect(editor.getBody().innerHTML).toContain('class="rounded img-fluid"');
		expect(editor.getBody().innerHTML).not.toContain('width="300"');
		expect(editor.getBody().innerHTML).toContain('style="border: 0"');

		// The serialization goes through the same rule: `img-fluid` is added,
		// `width` / `height` (attribute and CSS) disappear.
		const event = {content: '<img src="/a.png" width="10" height="20" style="height: 20px">'};
		editor.fire('GetContent', event);

		expect(event.content).toBe('<img src="/a.png" class="img-fluid">');
	});
});

describe('uploads and browse', () => {
	it('uploads through FileManager with the json flag', async () => {
		const fetchMock = vi.fn(async () => ({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({uploaded: 1, filename: 'a.png', url: '/upload/article/image/1/a.png'}),
		}));
		vi.stubGlobal('fetch', fetchMock);

		const {instance} = start({upload: {...baseUpload(), image: {...baseUpload().image, upload: '/editor/article/upload'}}});
		await instance.start();
		await flush();

		const handler = hugerte.__calls[0].init.images_upload_handler;
		expect(typeof handler).toBe('function');

		const url = await handler({blob: () => new Blob(['x']), filename: () => 'a.png'});

		expect(url).toBe('/upload/article/image/1/a.png');
		expect(fetchMock.mock.calls[0][0]).toBe('/editor/article/upload?json=');
		expect(fetchMock.mock.calls[0][1].method).toBe('POST');
		expect(fetchMock.mock.calls[0][1].body.get('upload')).toBeTruthy();
	});

	it('rejects with the server message', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({uploaded: 0, error: {message: 'File extension not allowed'}}),
		})));

		const {instance} = start({upload: {...baseUpload(), image: {...baseUpload().image, upload: '/editor/article/upload'}}});
		await instance.start();
		await flush();

		await expect(
			hugerte.__calls[0].init.images_upload_handler({blob: () => new Blob(['x']), filename: () => 'a.exe'})
		).rejects.toThrow('File extension not allowed');
	});

	it('answers the browse popup through postMessage', async () => {
		const popup = {closed: false, close: vi.fn()};
		const open = vi.spyOn(window, 'open').mockReturnValue(popup);

		const {instance} = start({
			upload: {...baseUpload(), image: {...baseUpload().image, browse: '/editor/article/browse'}},
		});
		await instance.start();
		await flush();

		const callback = vi.fn();
		hugerte.__calls[0].init.file_picker_callback(callback, null, {filetype: 'image'});

		expect(open).toHaveBeenCalled();
		expect(open.mock.calls[0][0]).toContain('func-num=1');
		expect(open.mock.calls[0][0]).toContain('/editor/article/browse');

		const message = (data, source = popup, origin = window.location.origin) => {
			const event = new Event('message');
			Object.defineProperty(event, 'data', {value: data});
			Object.defineProperty(event, 'source', {value: source});
			Object.defineProperty(event, 'origin', {value: origin});
			window.dispatchEvent(event);
		};

		// Another origin, another window and another message type are ignored.
		message({type: 'sy-wysiwyg:file-selected', url: '/evil.png'}, popup, 'https://evil.example');
		message({type: 'sy-wysiwyg:file-selected', url: '/other.png'}, {other: true});
		message({type: 'other'}, popup);
		expect(callback).not.toHaveBeenCalled();

		message({type: 'sy-wysiwyg:file-selected', url: '/upload/a.png', title: 'a.png'});

		expect(callback).toHaveBeenCalledWith('/upload/a.png', {title: 'a.png'});
		expect(popup.close).toHaveBeenCalled();
	});
});

describe('teardown', () => {
	it('removes the HugeRTE editor and its message listener', async () => {
		const popup = {closed: false, close: vi.fn()};
		vi.spyOn(window, 'open').mockReturnValue(popup);
		const remove = vi.spyOn(window, 'removeEventListener');

		const {instance} = start({
			upload: {...baseUpload(), image: {...baseUpload().image, browse: '/editor/article/browse'}},
		});
		await instance.start();
		await flush();

		hugerte.__calls[0].init.file_picker_callback(vi.fn(), null, {filetype: 'image'});
		instance.destroy();

		expect(hugerte.__instances['article-content']).toBeUndefined();
		expect(remove.mock.calls.filter(([name]) => name === 'message')).toHaveLength(1);
	});
});

/** The upload block of BASE_OPTIONS, copied so a test can override one URL. */
function baseUpload() {
	return {
		image: {browse: null, upload: null, mode: 'ajax', window: {width: 400, height: 400}},
		file: {browse: null, upload: null, mode: 'ajax', window: {width: 400, height: 400}},
	};
}
