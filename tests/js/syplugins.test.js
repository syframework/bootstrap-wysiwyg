/**
 * `syplugins`, the HugeRTE port of the three `sy*` CKEditor plugins.
 *
 * The plugin runs on the editing DOM and on two serialization hooks, so the
 * tests drive it the way HugeRTE does: `init` + `SetContent` to mask, and the
 * `GetContent` event to unmask. The plugin file is evaluated against the
 * HugeRTE stub, exactly like `sywidget.test.js` does for CKEditor.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import sypluginsSource from '../../assets/js/plugins/hugerte/syplugins.js?raw';
import {installHugerte} from './stubs/hugerte.js';
import {flush} from './helpers.js';

let hugerte;
let editor;

/** Boot the plugin against a fresh stub and mount one editor. */
function boot(sy = {}, html = '<p>page</p>') {
	hugerte = installHugerte();
	window.eval(sypluginsSource);

	const element = document.createElement('div');
	element.id = 'article-content';
	element.innerHTML = html;
	document.body.appendChild(element);

	return hugerte.init({target: element, inline: true, sy}).then((editors) => {
		editor = editors[0];
		return editor;
	});
}

/** Serialize like the editor does: the `GetContent` hooks rewrite `content`. */
function serialize() {
	const event = {content: editor.getBody().innerHTML};
	editor.fire('GetContent', event);
	return event.content;
}

/** Simulate the content HugeRTE sent to the editor. */
function load(html) {
	editor.getBody().innerHTML = html;
	editor.fire('SetContent');
}

beforeEach(() => {
	document.body.innerHTML = '';
	delete window.CKEDITOR;
	delete window.hugerte;
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('data-sylock="attributes"', () => {
	it('snapshots the attributes while editing', async () => {
		await boot({}, '<div class="accordion" data-sylock="attributes" data-state="closed"><p>panel</p></div>');

		const block = editor.getBody().querySelector('[data-sylock]');
		expect(block.getAttribute('data-sylock-attributes')).toBe(JSON.stringify({
			class: 'accordion',
			'data-sylock': 'attributes',
			'data-state': 'closed',
		}));
	});

	it('restores them on save, whatever the editor did meanwhile', async () => {
		await boot({}, '<div class="accordion" data-sylock="attributes" data-state="closed"><p>panel</p></div>');

		const block = editor.getBody().querySelector('[data-sylock]');
		block.setAttribute('class', 'accordion open');
		block.setAttribute('data-state', 'open');
		block.setAttribute('contenteditable', 'true');

		const html = serialize();

		expect(html).toContain('data-state="closed"');
		expect(html).toContain('class="accordion"');
		expect(html).not.toContain('data-state="open"');
		expect(html).not.toContain('data-sylock-attributes');
		expect(html).not.toContain('contenteditable');
	});

	it('keeps editing the content of a locked block', async () => {
		await boot({}, '<div class="accordion" data-sylock="attributes"><p>panel</p></div>');

		editor.getBody().querySelector('p').textContent = 'edited panel';

		expect(serialize()).toContain('<p>edited panel</p>');
	});

	it('snapshots a lock nested in another one', async () => {
		await boot({},
			'<div data-sylock="attributes" data-a="1">'
			+ '<a href="/a" data-sylock="attributes">link</a></div>');

		const [outer, inner] = editor.getBody().querySelectorAll('[data-sylock="attributes"]');

		expect(JSON.parse(outer.getAttribute('data-sylock-attributes'))).toEqual({'data-sylock': 'attributes', 'data-a': '1'});
		expect(JSON.parse(inner.getAttribute('data-sylock-attributes'))).toEqual({'data-sylock': 'attributes', href: '/a'});
	});
});

describe('data-sylock="html"', () => {
	it('locks the block in the editor and cleans it on save', async () => {
		await boot({}, '<div data-sylock="html"><strong>locked</strong></div>');

		const block = editor.getBody().querySelector('[data-sylock="html"]');
		expect(block.getAttribute('contenteditable')).toBe('false');
		expect(block.classList.contains('mceNonEditable')).toBe(true);

		const html = serialize();

		expect(html).toContain('<div data-sylock="html"><strong>locked</strong></div>');
		expect(html).not.toContain('contenteditable');
		expect(html).not.toContain('mceNonEditable');
	});
});

describe('components', () => {
	const sy = {
		components: {enabled: true, allowlist: ['Contact']},
		// The key is the component name plus its arguments, when any.
		slots: {Contact: '{CONTACT}'},
		rendered: {Contact: '<form><input name="email"></form>'},
	};

	it('shows the rendered HTML and makes it non editable', async () => {
		await boot(sy, '<div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT}</div>');

		const component = editor.getBody().querySelector('[data-sycomponent]');
		expect(component.innerHTML).toBe('<form><input name="email"></form>');
		expect(component.getAttribute('data-sycomponent-slot')).toBe('{CONTACT}');
		expect(component.getAttribute('contenteditable')).toBe('false');
		expect(component.classList.contains('mceNonEditable')).toBe(true);
	});

	it('restores the slot on save, never the rendered form', async () => {
		await boot(sy, '<div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT}</div>');

		const html = serialize();

		expect(html).toBe('<div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT}</div>');
		expect(html).not.toContain('<form>');
		expect(html).not.toContain('mceNonEditable');
		expect(html).not.toContain('data-sycomponent-slot');
	});

	it('keeps the slot when the server sent no rendering', async () => {
		await boot({components: {enabled: true}}, '<div data-sycomponent="Map">{MAP}</div>');

		expect(serialize()).toBe('<div data-sycomponent="Map">{MAP}</div>');
	});

	it('dispatches sycomponentedit on a double click', async () => {
		await boot(sy, '<div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT}</div>');

		const seen = [];
		editor.on('sycomponentedit', (event) => seen.push(event.target));
		const component = editor.getBody().querySelector('[data-sycomponent]');
		let prevented = false;

		editor.fire('dblclick', {
			target: component.querySelector('input'),
			preventDefault() {
				prevented = true;
			},
		});

		expect(prevented).toBe(true);
		expect(seen).toEqual([component]);
	});

	it('does nothing on a double click when components are disabled', async () => {
		await boot({}, '<div data-sycomponent="Contact">{CONTACT}</div>');

		const seen = [];
		editor.on('sycomponentedit', (event) => seen.push(event.target));
		editor.fire('dblclick', {target: editor.getBody().querySelector('[data-sycomponent]'), preventDefault() {}});

		expect(seen).toHaveLength(0);
	});
});

describe('translations', () => {
	const sy = {
		translations: {greeting: 'Bonjour'},
		translateUrl: '/editor/content/translate',
		translateLang: 'fr',
	};

	it('masks a placeholder with its value and restores it on save', async () => {
		await boot(sy, '<p>Say {"greeting"} now</p>');

		const span = editor.getBody().querySelector('span.sytranslate');
		expect(span.getAttribute('data-key')).toBe('greeting');
		expect(span.textContent).toBe('Bonjour');
		expect(span.classList.contains('mceNonEditable')).toBe(true);

		expect(serialize()).toBe('<p>Say {"greeting"} now</p>');
	});

	it('falls back to the key when the value is unknown', async () => {
		await boot(sy, '<p>{"missing"}</p>');

		expect(editor.getBody().querySelector('span.sytranslate').textContent).toBe('missing');
	});

	it('never masks inside a rendered component', async () => {
		await boot({
			...sy,
			components: {enabled: true},
			rendered: {Contact: '<span>{"greeting"}</span>'},
		}, '<div data-sycomponent="Contact" data-sycomponent-args="">{"greeting"}</div>');

		expect(editor.getBody().querySelectorAll('span.sytranslate')).toHaveLength(0);
		expect(serialize()).toBe('<div data-sycomponent="Contact" data-sycomponent-args="">{"greeting"}</div>');
	});

	it('registers the sytranslate toolbar button', async () => {
		await boot(sy);

		expect(editor.buttons.sytranslate).toBeDefined();
		expect(editor.buttons.sytranslate.text).toBe('Traduire');
	});

	it('inserts a new slot from the dialog and posts it', async () => {
		const fetchMock = vi.fn(async () => ({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({status: 'ok'}),
		}));
		vi.stubGlobal('fetch', fetchMock);
		await boot(sy, '<p>texte</p>');

		editor.buttons.sytranslate.onAction();
		const dialog = editor.dialogs[0];
		expect(dialog.initialData).toEqual({key: '', value: ''});

		dialog.onSubmit({
			getData: () => ({key: 'farewell', value: 'Au revoir'}),
			close: vi.fn(),
		});
		await Promise.resolve();

		const span = editor.getBody().querySelector('span.sytranslate[data-key="farewell"]');
		expect(span.textContent).toBe('Au revoir');
		expect(serialize()).toContain('{"farewell"}');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const body = fetchMock.mock.calls[0][1].body;
		expect(fetchMock.mock.calls[0][0]).toBe('/editor/content/translate');
		expect(body).toContain('key=farewell');
		expect(body).toContain('value=Au+revoir');
		expect(body).toContain('lang=fr');
	});

	it('edits an existing slot, prefilled, and syncs every occurrence', async () => {
		const fetchMock = vi.fn(async () => ({ok: true, status: 200, text: async () => '{"status":"ok"}'}));
		vi.stubGlobal('fetch', fetchMock);
		await boot(sy, '<p>{"greeting"} and {"greeting"}</p>');

		const first = editor.getBody().querySelector('span.sytranslate');
		editor.selection.node = first;

		editor.buttons.sytranslate.onAction();
		const dialog = editor.dialogs[0];
		expect(dialog.initialData).toEqual({key: 'greeting', value: 'Bonjour'});

		dialog.onSubmit({getData: () => ({key: 'greeting', value: 'Salut'}), close: vi.fn()});
		await Promise.resolve();

		const spans = editor.getBody().querySelectorAll('span.sytranslate[data-key="greeting"]');
		expect(Array.from(spans).map((span) => span.textContent)).toEqual(['Salut', 'Salut']);
		expect(serialize()).toBe('<p>{"greeting"} and {"greeting"}</p>');
	});

	it('ignores an empty key and does not post', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		await boot(sy, '<p>texte</p>');

		editor.buttons.sytranslate.onAction();
		const close = vi.fn();
		editor.dialogs[0].onSubmit({getData: () => ({key: '  ', value: 'x'}), close});

		expect(fetchMock).not.toHaveBeenCalled();
		expect(close).not.toHaveBeenCalled();
	});

	it('reports a refused translation without breaking the editor', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({
			ok: false,
			status: 403,
			text: async () => JSON.stringify({message: 'Forbidden'}),
		})));
		await boot(sy, '<p>texte</p>');

		editor.buttons.sytranslate.onAction();
		editor.dialogs[0].onSubmit({getData: () => ({key: 'k', value: 'v'}), close: vi.fn()});
		await flush();

		expect(editor.notifications[0].text).toContain('Forbidden');
		expect(editor.notifications[0].type).toBe('error');
	});

	it('opens the dialog on a double click on a slot', async () => {
		await boot(sy, '<p>{"greeting"}</p>');

		const span = editor.getBody().querySelector('span.sytranslate');
		editor.fire('dblclick', {target: span, preventDefault() {}});

		expect(editor.dialogs).toHaveLength(1);
		expect(editor.dialogs[0].initialData).toEqual({key: 'greeting', value: 'Bonjour'});
	});
});
