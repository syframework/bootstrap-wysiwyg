/**
 * Library-free driver stub.
 *
 * It implements the same contract as a real driver — `prepare()`,
 * `config()`, `mount()` returning an adapter — without mounting any real
 * editor. The engine core (network, dirty state, autosave, `wysiwyg:*`
 * events) can therefore be tested without an editor library in the document,
 * which is exactly what the driver seam is for.
 *
 * Every adapter also exposes test controls: `fire(name)` drives the events
 * the real libraries report, `raw` is a distinct object so a test can prove
 * `detail.editor` is still the library instance.
 */

function createAdapter(id, element, config, adapters) {
	const handlers = {change: [], blur: [], dialogClose: []};
	let data = element ? element.innerHTML : '';
	let dirty = false;
	let destroyed = false;

	const raw = {name: id, library: 'fake'};

	const adapter = {
		name: 'fake',
		raw,
		config,
		ready: null,
		getData() {
			return data;
		},
		setData(html) {
			data = html;
		},
		destroy() {
			destroyed = true;
			delete adapters[id];
		},
		isDirty() {
			return dirty;
		},
		resetDirty() {
			dirty = false;
		},
		onChange(cb) {
			handlers.change.push(cb);
		},
		onBlur(cb) {
			handlers.blur.push(cb);
		},
		onDialogClose(cb) {
			handlers.dialogClose.push(cb);
		},

		// --- test controls -------------------------------------------------
		fire(name, payload) {
			if (name === 'change') dirty = true;
			(handlers[name] || []).slice().forEach((cb) => cb(payload));
		},
		isDestroyed() {
			return destroyed;
		},
	};

	adapter.ready = Promise.resolve(adapter);

	return adapter;
}

/**
 * Create a fake driver and its inspection API.
 *
 * @returns {{driver: Object, calls: Object, adapters: Object, adapter: Function,
 *            failMount: Function}}
 */
export function createFakeDriver() {
	const calls = {prepare: [], config: [], mount: []};
	const adapters = {};
	let failMount = false;

	const driver = {
		name: 'fake',
		label: 'FakeEditor',
		available() {
			return true;
		},
		prepare(options) {
			calls.prepare.push(options);
		},
		config(options, context) {
			calls.config.push({options, context});
			return {...(options.config || {}), fake: 'config'};
		},
		mount(element, id, options, config) {
			calls.mount.push({element, id, options, config});
			if (failMount) return null;
			const adapter = createAdapter(id, element, config, adapters);
			adapters[id] = adapter;
			return adapter;
		},
	};

	return {
		driver,
		calls,
		adapters,
		adapter(id = 'article-content') {
			return adapters[id];
		},
		/** Make the next `mount()` return null, like a library refusing to init. */
		failMount() {
			failMount = true;
		},
	};
}
