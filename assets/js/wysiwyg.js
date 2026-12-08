/**
 * SyWysiwyg — shared editor engine (CKEditor 4 today, HugeRTE next).
 *
 * One IIFE, one global (`SyWysiwyg`), one public entry point: `create()`.
 *
 * The engine owns the editing lifecycle — start, save, stop, destroy — and
 * nothing else. It knows no application: no service container, no route, no
 * upload directory, no content table. Everything it needs arrives through the
 * options rendered by `Sy\Bootstrap\Wysiwyg\Editor` (see src/Lib/Config.php),
 * and everything a consumer needs to react to leaves through `wysiwyg:*`
 * events on the local document.
 *
 * Contract highlights (PLAN-v3.5 §2, D5, D6, D12, D17, D23):
 *   - `lastSaved` is always an object `{content: string}` or null, never a
 *     bare string: `stop()` must never assign `undefined` to the DOM.
 *   - `wysiwyg:ready` fires after `instanceReady` and before `wysiwyg:start`;
 *     it is the only extension point for CKEditor customization.
 *   - the POST body is `content`, `csrf`, then `save-data`. The engine adds no
 *     fixed `id`: business identity belongs to `save-data`.
 *   - one global `beforeunload` listener serves every dirty instance.
 *   - `§2.6` error classes: network/5xx/429 stay retryable and keep the editor
 *     open; 400/403/404/413, `status:"ko"` without a fresh csrf, and an
 *     unparsable JSON body restore `lastSaved` and tear the editor down.
 */
(function (global) {
	'use strict';

	// Importing the file twice must not reset a live instance.
	if (global.SyWysiwyg) return;

	var VERSION = '1.0.0';

	/** CKEditor plugins delivered by this package (Lot 2 for the files). */
	var PLUGINS = ['sycomponent', 'sytranslate', 'sywidget'];

	/** A `<p>` holding only spaces, `&nbsp;` or `<br>` (D6 ter). */
	var EMPTY_BLOCKS = /<p(?:\s[^>]*)?>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>/gi;

	var DEFAULTS = {
		id: '',
		mode: 'inline',
		driver: 'auto',
		container: true,
		editable: true,
		content: '',
		loadUrl: null,
		loadData: {},
		saveUrl: null,
		saveData: {},
		csrf: null,
		csrfUrl: null,
		csrfRefresh: 0,
		request: {
			credentials: 'same-origin',
			headers: {}
		},
		upload: {
			image: {
				browse: null,
				upload: null,
				mode: 'ajax',
				window: {width: 400, height: 400}
			},
			file: {
				browse: null,
				upload: null,
				mode: 'ajax',
				window: {width: 400, height: 400}
			}
		},
		config: {},
		allowedContent: null,
		preserveEmpty: ['span', 'i'],
		normalizeEmptyBlocks: true,
		templates: null,
		templatesFiles: [],
		templatesJson: [],
		extraPlugins: [],
		removePlugins: [],
		imageClass: '',
		imageStripStyle: false,
		imageClasses: [],
		// Classes offered in the link dialog (`[{title, class}]`).
		linkClasses: [],
		blocksIndent: false,
		insertLine: false,
		toolbarMode: null,
		alignClasses: [],
		// Spacing utilities for the `syspacing` dialog: `{scales, groups}`,
		// null when the consumer does not want that dialog.
		spacing: null,
		components: {
			enabled: false,
			allowlist: [],
			strict: false
		},
		translations: {},
		translateUrl: null,
		translateLang: null,
		translateLabels: {},
		guardUnload: true,
		autosave: {
			interval: 0,
			onBlur: false,
			onDialogClose: false
		},
		assets: {
			engine: '',
			editorJs: '',
			// Deprecated alias sent by 1.x PHP (`assets.ckeditor-js`).
			ckeditorJs: '',
			ckeditorRoot: '',
			plugins: ''
		}
	};

	/* ---------------------------------------------------------------------
	 * Small helpers
	 * ------------------------------------------------------------------ */

	function has(object, key) {
		return Object.prototype.hasOwnProperty.call(object, key);
	}

	function isPlainObject(value) {
		return value !== null && typeof value === 'object' && !Array.isArray(value);
	}

	function clone(value) {
		if (Array.isArray(value)) return value.map(clone);
		if (isPlainObject(value)) {
			var copy = {};
			for (var key in value) {
				if (has(value, key)) copy[key] = clone(value[key]);
			}
			return copy;
		}
		return value;
	}

	/**
	 * Option maps whose keys are data, not option names: they are taken as-is.
	 * Every other nested object (`upload`, `components`, `autosave`, `assets`)
	 * is a fixed structure, so unknown sub-keys are dropped.
	 */
	var FREE_FORM = {
		config: true,
		loadData: true,
		saveData: true,
		translations: true,
		translateLabels: true
	};

	/**
	 * Merge `override` onto `base`.
	 *
	 * Unknown option names are dropped: the PHP side is the contract, and a
	 * typo in a template must not reach CKEditor silently. Arrays replace
	 * (they are lists, not maps).
	 */
	function merge(base, override) {
		var result = clone(base);
		if (!isPlainObject(override)) return result;
		Object.keys(override).forEach(function (key) {
			if (!has(base, key)) return;
			var value = override[key];
			if (has(FREE_FORM, key)) {
				result[key] = clone(value);
				return;
			}
			if (key === 'request') {
				result.request = {
					credentials: isPlainObject(value) && has(value, 'credentials')
						? value.credentials
						: base.request.credentials,
					headers: isPlainObject(value) && isPlainObject(value.headers)
						? clone(value.headers)
						: clone(base.request.headers)
				};
				return;
			}
			if (key === 'components') {
				result.components = merge(base.components, value);
				// `metadata` is a class-name map, not a fixed option structure.
				if (isPlainObject(value) && isPlainObject(value.metadata)) {
					result.components.metadata = clone(value.metadata);
				}
				if (isPlainObject(value) && has(value, 'renderUrl')) {
					result.components.renderUrl = value.renderUrl;
				}
				if (isPlainObject(value) && has(value, 'metadataUrl')) {
					result.components.metadataUrl = value.metadataUrl;
				}
				return;
			}
			result[key] = isPlainObject(base[key]) && isPlainObject(value)
				? merge(base[key], value)
				: clone(value);
		});
		return result;
	}

	function toList(value) {
		if (!value) return [];
		if (Array.isArray(value)) return value.slice();
		return String(value)
			.split(',')
			.map(function (name) { return name.trim(); })
			.filter(Boolean);
	}

	/** Union of two plugin lists, deduplicated, serialized as CSV (D22). */
	function csv(first, second) {
		var seen = {};
		var out = [];
		toList(first).concat(toList(second)).forEach(function (name) {
			if (!name || has(seen, name)) return;
			seen[name] = true;
			out.push(name);
		});
		return out.join(',');
	}

	function documentOf(element) {
		return (element && element.ownerDocument) || global.document;
	}

	function ckeditor() {
		if (!global.CKEDITOR) throw new Error('SyWysiwyg: CKEditor is not loaded');
		return global.CKEDITOR;
	}

	function isDtdSentinel(node) {
		if (!isPlainObject(node)) return false;
		var keys = Object.keys(node);
		return keys.length === 1 && keys[0] === '@dtd' && node['@dtd'] === true;
	}

	/**
	 * Replace `{ '@dtd': true }` with `CKEDITOR.dtd`, recursively, without
	 * mutating the option tree (the same options object is reused by
	 * `stop()`/`start()` cycles). Requires CKEditor to be loaded.
	 */
	function resolveDtd(node) {
		if (isDtdSentinel(node)) return ckeditor().dtd;
		if (Array.isArray(node)) return node.map(resolveDtd);
		if (isPlainObject(node)) {
			var copy = {};
			for (var key in node) {
				if (has(node, key)) copy[key] = resolveDtd(node[key]);
			}
			return copy;
		}
		return node;
	}

	/**
	 * Add a flag to a URL, keeping a relative URL relative.
	 *
	 * Kept for the `json` flag the 1.x endpoints expected: since 2.0.0 the
	 * backend always answers JSON, so the flag is inert.
	 */
	function withFlag(url, flag) {
		if (!url) return url;
		var absolute = /^[a-z][a-z0-9+.-]*:/i.test(url);
		var target = new URL(url, baseUrl());
		if (!target.searchParams.has(flag)) target.searchParams.set(flag, '');
		if (absolute || url.charAt(0) !== '/') return target.href;
		return target.pathname + target.search + target.hash;
	}

	function withParams(url, params) {
		if (!params) return url;
		var target = new URL(url, baseUrl());
		Object.keys(params).forEach(function (key) {
			if (params[key] === null || params[key] === undefined) return;
			target.searchParams.set(key, String(params[key]));
		});
		return target.href;
	}

	function toQuery(data) {
		var params = new URLSearchParams();
		Object.keys(data || {}).forEach(function (key) {
			var value = data[key];
			if (value === null || value === undefined) return;
			params.append(key, String(value));
		});
		return params.toString();
	}

	/** Messages come from the API as HTML; alerts must show their text. */
	function stripTags(html) {
		if (typeof html !== 'string') return '';
		if (typeof global.DOMParser !== 'function') return html;
		return new global.DOMParser().parseFromString(html, 'text/html').documentElement.textContent || '';
	}

	function messageOf(data) {
		if (!data) return '';
		var message = data.message;
		if (typeof message === 'string') return stripTags(message);
		if (isPlainObject(message)) return stripTags(message.body || message.title || '');
		return '';
	}

	/* ---------------------------------------------------------------------
	 * Options and CKEditor configuration (§2.2, D4, D7, D19 bis, D22)
	 * ------------------------------------------------------------------ */

	function resolveOptions(raw) {
		var options = merge(DEFAULTS, raw);
		// `container`/`editable` are PHP-side decisions; the engine only reads
		// them for diagnostics, so no coercion is needed here.
		options.templatesFiles = toList(options.templatesFiles);
		options.templatesJson = toList(options.templatesJson);
		options.extraPlugins = toList(options.extraPlugins);
		options.removePlugins = toList(options.removePlugins);
		options.preserveEmpty = toList(options.preserveEmpty);
		options.alignClasses = toList(options.alignClasses);
		options.components.allowlist = toList(options.components.allowlist);
		return options;
	}

	/**
	 * Pure CKEditor configuration builder: no DOM, no fetch, no side effect on
	 * `CKEDITOR.dtd` (that one is applied by `start()`, D19 bis).
	 *
	 * `config` is the base and is never overwritten: the consumer keeps
	 * `toolbar`, `stylesSet`, `sharedSpaces`, `language` and friends.
	 */
	function buildConfig(options) {
		var config = clone(options.config || {});

		// 1. allowedContent: an explicit config key always wins (D4).
		if (config.allowedContent === undefined && options.allowedContent !== null) {
			config.allowedContent = resolveDtd(clone(options.allowedContent));
		}

		// 2. plugins: union, never a replacement (D22).
		var extra = csv(config.extraPlugins, options.extraPlugins);
		if (extra) config.extraPlugins = extra;
		var removed = csv(config.removePlugins, options.removePlugins);
		if (removed) config.removePlugins = removed;
		ensurePluginButtons(config, extra);

		// 3. sytranslate reads its endpoint, labels and content language from
		// `editor.config`: the engine is the only writer. Without this copy the
		// plugin saw `translateUrl === undefined` and never sent the POST.
		if (config.translations === undefined) config.translations = clone(options.translations);
		if (config.translateLabels === undefined) config.translateLabels = clone(options.translateLabels);
		if (config.translateUrl === undefined && options.translateUrl) config.translateUrl = options.translateUrl;
		if (config.translateLang === undefined && options.translateLang) config.translateLang = options.translateLang;

		// 4. templates: only when the consumer did not set them.
		if (!config.templates && options.templates) {
			config.templates = options.templates;
		}
		if (!config.templates_files && options.templatesFiles.length > 0) {
			config.templates_files = options.templatesFiles.slice();
			if (!config.templates) config.templates = 'default';
		}

		// 5. uploads: map every documented CKEditor key, `json` in ajax mode.
		var uploads = [
			{type: 'image', url: options.upload.image.browse, keys: ['filebrowserImageBrowseUrl']},
			{type: 'image', url: options.upload.image.upload, keys: ['filebrowserImageUploadUrl', 'imageUploadUrl'], ajax: true},
			{type: 'file', url: options.upload.file.browse, keys: ['filebrowserBrowseUrl']},
			{type: 'file', url: options.upload.file.upload, keys: ['filebrowserUploadUrl', 'uploadUrl'], ajax: true}
		];
		uploads.forEach(function (upload) {
			if (!upload.url) return;
			var url = upload.ajax && options.upload[upload.type].mode === 'ajax'
				? withFlag(upload.url, 'json')
				: upload.url;
			upload.keys.forEach(function (key) {
				if (config[key] === undefined) config[key] = url;
			});
		});

		// 6. dialog dimensions: CKEditor has one pair of settings for both
		// file types, so the image window is the reference; a consumer that
		// needs another size sets `filebrowserWindow*` in `config` directly.
		if (config.filebrowserWindowWidth === undefined) {
			config.filebrowserWindowWidth = options.upload.image.window.width;
		}
		if (config.filebrowserWindowHeight === undefined) {
			config.filebrowserWindowHeight = options.upload.image.window.height;
		}

		return config;
	}

	/**
	 * Plugins that own a toolbar button, mapped to their CKEditor item name.
	 *
	 * `sycomponent` and `sytranslate` register their button from the plugin, but
	 * CKEditor only renders it when the item reaches the toolbar: a consumer that
	 * loads the plugin and forgets the item gets an unreachable dialog (§2.1).
	 */
	var PLUGIN_BUTTONS = {sycomponent: 'Sycomponent', sytranslate: 'Sytranslate'};

	/**
	 * Append the button of every loaded plugin to the toolbar.
	 *
	 * The consumer toolbar stays authoritative: an item that is already listed,
	 * in any group, is left untouched, and a flat (`[['Bold']]`) toolbar is never
	 * rewritten. The item is appended to the `insert` group, or to the last group
	 * that has an `items` list, before a trailing separator.
	 */
	function ensurePluginButtons(config, extra) {
		if (!Array.isArray(config.toolbar)) return;

		var loaded = typeof extra === 'string' && extra !== '' ? extra.split(',') : [];
		if (!loaded.length) return;

		var present = {};
		var target = null;
		var grouped = false;
		config.toolbar.forEach(function (group) {
			if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.items)) return;
			grouped = true;
			if (group.name === 'insert') target = group;
			group.items.forEach(function (item) {
				if (typeof item === 'string' && item !== '' && item !== '-') present[item] = true;
			});
		});

		// A flat toolbar (`[['Bold']]`, configType "array") cannot host a group
		// object: it is left untouched rather than corrupted.
		if (config.toolbar.length > 0 && !grouped) return;

		var missing = [];
		Object.keys(PLUGIN_BUTTONS).forEach(function (plugin) {
			if (loaded.indexOf(plugin) === -1) return;
			if (has(present, PLUGIN_BUTTONS[plugin])) return;
			missing.push(PLUGIN_BUTTONS[plugin]);
		});
		if (!missing.length) return;

		if (!target) {
			for (var i = config.toolbar.length - 1; i >= 0; i--) {
				var group = config.toolbar[i];
				if (group && typeof group === 'object' && Array.isArray(group.items)) {
					target = group;
					break;
				}
			}
		}
		if (!target) {
			target = {name: 'insert', items: []};
			config.toolbar.push(target);
		}

		var at = target.items.length;
		while (at > 0 && target.items[at - 1] === '-') at--;
		target.items.splice.apply(target.items, [at, 0].concat(missing));
	}

	/** D19 bis: mutate `CKEDITOR.dtd` after CKEditor loaded, before init. */
	function applyPreserveEmpty(options) {
		if (!global.CKEDITOR || !global.CKEDITOR.dtd) return;
		var removeEmpty = global.CKEDITOR.dtd.$removeEmpty;
		if (!removeEmpty) return;
		options.preserveEmpty.forEach(function (name) {
			removeEmpty[name] = false;
		});
	}

	/**
	 * Cache stamp of this script (`?v=`, added by `Wysiwyg\Editor`).
	 *
	 * The engine and the `sy*` plugins are copied together, so the stamp also
	 * versions the plugin URLs: CKEditor asks for external plugins with a
	 * fixed `?t=` that no release changes, and without it the browser keeps
	 * whichever plugin file it fetched first — a stale `sycomponent.js` runs
	 * against a new engine (or the other way round) after an upgrade.
	 */
	var SCRIPT_VERSION = (function () {
		var src = typeof document !== 'undefined' && document.currentScript
			? document.currentScript.src
			: '';
		if (!src) return '';
		var match = /[?&]v=([^&#]+)/.exec(src);
		return match ? match[1] : '';
	})();

	/**
	 * Register neutral template lists with CKEditor (`addTemplates`).
	 *
	 * CKEditor keeps one `imagesPath` per definition and expects `image` to be
	 * a file name relative to it, which is exactly the neutral shape.
	 */
	function registerTemplates(lists) {
		if (!lists || lists.length === 0) return;
		var editor = ckeditor();
		if (typeof editor.addTemplates !== 'function') return;
		lists.forEach(function (list) {
			editor.addTemplates(list.name, {
				imagesPath: list.imagesPath,
				templates: list.templates.map(function (item) {
					return {
						title: item.title,
						image: item.image,
						description: item.description,
						html: item.content
					};
				})
			});
		});
	}

	/** D8/V17: activate `sy*` plugins, from files shipped with the engine. */
	function registerPlugins(options) {
		// `sycomponent` only enters extraPlugins when components are enabled;
		// `sytranslate` / `sywidget` are independent, so the guard is the
		// assets directory, not the component flag.
		if (!options.assets.plugins) return;
		var editor = ckeditor();
		if (!editor.plugins || typeof editor.plugins.addExternal !== 'function') return;
		PLUGINS.forEach(function (name) {
			if (options.extraPlugins.indexOf(name) === -1) return;
			var path = options.assets.plugins + '/' + name + '.js';
			if (SCRIPT_VERSION) {
				path += (path.indexOf('?') === -1 ? '?' : '&') + 'v=' + SCRIPT_VERSION;
			}
			editor.plugins.addExternal(name, path);
		});
	}

	/* ---------------------------------------------------------------------
	 * Editor drivers
	 *
	 * The engine owns the lifecycle; a driver owns one editor library. The
	 * seam is deliberately narrow: `prepare()` may mutate the library global
	 * state, `config()` builds the library configuration, `mount()` returns an
	 * adapter. Everything else — network, CSRF, dirty state, autosave,
	 * `wysiwyg:*` events — is driver agnostic, so the HugeRTE migration only
	 * adds a driver here.
	 *
	 * Adapter contract, implemented by every driver:
	 *   name                 driver name, used in error messages
	 *   raw                  the library instance published in `wysiwyg:*`
	 *                        details (consumers rely on it, e.g. Iframe.js)
	 *   ready                promise resolved once the instance is usable
	 *   config               the live configuration object the plugins read
	 *   getData(), setData(html), destroy()
	 *   isDirty(), resetDirty()
	 *   onChange(cb), onBlur(cb), onDialogClose(cb)
	 * ------------------------------------------------------------------ */

	/** Dialog names whose closing triggers `autosave.onDialogClose` (D6 bis). */
	var CODE_DIALOGS = {sourcedialog: true, code: true};

	/**
	 * Presentation options, applied by the driver so a consumer never has to
	 * reach into `editor.dataProcessor` from its `wysiwyg:ready` handler:
	 *
	 *   - `blocks-indent`     pretty-print `p` / `div` (indent + line breaks);
	 *   - `image-class`       add this class to every `<img>`, both in the
	 *                         editable DOM at insertion and in `getData()`;
	 *   - `image-strip-style` drop the inline `style` an inserted `<img>`
	 *                         carries (width/height baked by the dialog).
	 *
	 * The serialization filter runs on `getData()`; `insertElement` keeps the
	 * editing view identical to what will be saved.
	 */
	function applyPresentation(editor, options) {
		var processor = editor && editor.dataProcessor;
		if (!processor) return;

		if (options.blocksIndent && processor.writer) {
			['p', 'div'].forEach(function (tag) {
				processor.writer.setRules(tag, {
					indent: true,
					breakBeforeOpen: true,
					breakAfterOpen: true,
					breakBeforeClose: true,
					breakAfterClose: true
				});
			});
		}

		var imageClass = options.imageClass;
		var stripStyle = options.imageStripStyle;
		if ((!imageClass && !stripStyle) || !processor.htmlFilter) return;

		processor.htmlFilter.addRules({
			elements: {
				img: function (element) {
					if (imageClass) element.addClass(imageClass);
					if (stripStyle) element.attributes.style = '';
				}
			}
		});

		editor.on('insertElement', function (event) {
			var element = event && event.data;
			if (!element || typeof element.getName !== 'function' || element.getName() !== 'img') return;
			if (imageClass) element.addClass(imageClass);
			if (stripStyle) element.setAttribute('style', '');
		});
	}

	/** Adapter for a CKEditor 4 instance (`inline` or `replace`). */
	function ckeditorAdapter(editor) {
		var adapter = {
			name: 'ckeditor',
			raw: editor,
			config: editor.config,
			ready: null,
			getData: function () { return editor.getData(); },
			setData: function (html) {
				if (typeof editor.setData === 'function') editor.setData(html);
			},
			destroy: function () {
				try {
					editor.destroy();
				} catch (error) {
					// destroy() is idempotent by contract.
				}
			},
			isDirty: function () {
				return typeof editor.checkDirty === 'function' ? !!editor.checkDirty() : false;
			},
			resetDirty: function () {
				if (typeof editor.resetDirty === 'function') editor.resetDirty();
			},
			onChange: function (cb) { editor.on('change', cb); },
			onBlur: function (cb) { editor.on('blur', cb); },
			/** Reports every dialog closure; the engine applies the policy. */
			onDialogClose: function (cb) {
				editor.on('dialogShow', function (event) {
					var dialog = event && event.data;
					if (!dialog || typeof dialog.on !== 'function') return;
					dialog.on('hide', function () {
						cb(typeof dialog.getName === 'function' ? dialog.getName() : '', dialog);
					});
				});
			}
		};

		adapter.ready = new Promise(function (resolve) {
			var done = false;
			var handler = function () {
				if (done) return;
				done = true;
				resolve(adapter);
			};
			if (typeof editor.once === 'function') {
				editor.once('instanceReady', handler);
				// A stub or a fast instance may already be ready.
				if (editor.status === 'ready') handler();
			} else {
				editor.on('instanceReady', handler);
			}
		});

		return adapter;
	}

	var ckeditorDriver = {
		name: 'ckeditor',
		label: 'CKEditor',

		available: function () { return !!global.CKEDITOR; },

		/** D19 bis (dtd), D8/V17 (sy* plugins) and templates: before init. */
		prepare: function (options, context) {
			applyPreserveEmpty(options);
			registerPlugins(options);
			registerTemplates(context && context.templates);
		},

		/** Full CKEditor configuration, plugin contract included. */
		config: function (options, context) {
			var config = buildConfig(options);
			// The sycomponent plugin reads its insertion allowlist from
			// `editor.config.components`; keep the normalized PHP contract.
			config.components = clone(options.components);
			if (options.components.enabled && options.assets.plugins) {
				// CKEditor prefixes a relative icon path with its basePath,
				// so the icon must be an absolute URL (D19 quinquies).
				config.syComponentIcon = options.assets.plugins.replace(/\/+$/, '') + '/sycomponent.svg';
			}
			if (Object.keys(context.componentSlots).length > 0) config.syComponentSlots = context.componentSlots;
			if (Object.keys(context.renderedComponents).length > 0) config.syRenderedComponents = context.renderedComponents;
			// A consumer that names its templates keeps the last word.
			if (config.templates === undefined && context.templates.length > 0) {
				config.templates = context.templates.map(function (list) { return list.name; }).join(',');
			}
			return config;
		},

		mount: function (element, id, options, config) {
			var ck = ckeditor();
			var editor = options.mode === 'classic' ? ck.replace(id, config) : ck.inline(id, config);
			if (!editor) return null;
			applyPresentation(editor, options);
			return ckeditorAdapter(editor);
		}
	};

	/** Drivers known to the engine, in resolution order. */
	/* ---------------------------------------------------------------------
	 * HugeRTE driver (Lot 2)
	 *
	 * HugeRTE is the MIT fork of TinyMCE 6 that replaces CKEditor 4. The
	 * library differs from CKEditor on every point the CKEditor driver leans
	 * on, so it gets its own mapping:
	 *
	 *   init()            returns a promise of editors, no `instanceReady`
	 *   inline            `inline: true` + `target`, or a hidden textarea
	 *   serialization     `getContent()`, rewrite hooks: `SetContent`,
	 *                     `ExecCommand`, `GetContent` (content is editable)
	 *   dirty             `isDirty()` / `setDirty(false)`, absent on some
	 *                     builds — the engine's own flag stays authoritative
	 *   dialogs           `CloseWindow` carries no dialog name
	 *   uploads           `images_upload_handler` (multipart, `?json`), no
	 *                     `filebrowser*` keys
	 *   picker            `file_picker_callback` + the `postMessage` channel
	 *                     `Browse.html` emits since Lot 1.2
	 *
	 * Options that only made sense for CKEditor keep their CKEditor meaning:
	 * `blocks-indent` is ignored (HugeRTE serializes blocks itself) and
	 * `templates-files` is not loaded (`templates-json` is the neutral way).
	 * ------------------------------------------------------------------ */

	function hugerte() {
		if (!global.hugerte) throw new Error('SyWysiwyg: HugeRTE is not loaded');
		return global.hugerte;
	}

	/** Next `func-num` handed to the browse popup. */
	var funcNum = 0;

	/**
	 * `image-class` / `image-strip-style` for HugeRTE.
	 *
	 * CKEditor applied them through its `dataProcessor`; HugeRTE has no such
	 * filter, so the same rule runs on the editable DOM and on the serialized
	 * content. `image-strip-style` also drops the `width`/`height` attributes
	 * the image dialog bakes in: they defeat `img-fluid` (POC, D25).
	 */
	function applyImageRules(root, options) {
		if (!root || typeof root.querySelectorAll !== 'function') return;
		var classes = String(options.imageClass || '').split(/\s+/).filter(Boolean);
		if (classes.length === 0 && !options.imageStripStyle) return;

		Array.prototype.forEach.call(root.querySelectorAll('img'), function (img) {
			var current = (img.getAttribute('class') || '').split(/\s+/).filter(Boolean);
			classes.forEach(function (name) {
				if (current.indexOf(name) === -1) current.push(name);
			});
			if (current.length > 0) img.setAttribute('class', current.join(' '));
			if (!options.imageStripStyle) return;

			img.removeAttribute('width');
			img.removeAttribute('height');
			var style = (img.getAttribute('style') || '')
				.replace(/(^|;)\s*(width|height)\s*:[^;]*/gi, '')
				.replace(/^;+|;+$/g, '')
				.replace(/;\s*;/g, ';')
				.trim();
			if (style === '') img.removeAttribute('style');
			else img.setAttribute('style', style);
		});
	}

	/**
	 * Multipart upload towards `FileManager::uploadAction()` (`?json`).
	 *
	 * The backend answers `{uploaded, filename, url, error: {message}}`; the
	 * handler resolves the URL and rejects with the server message, which
	 * HugeRTE shows in the image dialog.
	 */
	function uploadFile(options, type, blobInfo) {
		var url = withFlag(options.upload[type].upload, 'json');
		var form = new global.FormData();
		form.append('upload', blobInfo.blob(), blobInfo.filename() || 'upload');

		return global.fetch(url, {
			method: 'POST',
			credentials: options.request.credentials,
			headers: options.request.headers,
			body: form
		}).then(function (response) {
			return response.text().then(function (text) {
				var data = null;
				try {
					data = JSON.parse(text);
				} catch (error) {
					data = null;
				}
				if (data && data.uploaded && typeof data.url === 'string') return data.url;
				var message = data && data.error && data.error.message;
				throw new Error(message || 'SyWysiwyg: upload failed (HTTP ' + response.status + ')');
			});
		});
	}

	/** Adapter around a HugeRTE editor, subscriptions queued until `init`. */
	function hugerteAdapter(element, options, init) {
		var editor = null;
		var destroyed = false;
		var pending = [];
		var cleanups = [];

		function track(cleanup) {
			cleanups.push(cleanup);
		}

		function body() {
			return editor && typeof editor.getBody === 'function' ? editor.getBody() : element;
		}

		function applyToBody() {
			applyImageRules(body(), options);
		}

		function wire() {
			if (options.imageClass || options.imageStripStyle) {
				editor.on('SetContent', applyToBody);
				editor.on('ExecCommand', function (event) {
					if (/mceInsertContent|mceImage/i.test((event && event.command) || '')) applyToBody();
				});
				editor.on('GetContent', function (event) {
					if (!event || typeof event.content !== 'string') return;
					var host = element.ownerDocument.createElement('div');
					host.innerHTML = event.content;
					applyImageRules(host, options);
					event.content = host.innerHTML;
				});
			}
			pending.forEach(subscribe);
			pending = [];
		}

		function subscribe(subscription) {
			if (!editor) return;
			if (subscription.type === 'dialogClose') {
				// HugeRTE's CloseWindow carries no dialog name: any modal close
				// reports the code dialog, which is what a consumer asking for
				// `autosave.on-dialog-close` wants.
				editor.on('CloseWindow', function () {
					subscription.cb('code');
				});
				return;
			}
			editor.on(subscription.event, function () {
				subscription.cb();
			});
		}

		var adapter = {
			name: 'hugerte',
			label: 'HugeRTE',
			raw: null,
			config: init,
			ready: null,

			getData: function () {
				if (editor && typeof editor.getContent === 'function') return editor.getContent();
				return element ? element.innerHTML : '';
			},
			setData: function (html) {
				if (editor && typeof editor.setContent === 'function') editor.setContent(html);
			},
			destroy: function () {
				destroyed = true;
				cleanups.forEach(function (cleanup) {
					try {
						cleanup();
					} catch (error) {
						// A cleanup must never break the teardown.
					}
				});
				cleanups = [];
				if (!editor || typeof editor.remove !== 'function') return;
				try {
					editor.remove();
				} catch (error) {
					// remove() is idempotent by contract.
				}
				editor = null;
			},
			isDirty: function () {
				return !!(editor && typeof editor.isDirty === 'function' && editor.isDirty());
			},
			resetDirty: function () {
				if (editor && typeof editor.setDirty === 'function') editor.setDirty(false);
			},
			onChange: function (cb) {
				enqueue({type: 'change', event: 'change', cb: cb});
			},
			onBlur: function (cb) {
				enqueue({type: 'blur', event: 'blur', cb: cb});
			},
			onDialogClose: function (cb) {
				enqueue({type: 'dialogClose', cb: cb});
			},

			/** Called once `hugerte.init()` resolved. */
			attach: function (instance) {
				editor = instance;
				adapter.raw = instance;
				capContentOverlays(instance);
				wire();
				if (destroyed) adapter.destroy();
				return adapter;
			}
		};

		function enqueue(subscription) {
			if (editor) subscribe(subscription);
			else pending.push(subscription);
		}

		// Uploads and the browse popup belong to the runtime, not to the
		// configuration: the consumer keeps the last word on both.
		if (init.images_upload_handler === undefined && options.upload.image.upload) {
			init.images_upload_handler = function (blobInfo) {
				return uploadFile(options, 'image', blobInfo);
			};
		}

		if (init.file_picker_callback === undefined
			&& (options.upload.image.browse || options.upload.file.browse)) {
			init.file_picker_callback = function (callback, value, meta) {
				var type = meta && meta.filetype === 'image' ? 'image' : 'file';
				var browse = options.upload[type].browse || options.upload[type === 'image' ? 'file' : 'image'].browse;
				if (!browse) return;

				funcNum += 1;
				var window_ = options.upload[type].window;
				var popup = global.open(
					withParams(browse, {'func-num': funcNum}),
					'sy-wysiwyg-browse-' + type,
					'width=' + window_.width + ',height=' + window_.height
				);
				if (!popup) return;

				var receive = function (event) {
					// Same origin and this exact popup: a message from any
					// other window is ignored (Lot 1.2).
					if (event.origin !== baseOrigin()) return;
					if (event.source !== popup) return;
					var data = event.data;
					if (!data || data.type !== 'sy-wysiwyg:file-selected' || typeof data.url !== 'string') return;
					global.removeEventListener('message', receive);
					popup.close();
					callback(data.url, {title: data.title || data.url});
				};
				global.addEventListener('message', receive);
				track(function () {
					global.removeEventListener('message', receive);
				});
			};
		}

		if (init.file_picker_types === undefined) init.file_picker_types = 'image file';

		return adapter;
	}

	/**
	 * `true` when the content carries translations the dialog can edit.
	 *
	 * An empty dictionary is not enough: `sytranslate` would then register a
	 * dead button (the article editor has no placeholders at all).
	 */
	function hasTranslations(options) {
		var values = options.translations;
		if (values && typeof values === 'object') {
			for (var key in values) {
				if (Object.prototype.hasOwnProperty.call(values, key)) return true;
			}
		}
		// A consumer that only posts new placeholders still needs the button.
		return typeof options.translateUrl === 'string' && options.translateUrl !== '';
	}

	/** `true` when a consumer asked for one of the `sy*` features. */
	function wantsSyPlugins(options, context) {
		if (options.components.enabled) return true;
		if (options.translateUrl) return true;
		if (Object.keys(options.translations).length > 0) return true;
		if (Object.keys(context.componentSlots).length > 0) return true;
		if (Object.keys(context.renderedComponents).length > 0) return true;
		// The insertion frame and its "+" buttons live in `syplugins` too.
		if (options.insertLine) return true;
		// The `sytemplate` toolbar button (dialog + preview) as well.
		if (options.templates || options.templatesJson.length > 0) return true;
		return options.extraPlugins.some(function (name) {
			return name === 'sycomponent' || name === 'sytranslate' || name === 'sywidget' || name === 'creatediv';
		});
	}

	/**
	 * `syplugins.js` URL, versioned like the CKEditor plugins (C112) and made
	 * absolute.
	 *
	 * HugeRTE resolves a relative `external_plugins` URL against `base_url`,
	 * so a CDN `base_url` would ask the CDN for our plugin (found by the
	 * browser check: `ERR_BLOCKED_BY_ORB`).
	 */
	function syPluginsUrl(options) {
		if (!options.assets.plugins) return '';
		var url = absoluteUrl(options.assets.plugins.replace(/\/+$/, '') + '/hugerte/syplugins.js', baseUrl());
		if (SCRIPT_VERSION) url += (url.indexOf('?') === -1 ? '?' : '&') + 'v=' + SCRIPT_VERSION;
		return url;
	}

	/** Append an item to a `plugins` option that may be a string or a list. */
	function appendPlugin(config, name) {
		if (Array.isArray(config.plugins)) {
			if (config.plugins.indexOf(name) === -1) config.plugins.push(name);
			return;
		}
		var current = typeof config.plugins === 'string' ? config.plugins.trim() : '';
		if (current.split(/[\s,]+/).indexOf(name) !== -1) return;
		config.plugins = current === '' ? name : current + ' ' + name;
	}

	/**
	 * HugeRTE draws its in-content overlays above every consumer chrome:
	 * image resize handles at `z-index: 1298`, the drag backdrop / clone /
	 * helper at `10000-10002` — i.e. over the sticky toolbar of the article
	 * (`1001`), over the CMS topbar (`2000`) and over the dialog wrap
	 * (`1100`). They are capped below all of those, just above the content.
	 *
	 * A consumer that stacks its own bars differently only has to stay above
	 * `990` (see `syplugins.js`, whose insertion frame uses `990-996`).
	 */
	var CHROME_STYLE_ID = 'sy-wysiwyg-chrome';
	var CHROME_CSS = '.mce-content-body div.mce-resizehandle{z-index:990 !important}'
		+ '.mce-content-body .mce-resize-backdrop{z-index:980 !important}'
		+ '.mce-content-body .mce-clonedresizable{z-index:981 !important}'
		+ '.mce-content-body .mce-resize-helper{z-index:982 !important}';

	function capContentOverlays(editor) {
		var doc = typeof editor.getDoc === 'function' ? editor.getDoc() : null;
		if (!doc || !doc.head || doc.getElementById(CHROME_STYLE_ID)) return;
		var style = doc.createElement('style');
		style.id = CHROME_STYLE_ID;
		style.setAttribute('data-mce-bogus', 'all');
		style.textContent = CHROME_CSS;
		doc.head.appendChild(style);
	}

	var hugerteDriver = {
		name: 'hugerte',
		label: 'HugeRTE',

		available: function () { return !!global.hugerte; },

		/** HugeRTE registers nothing globally: templates travel in `config`. */
		prepare: function () {},

		/** Neutral options mapped onto the HugeRTE init object. */
		config: function (options, context) {
			var config = clone(options.config || {});

			// No ACF: `valid_elements: '*[*]'` is the POC-proven equivalent of
			// `allowedContent: {'@dtd': true}`. Empty icons need their own
			// declaration, HugeRTE drops an empty span otherwise (D19 bis).
			if (config.valid_elements === undefined && options.allowedContent) {
				config.valid_elements = '*[*]';
			}
			if (config.extended_valid_elements === undefined && options.preserveEmpty.length > 0) {
				config.extended_valid_elements = options.preserveEmpty.map(function (name) {
					return name + '[*]';
				}).join(',');
			}

			// Neutral template lists are already in HugeRTE's shape; only the
			// screenshot is CKEditor-only.
			if (config.templates === undefined && context.templates.length > 0) {
				config.templates = [];
				context.templates.forEach(function (list) {
					list.templates.forEach(function (item) {
						config.templates.push({
							title: item.title,
							description: item.description,
							content: item.content
						});
					});
				});
			}

			// The `sy*` features ship as one HugeRTE plugin (Lot 3): the
			// engine passes them one `sy` object, so the plugin never reads a
			// neutral option name itself.
			if (wantsSyPlugins(options, context)) {
				config.sy = {
					// Ghost block between blocks / after the last one.
					insertLine: options.insertLine === true,
					// Snippets as the editor will see them: an inline array (the
					// engine read `templates-json`) or the URL a consumer set.
					// HugeRTE only registers the `templates` option when the
					// native `template` plugin is loaded, so the plugin cannot
					// rely on `options.get('templates')`.
					templates: config.templates === undefined ? null : clone(config.templates),
					components: clone(options.components),
					slots: clone(context.componentSlots),
					rendered: clone(context.renderedComponents),
					translations: clone(options.translations),
					spacing: options.spacing === null || options.spacing === undefined ? null : clone(options.spacing),
					translateUrl: options.translateUrl,
					translateLang: options.translateLang,
					labels: clone(options.translateLabels)
				};
				var url = syPluginsUrl(options);
				if (url !== '') {
					config.external_plugins = config.external_plugins || {};
					if (config.external_plugins.syplugins === undefined) config.external_plugins.syplugins = url;
					appendPlugin(config, 'syplugins');
					if (hasTranslations(options) && typeof config.toolbar === 'string' && !/(^|[\s,])sytranslate([\s,]|$)/.test(config.toolbar)) {
						config.toolbar += ' | sytranslate';
					}
				}
			}

			// The theme only consults the context menus named by the
			// `contextmenu` option (`link image table lists ...` by default),
			// and an unknown name makes the whole menu empty: the list is
			// rebuilt from the plugins actually loaded, plus ours.
			if (config.contextmenu === undefined && options.spacing !== null) {
				var defaultContexts = {link: 'link', image: 'image', table: 'table', lists: 'lists'};
				// Plugin lists accept spaces or commas: split on both.
				var loaded = String(csv(config.plugins, options.extraPlugins)).split(/[\s,]+/).filter(Boolean);
				var names = [];
				Object.keys(defaultContexts).forEach(function (plugin) {
					if (loaded.indexOf(plugin) >= 0) names.push(defaultContexts[plugin]);
				});
				names.push('syspacing');
				config.contextmenu = names.join(' ');
			}

			// A HugeRTE distribution keeps `themes/`, `skins/`, `langs/`,
			// `plugins/` next to `hugerte.min.js`: the CDN base and the theme
			// are derived from `assets.editor-js`, so a consumer only names
			// its script (CDN or self-hosted, same layout).
			if (config.base_url === undefined) {
				var script = options.assets.editorJs || options.assets.ckeditorJs || '';
				var slash = script.lastIndexOf('/');
				if (slash > 0) config.base_url = script.slice(0, slash);
			}
			if (config.theme_url === undefined && config.base_url !== undefined) {
				config.theme_url = config.base_url + '/themes/silver/theme.min.js';
			}

			// Alignment writes a class, never `style`: `HtmlSanitizer` runs
			// with `styles => false`, so an inline `text-align` would be lost
			// on save.
			if (config.formats === undefined && options.alignClasses.length > 0) {
				var alignNames = ['alignleft', 'aligncenter', 'alignright', 'alignjustify'];
				var selector = 'p,h1,h2,h3,h4,h5,h6,td,th,div,ul,ol,li';
				var formats = {};
				options.alignClasses.forEach(function (name, index) {
					if (name && alignNames[index]) {
						formats[alignNames[index]] = {selector: selector, classes: name};
					}
				});
				if (Object.keys(formats).length > 0) config.formats = formats;
			}

			// Image dialog: the consumer lists the *extra* classes, the driver
			// prefixes the mandatory `image-class` to each value. HugeRTE
			// replaces the whole `class` attribute with the chosen value, so
			// the base class has to be part of every entry: the dropdown then
			// reflects the image as saved, and no entry can drop `img-fluid`.
			if (config.image_class_list === undefined && options.imageClasses.length > 0) {
				var base = String(options.imageClass || '').split(/\s+/).filter(Boolean);
				config.image_class_list = options.imageClasses.map(function (entry) {
					var extra = String(entry.class || '').split(/\s+/).filter(Boolean);
					return {title: entry.title, value: base.concat(extra).join(' ')};
				});
			}

			// Link dialog: no mandatory class here, an empty entry is how a
			// link goes back to a plain one.
			if (config.link_class_list === undefined && options.linkClasses.length > 0) {
				config.link_class_list = options.linkClasses.map(function (entry) {
					return {title: entry.title, value: String(entry.class || '')};
				});
			}

			// Toolbar overflow: `sliding` (HugeRTE's default) hides the excess
			// items behind a `…` button whose drawer is absolutely
			// positioned: it covers the top of the content. `wrap` grows the
			// bar in flow instead, so a sticky container pushes the content
			// down and nothing is ever hidden.
			if (config.toolbar_mode === undefined && options.toolbarMode) {
				config.toolbar_mode = options.toolbarMode;
			}

			if (config.promotion === undefined) config.promotion = false;
			if (config.branding === undefined) config.branding = false;

			return config;
		},

		mount: function (element, id, options, config, context) {
			var lib = hugerte();
			var init = clone(config);
			init.target = element;
			if (init.inline === undefined) init.inline = options.mode === 'inline';

			// `clone()` drops functions: the `save` plugin's callback is
			// attached here, not in `config()`.
			if (options.saveUrl && context && typeof context.save === 'function') {
				init.save_onsavecallback = function () {
					context.save();
				};
			}

			var adapter = hugerteAdapter(element, options, init);

			var started;
			try {
				started = lib.init(init);
			} catch (error) {
				started = Promise.reject(error);
			}

			adapter.ready = Promise.resolve(started).then(function (editors) {
				var editor = Array.isArray(editors) ? editors[0] : editors;
				if (!editor) throw new Error('SyWysiwyg: HugeRTE returned no instance');
				return adapter.attach(editor);
			});

			return adapter;
		}
	};

	/**
	 * Registered drivers, in auto-detection order.
	 *
	 * CKEditor comes first on purpose: `driver: "auto"` is the 1.x default and
	 * a page that still loads CKEditor must keep using it. A project that
	 * migrates either drops the CKEditor script (auto-detection then picks
	 * HugeRTE) or sets `driver: "hugerte"`.
	 */
	var DRIVERS = {ckeditor: ckeditorDriver, hugerte: hugerteDriver};

	/**
	 * Resolve the driver: `dependencies.driver` (an object, or a registered
	 * name) wins over the `driver` option, `"auto"` picks the first available
	 * one. Tests inject a fake one; CKEditor stays the fallback so its own
	 * error is reported when no library is loaded.
	 */
	function resolveDriver(requested) {
		if (requested && typeof requested === 'object' && typeof requested.mount === 'function') return requested;
		if (typeof requested === 'string' && requested !== '' && requested !== 'auto') {
			if (DRIVERS[requested]) return DRIVERS[requested];
			throw new Error('SyWysiwyg: unknown driver "' + requested + '"');
		}
		var names = Object.keys(DRIVERS);
		for (var i = 0; i < names.length; i++) {
			if (DRIVERS[names[i]].available()) return DRIVERS[names[i]];
		}
		return ckeditorDriver;
	}

	/* ---------------------------------------------------------------------
	 * Neutral template lists (Lot 1.3)
	 *
	 * A `templates-json` file is editor agnostic:
	 *
	 *   {
	 *     "name": "bootstrap-article",
	 *     "imagesPath": "img/",
	 *     "templates": [
	 *       {"title": "...", "description": "...", "image": "x.gif",
	 *        "content": "<h1>...</h1>"}
	 *     ]
	 *   }
	 *
	 * `imagesPath` is resolved against the file URL, `image` stays a file name
	 * relative to it, and every entry needs a `title` and a `content`: the
	 * engine owns the format, each driver maps it to its library.
	 * ------------------------------------------------------------------ */

	function baseOrigin() {
		return global.location && global.location.origin ? global.location.origin : 'http://localhost';
	}

	/**
	 * Base every relative URL resolves against.
	 *
	 * The origin is not enough: `save.php` on `http://host/app/page` lives at
	 * `/app/save.php`, not `/save.php`. Consumers of the framework pass
	 * root-relative routes, but a hand-written `save-url` is documented as
	 * relative, so the document base wins.
	 */
	function baseUrl() {
		if (global.document && global.document.baseURI) return global.document.baseURI;
		if (global.location && global.location.href) return global.location.href;
		return baseOrigin() + '/';
	}

	/** Absolute URL of `value` resolved against `base`; `value` on failure. */
	function absoluteUrl(value, base) {
		try {
			return new URL(value, new URL(base, baseUrl())).href;
		} catch (error) {
			return value;
		}
	}

	/** Normalize one neutral list; `null` when nothing usable is left. */
	function normalizeTemplateList(data, url) {
		if (!isPlainObject(data) || !Array.isArray(data.templates)) return null;

		var images = typeof data.imagesPath === 'string' ? data.imagesPath : '';
		if (images !== '' && images.charAt(images.length - 1) !== '/') images += '/';
		var imagesPath = images === '' ? '' : absoluteUrl(images, url);

		var templates = [];
		data.templates.forEach(function (item) {
			if (!isPlainObject(item)) return;
			if (typeof item.title !== 'string' || item.title === '') return;
			if (typeof item.content !== 'string' || item.content === '') return;
			templates.push({
				title: item.title,
				description: typeof item.description === 'string' ? item.description : '',
				image: typeof item.image === 'string' && imagesPath !== '' ? item.image : '',
				content: item.content
			});
		});
		if (templates.length === 0) return null;

		var name = typeof data.name === 'string' && data.name !== ''
			? data.name
			: String(url).split('/').pop().replace(/\.json$/i, '');

		return {name: name, imagesPath: imagesPath, templates: templates};
	}

	/**
	 * Load every `templates-json` URL before the editor mounts.
	 *
	 * A template list belongs to the configuration: it must be registered
	 * before `inline()`/`replace()`. A file that fails to load is skipped (a
	 * broken list must not prevent editing) and the editor opens without it.
	 */
	function loadTemplates(transport, options) {
		if (options.templatesJson.length === 0) return Promise.resolve([]);
		return Promise.all(options.templatesJson.map(function (url) {
			return transport.getJson(url, {}, options.request).then(function (response) {
				if (!response || response.invalid || !response.ok) return null;
				return normalizeTemplateList(response.data, url);
			}).catch(function () {
				return null;
			});
		})).then(function (lists) {
			return lists.filter(Boolean);
		});
	}

	/* ---------------------------------------------------------------------
	 * Network (§2.4)
	 * ------------------------------------------------------------------ */

	function send(url, init) {
		return global.fetch(url, init).then(function (response) {
			return response.text().then(function (text) {
				var data = null;
				// An empty body is tolerated (some proxies drop it); a body that
				// is not JSON is not, and must never be mistaken for a success
				// (§2.6: "JSON invalide" is fatal, no silent loss).
				var invalid = false;
				if (text) {
					try {
						data = JSON.parse(text);
					} catch (error) {
						data = null;
						invalid = true;
					}
				}
				return {ok: response.ok, status: response.status, data: data, invalid: invalid};
			});
		});
	}

	var net = {
		/** GET with `ts` and `load-data`, per §2.4. */
		getJson: function (url, data, request) {
			var target = withParams(url, data);
			target = withParams(target, {ts: Date.now()});
			return send(target, {
				method: 'GET',
				credentials: (request && request.credentials) || 'same-origin',
				headers: (request && request.headers) || {}
			});
		},

		/** POST form-urlencoded, per §2.4. */
		postForm: function (url, data, request) {
			var headers = {};
			var extra = (request && request.headers) || {};
			Object.keys(extra).forEach(function (key) {
				headers[key] = String(extra[key]);
			});
			headers['Content-Type'] = 'application/x-www-form-urlencoded';
			return send(url, {
				method: 'POST',
				credentials: (request && request.credentials) || 'same-origin',
				headers: headers,
				body: toQuery(data)
			});
		}
	};

	/* ---------------------------------------------------------------------
	 * Dirty registry: one global `beforeunload` (D12)
	 * ------------------------------------------------------------------ */

	var dirtyInstances = [];
	var instances = {};
	var unloadBound = false;

	function onBeforeUnload(event) {
		if (dirtyInstances.length === 0) return;
		event.preventDefault();
		// Legacy browsers need a non-empty returnValue to show the prompt.
		event.returnValue = '';
		return '';
	}

	function bindUnload() {
		if (unloadBound) return;
		unloadBound = true;
		global.addEventListener('beforeunload', onBeforeUnload);
	}

	function unbindUnload() {
		if (!unloadBound) return;
		unloadBound = false;
		global.removeEventListener('beforeunload', onBeforeUnload);
	}

	function registerDirty(instance) {
		if (dirtyInstances.indexOf(instance) === -1) dirtyInstances.push(instance);
		bindUnload();
	}

	function unregisterDirty(instance) {
		var index = dirtyInstances.indexOf(instance);
		if (index !== -1) dirtyInstances.splice(index, 1);
		if (dirtyInstances.length === 0) unbindUnload();
	}

	/* ---------------------------------------------------------------------
	 * Instance
	 * ------------------------------------------------------------------ */

	/**
	 * @param {Element|string} element Editable element, or its id
	 * @param {Object} options          JSON options produced by the PHP component
	 * @param {Object} [dependencies]   `{net}` — injectable for tests
	 * @returns {Object} public instance
	 */
	function create(element, options, dependencies) {
		var opts = resolveOptions(options || {});
		var id = opts.id;
		var deps = dependencies || {};
		var transport = deps.net || net;
		var driver = resolveDriver(deps.driver || opts.driver);

		var doc = documentOf(element);
		if (typeof element === 'string') element = doc.getElementById(element);
		// `container => false` (CMS, or a consumer that renders the element
		// itself): the component could not hand over the element, so the
		// engine resolves it by id and reports a clear error when it is absent.
		if (!element && id) element = doc.getElementById(id);
		var adapter = null;
		var editorConfig = null;
		var originalHtml = null;
		var originalContentEditable = null;
		var contentEditableManaged = false;
		var lastSaved = null;
		var csrf = opts.csrf;
		var dirty = false;
		var destroyed = false;
		var pending = null;
		var timers = {autosave: null, csrf: null};
		var instance = null;

		function emit(name, detail) {
			if (!doc) return;
			var event;
			if (typeof global.CustomEvent === 'function') {
				event = new global.CustomEvent('wysiwyg:' + name, {detail: detail});
			} else {
				event = doc.createEvent('CustomEvent');
				event.initCustomEvent('wysiwyg:' + name, false, false, detail);
			}
			doc.dispatchEvent(event);
		}

		/** The library instance published in `wysiwyg:*` details. */
		function rawEditor() {
			return adapter ? adapter.raw : null;
		}

		function fail(status, message, retryable, isDestroyed) {
			emit('error', {
				elementId: id,
				editor: rawEditor(),
				status: status,
				message: message,
				retryable: !!retryable,
				destroyed: !!isDestroyed
			});
		}

		function fallbackContent() {
			if (lastSaved && typeof lastSaved.content === 'string') return lastSaved.content;
			if (typeof originalHtml === 'string') return originalHtml;
			return adapter ? adapter.getData() : (element ? element.innerHTML : '');
		}

		function componentKey(element) {
			var key = element.getAttribute('data-sycomponent') || '';
			var args = element.getAttribute('data-sycomponent-args');
			if (args) key += '\n' + args;
			return key;
		}

		/**
		 * Capture the rendered components present before the GET replaces the
		 * DOM with the source. The sycomponent widget restores these source
		 * slots on save, so the component is never serialized as its rendered
		 * form controls.
		 */
		function collectRenderedComponents(html) {
			var rendered = {};
			var host = (element ? element.ownerDocument : global.document).createElement('div');
			host.innerHTML = html || '';
			host.querySelectorAll('[data-sycomponent]').forEach(function (component) {
				rendered[componentKey(component)] = component.innerHTML;
			});
			return rendered;
		}

		function collectComponentSlots(sourceElement, rendered) {
			var slots = {};
			if (!sourceElement) return slots;
			sourceElement.querySelectorAll('[data-sycomponent]').forEach(function (component) {
				var key = componentKey(component);
				if (typeof rendered[key] !== 'string') return;
				slots[key] = component.innerHTML;
			});
			return slots;
		}

		/**
		 * CKEditor 4 inline expects a contenteditable host: without it the
		 * toolbar is rendered read-only (all buttons disabled). Keep the
		 * original value so stop()/destroy() can restore a read-only page.
		 */
		function enableInlineEditing() {
			if (opts.mode !== 'inline' || !element) return;
			originalContentEditable = element.getAttribute('contenteditable');
			element.setAttribute('contenteditable', 'true');
			contentEditableManaged = true;
		}

		function restoreInlineEditing() {
			if (!contentEditableManaged || !element) return;
			if (originalContentEditable === null) {
				element.removeAttribute('contenteditable');
			} else {
				element.setAttribute('contenteditable', originalContentEditable);
			}
			contentEditableManaged = false;
		}

		function restore() {
			if (!element) return;
			if (adapter) {
				adapter.destroy();
				adapter = null;
			}
			element.innerHTML = fallbackContent() || '';
		}

		function resetDirty() {
			dirty = false;
			unregisterDirty(instance);
			if (adapter) adapter.resetDirty();
		}

		function markDirty() {
			if (!dirty) {
				dirty = true;
				if (opts.guardUnload) registerDirty(instance);
			}
			emit('change', {elementId: id, editor: rawEditor(), dirty: true});
		}

		function startTimers() {
			if (opts.autosave.interval > 0) {
				timers.autosave = global.setInterval(function () {
					if (dirty) save({silent: true});
				}, opts.autosave.interval);
			}
			if (opts.csrfUrl && opts.csrfRefresh > 0) {
				timers.csrf = global.setInterval(refreshCsrf, opts.csrfRefresh * 1000);
			}
		}

		function clearTimers() {
			if (timers.autosave) global.clearInterval(timers.autosave);
			if (timers.csrf) global.clearInterval(timers.csrf);
			timers.autosave = null;
			timers.csrf = null;
		}

		function refreshCsrf() {
			if (!opts.csrfUrl) return Promise.resolve(csrf);
			return transport.getJson(opts.csrfUrl, {}, opts.request).then(function (response) {
				if (response.data && response.data.csrf) csrf = response.data.csrf;
				return csrf;
			}).catch(function () {
				return csrf;
			});
		}

		function onInstanceReady() {
			emit('ready', {elementId: id, editor: rawEditor()});
			emit('start', {elementId: id, editor: rawEditor(), originalHtml: originalHtml});
			resetDirty();
			startTimers();
		}

		/**
		 * Wire the adapter events the engine owns. Drivers only report; the
		 * policy (which dialog triggers an autosave, whether blur is enabled)
		 * stays here.
		 */
		function bindEditorEvents() {
			adapter.onChange(function () {
				markDirty();
			});

			if (opts.autosave.onBlur) {
				adapter.onBlur(function () {
					if (dirty) save({silent: true});
				});
			}

			if (opts.autosave.onDialogClose) {
				adapter.onDialogClose(function (name) {
					if (!CODE_DIALOGS[name]) return;
					if (dirty) save({silent: true});
				});
			}
		}

		function start() {
			if (destroyed) return Promise.resolve(instance);
			if (!element) {
				fail(0, 'SyWysiwyg: editable element "' + id + '" not found', false, false);
				return Promise.resolve(instance);
			}
			if (adapter) return Promise.resolve(instance);

			originalHtml = element.innerHTML;

			var loading = opts.loadUrl
				? transport.getJson(opts.loadUrl, opts.loadData, opts.request)
				: Promise.resolve(null);

			return loading.then(function (response) {
				if (response) {
					var data = response.data || null;
					if (data && data.csrf) csrf = data.csrf;

					// `load-url` is authoritative: the editable content must
					// come from the server, never from the page DOM. A failed
					// or empty load must abort instead of silently editing a
					// page that third-party scripts may have modified (ads).
					if (!response.ok) {
						fail(
							response.status,
							messageOf(data) || 'SyWysiwyg: content load failed',
							!isFatal(response.status, data),
							false
						);
						return instance;
					}
					if (response.invalid) {
						fail(response.status, 'Invalid JSON response', false, false);
						return instance;
					}
					if (data && data.status === 'ko') {
						fail(response.status, messageOf(data), !isFatal(response.status, data), false);
						return instance;
					}

					var content = data && data.content !== undefined && data.content !== null
						? data.content
						: (data ? data.html : null);
					if (typeof content !== 'string') {
						fail(response.status, 'SyWysiwyg: load response has no content', false, false);
						return instance;
					}
					element.innerHTML = content;
				} else if (typeof opts.content === 'string' && opts.content !== '') {
					// No loader: `content` is the server-rendered snapshot.
					// Re-apply it so runtime DOM mutations (ads, widgets) are
					// not imported into the editor. CMS passes its source
					// through the DOM (content is empty), so it is untouched.
					element.innerHTML = opts.content;
				}

				var renderedComponents = collectRenderedComponents(originalHtml);
				// An adapter that loads the source itself (CMS) captures the rendered
				// components before replacing the DOM and passes them here.
				if (opts.renderedComponents) {
					Object.keys(opts.renderedComponents).forEach(function (key) {
						// The adapter capture wins: the DOM now holds the source
						// slots, so the collected values are `{SLOT}` placeholders.
						if (typeof opts.renderedComponents[key] === 'string') {
							renderedComponents[key] = opts.renderedComponents[key];
						}
					});
				}
				var componentSlots = collectComponentSlots(element, renderedComponents);

				// Template lists load before the driver prepares: a template
				// belongs to the configuration, not to the content.
				return loadTemplates(transport, opts).then(function (templates) {
					var context = {
						componentSlots: componentSlots,
						renderedComponents: renderedComponents,
						templates: templates,
						// A driver maps its own "save" command (HugeRTE
						// `save_onsavecallback`) onto the engine save.
						save: function () { return save(); }
					};
					driver.prepare(opts, context);

					var config = driver.config(opts, context);
					editorConfig = config;

					enableInlineEditing();
					adapter = driver.mount(element, id, opts, config, context);

					if (!adapter) {
						restoreInlineEditing();
						fail(0, 'SyWysiwyg: ' + (driver.label || driver.name) + ' returned no instance', false, false);
						return instance;
					}

					// Subscribe before the instance is ready: a driver may
					// fire `change` while it initializes.
					bindEditorEvents();

					return adapter.ready.then(function () {
						onInstanceReady();
						return instance;
					});
				});
			}).catch(function (error) {
				// A driver may hand back an adapter whose initialisation fails
				// later (HugeRTE `init()` returns a promise): release it here,
				// so `isStarted()` is false and a retry starts clean.
				if (adapter) {
					adapter.destroy();
					adapter = null;
				}
				restoreInlineEditing();
				fail(0, (error && error.message) || 'SyWysiwyg: start failed', true, false);
				return instance;
			});
		}

		function save(saveOptions) {
			var silent = !!(saveOptions && saveOptions.silent);

			if (destroyed || !adapter || !opts.saveUrl) {
				return Promise.resolve({ok: false, status: 0, data: null});
			}
			// One POST at a time: blur + interval + stop must not race.
			if (pending) return pending;

			var content = adapter.getData();
			if (opts.normalizeEmptyBlocks) content = content.replace(EMPTY_BLOCKS, '');

			// `detail.content` is mutable on purpose: an adapter may rewrite the
			// payload before it is sent (D6 ter).
			var detail = {elementId: id, editor: rawEditor(), content: content};
			emit('save', detail);

			// `content` and `csrf` are reserved (§2.4, D16): the PHP side
			// rejects them in `save-data`, and the engine never lets them be
			// shadowed from JS either.
			var body = {content: detail.content, csrf: csrf};
			Object.keys(opts.saveData).forEach(function (key) {
				if (key === 'content' || key === 'csrf') return;
				body[key] = opts.saveData[key];
			});

			function post(isRetry) {
				return transport.postForm(opts.saveUrl, body, opts.request).then(function (response) {
					var data = response.data || null;

					if (data && data.csrf) csrf = data.csrf;

					// A 2xx with an unparsable body is not a save: keeping the
					// editor open would pretend the content reached the server.
					if (response.invalid) {
						restore();
						teardownEditor();
						fail(response.status, 'Invalid JSON response', false, false);
						return {ok: false, status: response.status, data: null, retryable: false};
					}

					if (response.ok && (!data || data.status === 'ok')) {
						if (data && data.content !== undefined && data.content !== null && data.html !== undefined) {
							// `content` wins over its `html` alias (§2.4); a
							// response sending both is a consumer bug.
							if (global.console && global.console.warn) {
								global.console.warn('SyWysiwyg: response carries both content and html, content wins');
							}
						}
						var saved = data && (data.content !== undefined && data.content !== null)
							? data.content
							: (data && data.html);
						if (typeof saved !== 'string') saved = adapter.getData();
						lastSaved = {content: saved};
						resetDirty();
						emit('saved', {elementId: id, editor: rawEditor(), content: saved, csrf: csrf});
						return {ok: true, status: response.status, data: data};
					}

					// `status: "ko"` with a fresh token: exactly one replay (§2.4).
					if (data && data.status === 'ko' && data.csrf && !isRetry) {
						body.csrf = data.csrf;
						return post(true);
					}

					if (isFatal(response.status, data)) {
						restore();
						teardownEditor();
						fail(response.status, messageOf(data), false, false);
						return {ok: false, status: response.status, data: data, retryable: false};
					}

					if (!silent) fail(response.status, messageOf(data), true, false);
					return {ok: false, status: response.status, data: data, retryable: true};
				});
			}

			pending = post(false).then(function (result) {
				pending = null;
				return result;
			}, function (error) {
				pending = null;
				if (!silent) fail(0, (error && error.message) || 'Network error', true, false);
				return {ok: false, status: 0, data: null, retryable: true};
			});

			return pending;
		}

		/** 4xx that no retry can fix; 429 and 5xx stay retryable (§2.6). */
		function isFatal(status, data) {
			if (status === 400 || status === 403 || status === 404 || status === 413) return true;
			// The status wins for back-pressure and server failures: a `ko` body
			// must not turn a 429 (or a 5xx) into a destructive error, or the
			// unsaved content of a rate-limited user would be thrown away.
			if (status === 429 || status >= 500) return false;
			return !!(data && data.status === 'ko' && !data.csrf);
		}

		function stop(stopOptions) {
			var shouldSave = !(stopOptions && stopOptions.save === false);
			var wasDirty = dirty || (adapter ? adapter.isDirty() : false);

			if (!wasDirty) {
				restore();
				teardownEditor();
				emit('stopped', {
					elementId: id,
					editor: null,
					saved: false,
					dirty: false,
					content: lastSaved ? lastSaved.content : null
				});
				return Promise.resolve({saved: false, dirty: false, content: lastSaved ? lastSaved.content : null});
			}

			if (!shouldSave) {
				restore();
				teardownEditor();
				emit('stopped', {
					elementId: id,
					editor: null,
					saved: false,
					dirty: true,
					content: lastSaved ? lastSaved.content : null
				});
				return Promise.resolve({saved: false, dirty: true, content: lastSaved ? lastSaved.content : null});
			}

			return save().then(function (result) {
				if (result.ok) {
					var content = lastSaved ? lastSaved.content : null;
					restore();
					teardownEditor();
					emit('stopped', {elementId: id, editor: null, saved: true, dirty: false, content: content});
					return {saved: true, dirty: false, content: content};
				}

				if (result.retryable) {
					emit('stopped', {
						elementId: id,
						editor: rawEditor(),
						saved: false,
						dirty: true,
						content: lastSaved ? lastSaved.content : null
					});
					return {saved: false, dirty: true, content: lastSaved ? lastSaved.content : null};
				}

				// Fatal: `save()` already restored and tore down the editor.
				emit('stopped', {
					elementId: id,
					editor: null,
					saved: false,
					dirty: false,
					content: lastSaved ? lastSaved.content : null
				});
				return {saved: false, dirty: false, content: lastSaved ? lastSaved.content : null};
			});
		}

		/**
		 * Tear down the CKEditor instance but keep the SyWysiwyg instance
		 * registered: Article calls start() again on the same page after a
		 * successful stop().
		 */
		function teardownEditor() {
			clearTimers();
			unregisterDirty(instance);
			var hadEditor = !!adapter;
			if (adapter) {
				adapter.destroy();
				adapter = null;
			}
			editorConfig = null;
			restoreInlineEditing();
			dirty = false;
			return hadEditor;
		}

		function destroy() {
			var hadEditor = teardownEditor();
			if (!destroyed) {
				destroyed = true;
				emit('destroyed', {elementId: id});
			}
			if (id && instances[id] === instance) delete instances[id];
			return hadEditor;
		}

		instance = {
			element: element,
			id: id,
			options: opts,
			version: VERSION,
			start: start,
			save: save,
			stop: stop,
			destroy: destroy,
			isDirty: function () { return dirty; },
			isStarted: function () { return !!adapter; },
			getEditor: function () { return rawEditor(); },
			getData: function () { return adapter ? adapter.getData() : (element ? element.innerHTML : ''); },
			setData: function (html) {
				if (adapter) adapter.setData(html);
				resetDirty();
			},
			setRenderedComponents: function (map) {
				if (!map || typeof map !== 'object') return;
				var target = editorConfig;
				if (target) {
					if (!target.syRenderedComponents) target.syRenderedComponents = {};
					Object.keys(map).forEach(function (key) {
						target.syRenderedComponents[key] = map[key];
					});
					return;
				}
				opts.renderedComponents = opts.renderedComponents || {};
				Object.keys(map).forEach(function (key) {
					opts.renderedComponents[key] = map[key];
				});
			},
			getLastSaved: function () { return lastSaved; }
		};

		if (id) instances[id] = instance;

		return instance;
	}

	global.SyWysiwyg = {
		create: create,
		get: function (id) { return instances[id] || null; },
		instances: instances,
		version: VERSION
	};
})(window);
