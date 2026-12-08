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
function boot(sy = {}, html = '<p>page</p>', stubOptions = {}, initOptions = {}) {
	hugerte = installHugerte(stubOptions);
	window.eval(sypluginsSource);

	const element = document.createElement('div');
	element.id = 'article-content';
	element.innerHTML = html;
	document.body.appendChild(element);

	return hugerte.init({target: element, inline: true, sy, ...initOptions}).then((editors) => {
		editor = editors[0];
		return editor;
	});
}

/**
 * Serialize like the editor does.
 *
 * `BeforeGetContent` fires before HugeRTE walks the DOM (`syplugins` detaches
 * the locked blocks there, so the serializer never sees them), `GetContent`
 * rewrites `content` afterwards.
 */
function serialize() {
	editor.fire('BeforeGetContent');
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

describe('bare data-sylock', () => {
	// Stored content from CKEditor 4: the lock is the attribute itself, so
	// `<div data-sylock>` (serialized `data-sylock=""`) locks the whole block.
	it('locks the block like the historical widget did', async () => {
		await boot({}, '<div data-sylock="" id="app"><strong>vue</strong></div>');

		const block = editor.getBody().querySelector('[data-sylock]');
		expect(block.getAttribute('contenteditable')).toBe('false');
		expect(block.classList.contains('mceNonEditable')).toBe(true);

		const html = serialize();

		expect(html).toContain('id="app"');
		expect(html).not.toContain('contenteditable');
		expect(html).not.toContain('mceNonEditable');
	});

	it('keeps the value the author wrote', async () => {
		await boot({}, '<div data-sylock="custom">bloc</div>');

		expect(editor.getBody().querySelector('[data-sylock]').getAttribute('contenteditable')).toBe('false');
		expect(serialize()).toContain('data-sylock="custom"');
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

describe('a full lock is opaque for the engine', () => {
	// Markup HugeRTE would otherwise destroy: a custom element, a template with
	// directive attributes, mustaches. `valid_elements` / `custom_elements` do
	// not save it (measured on HugeRTE 1.0.15), so the block never reaches the
	// parser nor the serializer.
	const source = '<p>avant</p><div data-sylock="" id="app"><h1 v-cloak>{{ msg }}</h1>'
		+ '<my-widget shadow="open"><span slot="label">Compteur</span>'
		+ '<template v-if="n"><b>{{ n }}</b></template></my-widget>'
		+ '<button class="btn btn-primary" v-on:click="count++">Count is: {{ count }}</button></div>'
		+ '<p>apres</p>';

	it('round-trips a web component subtree from a parsed source', async () => {
		await boot({}, '<p>page</p>');
		editor.setContent(source);

		const html = serialize();

		['<my-widget', '<template', '{{ n }}', 'shadow=', 'slot="label"', 'v-cloak', 'v-on:click='].forEach((fragment) => {
			expect(html).toContain(fragment);
		});
		expect(html).not.toContain('data-sy-lock');
	});

	it('round-trips the initial DOM of an inline editor', async () => {
		await boot({}, source);

		const html = serialize();

		expect(html).toContain('<my-widget');
		expect(html).toContain('<template');
		expect(html).toContain('{{ count }}');
		expect(html).not.toContain('data-sy-lock');
	});

	it('keeps the captured markup whatever happens inside', async () => {
		await boot({}, source);
		const lock = editor.getBody().querySelector('[data-sylock]');
		lock.innerHTML = '<p>casse</p>';

		const html = serialize();

		expect(html).toContain('<my-widget');
		expect(html).not.toContain('casse');
	});

	it('restores the block in the DOM after a round trip', async () => {
		await boot({}, source);
		serialize();

		expect(editor.getBody().querySelector('[data-sy-lock-raw]')).toBeNull();
		const lock = editor.getBody().querySelector('[data-sylock]');
		expect(lock).not.toBeNull();
		expect(lock.querySelector('my-widget')).not.toBeNull();
		expect(lock.getAttribute('contenteditable')).toBe('false');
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
		// The masking runs after the parser: without an explicit attribute the
		// span would stay editable (HugeRTE only converts the class on parse).
		expect(span.getAttribute('contenteditable')).toBe('false');

		expect(serialize()).toBe('<p>Say {"greeting"} now</p>');
		expect(serialize()).not.toContain('contenteditable');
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

	it('registers an icon-only sytranslate button', async () => {
		await boot(sy);

		expect(editor.buttons.sytranslate).toBeDefined();
		expect(editor.buttons.sytranslate.icon).toBe('sytranslate');
		expect(editor.buttons.sytranslate.text).toBeUndefined();
		expect(editor.buttons.sytranslate.tooltip).toBe('Insert a translation');
		expect(editor.icons.sytranslate).toContain('<svg');
		expect(editor.icons.sytranslate).toContain('currentColor');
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
		expect(span.getAttribute('contenteditable')).toBe('false');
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

describe('component dialog', () => {
	const metadata = {
		Contact: {
			label: 'Formulaire de contact',
			slot: '{CONTACT_FORM}',
			parameters: [
				{name: 'email', type: 'string', required: true},
				{name: 'subject', type: 'string', required: false, hasDefault: true, default: 'Bonjour'},
				{name: 'compact', type: 'bool', required: false},
			],
		},
		Map: {
			label: 'Carte',
			slot: '{MAP}',
			parameters: [{name: 'zoom', type: 'int', required: true}],
		},
	};

	const sy = {
		components: {enabled: true, allowlist: ['Contact', 'Map'], metadata, metadataUrl: null, renderUrl: '/editor/render'},
	};

	/** `fetch` that serves the render endpoint, and records every POST body. */
	function stubFetch(html = '<form class="contact">rendu</form>') {
		const posts = [];
		const mock = vi.fn(async (url, init) => {
			if (init && init.method === 'POST') {
				posts.push({url, body: new URLSearchParams(init.body)});
				return {ok: true, status: 200, json: async () => ({status: 'ok', html})};
			}
			return {ok: true, status: 200, json: async () => ({components: metadata})};
		});
		vi.stubGlobal('fetch', mock);
		return {posts, mock};
	}

	it('registers an icon-only sycomponent button', async () => {
		await boot(sy);

		expect(editor.buttons.sycomponent).toBeDefined();
		expect(editor.buttons.sycomponent.icon).toBe('sycomponent');
		// HugeRTE renders `icon` *and* `text`: keeping both would widen the
		// button, the tooltip carries the label.
		expect(editor.buttons.sycomponent.text).toBeUndefined();
		expect(editor.buttons.sycomponent.tooltip).toBe('Insérer un composant');
		expect(editor.icons.sycomponent).toContain('<svg');
		expect(editor.icons.sycomponent).toContain('currentColor');
	});

	it('falls back to a label when the registry has no addIcon', async () => {
		await boot(sy, '<p>page</p>', {icons: false});

		expect(editor.buttons.sycomponent.icon).toBeUndefined();
		expect(editor.buttons.sycomponent.text).toBe('Composant');
	});

	it('uses the metadata to build one field per constructor parameter', async () => {
		stubFetch();
		await boot(sy);

		editor.buttons.sycomponent.onAction();
		await flush();

		const dialog = editor.dialogs[0];
		expect(dialog.title).toBe('Insérer un composant');
		const items = dialog.body.items;
		expect(items[0]).toMatchObject({type: 'selectbox', name: 'component'});
		expect(items[0].items.map((item) => item.value)).toEqual(['Contact', 'Map']);
		expect(items[0].items[0].text).toBe('Formulaire de contact');
		expect(items.slice(1).map((item) => item.name)).toEqual(['p:email', 'p:subject', 'p:compact']);
		// A default is prefilled; a required field is flagged in its label.
		expect(dialog.initialData['p:subject']).toBe('Bonjour');
		expect(items[1].label).toBe('Email *');
		expect(items[3].type).toBe('selectbox');
	});

	it('inserts a component, renders it and saves the slot', async () => {
		const {posts} = stubFetch();
		await boot(sy);

		editor.buttons.sycomponent.onAction();
		await flush();
		editor.dialogs[0].onSubmit({
			getData: () => ({component: 'Contact', 'p:email': 'a@b.c', 'p:subject': '', 'p:compact': '1'}),
			close: vi.fn(),
		});
		await flush();

		const component = editor.getBody().querySelector('[data-sycomponent]');
		expect(component.getAttribute('data-sycomponent')).toBe('Contact');
		expect(JSON.parse(component.getAttribute('data-sycomponent-args'))).toEqual({email: 'a@b.c', compact: true});
		expect(component.innerHTML).toBe('<form class="contact">rendu</form>');
		expect(component.getAttribute('contenteditable')).toBe('false');

		expect(posts).toHaveLength(1);
		expect(posts[0].body.get('component')).toBe('Contact');
		expect(JSON.parse(posts[0].body.get('args'))).toEqual({email: 'a@b.c', compact: true});

		const html = serialize();
		expect(html).toContain('data-sycomponent="Contact"');
		expect(html).not.toContain('<form');
		expect(html).toContain('{CONTACT_FORM}');
	});

	it('refuses an insertion with a missing required field', async () => {
		const {posts} = stubFetch();
		await boot(sy);

		editor.buttons.sycomponent.onAction();
		await flush();
		editor.dialogs[0].onSubmit({
			getData: () => ({component: 'Contact', 'p:email': '', 'p:subject': 'x', 'p:compact': ''}),
			close: vi.fn(),
		});
		await flush();

		expect(editor.notifications[0].text).toContain('Email');
		expect(posts).toHaveLength(0);
		expect(editor.getBody().querySelector('[data-sycomponent]')).toBeNull();
	});

	it('validates a typed parameter', async () => {
		const {posts} = stubFetch();
		await boot({components: {...sy.components, allowlist: ['Map']}});

		editor.buttons.sycomponent.onAction();
		await flush();
		editor.dialogs[0].onSubmit({
			getData: () => ({component: 'Map', 'p:zoom': 'douze'}),
			close: vi.fn(),
		});
		await flush();

		expect(editor.notifications[0].text).toContain('entier');
		expect(posts).toHaveLength(0);
	});

	it('redraws the fields when another component is selected', async () => {
		stubFetch();
		await boot(sy);

		editor.buttons.sycomponent.onAction();
		await flush();

		const dialog = editor.dialogs[0];
		const redialed = [];
		const api = {getData: () => ({component: 'Map'}), redial: (spec) => redialed.push(spec)};

		dialog.onChange(api, {name: 'component'});

		expect(redialed).toHaveLength(1);
		expect(redialed[0].initialData.component).toBe('Map');
		// The body is rebuilt for the new component: a `select` body is static.
		expect(redialed[0].body.items.map((item) => item.name)).toEqual(['component', 'p:zoom']);
		expect(redialed[0].body.items[0].items.map((item) => item.value)).toEqual(['Contact', 'Map']);
		expect(redialed[0].title).toBe('Insérer un composant');

		// Another field, or the same component, never redraws the dialog.
		dialog.onChange(api, {name: 'p:subject'});
		dialog.onChange({getData: () => ({component: 'Contact'}), redial: (spec) => redialed.push(spec)}, {name: 'component'});
		expect(redialed).toHaveLength(1);
	});

	it('turns an edited widget into another component instead of inserting one', async () => {
		const {posts} = stubFetch('<div class="card poc-map">carte</div>');
		await boot({
			...sy,
			slots: {Contact: '{CONTACT_FORM}'},
			rendered: {Contact: '<form class="contact"></form>'},
		}, '<div data-sycomponent="Contact" data-sycomponent-args="{&quot;email&quot;:&quot;a@b.c&quot;}">{CONTACT_FORM}</div>');

		const component = editor.getBody().querySelector('[data-sycomponent]');
		editor.fire('dblclick', {target: component, preventDefault() {}});
		await flush();

		const dialog = editor.dialogs[0];
		expect(dialog.initialData['p:email']).toBe('a@b.c');

		const redialed = [];
		dialog.onChange({getData: () => ({component: 'Map'}), redial: (spec) => redialed.push(spec)}, {name: 'component'});
		// The fields of `Map` are empty: the previous arguments are not reused.
		expect(redialed[0].initialData).toEqual({component: 'Map', 'p:zoom': ''});

		redialed[0].onSubmit({getData: () => ({component: 'Map', 'p:zoom': '8'}), close: vi.fn()});
		await flush();

		const nodes = editor.getBody().querySelectorAll('[data-sycomponent]');
		expect(nodes).toHaveLength(1);
		expect(nodes[0]).toBe(component);
		expect(component.getAttribute('data-sycomponent')).toBe('Map');
		expect(component.getAttribute('data-sycomponent-args')).toBe('{"zoom":8}');
		expect(component.innerHTML).toBe('<div class="card poc-map">carte</div>');
		expect(posts).toHaveLength(1);
		expect(JSON.parse(posts[0].body.get('args'))).toEqual({zoom: 8});
		expect(serialize()).toContain('{MAP}');
	});

	it('edits a component, keeps its slot and refreshes the render', async () => {
		const {posts} = stubFetch('<form class="contact">nouveau</form>');
		await boot({
			...sy,
			slots: {Contact: '{CONTACT_FORM}'},
			rendered: {Contact: '<form class="contact">ancien</form>'},
		}, '<div data-sycomponent="Contact" data-sycomponent-args="{&quot;email&quot;:&quot;a@b.c&quot;}">{CONTACT_FORM}</div>');

		const component = editor.getBody().querySelector('[data-sycomponent]');
		component.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
		editor.fire('dblclick', {target: component.querySelector('form') || component, preventDefault() {}});
		await flush();

		const dialog = editor.dialogs[0];
		expect(dialog.title).toBe('Modifier le composant');
		expect(dialog.initialData['p:email']).toBe('a@b.c');

		dialog.onSubmit({
			getData: () => ({component: 'Contact', 'p:email': 'c@d.e', 'p:subject': '', 'p:compact': ''}),
			close: vi.fn(),
		});
		await flush();

		expect(component.getAttribute('data-sycomponent-args')).toBe('{"email":"c@d.e"}');
		expect(component.innerHTML).toBe('<form class="contact">nouveau</form>');
		expect(posts.map((post) => JSON.parse(post.body.get('args')))).toEqual([{email: 'c@d.e'}]);
		expect(serialize()).toContain('{CONTACT_FORM}');
	});

	it('opens its own context menu on a component, never in the saved content', async () => {
		stubFetch();
		await boot(sy, '<p>page</p><div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT_FORM}</div>');

		const component = editor.getBody().querySelector('[data-sycomponent]');
		const event = new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 40, clientY: 60});
		component.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
		const menu = document.querySelector('.sy-wysiwyg-menu');
		expect(menu).not.toBeNull();
		expect(Array.from(menu.querySelectorAll('button')).map((button) => button.textContent))
			.toEqual(['Modifier le composant', 'Supprimer le composant']);

		menu.querySelector('button').click();
		await flush();

		expect(editor.dialogs[0].title).toBe('Modifier le composant');
		// Le menu n'existe que le temps de son affichage.
		expect(document.querySelector('.sy-wysiwyg-menu')).toBeNull();
		expect(serialize()).not.toContain('sy-wysiwyg-menu');
	});

	it('keeps the native menu on editable text', async () => {
		stubFetch();
		await boot(sy, '<p>page</p>');

		const event = new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 10, clientY: 10});
		editor.getBody().querySelector('p').dispatchEvent(event);

		expect(event.defaultPrevented).toBe(false);
		expect(document.querySelector('.sy-wysiwyg-menu')).toBeNull();
	});

	it('offers the translation entries on a slot', async () => {
		stubFetch();
		await boot({...sy, translations: {greeting: 'Bonjour'}}, '<p>Dit {"greeting"}</p>');

		const span = editor.getBody().querySelector('span.sytranslate');
		span.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 20, clientY: 30}));

		const menu = document.querySelector('.sy-wysiwyg-menu');
		expect(Array.from(menu.querySelectorAll('button')).map((button) => button.textContent))
			.toEqual(['Modifier la traduction', 'Supprimer la traduction']);

		menu.querySelectorAll('button')[1].click();
		await flush();

		expect(editor.getBody().querySelector('span.sytranslate')).toBeNull();
		expect(serialize()).toBe('<p>Dit </p>');
	});

	it('shows a HugeRTE icon on each context menu entry', async () => {
		stubFetch();
		await boot(sy, '<p>page</p><div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT_FORM}</div>');

		editor.getBody().querySelector('[data-sycomponent]')
			.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 40, clientY: 60}));

		const buttons = Array.from(document.querySelectorAll('.sy-wysiwyg-menu button'));
		expect(buttons).toHaveLength(2);
		expect(buttons[0].textContent).toBe('Modifier le composant');
		expect(buttons[1].textContent).toBe('Supprimer le composant');

		// `edit-block` pour modifier, `remove` pour l'entrée destructrice : les
		// icônes gardent la taille native de HugeRTE (24 px, celle du menu
		// contextuel officiel).
		buttons.forEach((button) => {
			const svg = button.querySelector('.sy-wysiwyg-menu-icon svg');
			expect(svg).not.toBeNull();
			expect(svg.getAttribute('width')).toBe('24');
			expect(svg.getAttribute('height')).toBe('24');
			expect(svg.style.fill).toBe('currentColor');
			// Sans `viewBox` explicite, la moindre mise à l'échelle rognerait le tracé.
			expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
		});
		expect(buttons[0].querySelector('svg').innerHTML).toContain('M4 4h8v8H4z');
		expect(buttons[1].querySelector('svg').innerHTML).toContain('M6 6h12v12H6z');
	});

	it('keeps plain labels when the registry exposes no icon', async () => {
		stubFetch();
		await boot(sy, '<p>Dit {"greeting"}</p>', {icons: false});

		editor.getBody().querySelector('span.sytranslate')
			.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 20, clientY: 30}));

		const buttons = Array.from(document.querySelectorAll('.sy-wysiwyg-menu button'));
		expect(buttons.map((button) => button.textContent)).toEqual(['Modifier la traduction', 'Supprimer la traduction']);
		expect(document.querySelector('.sy-wysiwyg-menu svg')).toBeNull();
	});

	it('opens its own dialog on a double click when no consumer listens', async () => {
		stubFetch();
		await boot(sy, '<div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT_FORM}</div>');

		editor.fire('dblclick', {
			target: editor.getBody().querySelector('[data-sycomponent]'),
			preventDefault() {},
		});
		await flush();

		expect(editor.dialogs[0].initialData).toMatchObject({component: 'Contact'});
	});

	it('fetches the catalogue from metadata-url when nothing is embedded', async () => {
		stubFetch();
		await boot({components: {enabled: true, allowlist: ['Contact'], metadataUrl: '/editor/components', renderUrl: null}});

		editor.buttons.sycomponent.onAction();
		await flush();

		expect(window.fetch).toHaveBeenCalledWith('/editor/components', expect.objectContaining({method: 'GET'}));
		expect(editor.dialogs[0].body.items[0].items[0].text).toBe('Formulaire de contact');
	});

	it('falls back to a JSON textarea without any metadata', async () => {
		stubFetch();
		await boot({components: {enabled: true, allowlist: ['Legacy']}});

		editor.buttons.sycomponent.onAction();
		await flush();

		const items = editor.dialogs[0].body.items;
		expect(items).toHaveLength(2);
		expect(items[1]).toMatchObject({type: 'textarea', name: 'p:json'});
	});

	it('reports an empty allowlist instead of opening a dialog', async () => {
		stubFetch();
		await boot({components: {enabled: true, allowlist: []}});

		editor.buttons.sycomponent.onAction();
		await flush();

		expect(editor.dialogs).toHaveLength(0);
		expect(editor.notifications[0].text).toBe('Aucun composant autorisé');
	});
});

describe('creatediv', () => {
	it('registers the creatediv toolbar button', async () => {
		await boot({});

		expect(editor.buttons.creatediv).toBeDefined();
		expect(editor.buttons.creatediv.text).toBe('Div');
	});

	it('wraps the selection in a div with the requested classes', async () => {
		await boot({}, '<p>texte</p>');

		editor.selection.content = '<p>texte</p>';
		editor.buttons.creatediv.onAction();
		editor.dialogs[0].onSubmit({getData: () => ({classes: 'row  col-md-6'}), close: vi.fn()});

		expect(editor.getBody().innerHTML).toContain('<div class="row  col-md-6"><p>texte</p></div>');
	});

	it('inserts an empty paragraph without classes and escapes the value', async () => {
		await boot({}, '<p>texte</p>');

		editor.selection.content = '';
		editor.buttons.creatediv.onAction();
		editor.dialogs[0].onSubmit({getData: () => ({classes: '  '}), close: vi.fn()});

		expect(editor.getBody().innerHTML).toContain('<div><p><br></p></div>');

		editor.buttons.creatediv.onAction();
		editor.dialogs[1].onSubmit({getData: () => ({classes: 'a"b<c'}), close: vi.fn()});

		// jsdom ré-sérialise `&lt;` en `<` : seul le guillemet reste échappé.
		expect(editor.getBody().innerHTML).toContain('<div class="a&quot;b<c">');
	});
});

describe('insert line (selection frame)', () => {
	const metadata = {
		Contact: {
			label: 'Formulaire de contact',
			slot: '{CONTACT_FORM}',
			parameters: [
				{name: 'email', type: 'string', required: true},
				{name: 'subject', type: 'string', required: false, hasDefault: true, default: 'Bonjour'},
			],
		},
	};

	const sy = {
		insertLine: true,
		components: {enabled: true, allowlist: ['Contact'], metadata, metadataUrl: null, renderUrl: '/editor/render'},
	};

	/** `fetch` serving the component render endpoint. */
	function stubRender(html = '<form class="contact">rendu</form>') {
		vi.stubGlobal('fetch', vi.fn(async () => ({ok: true, status: 200, json: async () => ({status: 'ok', html})})));
	}

	const trailing = '<p>page</p><div data-sycomponent="Contact" data-sycomponent-args="">{CONTACT_FORM}</div>';

	/** Real blocks of the body: the insertion bar and the markers are not. */
	function blocks() {
		return Array.from(editor.getBody().children).filter((element) => element.getAttribute('data-mce-bogus') === null);
	}

	/** Put the caret in `node`, the way a click does, and let HugeRTE notify. */
	function select(node) {
		editor.selection.node = node;
		editor.fire('NodeChange');
	}

	function menuLabels() {
		return Array.from(document.querySelectorAll('.sy-wysiwyg-menu button')).map((button) => button.textContent);
	}

	it('inserts a paragraph after a selected component on Enter', async () => {
		await boot({insertLine: true}, trailing);

		const component = editor.getBody().querySelector('[data-sycomponent]');
		editor.selection.node = component;
		// `keyup` : HugeRTE traite déjà `keydown`, et un bloc inséré depuis cet
		// événement est supprimé au relâchement de la touche.
		component.dispatchEvent(new KeyboardEvent('keyup', {key: 'Enter', bubbles: true, cancelable: true}));

		const nodes = blocks();
		expect(nodes.indexOf(component)).toBe(1);
		expect(nodes[2].tagName).toBe('P');
		expect(nodes[2].innerHTML).toBe('<br>');
	});

	it('leaves Enter alone when the feature is off', async () => {
		await boot({}, trailing);

		const component = editor.getBody().querySelector('[data-sycomponent]');
		editor.selection.node = component;
		component.dispatchEvent(new KeyboardEvent('keyup', {key: 'Enter', bubbles: true, cancelable: true}));
		expect(editor.getBody().querySelectorAll('p')).toHaveLength(1);
	});

	it('frames the block holding the caret and puts a "+" on both edges', async () => {
		await boot(sy, trailing);
		const before = editor.getBody().innerHTML;
		const api = editor.__syInsertLine;

		select(editor.getBody().querySelector('p'));

		expect(api.frame.getAttribute('data-visible')).toBe('1');
		expect(api.before.getAttribute('data-visible')).toBe('1');
		expect(api.after.getAttribute('data-visible')).toBe('1');
		expect(api.frame.parentNode).toBe(document.body);
		// Overlays only: the content is untouched.
		expect(editor.getBody().innerHTML).toBe(before);
	});

	it('frames the whole paragraph when the caret sits inside inline markup', async () => {
		await boot(sy, '<p>a <strong>b</strong></p><p>c</p>');
		const paragraph = editor.getBody().querySelector('p');

		select(paragraph.querySelector('strong'));

		expect(editor.__syInsertLine.blockOf(paragraph.querySelector('strong'))).toBe(paragraph);
		expect(editor.__syInsertLine.frame.getAttribute('data-visible')).toBe('1');
	});

	it('the top "+" inserts a block before the framed block', async () => {
		await boot(sy, trailing);
		const paragraph = editor.getBody().querySelector('p');
		const api = editor.__syInsertLine;

		select(paragraph);
		api.before.click();

		expect(menuLabels()).toEqual(['Paragraphe', 'Composant…', 'Image…', 'Tableau…', 'Div…']);
		document.querySelectorAll('.sy-wysiwyg-menu button')[0].click();

		const nodes = blocks();
		expect(nodes[0].tagName).toBe('P');
		expect(nodes[0].innerHTML).toBe('<br>');
		expect(nodes[1]).toBe(paragraph);
		expect(editor.getBody().querySelector('[data-sycomponent]')).not.toBeNull();
	});

	it('the bottom "+" inserts a block after the framed block', async () => {
		await boot(sy, trailing);
		const paragraph = editor.getBody().querySelector('p');
		const api = editor.__syInsertLine;

		select(paragraph);
		api.after.click();

		expect(menuLabels()).toEqual(['Paragraphe', 'Composant…', 'Image…', 'Tableau…', 'Div…']);
		document.querySelectorAll('.sy-wysiwyg-menu button')[0].click();

		const nodes = blocks();
		expect(nodes[0]).toBe(paragraph);
		expect(nodes[1].tagName).toBe('P');
		expect(nodes[1].innerHTML).toBe('<br>');
		expect(editor.getBody().querySelector('[data-sycomponent]')).not.toBeNull();
	});

	it('frames a locked component and adds a block after it', async () => {
		await boot(sy, trailing);
		const component = editor.getBody().querySelector('[data-sycomponent]');
		const api = editor.__syInsertLine;

		select(component);
		expect(api.frame.getAttribute('data-visible')).toBe('1');

		api.after.click();
		document.querySelectorAll('.sy-wysiwyg-menu button')[0].click();

		const nodes = blocks();
		expect(nodes[1]).toBe(component);
		expect(nodes[2].tagName).toBe('P');
	});

	it('drops the frame on a click outside the content', async () => {
		await boot(sy, trailing);
		const api = editor.__syInsertLine;

		select(editor.getBody().querySelector('p'));
		expect(api.frame.getAttribute('data-visible')).toBe('1');

		document.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true}));

		expect(api.frame.getAttribute('data-visible')).toBe('0');
		expect(api.before.getAttribute('data-visible')).toBe('0');
	});

	it('offers no affordance when the feature is off', async () => {
		await boot({}, trailing);

		expect(editor.__syInsertLine).toBeUndefined();
		expect(document.querySelector('.sy-insert-frame')).toBeNull();
		expect(document.querySelector('.sy-insert-add')).toBeNull();
	});

	it('offers the insertion menu from the component context menu', async () => {
		await boot(sy, trailing);

		const component = editor.getBody().querySelector('[data-sycomponent]');
		component.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 10, clientY: 10}));

		expect(menuLabels()).toEqual(['Insérer un bloc après', 'Modifier le composant', 'Supprimer le composant']);

		document.querySelectorAll('.sy-wysiwyg-menu button')[0].click();
		expect(menuLabels()).toEqual(['Paragraphe', 'Composant…', 'Image…', 'Tableau…', 'Div…']);
	});

	it('targets the inner block, so a column can receive a block', async () => {
		const row = '<div class="row"><div class="col"><p>gauche</p></div><div class="col"><p>droite</p></div></div>';
		await boot(sy, row);

		const right = Array.from(editor.getBody().querySelectorAll('.col p'))[1];
		select(right);

		expect(editor.__syInsertLine.blockOf(right)).toBe(right);

		editor.__syInsertLine.after.click();
		document.querySelectorAll('.sy-wysiwyg-menu button')[0].click();

		const column = right.parentNode;
		expect(column.children).toHaveLength(2);
		expect(column.children[1].tagName).toBe('P');
		expect(column.children[1].innerHTML).toBe('<br>');
	});

	it('climbs one level at a time with the corner button', async () => {
		const row = '<div class="row"><div class="col"><p>gauche</p></div><div class="col"><p>droite</p></div></div>';
		await boot(sy, row);

		const paragraph = Array.from(editor.getBody().querySelectorAll('.col p'))[1];
		const column = paragraph.parentNode;
		const api = editor.__syInsertLine;

		select(paragraph);
		expect(api.up.getAttribute('data-visible')).toBe('1');

		api.up.click();
		// The frame is now the column itself.
		expect(api.block()).toBe(column);
		expect(api.up.getAttribute('data-visible')).toBe('1');

		api.raise();
		expect(api.block()).toBe(column.parentNode);
		expect(api.after.getAttribute('data-visible')).toBe('1');
		// Reached the row: nothing left to climb.
		expect(api.up.getAttribute('data-visible')).toBe('0');

		api.lower();
		expect(api.up.getAttribute('data-visible')).toBe('1');
	});

	it('climbs with Alt+ArrowUp and comes back with Alt+ArrowDown', async () => {
		const row = '<div class="row"><div class="col"><p>gauche</p></div></div>';
		await boot(sy, row);

		const paragraph = editor.getBody().querySelector('.col p');
		const body = editor.getBody();

		select(paragraph);
		body.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true}));
		// One climb: the frame is the `.col`.
		expect(editor.__syInsertLine.block()).toBe(paragraph.parentNode);
		expect(editor.__syInsertLine.frame.getAttribute('data-visible')).toBe('1');

		body.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true}));
		expect(editor.__syInsertLine.block()).toBe(paragraph);
	});

	it('lists the snippets under « Modèle… » and inserts the chosen one', async () => {
		await boot(sy, trailing, {}, {
			templates: [{title: 'Encart', description: 'Bloc', content: '<div class="alert alert-info">Encart</div>'}],
		});

		select(editor.getBody().querySelector('p'));
		editor.__syInsertLine.after.click();

		expect(menuLabels()).toEqual(['Paragraphe', 'Composant…', 'Image…', 'Tableau…', 'Modèle…', 'Div…']);

		// The entry opens a second menu with the snippets of the list.
		document.querySelectorAll('.sy-wysiwyg-menu button')[4].click();
		await flush();

		expect(menuLabels()).toEqual(['Encart']);
		document.querySelectorAll('.sy-wysiwyg-menu button')[0].click();

		const nodes = blocks();
		expect(nodes[1].className).toBe('alert alert-info');
		expect(nodes[1].textContent).toBe('Encart');
		expect(nodes[2].getAttribute('data-sycomponent')).toBe('Contact');
	});

	it('registers a template button whose dialog previews and inserts', async () => {
		await boot(sy, trailing, {}, {
			templates: [
				{title: 'Encart', content: '<div class="alert alert-info">Encart</div>'},
				{title: 'Deux colonnes', content: '<div class="row"></div>'},
			],
		});

		const button = editor.buttons.sytemplate;
		expect(button).toBeTruthy();
		expect(button.icon).toBe('template');

		button.onAction();
		await flush();

		const dialog = editor.dialogs[0];
		expect(dialog.title).toBe('Insérer un modèle');
		const field = dialog.body.items[0];
		expect(field.type).toBe('selectbox');
		expect(field.items.map((item) => item.text)).toEqual(['Encart', 'Deux colonnes']);
		// The preview panel exists in the body the dialog gets.
		expect(dialog.body.items[1].html).toContain('sy-template-preview');

		const paragraph = editor.getBody().querySelector('p');
		select(paragraph);

		const closed = vi.fn();
		dialog.onSubmit({getData: () => ({template: '1'}), close: closed});

		expect(closed).toHaveBeenCalled();
		const nodes = blocks();
		expect(nodes[0]).toBe(paragraph);
		expect(nodes[1].className).toBe('row');
	});

	/** The dialog's preview iframe, as `previewFrame()` finds it. */
	function mountPreviewFrame() {
		const wrap = document.createElement('div');
		wrap.className = 'sy-template-preview';
		const frame = document.createElement('iframe');
		wrap.appendChild(frame);
		document.body.appendChild(wrap);
		return frame;
	}

	function previewResponse(html, css) {
		return vi.fn(() => Promise.resolve({
			ok: true,
			status: 200,
			json: () => Promise.resolve({status: 'ok', html, css}),
		}));
	}

	const PLACE_LIST = '/assets/wysiwyg/templates/place/fr.json';

	it('asks the consumer endpoint for a rendered preview', async () => {
		await boot({
			previewUrl: '/editor/place/template-preview',
			translateLang: 'fr',
			templates: [
				{title: 'Encart', content: '<div class="alert">Encart</div>', list: PLACE_LIST, index: 0},
				{title: 'Deux colonnes', content: '<div class="row"></div>', list: PLACE_LIST, index: 1},
			],
		});

		// Drain the deferred preview of the previous test: it looks its iframe
		// up in the whole document and would write into this one.
		await flush();
		const frame = mountPreviewFrame();
		const fetchMock = previewResponse('<h2>Mon titre</h2>', ['/assets/css/place.css']);
		vi.stubGlobal('fetch', fetchMock);

		editor.buttons.sytemplate.onAction();
		await flush();
		await flush();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe('/editor/place/template-preview');
		expect(init.method).toBe('POST');
		expect(init.credentials).toBe('same-origin');
		// A title is translated and not unique: the list URL and the index
		// are what identify the template server-side.
		expect(init.body.get('list')).toBe(PLACE_LIST);
		expect(init.body.get('index')).toBe('0');
		expect(init.body.get('lang')).toBe('fr');

		const doc = frame.contentDocument;
		expect(doc.body.innerHTML).toContain('<h2>Mon titre</h2>');
		expect(doc.head.innerHTML).toContain('/assets/css/place.css');
	});

	it('falls back to the raw snippet when the preview fails', async () => {
		await boot({
			previewUrl: '/editor/place/template-preview',
			templates: [{title: 'Encart', content: '<div class="alert">Encart</div>', list: PLACE_LIST, index: 0}],
		});

		// Drain the deferred preview of the previous test: it looks its iframe
		// up in the whole document and would write into this one.
		await flush();
		const frame = mountPreviewFrame();
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ok: false, status: 500, json: () => Promise.resolve(null)})));

		editor.buttons.sytemplate.onAction();
		await flush();
		await flush();

		// The snippet still shows: a failed preview must not empty the dialog.
		expect(frame.contentDocument.body.innerHTML).toContain('<div class="alert">Encart</div>');
	});

	it('keeps the last chosen template when an older preview answers late', async () => {
		await boot({
			previewUrl: '/editor/place/template-preview',
			templates: [
				{title: 'Encart', content: '<div class="alert">Encart</div>', list: PLACE_LIST, index: 0},
				{title: 'Deux colonnes', content: '<div class="row"></div>', list: PLACE_LIST, index: 1},
			],
		});

		// Drain the deferred preview of the previous test: it looks its iframe
		// up in the whole document and would write into this one.
		await flush();
		const frame = mountPreviewFrame();

		const pending = [];
		vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => pending.push(resolve))));
		const answer = (html) => ({ok: true, status: 200, json: () => Promise.resolve({status: 'ok', html, css: []})});

		editor.buttons.sytemplate.onAction();
		await flush();
		expect(pending).toHaveLength(1);

		// The author picks another entry while the first answer is in flight.
		editor.dialogs[0].onChange({getData: () => ({template: '1'})}, {name: 'template'});
		await flush();
		expect(pending).toHaveLength(2);

		// The stale answer lands last: it must not overwrite the current entry.
		pending[1](answer('<p>deux colonnes</p>'));
		await flush();
		pending[0](answer('<p>encart</p>'));
		await flush();

		const body = frame.contentDocument.body.innerHTML;
		expect(body).toContain('deux colonnes');
		expect(body).not.toContain('encart');
	});

	it('does not request a preview without an endpoint', async () => {
		await boot({
			templates: [{title: 'Encart', content: '<div class="alert">Encart</div>', list: PLACE_LIST, index: 0}],
		});

		// Drain the deferred preview of the previous test: it looks its iframe
		// up in the whole document and would write into this one.
		await flush();
		const frame = mountPreviewFrame();
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		editor.buttons.sytemplate.onAction();
		await flush();

		expect(fetchMock).not.toHaveBeenCalled();
		expect(frame.contentDocument.body.innerHTML).toContain('<div class="alert">Encart</div>');
	});

	it('does not register the template button without templates', async () => {
		await boot(sy, trailing);
		expect(editor.buttons.sytemplate).toBeUndefined();
	});

	it('flattens named template lists', async () => {
		await boot(sy, trailing, {}, {
			templates: [{name: 'article', templates: [{title: 'Deux colonnes', content: '<div class="row"></div>'}]}],
		});

		select(editor.getBody().querySelector('p'));
		editor.__syInsertLine.after.click();
		document.querySelectorAll('.sy-wysiwyg-menu button')[4].click();
		await flush();

		expect(menuLabels()).toEqual(['Deux colonnes']);
	});

	it('hides « Modèle… » when no template is configured', async () => {
		await boot(sy, trailing);

		select(editor.getBody().querySelector('p'));
		editor.__syInsertLine.after.click();

		expect(menuLabels()).not.toContain('Modèle…');
	});

	it('drops the CKEditor-era trailing filler paragraph of a snippet', async () => {
		await boot(sy, trailing, {}, {
			templates: [{title: 'Deux colonnes', content: '<div class="row"><div class="col">a</div></div><p>&nbsp;</p>'}],
		});

		const paragraph = editor.getBody().querySelector('p');
		select(paragraph);
		editor.buttons.sytemplate.onAction();
		await flush();

		editor.dialogs[0].onSubmit({getData: () => ({template: '0'}), close: () => {}});

		const nodes = blocks();
		expect(nodes.map((node) => node.tagName)).toEqual(['P', 'DIV', 'DIV']);
	});

	it('drops the host paragraph when the image dialog is cancelled', async () => {
		await boot(sy, trailing, {}, {});
		select(editor.getBody().querySelector('p'));
		const before = blocks().length;

		editor.__syInsertLine.after.click();
		document.querySelectorAll('.sy-wysiwyg-menu button')[2].click();

		// The paragraph exists while the dialog is open, waiting for the image.
		expect(blocks().length).toBe(before + 1);
		expect(editor.commands.map((command) => command.name)).toContain('mceImage');

		// Cancelling closes the dialog without touching the content.
		editor.fire('CloseWindow', {dialog: {}});
		expect(blocks().length).toBe(before);
	});

	it('keeps the host paragraph when the dialog inserted something', async () => {
		await boot(sy, trailing, {}, {});
		select(editor.getBody().querySelector('p'));
		const before = blocks().length;

		editor.__syInsertLine.after.click();
		document.querySelectorAll('.sy-wysiwyg-menu button')[2].click();
		const host = blocks()[1];
		host.innerHTML = '<img src="/x.png">';

		editor.fire('CloseWindow', {dialog: {}});
		expect(blocks().length).toBe(before + 1);
	});

	it('opens the table dialog from the insertion menu', async () => {
		await boot(sy, trailing, {}, {});
		select(editor.getBody().querySelector('p'));

		editor.__syInsertLine.after.click();
		document.querySelectorAll('.sy-wysiwyg-menu button')[3].click();

		expect(editor.commands.map((command) => command.name)).toEqual(['mceInsertTableDialog']);
	});

	it('frames the block under the pointer on hover', async () => {
		await boot(sy, trailing, {}, {});
		const paragraph = editor.getBody().querySelector('p');

		paragraph.dispatchEvent(new MouseEvent('mousemove', {bubbles: true}));
		await new Promise((resolve) => setTimeout(resolve, 40));

		expect(editor.__syInsertLine.hover.getAttribute('data-visible')).toBe('1');
		expect(editor.__syInsertLine.hover.style.width).not.toBe('');

		editor.getBody().dispatchEvent(new MouseEvent('mouseleave', {bubbles: true}));
		expect(editor.__syInsertLine.hover.getAttribute('data-visible')).toBe('0');
	});

	it('follows the caret, not the box under the pointer', async () => {
		await boot({insertLine: true}, '<div class="col"><p>colonne</p></div>');

		const column = editor.getBody().querySelector('.col');
		const paragraph = column.querySelector('p');
		// The pointer sits in the empty padding of the column: the box under
		// it is the column, but a click puts the caret in the paragraph.
		document.caretRangeFromPoint = () => {
			const range = document.createRange();
			range.setStart(paragraph.firstChild, 0);
			return range;
		};

		try {
			column.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientX: 10, clientY: 10}));
			await new Promise((resolve) => setTimeout(resolve, 40));

			expect(editor.__syInsertLine.hovered()).toBe(paragraph);
		} finally {
			delete document.caretRangeFromPoint;
		}
	});

	it('keeps the ring when the content scrolls under a still pointer', async () => {
		await boot({insertLine: true}, '<p>page</p>');

		const paragraph = editor.getBody().querySelector('p');
		paragraph.dispatchEvent(new MouseEvent('mousemove', {bubbles: true}));
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(editor.__syInsertLine.hovered()).toBe(paragraph);

		document.dispatchEvent(new Event('scroll', {bubbles: true}));
		await new Promise((resolve) => setTimeout(resolve, 40));

		expect(editor.__syInsertLine.hovered()).toBe(paragraph);
		expect(editor.__syInsertLine.hover.getAttribute('data-visible')).toBe('1');
	});

	it('rings the locked island, never a block rendered inside it', async () => {
		await boot({insertLine: true}, '<div data-sylock="html" contenteditable="false"><p>verrouillé</p></div>');

		const island = editor.getBody().querySelector('[data-sylock="html"]');
		const paragraph = island.querySelector('p');
		document.caretRangeFromPoint = () => {
			const range = document.createRange();
			range.setStart(paragraph.firstChild, 0);
			return range;
		};

		try {
			paragraph.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientX: 10, clientY: 10}));
			await new Promise((resolve) => setTimeout(resolve, 40));

			expect(editor.__syInsertLine.hovered()).toBe(island);
		} finally {
			delete document.caretRangeFromPoint;
		}
	});

	it('inserts a component at the aimed point, below the trailing block', async () => {
		stubRender();
		await boot(sy, trailing);

		select(editor.getBody().querySelector('[data-sycomponent]'));
		editor.__syInsertLine.after.click();
		document.querySelectorAll('.sy-wysiwyg-menu button')[1].click();
		await flush();

		expect(editor.dialogs[0].title).toBe('Insérer un composant');
		editor.dialogs[0].onSubmit({
			getData: () => ({component: 'Contact', 'p:email': 'a@b.c', 'p:subject': '', 'p:compact': ''}),
			close: vi.fn(),
		});
		await flush();

		const nodes = Array.from(editor.getBody().querySelectorAll('[data-sycomponent]'));
		expect(nodes).toHaveLength(2);
		expect(nodes[1].getAttribute('contenteditable')).toBe('false');
		expect(nodes[1].getAttribute('data-sycomponent-slot')).toBe('{CONTACT_FORM}');
		expect(nodes[1].textContent).toBe('rendu');
	});
});

/**
 * Spacing dialog (`syspacing`).
 *
 * HugeRTE 1.0.15 has no `style_formats`, so the class is written by the
 * plugin: the dialog rewrites every class the option owns, and nothing else.
 */
describe('spacing', () => {
	const option = {
		scales: ['0', '1', '2'],
		groups: [
			{title: 'Marge en dessous', prefix: 'mb'},
			{title: 'Centrer horizontalement', 'class': 'mx-auto'},
		],
	};

	/** Submit the spacing dialog opened by the toolbar button. */
	function submit(data) {
		const spec = editor.dialogs[editor.dialogs.length - 1];
		spec.onSubmit({getData: () => data, close: vi.fn()});
		return spec;
	}

	it('registers no button when the consumer does not enable the option', async () => {
		await boot({}, '<p>page</p>');

		expect(editor.buttons.syspacing).toBeUndefined();
	});

	it('registers the toolbar button and its icon', async () => {
		await boot({spacing: option}, '<p>page</p>');

		expect(editor.buttons.syspacing).toBeDefined();
		expect(editor.buttons.syspacing.icon).toBe('resize');
		expect(editor.buttons.syspacing.tooltip).toBe('Espacement');
	});

	it('replaces the spacing class instead of stacking a second one', async () => {
		await boot({spacing: option}, '<p class="lead mb-1">page</p>');
		const paragraph = editor.getBody().querySelector('p');
		editor.selection.node = paragraph;

		editor.buttons.syspacing.onAction();
		const spec = submit({group: '0', scale: '2'});

		expect(spec.title).toBe('Espacement');
		// The dialog opens on the current value: `mb-1`.
		expect(spec.initialData).toEqual({group: '0', scale: '1'});
		expect(paragraph.getAttribute('class')).toBe('lead mb-2');
	});

	it('removes every managed class for "Aucun espacement"', async () => {
		await boot({spacing: option}, '<p class="lead mb-1 mx-auto">page</p>');
		const paragraph = editor.getBody().querySelector('p');
		editor.selection.node = paragraph;

		editor.buttons.syspacing.onAction();
		submit({group: '', scale: ''});

		expect(paragraph.getAttribute('class')).toBe('lead');
	});

	it('applies a fixed class and ignores the scale', async () => {
		await boot({spacing: option}, '<p class="mb-1">page</p>');
		const paragraph = editor.getBody().querySelector('p');
		editor.selection.node = paragraph;

		editor.buttons.syspacing.onAction();
		// A fixed entry: `mx-auto` has no scale.
		submit({group: '1', scale: '2'});

		expect(paragraph.getAttribute('class')).toBe('mx-auto');
	});

	it('targets the image, not the paragraph around it', async () => {
		await boot({spacing: option}, '<p><img src="/x.png" class="img-fluid"><br></p>');
		const image = editor.getBody().querySelector('img');
		editor.selection.node = image;

		editor.buttons.syspacing.onAction();
		submit({group: '0', scale: '1'});

		expect(image.getAttribute('class')).toBe('img-fluid mb-1');
		expect(editor.getBody().querySelector('p').getAttribute('class')).toBeNull();
	});

	it('notifies instead of opening a dialog without a target', async () => {
		await boot({spacing: option}, '<p>page</p>');
		editor.selection.node = editor.getBody();

		editor.buttons.syspacing.onAction();

		expect(editor.dialogs).toHaveLength(0);
		expect(editor.notifications[0].text).toBe('Sélectionnez un bloc ou une image.');
	});

	it('adds its entry to the native context menu of an image', async () => {
		await boot({spacing: option}, '<p><img src="/x.png"><br></p>');

		const contextMenu = editor.contextMenus.syspacing;
		expect(contextMenu).toBeDefined();

		const image = editor.getBody().querySelector('img');
		const items = contextMenu.update(image);
		expect(items.map((item) => item.text)).toEqual(['Espacement de l\'image…']);
		expect(items[0].icon).toBe('resize');

		// Anywhere else, the native menu stays untouched.
		expect(contextMenu.update(editor.getBody().querySelector('p'))).toEqual([]);
		expect(contextMenu.update(editor.getBody())).toEqual([]);

		items[0].onAction();
		submit({group: '0', scale: '2'});

		expect(image.getAttribute('class')).toBe('mb-2');
	});

	it('leaves the context menu of an image to HugeRTE', async () => {
		await boot({spacing: option}, '<p><img src="/x.png"><br></p>');
		const image = editor.getBody().querySelector('img');

		const event = new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 20, clientY: 30});
		image.dispatchEvent(event);

		// The custom menu (locked islands) does not take over: no menu, and
		// the event is left to the editor, which opens its own.
		expect(document.querySelector('.sy-wysiwyg-menu')).toBeNull();
		expect(event.defaultPrevented).toBe(false);
	});
});

describe('insertion palette', () => {
	beforeEach(() => {
		// The injected sheet lives in `<head>`, which the file-level hook does
		// not clear: a previous editor would answer for this one.
		const stale = document.getElementById('sy-insert-style');
		if (stale) stale.remove();
	});

	afterEach(() => {
		document.documentElement.removeAttribute('data-bs-theme');
	});

	/** The style the plugin injects in the document it draws in. */
	function insertCss(doc = document) {
		const style = doc.getElementById('sy-insert-style');
		return style ? style.textContent : '';
	}

	it('takes its colours from two themes instead of fixed greys', async () => {
		await boot({insertLine: true});

		const css = insertCss();

		// One light palette, one dark palette, and no hard-coded stroke left.
		expect(css).toContain('--sy-insert-ink:17,24,39');
		expect(css).toContain('html[data-bs-theme="dark"]');
		expect(css).toContain('--sy-insert-ink:236,239,243');
		expect(css).toContain('.sy-insert-frame{');
		expect(css).toContain('box-shadow:0 0 0 1px rgba(var(--sy-insert-ink),.45)');
		expect(css).toContain('background:rgba(var(--sy-insert-ink),1)');
		expect(css).not.toContain('rgba(17,24,39');
	});

	/**
	 * Inline mode shares the page document: the rule matches by itself, so the
	 * palette follows the theme button without any code.
	 */
	it('reads the theme of the page in inline mode', async () => {
		document.documentElement.setAttribute('data-bs-theme', 'dark');

		await boot({insertLine: true});

		// The dark palette is a selector, not a second style: the same sheet
		// serves both themes.
		expect(document.querySelectorAll('#sy-insert-style')).toHaveLength(1);
		expect(insertCss()).toContain('html[data-bs-theme="dark"]');
	});

	/**
	 * The CMS edits in its own iframe: `data-bs-theme` does not cross the frame
	 * boundary, so the attribute is copied into the content document.
	 */
	it('copies the host theme into a framed content document', async () => {
		document.documentElement.setAttribute('data-bs-theme', 'dark');
		const frame = document.implementation.createHTMLDocument('cms');

		await boot({insertLine: true}, '<p>page</p>', {doc: frame});

		expect(frame.documentElement.getAttribute('data-bs-theme')).toBe('dark');
		// The sheet is drawn in the framed document, next to the content it
		// decorates — not in the page.
		expect(frame.getElementById('sy-insert-style')).toBeTruthy();
		expect(document.getElementById('sy-insert-style')).toBeNull();
		// The page itself keeps its own attribute, untouched.
		expect(document.documentElement.getAttribute('data-bs-theme')).toBe('dark');
	});

	it('follows a theme switched while a framed editor is open', async () => {
		const frame = document.implementation.createHTMLDocument('cms');

		await boot({insertLine: true}, '<p>page</p>', {doc: frame});
		expect(frame.documentElement.hasAttribute('data-bs-theme')).toBe(false);

		document.documentElement.setAttribute('data-bs-theme', 'dark');
		editor.fire('SetContent');

		expect(frame.documentElement.getAttribute('data-bs-theme')).toBe('dark');
	});
});
