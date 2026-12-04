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

/**
 * Install a fresh stub on `window` and return its inspection API.
 *
 * @returns {{calls: Array, instances: Object, init: Function, __reset: Function}}
 */
export function installHugerte() {
	const calls = [];
	const instances = {};

	function createEditor(init) {
		const element = init.target || null;
		const handlers = {};
		const record = {init, element, editor: null};

		const editor = {
			id: element && element.id ? element.id : '',
			init,
			dirty: false,
			removed: false,

			on(name, handler) {
				(handlers[name] = handlers[name] || []).push(handler);
				return this;
			},

			fire(name, event) {
				(handlers[name] || []).slice().forEach((handler) => handler(event || {type: name, target: element}));
				if (name === 'change') this.dirty = true;
			},

			getBody() {
				return element;
			},

			getDoc() {
				return document;
			},

			// Inline mode: the target element *is* the editor body, so the DOM
			// is the single source of truth for the content.
			getContent() {
				return element ? element.innerHTML : '';
			},

			setContent(html) {
				if (element) element.innerHTML = html;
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

			options: {
				get(name) {
					return init[name];
				},
			},
		};

		record.editor = editor;
		calls.push(record);
		if (editor.id) instances[editor.id] = editor;

		return editor;
	}

	window.hugerte = {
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
