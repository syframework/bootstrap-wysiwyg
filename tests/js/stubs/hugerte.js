/**
 * Minimal HugeRTE stub (TinyMCE 6 API surface).
 *
 * It records the init object the engine hands to `hugerte.init()` and lets a
 * test drive the editor the way the real library does: `fire(name)` for
 * events, `getContent()` / `setContent()` for the content, `isDirty()` for the
 * dirty flag. `init()` returns a promise of editors, exactly like HugeRTE.
 */

function clone(value) {
	return JSON.parse(JSON.stringify(value));
}

/** Two icons of the real HugeRTE set, enough to assert the menu rendering. */
const EDITOR_ICONS = {
	'edit-block': '<svg width="24" height="24"><path fill-rule="nonzero" d="M4 4h8v8H4z"/></svg>',
	remove: '<svg width="24" height="24"><path fill-rule="nonzero" d="M6 6h12v12H6z"/></svg>',
};

/**
 * Install a fresh stub on `window` and return its inspection API.
 *
 * @returns {{calls: Array, instances: Object, init: Function, __reset: Function}}
 */
/** Button types the silver theme accepts, and the styles a custom one takes. */
const DIALOG_BUTTON_TYPES = ['cancel', 'submit', 'custom'];
const DIALOG_BUTTON_STYLES = ['primary', 'secondary'];

/**
 * Reject a dialog spec HugeRTE would refuse at runtime.
 *
 * Mirrors the theme's schema for the parts the plugins use: a custom button
 * needs a name and a `buttonType` among the two accepted styles (`normal`
 * throws in the browser, and only there).
 */
function validateDialog(spec) {
	if (!spec || typeof spec !== 'object') throw new Error('dialog spec must be an object');
	if (!Array.isArray(spec.buttons)) return;
	spec.buttons.forEach((button, index) => {
		if (!button || typeof button !== 'object') throw new Error('dialog button ' + index + ' must be an object');
		if (!DIALOG_BUTTON_TYPES.includes(button.type)) {
			throw new Error('Unsupported dialog button type: ' + JSON.stringify(button.type));
		}
		if (button.type !== 'custom') return;
		if (typeof button.name !== 'string' || button.name === '') {
			throw new Error('custom dialog button ' + index + ' has no name');
		}
		if (button.buttonType !== undefined && !DIALOG_BUTTON_STYLES.includes(button.buttonType)) {
			throw new Error('Unsupported buttonType: ' + JSON.stringify(button.buttonType)
				+ ', choose one of ' + DIALOG_BUTTON_STYLES.join(', '));
		}
	});
}

export function installHugerte(options = {}) {
	const withIcons = options.icons !== false;
	const calls = [];
	const instances = {};
	const plugins = {};

	function createEditor(init) {
		const element = init.target || null;
		const handlers = {};
		const record = {init, element, editor: null};

		const editor = {
			id: element && element.id ? element.id : '',
			init,
			dirty: false,
			removed: false,
			dialogs: [],
			commands: [],
			notifications: [],
			buttons: {},
			icons: {},
			menuItems: {},
			contextMenus: {},
			selection: {
				node: element,
				content: '',
				getNode() {
					return editor.selection.node;
				},
				getContent() {
					return editor.selection.content;
				},
			},

			execCommand(name, ui, value) {
				editor.commands.push({name, ui, value});
				return true;
			},

			dispatch(name, args) {
				this.fire(name, args);
				return this;
			},

			dom: {
				getParent(node, selector, root) {
					let current = node;
					while (current && current !== root) {
						if (current.nodeType === 1 && typeof current.matches === 'function' && current.matches(selector)) {
							return current;
						}
						current = current.parentNode;
					}
					return null;
				},
			},

			options: {
				get(name) {
					return init[name];
				},
			},

			ui: {
				registry: {
					addButton(name, spec) {
						editor.buttons[name] = spec;
					},
					...(withIcons ? {
						addIcon(name, svg) {
							editor.icons[name] = svg;
						},
					} : {}),
					// The real registry also exposes the icons of the theme and
					// of the loaded plugins; the menu reads them from here.
					getAll() {
						return {icons: withIcons ? {...EDITOR_ICONS, ...editor.icons} : {}};
					},
					addMenuItem(name, spec) {
						editor.menuItems[name] = spec;
					},
					addContextMenu(name, spec) {
						editor.contextMenus[name] = spec;
					},
				},
			},

			windowManager: {
				open(spec) {
					// HugeRTE validates the spec and throws in the browser, where no
					// test would see it: `buttonType: 'normal'` shipped once because
					// the stub accepted anything. The checks below are the ones the
					// theme enforces on the fields we use.
					validateDialog(spec);
					editor.dialogs.push(spec);
					return spec;
				},
			},

			notificationManager: {
				open(spec) {
					editor.notifications.push(spec);
				},
			},

			on(name, handler) {
				(handlers[name] = handlers[name] || []).push(handler);
				return this;
			},

			off(name, handler) {
				handlers[name] = (handlers[name] || []).filter((registered) => registered !== handler);
				return this;
			},

			hasEventListeners(name) {
				return !!handlers[name] && handlers[name].length > 0;
			},

			fire(name, event) {
				(handlers[name] || []).slice().forEach((handler) => handler(event || {type: name, target: element}));
				if (name === 'change') this.dirty = true;
			},

			getBody() {
				return element;
			},

			// `options.doc` stands for a classic editor / CMS frame: a
			// separate document, where the page theme attributes are absent.
			getDoc() {
				return options.doc || document;
			},

			// Inline mode: the target element *is* the editor body, so the DOM
			// is the single source of truth for the content.
			getContent() {
				return element ? element.innerHTML : '';
			},

			setContent(html) {
				// HugeRTE parses through `BeforeSetContent`, which may rewrite the
				// source (`syplugins` protects the locked blocks there).
				const event = {content: html};
				this.fire('BeforeSetContent', event);
				if (element) element.innerHTML = event.content;
				this.fire('SetContent');
			},

			isDirty() {
				return this.dirty;
			},

			setDirty(state) {
				this.dirty = !!state;
			},

			insertContent(html) {
				if (element) element.innerHTML += html;
				this.fire('ExecCommand', {command: 'mceInsertContent'});
			},

			remove() {
				this.removed = true;
				delete instances[editor.id];
			},

		};

		record.editor = editor;
		// HugeRTE calls every registered plugin initializer once the editor
		// exists, with `(editor, url)`, then fires `init` and `SetContent`
		// for the initial content.
		Object.keys(plugins).forEach((name) => plugins[name](editor, `/plugins/${name}.js`));
		editor.fire('init');
		editor.fire('SetContent');
		calls.push(record);
		if (editor.id) instances[editor.id] = editor;

		return editor;
	}

	window.hugerte = {
		PluginManager: {
			add(name, initialize) {
				plugins[name] = initialize;
			},
		},
		__plugins: plugins,
		init(init) {
			const editor = createEditor(init);
			return Promise.resolve([editor]);
		},
		__calls: calls,
		__instances: instances,
		__reset() {
			calls.length = 0;
			Object.keys(instances).forEach((key) => delete instances[key]);
		},
	};

	return window.hugerte;
}
