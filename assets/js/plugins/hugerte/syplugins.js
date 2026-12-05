/**
 * HugeRTE port of the `sy*` CKEditor plugins (Lot 3).
 *
 * HugeRTE is TinyMCE 6: there is no widget API, no `dataProcessor` and no ACF.
 * Everything the three CKEditor plugins did is therefore expressed on the
 * editing DOM and on the two serialization hooks:
 *
 *   SetContent   mask the source      `{SLOT}` -> rendered component,
 *                                     `{"key"}` -> `.sytranslate` span,
 *                                     snapshot `data-sylock="attributes"`
 *   GetContent   unmask it            rendered -> `{SLOT}`, span -> `{"key"}`,
 *                                     restore the locked attributes
 *
 * The configuration travels in one `sy` init option (see the driver), so the
 * plugin never reads a neutral option name itself.
 *
 * What is not ported yet: the component insertion/edition dialog (it needs the
 * server `metadata-url` form, like `sycomponent.js`). A double click on a
 * component dispatches `sycomponentedit` on the editor, and the consumer opens
 * its own editor until that lands.
 */
(function () {
	'use strict';

	if (typeof window.hugerte === 'undefined') return;

	var DEFAULT_LABELS = {
		language: 'Translation',
		key: 'Key',
		value: 'Value',
		add: 'Insert a translation'
	};

	function settings(editor) {
		// `options.get()` is the TinyMCE 6 accessor; `getParam()` still backs
		// a custom key on some builds.
		var sy = editor.options && typeof editor.options.get === 'function' ? editor.options.get('sy') : null;
		if (!sy && typeof editor.getParam === 'function') sy = editor.getParam('sy');
		return sy && typeof sy === 'object' ? sy : {};
	}

	function labels(editor) {
		var custom = settings(editor).labels || {};
		var out = {};
		Object.keys(DEFAULT_LABELS).forEach(function (name) {
			out[name] = typeof custom[name] === 'string' && custom[name] !== '' ? custom[name] : DEFAULT_LABELS[name];
		});
		return out;
	}

	function componentKey(node) {
		var key = node.getAttribute('data-sycomponent') || '';
		var args = node.getAttribute('data-sycomponent-args');
		return args ? key + '\n' + args : key;
	}

	/** A DOM element for the current content, parsed once per hook call. */
	function holder(editor, html) {
		var host = editor.getDoc().createElement('div');
		host.innerHTML = html;
		return host;
	}

	/* ---------------------------------------------------------------------
	 * data-sylock : attributes and fully locked blocks
	 * ------------------------------------------------------------------ */

	/** Element attributes minus the working one. */
	function snapshotAttributes(node) {
		var attrs = {};
		Array.prototype.forEach.call(node.attributes, function (attribute) {
			if (attribute.name === 'data-sylock-attributes') return;
			attrs[attribute.name] = attribute.value;
		});
		return attrs;
	}

	/**
	 * Snapshot every `[data-sylock="attributes"]` block.
	 *
	 * `querySelectorAll` is flat, so a lock nested in another one (a link in an
	 * accordion panel) gets its own snapshot without any recursion.
	 */
	function storeAttributes(root) {
		Array.prototype.forEach.call(root.querySelectorAll('[data-sylock="attributes"]'), function (node) {
			node.setAttribute('data-sylock-attributes', JSON.stringify(snapshotAttributes(node)));
		});
	}

	/** Restore the snapshot: the editor cannot rewrite what it does not own. */
	function restoreAttributes(node) {
		var raw = node.getAttribute('data-sylock-attributes');
		if (raw === null) return;
		var attrs = null;
		try {
			attrs = JSON.parse(raw);
		} catch (error) {
			attrs = null;
		}
		node.removeAttribute('data-sylock-attributes');
		if (!attrs || typeof attrs !== 'object') return;

		// `attributes` is a live NamedNodeMap: clear it first, then re-add.
		while (node.attributes.length > 0) node.removeAttribute(node.attributes[0].name);
		Object.keys(attrs).forEach(function (name) {
			node.setAttribute(name, String(attrs[name]));
		});
	}

	/** `class=""` is noise: drop the attribute once its last class is gone. */
	function dropEmptyClass(node) {
		if (!node.hasAttribute('class')) return;
		if ((node.getAttribute('class') || '').trim() === '') node.removeAttribute('class');
	}

	function lockHtmlBlocks(root) {
		Array.prototype.forEach.call(root.querySelectorAll('[data-sylock="html"]'), function (node) {
			node.setAttribute('contenteditable', 'false');
			node.classList.add('mceNonEditable');
		});
	}

	function cleanLocked(root) {
		Array.prototype.forEach.call(root.querySelectorAll('[data-sylock="html"]'), function (node) {
			node.removeAttribute('contenteditable');
			node.classList.remove('mceNonEditable');
			dropEmptyClass(node);
		});
	}

	/* ---------------------------------------------------------------------
	 * Components: rendered HTML on screen, `{SLOT}` in the saved source
	 * ------------------------------------------------------------------ */

	function maskComponents(editor, root, sy) {
		var rendered = sy.rendered || {};
		var slots = sy.slots || {};

		Array.prototype.forEach.call(root.querySelectorAll('[data-sycomponent]'), function (node) {
			var key = componentKey(node);
			var slot = (node.textContent || '').trim();
			if (slot.charAt(0) !== '{') slot = slots[key] || '{SYCOMPONENT}';
			node.setAttribute('data-sycomponent-slot', slot);
			if (typeof rendered[key] === 'string' && rendered[key] !== '') node.innerHTML = rendered[key];
			node.setAttribute('contenteditable', 'false');
			node.classList.add('mceNonEditable');
		});
	}

	function unmaskComponents(root) {
		Array.prototype.forEach.call(root.querySelectorAll('[data-sycomponent]'), function (node) {
			var slot = node.getAttribute('data-sycomponent-slot');
			if (slot === null) return;
			node.textContent = slot;
			node.removeAttribute('data-sycomponent-slot');
			node.removeAttribute('contenteditable');
			node.classList.remove('mceNonEditable');
			dropEmptyClass(node);
		});
	}

	/* ---------------------------------------------------------------------
	 * Translations: `{"key"}` in the source, a locked span on screen
	 * ------------------------------------------------------------------ */

	function maskTranslations(editor, root, sy) {
		var values = sy.translations || {};
		var doc = editor.getDoc();
		var walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, null);
		var nodes = [];
		while (walker.nextNode()) nodes.push(walker.currentNode);

		nodes.forEach(function (node) {
			var text = node.nodeValue || '';
			if (!/\{"[^"]+"\}/.test(text)) return;
			// A component is an opaque rendered fragment: never rewrite inside.
			if (editor.dom.getParent(node, '[data-sycomponent]', root)) return;

			var fragment = doc.createDocumentFragment();
			var last = 0;
			text.replace(/\{"([^"]+)"\}/g, function (match, key, offset) {
				if (offset > last) fragment.appendChild(doc.createTextNode(text.slice(last, offset)));
				var span = doc.createElement('span');
				span.className = 'sytranslate mceNonEditable';
				span.setAttribute('data-key', key);
				span.textContent = typeof values[key] === 'string' ? values[key] : key;
				fragment.appendChild(span);
				last = offset + match.length;
				return match;
			});
			if (last < text.length) fragment.appendChild(doc.createTextNode(text.slice(last)));
			if (node.parentNode) node.parentNode.replaceChild(fragment, node);
		});
	}

	function unmaskTranslations(root) {
		Array.prototype.forEach.call(root.querySelectorAll('span.sytranslate[data-key]'), function (span) {
			span.parentNode.replaceChild(span.ownerDocument.createTextNode('{"' + span.getAttribute('data-key') + '"}'), span);
		});
	}

	/* ---------------------------------------------------------------------
	 * Translation dialog
	 * ------------------------------------------------------------------ */

	function report(editor, message) {
		if (editor.notificationManager && typeof editor.notificationManager.open === 'function') {
			editor.notificationManager.open({text: message, type: 'error', timeout: 5000});
			return;
		}
		if (window.console && window.console.warn) window.console.warn('SyWysiwyg sytranslate: ' + message);
	}

	/** POST `key` / `value` (+ `lang`) to the consumer endpoint. */
	function persist(editor, key, value) {
		var sy = settings(editor);
		if (typeof sy.translateUrl !== 'string' || sy.translateUrl === '') return Promise.resolve(null);

		var body = new URLSearchParams();
		body.append('key', key);
		body.append('value', value);
		if (typeof sy.translateLang === 'string' && sy.translateLang !== '') body.append('lang', sy.translateLang);

		return fetch(sy.translateUrl, {
			method: 'POST',
			credentials: 'same-origin',
			headers: {'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'},
			body: body.toString()
		}).then(function (response) {
			return response.text().then(function (text) {
				var data = null;
				try {
					data = JSON.parse(text);
				} catch (error) {
					data = null;
				}
				if (!response.ok) throw new Error('HTTP ' + response.status + (data && data.message ? ' — ' + data.message : ''));
				if (data && data.status === 'ko') throw new Error(data.message || 'translation refused by the endpoint');
				return data;
			});
		}).catch(function (error) {
			report(editor, error.message);
			return null;
		});
	}

	/** Show the value of every occurrence of `key`, wherever it sits. */
	function syncOccurrences(editor, key, value) {
		Array.prototype.forEach.call(editor.getBody().querySelectorAll('span.sytranslate[data-key]'), function (span) {
			if (span.getAttribute('data-key') === key) span.textContent = value;
		});
	}

	function insertTranslation(editor, key, value) {
		var span = editor.getDoc().createElement('span');
		span.className = 'sytranslate mceNonEditable';
		span.setAttribute('data-key', key);
		span.textContent = value;
		editor.insertContent(span.outerHTML);
	}

	function openDialog(editor, node) {
		var text = labels(editor);
		var anchor = node || (editor.selection && typeof editor.selection.getNode === 'function' ? editor.selection.getNode() : null);
		var current = anchor ? editor.dom.getParent(anchor, 'span.sytranslate[data-key]', editor.getBody()) : null;
		if (!current && anchor && anchor.nodeType === 1 && anchor.matches && anchor.matches('span.sytranslate[data-key]')) current = anchor;

		editor.windowManager.open({
			title: text.language,
			body: {
				type: 'panel',
				items: [
					{type: 'input', name: 'key', label: text.key},
					{type: 'input', name: 'value', label: text.value}
				]
			},
			buttons: [
				{type: 'cancel', name: 'cancel', text: 'Annuler'},
				{type: 'submit', name: 'save', text: 'OK', primary: true}
			],
			initialData: current
				? {key: current.getAttribute('data-key') || '', value: current.textContent || ''}
				: {key: '', value: ''},
			onSubmit: function (api) {
				var data = api.getData();
				var key = String(data.key || '').replace(/[{}"]/g, '').trim();
				var value = String(data.value || '').trim();
				if (key === '') return;

				if (current) {
					current.setAttribute('data-key', key);
					current.textContent = value;
				} else {
					insertTranslation(editor, key, value);
				}
				syncOccurrences(editor, key, value);
				persist(editor, key, value);
				api.close();
			}
		});
	}

	function registerTranslation(editor, sy) {
		if (!sy.translations || typeof sy.translations !== 'object') return;
		var text = labels(editor);

		editor.ui.registry.addButton('sytranslate', {
			text: 'Traduire',
			tooltip: text.add,
			onAction: function () {
				openDialog(editor);
			}
		});

		// A double click on an existing span edits it, like the widget dialog.
		editor.on('dblclick', function (event) {
			var span = editor.dom.getParent(event.target, 'span.sytranslate[data-key]', editor.getBody());
			if (!span) return;
			event.preventDefault();
			openDialog(editor, span);
		});
	}

	/* ---------------------------------------------------------------------
	 * Plugin
	 * ------------------------------------------------------------------ */

	function initialize(editor) {
		var sy = settings(editor);

		function mask() {
			var body = editor.getBody();
			if (!body) return;
			if (sy.components && sy.components.enabled !== false) maskComponents(editor, body, sy);
			maskTranslations(editor, body, sy);
			storeAttributes(body);
			lockHtmlBlocks(body);
		}

		editor.on('SetContent', mask);
		editor.on('init', mask);

		editor.on('GetContent', function (event) {
			if (!event || typeof event.content !== 'string') return;
			var root = holder(editor, event.content);

			Array.prototype.forEach.call(root.querySelectorAll('[data-sylock-attributes]'), restoreAttributes);
			unmaskComponents(root);
			unmaskTranslations(root);
			cleanLocked(root);
			// Safety net: a working attribute must never reach the saved HTML.
			Array.prototype.forEach.call(root.querySelectorAll('[data-sylock-attributes], [data-sycomponent-slot]'), function (node) {
				node.removeAttribute('data-sylock-attributes');
				node.removeAttribute('data-sycomponent-slot');
			});

			event.content = root.innerHTML;
		});

		// Components cannot be edited in place yet: the consumer opens its own
		// dialog from this hook (Lot 3 follow-up).
		editor.on('dblclick', function (event) {
			if (!sy.components || sy.components.enabled === false) return;
			var component = editor.dom.getParent(event.target, '[data-sycomponent]', editor.getBody());
			if (!component) return;
			event.preventDefault();
			editor.dispatch('sycomponentedit', {target: component});
		});

		registerTranslation(editor, sy);
	}

	window.hugerte.PluginManager.add('syplugins', initialize);
})();
