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
 * The component dialog (insertion and edition) is metadata driven, like
 * `sycomponent.js`: the toolbar button `sycomponent` inserts, the context menu
 * and a double click edit. A consumer that listens to `sycomponentedit` keeps
 * its own dialog instead.
 */
(function () {
	'use strict';

	if (typeof window.hugerte === 'undefined') return;

	var DEFAULT_LABELS = {
		language: 'Translation',
		key: 'Key',
		value: 'Value',
		add: 'Insert a translation',
		search: 'Search a translation',
		existing: 'Existing translations',
		delete: 'Delete',
		empty: 'The value cannot be empty',
		table: 'All the translations',
		save: 'Save',
		missing: 'Missing only',
		newKey: 'New key',
		duplicate: 'Duplicate key: %s',
		unsaved: 'There are unsaved changes',
		saved: 'Saved',
		close: 'Close'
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
	 * data-sylock : attributes and fully locked blocks.
	 *
	 * `attributes` snapshots the attributes of the block **and of its whole
	 * subtree**, like the CKEditor 4 widget did: an accordion is one block, not
	 * a collection of elements to lock one by one. Every other value (including
	 * the bare attribute left by the CKEditor 4 content) locks the whole block.
	 * ------------------------------------------------------------------ */

	/** Attributes owned by the editor: never snapshotted, never written back. */
	var ARTEFACTS = {
		'contenteditable': true,
		'spellcheck': true
	};

	/** Element attributes minus the working ones. */
	function snapshotAttributes(node) {
		var attrs = {};
		Array.prototype.forEach.call(node.attributes, function (attribute) {
			if (attribute.name === 'data-sylock-attributes') return;
			// `data-mce-*` is the editor talking to itself (style mirror of a
			// link, selection marker, bogus marker): freezing it would save it.
			if (attribute.name.indexOf('data-mce-') === 0) return;
			if (ARTEFACTS[attribute.name]) return;
			attrs[attribute.name] = attribute.value;
		});
		return attrs;
	}

	/**
	 * Snapshot every `[data-sylock="attributes"]` block, subtree included.
	 *
	 * The CKEditor 4 widget stored the attributes of every descendant, so one
	 * lock on the container was enough: an accordion kept the `href` and the
	 * `data-bs-*` of its links and panels while the editor rewrote them. The
	 * port snapshotted the carrier only, which silently changed the contract —
	 * an author then has to repeat the lock on every element whose attributes
	 * matter, and forget one leaves a section that no longer opens. Every
	 * descendant carries its own snapshot, so restoring walks the same tree.
	 */
	function storeAttributes(root) {
		Array.prototype.forEach.call(root.querySelectorAll('[data-sylock="attributes"]'), snapshotTree);
	}

	/** Snapshot `node` and its descendants; a full lock stops the descent. */
	function snapshotTree(node) {
		node.setAttribute('data-sylock-attributes', JSON.stringify(snapshotAttributes(node)));
		Array.prototype.forEach.call(node.children, function (child) {
			var lock = child.getAttribute('data-sylock');
			// A full lock is saved verbatim, its subtree never needs a snapshot.
			if (lock !== null && lock !== 'attributes') return;
			snapshotTree(child);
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

	/**
	 * Make a node non editable in place.
	 *
	 * `contenteditable="false"` is set explicitly: HugeRTE only converts the
	 * `mceNonEditable` class while *parsing* content, and the masking below
	 * writes the DOM after the parser ran (components and translation spans
	 * would otherwise stay editable).
	 */
	function lockNonEditable(node) {
		node.setAttribute('contenteditable', 'false');
		node.classList.add('mceNonEditable');
	}

	/**
	 * Full lock selector.
	 *
	 * CKEditor 4 semantics, kept for the stored content: any `data-sylock`
	 * whose value is not `attributes` locks the whole block, including the
	 * bare attribute (`<div data-sylock>`, serialized `data-sylock=""`).
	 */
	var FULL_LOCK = '[data-sylock]:not([data-sylock="attributes"])';

	function lockHtmlBlocks(root) {
		Array.prototype.forEach.call(root.querySelectorAll(FULL_LOCK), function (node) {
			lockNonEditable(node);
		});
	}

	function cleanLocked(root) {
		Array.prototype.forEach.call(root.querySelectorAll(FULL_LOCK), function (node) {
			node.removeAttribute('contenteditable');
			node.classList.remove('mceNonEditable');
			dropEmptyClass(node);
		});
	}

	/* ---------------------------------------------------------------------
	 * A full lock is opaque: the engine never parses nor serializes its markup
	 * ------------------------------------------------------------------ */

	/**
	 * A locked block is an atom for the engine.
	 *
	 * Without this, `verify_html` and the schema rewrite the subtree: a custom
	 * element is unwrapped (children kept, attributes and tag lost), the content
	 * of a `<template>` disappears, `v-*` attributes and `{{ placeholders }}` are
	 * dropped. No combination of `valid_elements`, `extended_valid_elements` and
	 * `custom_elements` preserves them (measured on HugeRTE 1.0.15).
	 *
	 * Flow: `BeforeSetContent` swaps each locked block for an inert carrier
	 * `div[data-sy-lock-raw=L<n>]`, `SetContent` rebuilds the real node from the
	 * captured markup, `BeforeGetContent` puts the carrier back so the
	 * serializer never walks the block, `GetContent` writes the markup in place
	 * of the carrier.
	 */
	var RAW_CARRIER = 'data-sy-lock-raw';
	var RAW_TOKEN = 'data-sy-lock-token';

	/** Captured markup, keyed by token, per editor. */
	function rawStore(editor) {
		if (!editor.__syLockRaw) editor.__syLockRaw = {};
		return editor.__syLockRaw;
	}

	function nextToken(editor) {
		editor.__syLockSeq = (editor.__syLockSeq || 0) + 1;
		return 'L' + editor.__syLockSeq;
	}

	/** The editor document, or the page one before `init`. */
	function scratch(editor) {
		return (editor.getDoc && editor.getDoc()) || document;
	}

	/** A throwaway host holding one HTML string. */
	function parseHtml(editor, html) {
		var host = scratch(editor).createElement('div');
		host.innerHTML = html;
		return host;
	}

	/** Outermost full locks of a root, in document order. */
	function outermostLocks(root) {
		var locks = Array.prototype.slice.call(root.querySelectorAll(FULL_LOCK));
		return locks.filter(function (node) {
			return !locks.some(function (other) {
				return other !== node && other.contains(node);
			});
		});
	}

	/** The author markup of a node, without the editing artefacts. */
	function captureRaw(node) {
		var clone = node.cloneNode(true);
		var all = [clone].concat(Array.prototype.slice.call(clone.querySelectorAll('*')));
		all.forEach(function (element) {
			Array.prototype.slice.call(element.attributes).forEach(function (attribute) {
				if (attribute.name.indexOf('data-mce-') === 0) element.removeAttribute(attribute.name);
			});
		});
		clone.removeAttribute('contenteditable');
		clone.removeAttribute(RAW_TOKEN);
		clone.classList.remove('mceNonEditable');
		dropEmptyClass(clone);
		return clone.outerHTML;
	}

	/** `BeforeSetContent`: keep the locked blocks away from the parser. */
	function swapLocksForCarriers(editor, html) {
		var host = parseHtml(editor, html);
		var store = rawStore(editor);
		outermostLocks(host).forEach(function (node) {
			var token = nextToken(editor);
			store[token] = node.outerHTML;
			var carrier = host.ownerDocument.createElement('div');
			carrier.setAttribute(RAW_CARRIER, token);
			node.parentNode.replaceChild(carrier, node);
		});
		return host.innerHTML;
	}

	/** `SetContent`: rebuild the captured markup in place of the carriers. */
	function restoreLocks(editor, root) {
		var store = rawStore(editor);
		Array.prototype.forEach.call(root.querySelectorAll('[' + RAW_CARRIER + ']'), function (carrier) {
			var token = carrier.getAttribute(RAW_CARRIER);
			var raw = store[token];
			var node = typeof raw === 'string' ? parseHtml(editor, raw).firstElementChild : null;
			if (!node) {
				carrier.parentNode.removeChild(carrier);
				return;
			}
			node.setAttribute(RAW_TOKEN, token);
			lockNonEditable(node);
			carrier.parentNode.replaceChild(node, carrier);
		});
		// Content the engine never received through `BeforeSetContent` (the
		// initial DOM of an inline editor) is captured on first sight.
		outermostLocks(root).forEach(function (node) {
			if (node.hasAttribute(RAW_TOKEN)) return;
			var token = nextToken(editor);
			store[token] = captureRaw(node);
			node.setAttribute(RAW_TOKEN, token);
		});
	}

	/** `BeforeGetContent`: take the locked blocks out of the serialized DOM. */
	function detachLocks(editor, root) {
		var detached = [];
		Array.prototype.forEach.call(root.querySelectorAll('[' + RAW_TOKEN + ']'), function (node) {
			var carrier = scratch(editor).createElement('div');
			carrier.setAttribute(RAW_CARRIER, node.getAttribute(RAW_TOKEN));
			node.parentNode.replaceChild(carrier, node);
			detached.push({carrier: carrier, node: node});
		});
		return detached;
	}

	function reattachLocks(detached) {
		(detached || []).forEach(function (entry) {
			if (entry.carrier.parentNode) entry.carrier.parentNode.replaceChild(entry.node, entry.carrier);
		});
	}

	/** `GetContent`: the captured markup replaces its carrier. */
	function expandLocks(editor, html) {
		var store = rawStore(editor);
		return html.replace(/<div[^>]*data-sy-lock-raw="(L\d+)"[^>]*>[\s\S]*?<\/div>/g, function (match, token) {
			return typeof store[token] === 'string' ? store[token] : '';
		});
	}

	/* ---------------------------------------------------------------------
	 * Components: rendered HTML on screen, `{SLOT}` in the saved source
	 * ------------------------------------------------------------------ */

	function maskComponents(editor, root, sy) {
		var rendered = sy.rendered || {};
		var slots = sy.slots || {};

		Array.prototype.forEach.call(root.querySelectorAll('[data-sycomponent]'), function (node) {
			// A locked block is opaque: its markup is saved verbatim.
			if (node.closest(FULL_LOCK)) return;
			var key = componentKey(node);
			var slot = (node.textContent || '').trim();
			if (slot.charAt(0) !== '{') slot = slots[key] || '{SYCOMPONENT}';
			node.setAttribute('data-sycomponent-slot', slot);
			if (typeof rendered[key] === 'string' && rendered[key] !== '') node.innerHTML = rendered[key];
			lockNonEditable(node);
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
				span.className = 'sytranslate';
				span.setAttribute('data-key', key);
				span.textContent = typeof values[key] === 'string' ? values[key] : key;
				lockNonEditable(span);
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

	/**
	 * CSRF token of the translation writes.
	 *
	 * The engine hands the snapshot it carries for its own save path; an
	 * endpoint that answers `status: ko` with a fresh token has it adopted here,
	 * so the next write — and the retry of the current one — is accepted.
	 */
	function csrfToken(editor) {
		if (typeof editor.syCsrfToken === 'string' && editor.syCsrfToken !== '') return editor.syCsrfToken;
		var sy = settings(editor);
		return typeof sy.csrf === 'string' ? sy.csrf : '';
	}

	/** POST `key` / `value` / `csrf` (+ `lang`); an empty `value` removes that language. */
	function persist(editor, key, value, lang, strict) {
		var sy = settings(editor);
		if (typeof sy.translateUrl !== 'string' || sy.translateUrl === '') return Promise.resolve(null);

		var code = typeof lang === 'string' && lang !== ''
			? lang
			: (typeof sy.translateLang === 'string' ? sy.translateLang : '');

		var body = new URLSearchParams();
		body.append('key', key);
		body.append('value', value);
		if (code !== '') body.append('lang', code);
		var token = csrfToken(editor);
		if (token !== '') body.append('csrf', token);

		// Always strict here: a stale token must come back to this function with
		// its replacement, not be swallowed into a notification.
		var request = send(editor, sy.translateUrl, body, true).catch(function (error) {
			if (!error || error.status !== 'ko' || typeof error.csrf !== 'string') throw error;
			editor.syCsrfToken = error.csrf;
			var retried = new URLSearchParams(body);
			retried.set('csrf', error.csrf);
			return send(editor, sy.translateUrl, retried, true);
		});

		// The dialog reports and carries on; the translations editor needs to
		// know that a write failed before it refreshes its baseline.
		if (strict) return request;
		return request.catch(function (error) {
			report(editor, error.message);
			return null;
		});
	}

	/** Request and error reporting shared by every translation write. */
	function send(editor, url, body, strict) {
		var request = fetch(url, {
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
				// A refusal is read before the status code: a stale token answers
				// `400` with `status: ko` and the replacement token, which
				// `persist()` adopts and retries (the save path of the engine does
				// the same at `wysiwyg.js`).
				if (data && data.status === 'ko') {
					var refused = new Error(data.message || 'translation refused by the endpoint');
					refused.status = 'ko';
					if (typeof data.csrf === 'string' && data.csrf !== '') refused.csrf = data.csrf;
					throw refused;
				}
				if (!response.ok) throw new Error('HTTP ' + response.status + (data && data.message ? ' — ' + data.message : ''));
				return data;
			});
		});
		// The dialog reports and carries on; the translations editor needs to
		// know that a write failed before it refreshes its baseline.
		if (strict) return request;
		return request.catch(function (error) {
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
		span.className = 'sytranslate';
		span.setAttribute('data-key', key);
		span.textContent = value;
		editor.insertContent(span.outerHTML);
		// `insertContent` runs the parser, which drops the lock attribute of a
		// node that never went through `SetContent`: lock the inserted span.
		lockTranslations(editor.getBody());
	}

	/** Re-lock every translation span, the masking pass may have rewritten it. */
	function lockTranslations(root) {
		Array.prototype.forEach.call(root.querySelectorAll('span.sytranslate[data-key]'), function (span) {
			lockNonEditable(span);
		});
	}

	/** How many entries a filtered picker lists at once. */
	var PICKER_LIMIT = 50;

	/** Display language of the editor (`translate-lang`), `''` when unset. */
	function displayLanguage(editor) {
		var lang = settings(editor).translateLang;
		return typeof lang === 'string' ? lang : '';
	}

	/** Languages the dialog offers (`[{code, name}]`); empty = mono-language. */
	function languages(editor) {
		var list = settings(editor).translateLanguages;
		return Array.isArray(list) ? list : [];
	}

	/**
	 * Session copy of the per-language dictionary (`{lang: {key: value}}`).
	 *
	 * `translate-values` carries the full map; a consumer that only ships
	 * `translations` (the CMS) gets it under the display language. A slot saved
	 * from the dialog lives in this copy, so the picker reuses it without a
	 * reload and the page options are never mutated. One copy per editor.
	 */
	var sessionDictionaries = typeof WeakMap === 'function' ? new WeakMap() : null;

	function dictionary(editor) {
		if (sessionDictionaries) {
			var cached = sessionDictionaries.get(editor);
			if (cached) return cached;
		}

		var sy = settings(editor);
		var byLang = sy.translationsByLang && typeof sy.translationsByLang === 'object' ? sy.translationsByLang : {};
		var seeded = {};

		Object.keys(byLang).forEach(function (code) {
			seeded[code] = Object.assign({}, byLang[code]);
		});
		if (Object.keys(seeded).length === 0) {
			seeded[displayLanguage(editor)] = Object.assign({}, sy.translations || {});
		}

		if (sessionDictionaries) sessionDictionaries.set(editor, seeded);
		return seeded;
	}

	/** Value of `key` in `lang`, else the first language that has one. */
	function dictionaryValue(session, key, lang) {
		if (lang !== '' && session[lang] && typeof session[lang][key] === 'string') return session[lang][key];

		var codes = Object.keys(session);
		for (var i = 0; i < codes.length; i++) {
			if (session[codes[i]] && typeof session[codes[i]][key] === 'string') return session[codes[i]][key];
		}
		return '';
	}

	/** Every key of the dictionary, sorted, with the display-language value. */
	function translationEntries(session, lang) {
		var seen = {};
		Object.keys(session).forEach(function (code) {
			Object.keys(session[code] || {}).forEach(function (key) {
				seen[key] = true;
			});
		});

		return Object.keys(seen).sort(function (a, b) {
			return a.localeCompare(b);
		}).map(function (key) {
			return {key: key, value: dictionaryValue(session, key, lang)};
		});
	}

	/** HTML-escape a label before handing it to an `htmlpanel`. */
	function escapeHtml(value) {
		return String(value === null || value === undefined ? '' : value)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	/** Case- and accent-insensitive form, so `horaires` finds `Horaires d'ete`. */
	function fold(value) {
		var text = String(value === null || value === undefined ? '' : value).toLowerCase();
		if (typeof text.normalize === 'function') {
			text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
		}
		return text;
	}

	/** Whether an entry answers the search field. */
	function matchesEntry(entry, query) {
		var needle = fold(query).trim();
		if (needle === '') return true;
		return fold(entry.key).indexOf(needle) !== -1 || fold(entry.value).indexOf(needle) !== -1;
	}

	/**
	 * Translation dialog: one key, one value, in the language of the page.
	 *
	 * A field per language overflowed the body past a handful of them, and a
	 * language selector only displaced the problem: the other languages belong
	 * to the translations editor (`sytranslate` table view), not to this
	 * dialog. Two uses here — insert a `{"key"}` marker, with the picker that
	 * reuses a stored translation, or edit the value of an existing one, whose
	 * key is shown read-only because a rename would orphan the other rows.
	 */
	function openDialog(editor, node) {
		var text = labels(editor);
		var lang = displayLanguage(editor);
		var offered = languages(editor);
		var session = dictionary(editor);
		var entries = translationEntries(session, lang);
		var anchor = node || (editor.selection && typeof editor.selection.getNode === 'function' ? editor.selection.getNode() : null);
		var current = anchor ? editor.dom.getParent(anchor, 'span.sytranslate[data-key]', editor.getBody()) : null;
		if (!current && anchor && anchor.nodeType === 1 && anchor.matches && anchor.matches('span.sytranslate[data-key]')) current = anchor;

		var original = current ? String(current.getAttribute('data-key') || '') : '';

		// Only an endpoint that reads an empty value as a removal may be sent
		// one: the CMS endpoint upserts it as an empty translation instead.
		var canDelete = settings(editor).translateDelete === true;

		// The picker reuses a stored translation. It is useless on an existing
		// span, whose field is already filled from it.
		var withPicker = !current && entries.length > 0;

		/** Name the field prints for a code: its label, else the code. */
		function languageName(code) {
			for (var i = 0; i < offered.length; i++) {
				if (offered[i].code === code) return offered[i].name || code;
			}
			return code;
		}

		/** Stored value of `key` in the page language, `''` when absent. */
		function textFor(key) {
			return session[lang] && typeof session[lang][key] === 'string' ? session[lang][key] : '';
		}

		/**
		 * Text the marker shows: the stored value, even empty, else the key.
		 *
		 * A consumer whose endpoint stores an empty translation renders nothing,
		 * so `''` must not fall back to the key here.
		 */
		function markerText(key) {
			if (session[lang] && typeof session[lang][key] === 'string') return session[lang][key];
			return key;
		}

		/** Form state, whichever body the dialog currently shows. */
		function formOf(api) {
			var data = api.getData();
			return {
				key: String(data.key || ''),
				search: String(data.search || ''),
				translation: String(data.translation || ''),
				value: String(data.value || '')
			};
		}

		/**
		 * Dialog spec for one search term.
		 *
		 * HugeRTE draws the body once: filtering the list needs a new spec,
		 * which `onChange` hands to `api.redial()` — the same mechanism the
		 * component dialog uses.
		 */
		function specFor(query, form) {
			var items = [];
			var initialData = {};

			if (withPicker) {
				var shown = entries.filter(function (entry) {
					return matchesEntry(entry, query);
				}).slice(0, PICKER_LIMIT);

				// The blank entry keeps the listbox unselected until the author
				// picks one, whatever the redraw.
				var options = [{text: '\u2014', value: ''}];
				shown.forEach(function (entry) {
					options.push({text: entry.key + ' \u2014 ' + entry.value, value: entry.key});
				});

				items.push({type: 'input', name: 'search', label: text.search});
				items.push({
					type: 'listbox',
					name: 'translation',
					label: text.existing + ' ('
						+ (shown.length === entries.length ? entries.length : shown.length + '/' + entries.length)
						+ ')',
					items: options
				});
				initialData.search = query;
				initialData.translation = '';
			}

			if (current) {
				// Editing one translation: the key is shown, not offered.
				items.push({
					type: 'htmlpanel',
					html: '<p style="margin:0 0 .5rem"><strong>' + escapeHtml(text.key) + '</strong> <code>'
						+ escapeHtml(original) + '</code></p>'
				});
			} else {
				items.push({type: 'input', name: 'key', label: text.key});
				initialData.key = form.key;
			}

			items.push({type: 'input', name: 'value', label: offered.length > 0 ? languageName(lang) : text.value});
			initialData.value = form.value;

			// Removing a translation is an explicit action: an emptied field
			// stores nothing, it never deletes the row of that language.
			var buttons = [{type: 'cancel', name: 'cancel', text: 'Annuler'}];
			if (canDelete && current && textFor(original) !== '') {
				buttons.push({type: 'custom', name: 'delete', text: text.delete, buttonType: 'secondary'});
			}
			// The other languages live in the grid, one click away from here.
			if (offered.length > 0) {
				buttons.push({type: 'custom', name: 'table', text: text.table, buttonType: 'secondary'});
			}
			buttons.push({type: 'submit', name: 'save', text: 'OK', primary: true});

			return {
				title: text.language,
				body: {type: 'panel', items: items},
				buttons: buttons,
				initialData: initialData,
				onAction: function (api, details) {
					if (!details) return;
					if (details.name === 'table') {
						api.close();
						openTranslationsEditor(editor, current ? original : '');
						return;
					}
					if (details.name !== 'delete' || !current) return;
					// One language of one key goes; the marker then falls back to the
					// site dictionary at render time, as an untranslated one.
					if (session[lang]) delete session[lang][original];
					current.textContent = original;
					syncOccurrences(editor, original, original);
					persist(editor, original, '', lang);
					api.close();
				},
				onChange: function (api, details) {
					if (!details || !details.name) return;
					var form = formOf(api);

					if (details.name === 'search') {
						api.redial(specFor(form.search, form));
						return;
					}

					if (details.name !== 'translation') return;
					var picked = form.translation;
					if (picked === '' || picked === form.key) return;

					// Reusing a stored translation fills the key and the value of
					// the page language in place.
					api.setData({key: picked, value: dictionaryValue(session, picked, lang)});
				},
				onSubmit: function (api) {
					var form = formOf(api);
					// An existing slot keeps its key: the dialog shows it read-only.
					var key = current ? original : form.key.replace(/[{}\"]/g, '').trim();
					if (key === '') return;

					var value = form.value.trim();
					// Nothing to store is not a deletion: refuse, and name the
					// button that removes a translation. A consumer without that
					// button keeps its historical behaviour — an empty value.
					if (canDelete && current && value === '') {
						report(editor, text.empty);
						return;
					}

					var stored = textFor(key);
					var writes = [];
					// Without a Delete button an empty value is a value: it blanks
					// the translation, as it always did.
					if (!canDelete && value === '' && stored === '') {
						// nothing to store, nothing to send
					} else if (value !== stored) {
						writes.push({key: key, value: value, code: lang});
					}

					// Local copy first: the picker, the spans and the text below
					// read the dictionary, not the network.
					writes.forEach(function (write) {
						if (!session[write.code]) session[write.code] = {};
						if (write.value === '' && canDelete) delete session[write.code][write.key];
						else session[write.code][write.key] = write.value;
					});

					// The span shows the page language, never another one: the page
					// falls back to the site dictionary when it has no translation.
					var shownText = markerText(key);
					if (current) {
						current.textContent = shownText;
					} else {
						insertTranslation(editor, key, shownText);
					}
					syncOccurrences(editor, key, shownText);

					writes.forEach(function (write) {
						persist(editor, write.key, write.value, write.code);
					});
					api.close();
				}
			};
		}

		// The edit body opens on the value of the page language, never another's.
		var initialValue = current && offered.length > 0 ? textFor(original) : dictionaryValue(session, original, lang);
		editor.windowManager.open(specFor('', {key: original, search: '', translation: '', value: initialValue}));
	}

	/** Short confirmation, when the editor exposes a notification manager. */
	function notice(editor, message) {
		if (!editor.notificationManager || typeof editor.notificationManager.open !== 'function') return;
		editor.notificationManager.open({text: message, type: 'success', timeout: 2000});
	}

	/* ---------------------------------------------------------------------
	 * Translations editor: the whole dictionary of the place in one grid
	 *
	 * The dialog edits one key in one language. A place with twenty keys and
	 * four languages needs the grid itself: this overlay draws it, freezes the
	 * header row and the key column, and posts only the cells that changed.
	 *
	 * No dialog body can carry that: HugeRTE has no table widget, and the
	 * fields of an `htmlpanel` are invisible to `api.getData()`. The overlay is
	 * plain DOM in the editor document — like the context menu — tagged
	 * `data-mce-bogus` so it never reaches `getContent()`, with its own style
	 * element so it needs no stylesheet from the consumer.
	 * ------------------------------------------------------------------ */

	var TABLE_CLASS = 'sy-wysiwyg-translations';

	/** Overlay of each editor: `WeakMap` so a removed editor leaks nothing. */
	var tableRoots = typeof WeakMap === 'function' ? new WeakMap() : null;

	/**
	 * Style rules of the overlay, built once on the class name.
	 *
	 * The grid is drawn in the content document, which is the page itself in
	 * inline mode and a frame of its own in the CMS: `syncHostTheme()` reports
	 * the `data-bs-theme` attribute there, and the overlay carries the value
	 * `overlayTheme()` resolves. The palette below is therefore two variable
	 * blocks on one set of rules — a theme is a selector match, not a second
	 * sheet — and `color-scheme` carries the same choice to what the browser
	 * paints by itself: scrollbars of the scrolling body, caret and selection
	 * of the cells.
	 */
	function tableStyle() {
		var cls = '.' + TABLE_CLASS;
		// The overlay carries the theme itself (`overlayTheme()`), so one selector
		// serves both cases: a page that declares its theme, and a consumer
		// whose chrome is dark while its page says nothing.
		var dark = cls + '[' + THEME_ATTRIBUTE + '="dark"]';
		return [
			cls + '{--sy-tr-scrim:rgba(15,23,42,.45);--sy-tr-surface:#fff;--sy-tr-surface-alt:#f3f4f6;',
			'--sy-tr-raised:#f9fafb;--sy-tr-field:#fff;--sy-tr-ink:#111827;--sy-tr-muted:#9ca3af;',
			'--sy-tr-line:#d1d5db;--sy-tr-line-soft:#e5e7eb;--sy-tr-line-faint:#f1f5f9;',
			'--sy-tr-accent:#2563eb;--sy-tr-warn:#f59e0b;--sy-tr-warn-fill:#fffbeb;',
			'--sy-tr-danger:#ef4444;--sy-tr-danger-fill:#fef2f2;',
			'color-scheme:light;position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;',
			'padding:2vh 2vw;background:var(--sy-tr-scrim);color:var(--sy-tr-ink);',
			'font:13px/1.4 system-ui,-apple-system,Segoe UI,sans-serif}',
			dark + '{--sy-tr-scrim:rgba(0,0,0,.62);--sy-tr-surface:#1e293b;',
			'--sy-tr-surface-alt:#0f172a;--sy-tr-raised:#334155;--sy-tr-field:#0f172a;--sy-tr-ink:#e2e8f0;',
			'--sy-tr-muted:#94a3b8;--sy-tr-line:#475569;--sy-tr-line-soft:#334155;--sy-tr-line-faint:#293548;',
			'--sy-tr-warn:#fbbf24;--sy-tr-warn-fill:#42310b;--sy-tr-danger:#f87171;--sy-tr-danger-fill:#43151a;',
			'color-scheme:dark}',
			cls + '__panel{display:flex;flex-direction:column;width:min(1200px,96vw);height:min(760px,92vh);overflow:hidden;',
			'background:var(--sy-tr-surface);color:var(--sy-tr-ink);border-radius:8px;box-shadow:0 24px 60px rgba(0,0,0,.35)}',
			cls + '__bar{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;padding:.6rem .8rem;',
			'border-bottom:1px solid var(--sy-tr-line-soft)}',
			cls + '__bar strong{margin-right:auto}',
			cls + '__bar input[type=search]{flex:1 1 14rem;min-width:10rem;padding:.3rem .45rem;font:inherit;',
			'border:1px solid var(--sy-tr-line);border-radius:4px;background:var(--sy-tr-field);color:var(--sy-tr-ink)}',
			cls + '__bar label{display:flex;gap:.3rem;align-items:center;white-space:nowrap}',
			cls + '__bar button{font:inherit;padding:.3rem .6rem;cursor:pointer;color:var(--sy-tr-ink);',
			'border:1px solid var(--sy-tr-line);border-radius:4px;background:var(--sy-tr-raised)}',
			cls + '__bar button.is-primary{background:var(--sy-tr-accent);border-color:var(--sy-tr-accent);color:#fff}',
			cls + '__bar button[disabled]{opacity:.6;cursor:default}',
			cls + '__body{flex:1 1 auto;overflow:auto}',
			cls + '__body table{border-collapse:separate;border-spacing:0;width:100%}',
			cls + '__body thead th{position:sticky;top:0;z-index:3;background:var(--sy-tr-surface-alt);text-align:left;white-space:nowrap;',
			'padding:.4rem .5rem;border-bottom:1px solid var(--sy-tr-line);font-weight:600}',
			cls + '__body thead th:first-child{left:0;z-index:4}',
			cls + '__body tbody th{position:sticky;left:0;z-index:2;display:flex;gap:.25rem;align-items:center;',
			'background:var(--sy-tr-surface);text-align:left;padding:.2rem .3rem;',
			'border-right:1px solid var(--sy-tr-line-soft);border-bottom:1px solid var(--sy-tr-line-faint)}',
			cls + '__body tbody td{padding:.2rem .3rem;border-bottom:1px solid var(--sy-tr-line-faint)}',
			cls + '__body input{width:100%;box-sizing:border-box;padding:.25rem .35rem;border:1px solid var(--sy-tr-line);',
			'border-radius:4px;font:inherit;background:var(--sy-tr-field);color:var(--sy-tr-ink)}',
			cls + '__body input.is-changed{border-color:var(--sy-tr-warn);background:var(--sy-tr-warn-fill)}',
			cls + '__body input.is-cleared{border-color:var(--sy-tr-danger);background:var(--sy-tr-danger-fill)}',
			cls + '__body input.is-missing{background:var(--sy-tr-danger-fill)}',
			cls + '__body th input{flex:1 1 auto;font-weight:600}',
			cls + '__remove{border:0;background:none;color:var(--sy-tr-muted);cursor:pointer;font-size:1rem;line-height:1;padding:0 .2rem}',
			cls + '__remove:hover{color:var(--sy-tr-danger)}',
			cls + '__bar strong{white-space:nowrap}'
		].join('');
	}

	/** Element helper: the overlay is built node by node, never from HTML. */
	function tableNode(doc) {
		return function node(tag, className, textContent) {
			var element = doc.createElement(tag);
			if (className) element.className = className;
			if (textContent !== undefined && textContent !== null) element.textContent = textContent;
			return element;
		};
	}

	/**
	 * Theme of an overlay drawn over the content: the grid, the context menu.
	 *
	 * `data-bs-theme` on the content document is what the page says, and
	 * `syncHostTheme()` makes it readable even in a frame. A consumer that
	 * asked for a dark chrome without theming its page (`theme: 'dark'` in the
	 * driver) has no such attribute: these overlays are UI drawn over the
	 * content, so they follow the skin instead of staying light inside a dark
	 * editor.
	 *
	 * @return {string} `dark` or `light`
	 */
	function overlayTheme(editor, doc) {
		var root = doc && doc.documentElement;
		var reported = root && typeof root.getAttribute === 'function' ? root.getAttribute(THEME_ATTRIBUTE) : null;
		// Only the two states Bootstrap paints are read. `auto` is not one of
		// them — the page resolves it before paint — and any other value is
		// not evidence of a light page: the skin below is the better answer.
		if (reported === 'dark' || reported === 'light') return reported;
		var skin = editor.options && typeof editor.options.get === 'function' ? editor.options.get('skin') : null;
		if (!skin && typeof editor.getParam === 'function') skin = editor.getParam('skin');
		// `oxide-dark` whole, not a substring: a consumer skin whose name
		// merely contains `dark` is not HugeRTE's dark skin.
		return skin === 'oxide-dark' ? 'dark' : 'light';
	}

	/**
	 * Open the translations editor, optionally filtered on one key.
	 *
	 * @param {Object} editor     HugeRTE instance
	 * @param {string} focusKey   key to show first (`''` for none)
	 */
	function openTranslationsEditor(editor, focusKey) {
		var text = labels(editor);
		var offered = languages(editor);
		if (offered.length === 0) return;

		closeTranslationsEditor(editor);

		var lang = displayLanguage(editor);
		var session = dictionary(editor);
		var doc = typeof editor.getDoc === 'function' ? editor.getDoc() : document;
		var node = tableNode(doc);

		/** Draft rows: `{original, key, values: {code: text}}`. */
		var rows = [];
		/** Keys the author deleted: removed from every language on save. */
		var deleted = [];
		/** What the server holds, `key => {code: value}`. */
		var saved = {};

		function snapshot() {
			var keys = {};
			offered.forEach(function (language) {
				var dictionary = session[language.code] || {};
				Object.keys(dictionary).forEach(function (key) {
					if (!keys[key]) keys[key] = {};
					keys[key][language.code] = dictionary[key];
				});
			});
			return keys;
		}

		function sortKeys(list) {
			return list.sort(function (a, b) {
				var left = fold(a);
				var right = fold(b);
				if (left === right) return 0;
				return left < right ? -1 : 1;
			});
		}

		function reset() {
			saved = snapshot();
			rows = sortKeys(Object.keys(saved)).map(function (key) {
				var values = {};
				offered.forEach(function (language) {
					values[language.code] = saved[key][language.code] || '';
				});
				return {original: key, key: key, values: values};
			});
			deleted = [];
		}

		reset();

		/** `true` when a cell differs from what the server holds. */
		function changed(row, code) {
			var before = String((saved[row.original] || {})[code] || '').trim();
			return String(row.values[code] || '').trim() !== before;
		}

		function isMissing(row, code) {
			return String(row.values[code] || '').trim() === '';
		}

		function dirty() {
			if (deleted.length > 0) return true;
			return rows.some(function (row) {
				if (String(row.key || '').trim() !== row.original) return true;
				return offered.some(function (language) {
					return changed(row, language.code);
				});
			});
		}

		function matches(row) {
			if (missingBox.checked) {
				var complete = offered.every(function (language) {
					return !isMissing(row, language.code);
				});
				if (complete) return false;
			}
			var needle = fold(filter.value).trim();
			if (needle === '') return true;
			if (fold(row.key).indexOf(needle) !== -1) return true;
			return offered.some(function (language) {
				return fold(row.values[language.code] || '').indexOf(needle) !== -1;
			});
		}

		/* --- chrome ------------------------------------------------------- */

		// The palette below is a pair of blocks on `data-bs-theme`: a framed
		// document does not inherit the attribute of the page.
		syncHostTheme(doc);

		var style = tableNode(doc)('style');
		style.setAttribute('data-mce-bogus', 'all');
		style.textContent = tableStyle();

		var root = node('div', TABLE_CLASS);
		root.setAttribute('data-mce-bogus', 'all');
		root.setAttribute('role', 'dialog');
		root.setAttribute('aria-modal', 'true');
		root.setAttribute('aria-label', text.table);
		root.setAttribute(THEME_ATTRIBUTE, overlayTheme(editor, doc));

		var panel = node('div', TABLE_CLASS + '__panel');
		var bar = node('div', TABLE_CLASS + '__bar');

		var title = node('strong', null, text.table);
		var filter = node('input');
		filter.type = 'search';
		filter.placeholder = text.search;
		filter.setAttribute('aria-label', text.search);

		var missingBox = node('input');
		missingBox.type = 'checkbox';
		var missingLabel = node('label');
		missingLabel.appendChild(missingBox);
		missingLabel.appendChild(doc.createTextNode(' ' + text.missing));

		var addButton = node('button', null, text.newKey);
		addButton.type = 'button';

		var saveButton = node('button', 'is-primary', text.save);
		saveButton.type = 'button';

		var closeButton = node('button', null, text.close);
		closeButton.type = 'button';

		bar.appendChild(title);
		bar.appendChild(filter);
		bar.appendChild(missingLabel);
		bar.appendChild(addButton);
		bar.appendChild(closeButton);
		bar.appendChild(saveButton);

		var wrapper = node('div', TABLE_CLASS + '__body');
		var table = node('table');
		var thead = node('thead');
		var headRow = node('tr');
		var corner = node('th', null, '');
		corner.scope = 'col';
		headRow.appendChild(corner);
		offered.forEach(function (language) {
			var th = node('th', null, language.name || language.code);
			th.scope = 'col';
			headRow.appendChild(th);
		});
		thead.appendChild(headRow);
		var tbody = node('tbody');
		table.appendChild(thead);
		table.appendChild(tbody);
		wrapper.appendChild(table);

		panel.appendChild(bar);
		panel.appendChild(wrapper);
		root.appendChild(panel);

		/* --- rendering ---------------------------------------------------- */

		function markInput(input, row, code) {
			var classes = [];
			if (isMissing(row, code)) classes.push('is-missing');
			if (changed(row, code)) {
				classes.push(String(row.values[code] || '').trim() === '' ? 'is-cleared' : 'is-changed');
			}
			input.className = classes.join(' ');
		}

		function countChanged() {
			var count = 0;
			rows.forEach(function (row) {
				// A rename is a change too: it rewrites the key of every row.
				if (String(row.key || '').trim() !== row.original) count++;
				offered.forEach(function (language) {
					if (changed(row, language.code)) count++;
				});
			});
			return count + deleted.length;
		}

		function refreshStatus() {
			var count = countChanged();
			// The count rides on the button: no label to translate for it.
			saveButton.textContent = count === 0 ? text.save : text.save + ' (' + count + ')';
			saveButton.disabled = count === 0;
		}

		function render() {
			tbody.textContent = '';
			rows.forEach(function (row) {
				if (!matches(row)) return;
				var tr = node('tr');

				var th = node('th');
				th.scope = 'row';
				var keyInput = node('input');
				keyInput.value = row.key;
				keyInput.setAttribute('data-row', row.key);
				keyInput.setAttribute('data-lang', '__key__');
				keyInput.setAttribute('aria-label', text.key);
				keyInput.addEventListener('input', function () {
					row.key = keyInput.value;
					refreshStatus();
				});
				var remove = node('button', TABLE_CLASS + '__remove', '\u00d7');
				remove.type = 'button';
				remove.title = text.delete;
				remove.setAttribute('aria-label', text.delete);
				remove.addEventListener('click', function () {
					var index = rows.indexOf(row);
					if (index >= 0) rows.splice(index, 1);
					// Only a key the server holds needs a removal; a draft row is
					// simply forgotten.
					if (row.original !== '' && saved[row.original]) deleted.push(row.original);
					render();
					refreshStatus();
				});
				th.appendChild(keyInput);
				th.appendChild(remove);
				tr.appendChild(th);

				offered.forEach(function (language) {
					var td = node('td');
					var input = node('input');
					input.value = row.values[language.code] || '';
					input.setAttribute('data-row', row.key);
					input.setAttribute('data-lang', language.code);
					input.setAttribute('aria-label', (language.name || language.code) + ' \u2014 ' + row.key);
					markInput(input, row, language.code);
					input.addEventListener('input', function () {
						row.values[language.code] = input.value;
						markInput(input, row, language.code);
						refreshStatus();
					});
					td.appendChild(input);
					tr.appendChild(td);
				});

				tbody.appendChild(tr);
			});
		}

		/* --- saving ------------------------------------------------------- */

		function applyWrites(writes) {
			writes.forEach(function (write) {
				if (!session[write.code]) session[write.code] = {};
				if (write.value === '') delete session[write.code][write.key];
				else session[write.code][write.key] = write.value;
			});
		}

		/** Marker text of a key in the page language, `key` when untranslated. */
		function pageText(key) {
			return session[lang] && typeof session[lang][key] === 'string' && session[lang][key] !== ''
				? session[lang][key]
				: key;
		}

		/** Renaming a key rewrites the markers that point at the old one. */
		function renameMarkers(from, to) {
			Array.prototype.forEach.call(editor.getBody().querySelectorAll('span.sytranslate[data-key]'), function (span) {
				if (span.getAttribute('data-key') !== from) return;
				span.setAttribute('data-key', to);
				span.textContent = pageText(to);
			});
		}

		function collect() {
			var writes = [];
			var seen = {};
			var renameTo = {};

			rows.forEach(function (row) {
				var key = String(row.key || '').trim();
				if (key === '' || seen[key]) return;
				seen[key] = true;
				if (row.original !== '' && row.original !== key) renameTo[row.original] = key;
			});

			rows.forEach(function (row) {
				var key = String(row.key || '').trim();
				if (key === '') return;
				var before = saved[row.original] || {};
				var rename = row.original !== '' && row.original !== key;

				// A rename leaves the old key before writing the new one.
				if (rename) {
					offered.forEach(function (language) {
						if (String(before[language.code] || '') !== '') {
							writes.push({key: row.original, value: '', code: language.code});
						}
					});
				}

				offered.forEach(function (language) {
					var code = language.code;
					var value = String(row.values[code] || '').trim();
					// An emptied cell stores nothing: removal is explicit.
					if (value === '') return;
					var stored = rename ? '' : String(before[code] || '').trim();
					if (value !== stored) writes.push({key: key, value: value, code: code});
				});
			});

			deleted.forEach(function (key) {
				var before = saved[key] || {};
				offered.forEach(function (language) {
					if (String(before[language.code] || '') !== '') {
						writes.push({key: key, value: '', code: language.code});
					}
				});
			});

			return {writes: writes, renames: renameTo, seen: seen};
		}

		function duplicate() {
			var seen = {};
			for (var i = 0; i < rows.length; i++) {
				var key = String(rows[i].key || '').trim();
				if (key === '') continue;
				if (seen[key]) return key;
				seen[key] = true;
			}
			return '';
		}

		function runSequential(writes) {
			return writes.reduce(function (chain, write) {
				return chain.then(function () {
					return persist(editor, write.key, write.value, write.code, true);
				});
			}, Promise.resolve());
		}

		function saveAll() {
			var clash = duplicate();
			if (clash !== '') {
				report(editor, text.duplicate.replace('%s', clash));
				return;
			}

			var plan = collect();
			if (plan.writes.length === 0) {
				close();
				return;
			}

			// Saving keeps the grid open: an author often saves one language, then
			// carries on with the next. The cell that had the focus is found again
			// after the redraw.
			var active = doc.activeElement;
			var activeRow = active && active.getAttribute ? active.getAttribute('data-row') : null;
			var activeLang = active && active.getAttribute ? active.getAttribute('data-lang') : null;

			saveButton.disabled = true;
			runSequential(plan.writes).then(function () {
				applyWrites(plan.writes);
				Object.keys(plan.renames).forEach(function (from) {
					renameMarkers(from, plan.renames[from]);
				});
				Object.keys(plan.seen).forEach(function (key) {
					syncOccurrences(editor, key, pageText(key));
				});
				reset();
				render();
				refreshStatus();
				restoreFocus(activeRow, activeLang);
				notice(editor, text.saved);
			}).catch(function (error) {
				// Partial state: keep the grid open, the author sees what is left.
				saveButton.disabled = false;
				report(editor, error.message);
			});
		}

		/** Put the caret back on the cell that had it before a redraw. */
		function restoreFocus(rowKey, code) {
			if (rowKey === null || code === null) return;
			var inputs = tbody.querySelectorAll('input');
			for (var i = 0; i < inputs.length; i++) {
				if (inputs[i].getAttribute('data-row') !== rowKey) continue;
				if (inputs[i].getAttribute('data-lang') !== code) continue;
				inputs[i].focus();
				return;
			}
		}

		/* --- events ------------------------------------------------------- */

		function close() {
			closeTranslationsEditor(editor);
		}

		function onKeydown(event) {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopPropagation();
			if (dirty()) {
				report(editor, text.unsaved);
				return;
			}
			close();
		}

		filter.addEventListener('input', render);
		missingBox.addEventListener('change', render);
		addButton.addEventListener('click', function () {
			var values = {};
			offered.forEach(function (language) {
				values[language.code] = '';
			});
			rows.unshift({original: '', key: '', values: values});
			filter.value = '';
			missingBox.checked = false;
			render();
			var first = tbody.querySelector('th input');
			if (first) first.focus();
		});
		closeButton.addEventListener('click', close);
		saveButton.addEventListener('click', saveAll);
		root.addEventListener('mousedown', function (event) {
			if (event.target !== root) return;
			if (dirty()) {
				report(editor, text.unsaved);
				return;
			}
			close();
		});
		doc.addEventListener('keydown', onKeydown, true);

		/* --- mount -------------------------------------------------------- */

		if (doc.head) doc.head.appendChild(style);
		(doc.body || doc.documentElement).appendChild(root);
		if (tableRoots) tableRoots.set(editor, {root: root, style: style, keydown: onKeydown, doc: doc, close: close});
		editor.on('remove', close);

		if (focusKey) {
			filter.value = focusKey;
		}
		render();
		refreshStatus();
		filter.focus();
	}

	/** Remove the overlay of an editor, if any. */
	function closeTranslationsEditor(editor) {
		if (!tableRoots) return;
		var open = tableRoots.get(editor);
		if (!open) return;
		if (open.root.parentNode) open.root.parentNode.removeChild(open.root);
		if (open.style.parentNode) open.style.parentNode.removeChild(open.style);
		if (open.doc && open.doc.removeEventListener) {
			open.doc.removeEventListener('keydown', open.keydown, true);
		}
		// The editor listener of this opening goes with it: without that, every
		// opening would leave one behind.
		if (typeof editor.off === 'function' && open.close) editor.off('remove', open.close);
		tableRoots.delete(editor);
	}

	/* ---------------------------------------------------------------------
	 * Context menu
	 *
	 * `editor.ui.registry.addContextMenu()` never opens on a
	 * `contenteditable="false"` block (checked in HugeRTE 1.0.15: nothing
	 * happens on right click over a component or a translation span), and
	 * those are exactly the two targets we need. The menu is therefore a
	 * plain element in the editor document, with inline styles so it needs
	 * no stylesheet of its own, and `data-mce-bogus` so it never reaches
	 * `getContent()`.
	 * ------------------------------------------------------------------ */

	var MENU_CLASS = 'sy-wysiwyg-menu';

	function removeNode(editor, node) {
		var run = function () {
			if (node.parentNode) node.parentNode.removeChild(node);
		};
		if (editor.undoManager && typeof editor.undoManager.transact === 'function') editor.undoManager.transact(run);
		else run();
	}

	/**
	 * SVG markup of a HugeRTE icon, read from the editor icon registry so the
	 * menu reuses the toolbar set instead of shipping its own assets.
	 *
	 * The registry only exposes the icons of the loaded theme and plugins, and
	 * older builds (or the test stub) may not provide `getAll()`: an empty
	 * string then degrades the entry to a plain label.
	 *
	 * @returns {string} SVG source, `''` when the icon is unknown.
	 */
	function iconMarkup(editor, name) {
		if (!name) return '';
		try {
			var icons = editor.ui.registry.getAll().icons || {};
			return icons[name] || '';
		} catch (error) {
			return '';
		}
	}

	/**
	 * Colours of the context menu, one palette per theme.
	 *
	 * The menu is drawn outside HugeRTE's chrome — the skin does not paint it —
	 * so it carries its own colours, chosen to sit next to the skin: the same
	 * dark surfaces as the translations grid, which reads the page palette.
	 */
	var MENU_COLORS = {
		light: {surface: '#fff', ink: '#222', hover: '#f0f0f0', danger: '#a61b29', dangerHover: '#fbe9eb',
			shadow: 'rgba(34,47,62,.2)', shadowSoft: 'rgba(34,47,62,.15)'},
		dark: {surface: '#1e293b', ink: '#e2e8f0', hover: '#334155', danger: '#f87171', dangerHover: '#43151a',
			shadow: 'rgba(0,0,0,.5)', shadowSoft: 'rgba(0,0,0,.4)'}
	};

	function styleMenu(menu, items, theme) {
		var colors = MENU_COLORS[theme === 'dark' ? 'dark' : 'light'];
		menu.style.cssText = 'position:fixed;z-index:2147483000;min-width:190px;padding:0 4px;margin:0;'
			+ 'background:' + colors.surface + ';border:1px solid rgba(0,0,0,0);border-radius:6px;'
			+ 'box-shadow:0 0 2px ' + colors.shadow + ',0 4px 8px ' + colors.shadowSoft + ';'
			+ 'font:400 14px/24px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Oxygen-Sans,Ubuntu,Cantarell,"Helvetica Neue",sans-serif;'
			+ 'display:block;list-style:none;color:' + colors.ink;
		items.forEach(function (button) {
			button.style.cssText = 'display:flex;align-items:center;gap:8px;width:100%;padding:4px 8px;'
				+ 'border:0;border-radius:3px;background:transparent;text-align:left;cursor:pointer;'
				+ 'font:inherit;color:' + (button.dataset.danger === '1' ? colors.danger : 'inherit');
			button.addEventListener('mouseenter', function () {
				button.style.background = button.dataset.danger === '1' ? colors.dangerHover : colors.hover;
			});
			button.addEventListener('mouseleave', function () {
				button.style.background = 'transparent';
			});
		});
	}

	/** A 24px slot holding an icon of the registry, `null` when unavailable. */
	function iconSlot(doc, editor, name) {
		var markup = iconMarkup(editor, name);
		if (!markup) return null;
		var slot = doc.createElement('span');
		slot.className = 'sy-wysiwyg-menu-icon';
		slot.setAttribute('aria-hidden', 'true');
		slot.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;'
			+ 'width:24px;height:24px;flex:0 0 24px';
		slot.innerHTML = markup;
		var svg = slot.querySelector('svg');
		if (svg) {
			// The registry icons are 24px and have no `viewBox`: keep the native
			// size (a smaller box would clip the path) and add the `viewBox` so a
			// consumer can scale the menu down if it needs to.
			if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', '0 0 24 24');
			svg.setAttribute('width', '24');
			svg.setAttribute('height', '24');
			svg.style.fill = 'currentColor';
			svg.style.display = 'block';
			svg.style.width = '24px';
			svg.style.height = '24px';
		}
		return slot;
	}

	/**
	 * Show the shared menu at `x` / `y` (viewport coordinates of the editor
	 * document).
	 *
	 * Entries are `{label, icon, danger, run}`; `icon` names an icon of the
	 * HugeRTE registry and is skipped when the build has none.
	 *
	 * The menu only exists while it is shown: HugeRTE cleans the editor
	 * document on `init` / `SetContent`, so a permanent node would vanish, and
	 * `data-mce-bogus` keeps it out of the saved content meanwhile.
	 *
	 * @returns {{element: Element, close: Function}|null}
	 */
	function openMenu(editor, x, y, entries) {
		closeMenu(editor);
		var doc = editor.getDoc();
		if (!doc || !doc.body) return null;

		var menu = doc.createElement('div');
		menu.className = MENU_CLASS;
		menu.setAttribute('contenteditable', 'false');
		menu.setAttribute('data-mce-bogus', 'all');
		doc.body.appendChild(menu);

		var buttons = entries.map(function (entry) {
			var button = doc.createElement('button');
			button.type = 'button';
			button.dataset.danger = entry.danger ? '1' : '0';
			var slot = iconSlot(doc, editor, entry.icon);
			if (slot) button.appendChild(slot);
			var label = doc.createElement('span');
			label.textContent = entry.label;
			label.style.cssText = 'white-space:nowrap';
			button.appendChild(label);
			// Keep the caret and the selection: a `mousedown` inside the menu
			// must not blur the editable area before the click lands.
			button.addEventListener('mousedown', function (event) {
				event.preventDefault();
				event.stopPropagation();
			});
			button.addEventListener('click', function (event) {
				event.preventDefault();
				event.stopPropagation();
				close();
				entry.run();
			});
			menu.appendChild(button);
			return button;
		});
		styleMenu(menu, buttons, overlayTheme(editor, doc));
		menu.style.display = 'block';

		var view = doc.defaultView || window;
		var box = menu.getBoundingClientRect();
		menu.style.left = Math.max(4, Math.min(x, view.innerWidth - box.width - 4)) + 'px';
		menu.style.top = Math.max(4, Math.min(y, view.innerHeight - box.height - 4)) + 'px';

		var closed = false;

		function onOutside(event) {
			if (!menu.contains(event.target)) close();
		}

		function onDismiss() {
			close();
		}

		var api = {
			element: menu,
			close: close
		};

		function close() {
			if (closed) return;
			closed = true;
			doc.removeEventListener('mousedown', onOutside, true);
			doc.removeEventListener('scroll', onDismiss, true);
			if (view && view.removeEventListener) view.removeEventListener('blur', onDismiss);
			if (menu.parentNode) menu.parentNode.removeChild(menu);
			if (editor.__syMenu === api) editor.__syMenu = null;
		}

		doc.addEventListener('mousedown', onOutside, true);
		doc.addEventListener('scroll', onDismiss, true);
		if (view && view.addEventListener) view.addEventListener('blur', onDismiss);

		editor.__syMenu = api;
		return api;
	}

	/** Close the menu of this editor, if any. */
	function closeMenu(editor) {
		if (editor.__syMenu) editor.__syMenu.close();
	}

	/**
	 * Entries for the node under the pointer, `null` when the node has none.
	 *
	 * @returns {Array<{label: string, icon: string, danger: boolean, run: Function}>|null}
	 */
	function menuEntries(editor, node) {
		var component = componentAt(editor, node);
		if (component) {
			var entries = [];
			if (insertLineEnabled(editor)) {
				entries.push({label: 'Insérer un bloc après', icon: 'plus', run: function () {
					var rect = component.getBoundingClientRect();
					openMenu(editor, rect.right - 8, rect.bottom + 4,
						insertEntries(editor, afterAnchor(component), {x: Math.round(rect.right - 8), y: Math.round(rect.bottom + 4)}));
				}});
			}
			entries.push({label: 'Modifier le composant', icon: 'edit-block', run: function () {
				editComponent(editor, component);
			}});
			entries.push({label: 'Supprimer le composant', icon: 'remove', danger: true, run: function () {
				removeNode(editor, component);
			}});
			return entries;
		}

		var span = editor.dom.getParent(node, 'span.sytranslate[data-key]', editor.getBody());
		if (span) {
			return [
				{label: 'Modifier la traduction', icon: 'edit-block', run: function () {
					openDialog(editor, span);
				}},
				{label: 'Supprimer la traduction', icon: 'remove', danger: true, run: function () {
					removeNode(editor, span);
				}},
				{label: labels(editor).table, icon: 'browse', run: function () {
					openTranslationsEditor(editor, String(span.getAttribute('data-key') || ''));
				}}
			];
		}

		return null;
	}

	function installContextMenu(editor) {
		var root = editor.getBody();
		if (!root) return;

		root.addEventListener('contextmenu', function (event) {
			var entries = menuEntries(editor, event.target);
			if (!entries) {
				closeMenu(editor);
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			var rect = event.target && event.target.getBoundingClientRect ? event.target.getBoundingClientRect() : {left: 0, top: 0};
			var x = event.clientX || rect.left + 8;
			var y = event.clientY || rect.top + 8;
			openMenu(editor, x, y, entries);
		}, true);

		editor.on('remove', function () {
			closeMenu(editor);
		});
	}

	/* ---------------------------------------------------------------------
	 * Insertion affordances: framed selection and end-of-content bar
	 *
	 * CKEditor 4's magicline drew a red line between blocks, the first version
	 * of this plugin painted a placeholder in the flow, the second a "+" on
	 * hover: the flow moved under the pointer and the affordance showed up
	 * while reading.
	 *
	 * What remains now follows the selection, never the pointer:
	 *  - the block holding the caret (or the clicked component) is framed, so
	 *    the author sees what a new block would sit next to;
	 *  - a round "+" sits on its top edge and another on its bottom edge, both
	 *    in the left margin: they open the insertion menu and add a block
	 *    *before* / *after* that block. Hovering one previews the insertion
	 *    line;
	 *  - a discreet "Ajouter un bloc" bar closes the content, always there, so
	 *    a trailing component can be followed without selecting anything.
	 *
	 * Everything is `contenteditable=false` + `data-mce-bogus`, lives outside
	 * the editable body, and never reaches `getContent()`.
	 * ------------------------------------------------------------------ */

	var INSERT_STYLE_ID = 'sy-insert-style';
	var INSERT_FRAME_CLASS = 'sy-insert-frame';
	var INSERT_LINE_CLASS = 'sy-insert-line';
	var INSERT_ADD_CLASS = 'sy-insert-add';
	var INSERT_UP_CLASS = 'sy-insert-up';
	var INSERT_HOVER_CLASS = 'sy-insert-hover';
	var INSERT_ADD_SIZE = 24;    // px, the round "+" diameter
	var INSERT_UP_SIZE = 18;     // px, the "one level up" button diameter
	var INSERT_SELECTOR = 'p,div,section,article,aside,header,footer,h1,h2,h3,h4,h5,h6,ul,ol,table,blockquote,figure,pre';
	// A parent that cannot hold block children: climbing further is required.
	var INSERT_PHRASING = /^(P|H[1-6]|A|SPAN|LI|TD|TH|DT|DD|FIGCAPTION|PRE|BUTTON|LABEL|SUMMARY|STRONG|EM|B|I|U|S|CODE|SMALL|SUB|SUP)$/;
	// Locked islands: the whole element is one block for the caret, so the
	// hover rule stops at it instead of framing a `<p>` rendered inside it.
	var LOCKED_SELECTOR = '[data-sycomponent],' + FULL_LOCK + ',.mceNonEditable,[contenteditable="false"],[data-mce-contenteditable="false"]';

	// Theme attribute Bootstrap 5.3 uses on `<html>`; `insertStyle` copies it
	// into a content document that is not the page one.
	var THEME_ATTRIBUTE = 'data-bs-theme';

	/**
	 * Palette of the insertion affordances.
	 *
	 * The frame, the hover ring and the line are 1px strokes drawn over the
	 * editor content: a fixed near-black disappears on a dark page, a fixed
	 * near-white on a light one. They therefore take their colour from two
	 * variables, and `data-bs-theme="dark"` swaps them. In inline mode the
	 * content document *is* the page, so the rule follows the theme by itself,
	 * live switch included; `syncHostTheme()` covers the classic / CMS iframe,
	 * where the attribute does not cross the frame boundary.
	 *
	 * The chips ("+", "up") are filled surfaces, so they need the whole palette:
	 * surface, surface on hover and glyph colour.
	 */
	var INSERT_CSS = ':root{--sy-insert-ink:17,24,39;--sy-insert-surface:243,244,246;'
		+ '--sy-insert-surface-hover:229,231,235;--sy-insert-text:17,24,39}'
		+ 'html[data-bs-theme="dark"]{--sy-insert-ink:236,239,243;--sy-insert-surface:30,41,59;'
		+ '--sy-insert-surface-hover:51,65,85;--sy-insert-text:236,239,243}'
		+ '.sy-insert-hover{position:fixed;z-index:989;display:none;pointer-events:none;'
		+ 'border:1px dashed rgba(var(--sy-insert-ink),.5);border-radius:.3rem}'
		+ '.sy-insert-hover[data-visible="1"]{display:block}'
		+ '.sy-insert-frame{position:fixed;z-index:990;display:none;pointer-events:none;'
		+ 'border-radius:.3rem;box-shadow:0 0 0 1px rgba(var(--sy-insert-ink),.45)}'
		+ '.sy-insert-frame[data-visible="1"]{display:block}'
		+ '.sy-insert-line{position:fixed;z-index:991;display:none;height:2px;border-radius:1px;'
		+ 'background:rgba(var(--sy-insert-ink),1);pointer-events:none}'
		+ '.sy-insert-line[data-visible="1"]{display:block}'
		+ '.sy-insert-add{position:fixed;z-index:995;display:none;align-items:center;justify-content:center;'
		+ 'width:24px;height:24px;padding:0;border:0;border-radius:50%;'
		+ 'background:rgba(var(--sy-insert-surface),.86);color:rgba(var(--sy-insert-text),1);cursor:pointer;'
		+ 'font:400 16px/1 system-ui,sans-serif;'
		+ '-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);'
		+ 'transition:background-color .12s ease}'
		+ '.sy-insert-add[data-visible="1"]{display:flex}'
		+ '.sy-insert-add:hover{background:rgba(var(--sy-insert-surface-hover),1)}'
		+ '.sy-insert-up{position:fixed;z-index:996;display:none;align-items:center;justify-content:center;'
		+ 'width:20px;height:20px;padding:0;border:0;border-radius:50%;'
		+ 'background:rgba(var(--sy-insert-surface),.82);color:rgba(var(--sy-insert-text),.6);cursor:pointer;'
		+ 'font:400 11px/1 system-ui,sans-serif;'
		+ '-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);'
		+ 'transition:background-color .12s ease,color .12s ease}'
		+ '.sy-insert-up[data-visible="1"]{display:flex}'
		+ '.sy-insert-up:hover{background:rgba(var(--sy-insert-surface-hover),1);color:rgba(var(--sy-insert-text),1)}'
		+ '.sy-insert-add:focus-visible,.sy-insert-up:focus-visible{outline:2px solid rgba(var(--sy-insert-ink),.45);outline-offset:2px}';

	function insertLineEnabled(editor) {
		return settings(editor).insertLine === true;
	}

	/** Next sibling that is not a HugeRTE helper (`data-mce-bogus`). */
	function nextRealNode(node) {
		var next = node ? node.nextSibling : null;
		while (next && next.nodeType === 1 && next.closest && next.closest('[data-mce-bogus]')) {
			next = next.nextSibling;
		}
		return next;
	}

	/** `{parent, before}` of the insertion point right after `node`. */
	function afterAnchor(node) {
		return node ? {parent: node.parentNode, before: nextRealNode(node)} : null;
	}

	/** `{parent, before}` of the insertion point right before `node`. */
	function beforeAnchor(node) {
		return node ? {parent: node.parentNode, before: node} : null;
	}

	/**
	 * Effective `before` node of an insertion.
	 *
	 * A null `before` means "append", but a trailing helper (the end-of-content
	 * bar, a HugeRTE marker) must stay last: the new block goes before it.
	 */
	function beforeOf(parent, before) {
		if (before || !parent) return before;
		var last = parent.lastChild;
		while (last && last.nodeType === 1 && last.closest && last.closest('[data-mce-bogus]')) {
			last = last.previousSibling;
		}
		return last ? last.nextSibling : null;
	}

	/**
	 * Move the caret to `anchor` before touching the DOM.
	 *
	 * Selecting a locked block gives HugeRTE a *fake* selection (an offscreen
	 * clone). Tearing that selection down after an insertion rewrites the
	 * content and drops what was just added, so the caret moves first.
	 */
	function releaseFakeSelection(editor, anchor) {
		if (!anchor || !anchor.parent) return;
		if (!editor.selection || typeof editor.selection.setCursorLocation !== 'function') return;
		var index = anchor.before ? Array.prototype.indexOf.call(anchor.parent.childNodes, anchor.before) : -1;
		if (index < 0) index = anchor.parent.childNodes.length;
		try {
			editor.selection.setCursorLocation(anchor.parent, index);
		} catch (error) {
			// A non editable parent refuses the caret: the insertion still
			// works, only the selection stays where it was.
		}
	}

	/** Insert a fresh block at `anchor`, put the caret inside and return it. */
	function insertBlockAt(editor, anchor, tag) {
		if (!anchor || !anchor.parent || anchor.parent.isConnected === false) return null;
		var doc = editor.getDoc();
		var node = doc.createElement(/^p$|^h[1-6]$|^div$|^li$/.test(tag || '') ? tag : 'p');
		node.appendChild(doc.createElement('br'));

		releaseFakeSelection(editor, anchor);

		// `anchor.before` may be a helper: it can leave the DOM at any moment,
		// so only trust a node that still has this parent.
		var before = anchor.before;
		while (before && before.nodeType === 1 && before.closest && before.closest('[data-mce-bogus]')) {
			before = before.nextSibling;
		}
		if (before && before.parentNode !== anchor.parent) before = null;
		before = beforeOf(anchor.parent, before);
		var run = function () {
			anchor.parent.insertBefore(node, before);
		};
		if (editor.undoManager && typeof editor.undoManager.transact === 'function') editor.undoManager.transact(run);
		else run();

		focusBlock(editor, node);
		return node;
	}

	/** Put the caret inside `node`, without losing the editor focus. */
	function focusBlock(editor, node) {
		if (!node) return;
		if (typeof editor.focus === 'function') editor.focus();
		if (editor.selection && typeof editor.selection.select === 'function') editor.selection.select(node, true);
		if (typeof editor.nodeChanged === 'function') editor.nodeChanged();
		if (typeof editor.dispatch === 'function') editor.dispatch('change');
		else if (typeof editor.fire === 'function') editor.fire('change');
	}

	/**
	 * Report the host theme into the content document.
	 *
	 * An inline editor shares the page document: `html[data-bs-theme="dark"]`
	 * matches on its own, and a live switch is followed without any code. A
	 * classic editor — and the CMS, which edits in its own iframe — owns a
	 * separate document where the attribute does not exist, so the palette
	 * would stay on the library default. The attribute is copied and never
	 * owned: the content document keeps no state of its own.
	 *
	 * Two palettes read it: the insertion affordances and the translations
	 * grid, which asks for the copy when it opens. `installInsertLine()` is
	 * what keeps it current while a framed editor stays open.
	 */
	function syncHostTheme(doc) {
		if (!doc || doc === document || !doc.documentElement) return;
		var host = document.documentElement;
		var theme = host && typeof host.getAttribute === 'function' ? host.getAttribute(THEME_ATTRIBUTE) : null;
		if (theme) doc.documentElement.setAttribute(THEME_ATTRIBUTE, theme);
		else doc.documentElement.removeAttribute(THEME_ATTRIBUTE);
	}

	function insertStyle(editor) {
		var doc = editor.getDoc();
		if (!doc || !doc.head) return;
		// Before the guard: the palette follows the theme, the style element
		// itself is written once per document.
		syncHostTheme(doc);
		if (doc.getElementById(INSERT_STYLE_ID)) return;
		var style = doc.createElement('style');
		style.id = INSERT_STYLE_ID;
		style.setAttribute('data-mce-bogus', 'all');
		style.textContent = INSERT_CSS;
		doc.head.appendChild(style);
	}

	/**
	 * Entries of the insertion menu, bound to one insertion point.
	 *
	 * Each entry inserts at `anchor`, so the block lands where the pointer is,
	 * not at the caret position of the moment.
	 */
	/** Can `parent` receive a new block sibling? */
	function acceptsBlocks(parent) {
		if (!parent || parent.nodeType !== 1) return false;
		if (INSERT_PHRASING.test(parent.tagName)) return false;
		if (parent.closest && parent.closest('[data-mce-bogus]')) return false;
		if (parent.closest && (parent.closest('[data-sycomponent]') || parent.closest(FULL_LOCK))) return false;
		return true;
	}

	/**
	 * Deepest block around `node`.
	 *
	 * A paragraph inside a Bootstrap column is the reference, not the
	 * enclosing `.row`: a new block belongs *in the column*. The author climbs
	 * to the column or the row with the corner button when that is what they
	 * want (`.row > .col` is a common case).
	 */
	function blockOf(editor, node) {
		var root = editor.getBody();
		if (!root || !node) return null;
		if (node.nodeType === 3) node = node.parentNode;
		if (!node || node.nodeType !== 1 || node === root || !root.contains(node)) return null;
		if (node.closest && node.closest('[data-mce-bogus]')) return null;
		var element = node;
		while (element && element !== root) {
			if (element.matches && element.matches(INSERT_SELECTOR) && acceptsBlocks(element.parentNode)) return element;
			element = element.parentNode;
		}
		return null;
	}

	/**
	 * Raw `templates` param: inline lists (engine) or a URL.
	 *
	 * The engine sends the resolved value in `sy.templates`. HugeRTE only
	 * registers the `templates` option when the native `template` plugin is
	 * loaded, so the fallbacks are for consumers that keep that plugin.
	 */
	function templatesParam(editor) {
		var sy = settings(editor);
		if (sy.templates !== undefined && sy.templates !== null) return sy.templates;
		if (editor.options && typeof editor.options.get === 'function') {
			var value = editor.options.get('templates');
			if (value !== undefined) return value;
		}
		if (typeof editor.getParam === 'function') return editor.getParam('templates');
		return null;
	}

	/**
	 * A snippet converted from CKEditor 4 usually ends with `<p>&nbsp;</p>`:
	 * that filler paragraph was needed there to park the caret after a
	 * `<div>`. HugeRTE does not need it, and it shows as an empty paragraph
	 * after the insertion (the save pass strips it, but the editor keeps it).
	 */
	var TRAILING_EMPTY_BLOCK = /<p(?:\s[^>]*)?>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>\s*$/i;

	/** Flatten every accepted shape into `{title, description, content}`. */
	function normalizeTemplates(data) {
		var out = [];
		function push(item) {
			if (!item || typeof item !== 'object') return;
			// A named list carries its own entries.
			if (Object.prototype.toString.call(item.templates) === '[object Array]') {
				item.templates.forEach(push);
				return;
			}
			if (typeof item.title !== 'string' || item.title === '') return;
			if (typeof item.content !== 'string' || item.content === '') return;
			var entry = {
				title: item.title,
				description: typeof item.description === 'string' ? item.description : '',
				content: item.content.replace(TRAILING_EMPTY_BLOCK, '')
			};
			// Origin of the entry, sent by the engine: the dialog needs it to
			// ask the server for a rendered preview.
			if (typeof item.list === 'string' && item.list !== '') entry.list = item.list;
			if (typeof item.index === 'number') entry.index = item.index;
			out.push(entry);
		}
		if (Object.prototype.toString.call(data) === '[object Array]') data.forEach(push);
		else push(data);
		return out;
	}

	/**
	 * Snippets of this editor, loaded once.
	 *
	 * The engine hands HugeRTE an inline array (it read `templates-json`
	 * itself). A consumer that sets `templates` to a URL keeps working: the
	 * list is fetched on first use and cached on the editor settings.
	 */
	function loadTemplates(editor) {
		// The cache lives on the editor, never on `sy`: the consumer owns that
		// object and one engine instance must not leak into another.
		if (editor.__syTemplates) return Promise.resolve(editor.__syTemplates);

		var raw = templatesParam(editor);
		if (typeof raw === 'string' && raw !== '') {
			if (typeof fetch !== 'function') return Promise.resolve([]);
			return fetch(raw, {credentials: 'same-origin'}).then(function (response) {
				return response.ok ? response.json() : null;
			}).then(function (data) {
				editor.__syTemplates = normalizeTemplates(data);
				return editor.__syTemplates;
			}).catch(function () {
				editor.__syTemplates = [];
				return [];
			});
		}

		editor.__syTemplates = normalizeTemplates(raw);
		return Promise.resolve(editor.__syTemplates);
	}

	/** Insert raw template HTML at `anchor` (one undo step). */
	function insertHtmlAt(editor, anchor, html) {
		if (!anchor || !anchor.parent || !html) return null;
		var doc = editor.getDoc();
		releaseFakeSelection(editor, anchor);
		var holder = doc.createElement('div');
		holder.innerHTML = html;
		var before = beforeOf(anchor.parent, anchor.before);
		var inserted = [];
		var run = function () {
			while (holder.firstChild) inserted.push(anchor.parent.insertBefore(holder.firstChild, before));
		};
		if (editor.undoManager && typeof editor.undoManager.transact === 'function') editor.undoManager.transact(run);
		else run();

		var last = inserted.length ? inserted[inserted.length - 1] : null;
		if (last && last.nodeType === 1 && editor.selection && typeof editor.selection.select === 'function') {
			try {
				editor.selection.select(last, true);
			} catch (error) {
				// Non editable node: the insertion stands, only the caret stays.
			}
		}
		// A snippet may carry a component or a lock: run the same masking pass
		// as `SetContent`, without touching the content itself.
		if (typeof editor.__syMask === 'function') editor.__syMask();
		if (typeof editor.nodeChanged === 'function') editor.nodeChanged();
		dispatchChange(editor);
		return inserted;
	}

	/**
	 * Remove `node` as one undo step and park the caret where it stood.
	 *
	 * Used to drop the host paragraph a dialog did not fill (the author
	 * cancelled): HugeRTE leaves the paragraph alone otherwise.
	 */
	function removeBlock(editor, node) {
		if (!node || !node.parentNode) return;
		var parent = node.parentNode;
		var index = Array.prototype.indexOf.call(parent.childNodes, node);
		var run = function () {
			if (node.parentNode) node.parentNode.removeChild(node);
		};
		if (editor.undoManager && typeof editor.undoManager.transact === 'function') editor.undoManager.transact(run);
		else run();
		if (editor.selection && typeof editor.selection.setCursorLocation === 'function') {
			try {
				editor.selection.setCursorLocation(parent, Math.max(0, Math.min(index, parent.childNodes.length)));
			} catch (error) {
				// A read-only body: the removal stands, the caret stays.
			}
		}
		if (typeof editor.nodeChanged === 'function') editor.nodeChanged();
		dispatchChange(editor);
	}

	/**
	 * Insert a host paragraph, then run a command that opens a dialog.
	 *
	 * The paragraph is where the dialog writes (an image, a table, a div):
	 * without it the native command has no caret to insert into. HugeRTE
	 * fires `CloseWindow` when the dialog closes; if the content did not move
	 * in the meantime, the author cancelled and the paragraph is dropped
	 * again, so cancelling really changes nothing.
	 */
	function insertWithDialog(editor, anchor, run) {
		var node = insertBlockAt(editor, anchor, 'p');
		if (!node) return null;
		var reference = editor.getContent();
		var settled = false;
		var settle = function () {
			if (typeof editor.off === 'function') editor.off('CloseWindow', settle);
			if (settled) return;
			settled = true;
			if (editor.getContent() !== reference) return;
			removeBlock(editor, node);
		};
		editor.on('CloseWindow', settle);
		run(node);
		return node;
	}

	/** Tell the engine (autosave, dirty flag) that the content changed. */
	function dispatchChange(editor) {
		if (typeof editor.dispatch === 'function') editor.dispatch('change');
		else if (typeof editor.fire === 'function') editor.fire('change');
	}

	/* ---------------------------------------------------------------------
	 * Template dialog (toolbar `sytemplate`)
	 *
	 * The native dialog renders its preview in an iframe that only loads the
	 * editor skin: the site CSS is missing. `content_css` would fix the
	 * preview but HugeRTE also injects those links in the page for inline
	 * editors, i.e. the site CSS loaded twice.
	 *
	 * This dialog owns its preview: the page `<link>` / `<style>` tags are
	 * cloned **inside the iframe only**, so Bootstrap and the theme apply to
	 * the snippet and never touch the page again.
	 * ------------------------------------------------------------------ */

	/** `<link>` / `<style>` tags of the page, for the preview iframe head. */
	function pageStyleTags(editor) {
		var doc = editor.getDoc();
		if (!doc || !doc.querySelectorAll) return '';
		var seen = {};
		var out = '';
		Array.prototype.forEach.call(doc.querySelectorAll('link[rel~="stylesheet"]'), function (link) {
			var href = link.href;
			if (!href || seen[href]) return;
			seen[href] = true;
			out += '<link rel="stylesheet" href="' + escapeAttribute(href) + '">';
		});
		Array.prototype.forEach.call(doc.querySelectorAll('style'), function (style) {
			// Our own insertion CSS has no business in a snippet preview.
			if (style.id === INSERT_STYLE_ID) return;
			var css = style.textContent || '';
			if (css !== '') out += '<style>' + css + '</style>';
		});
		return out;
	}

	/**
	 * Write `html` in the preview iframe, with the page stylesheets cloned and
	 * the CSS of the rendered components appended (`css` URLs).
	 */
	function renderTemplatePreview(editor, frame, html, css) {
		var doc = frame && frame.contentDocument;
		if (!doc) return;
		var extra = '';
		(Array.isArray(css) ? css : []).forEach(function (url) {
			if (typeof url === 'string' && url !== '') {
				extra += '<link rel="stylesheet" href="' + escapeAttribute(url) + '">';
			}
		});
		doc.open();
		doc.write('<!DOCTYPE html><html><head>' + pageStyleTags(editor) + extra
			+ '<style>html,body{margin:0;padding:12px;box-sizing:border-box}'
			+ 'body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:14px}'
			+ 'img{max-width:100%;height:auto}</style></head><body>' + html + '</body></html>');
		doc.close();
	}

	/**
	 * Rendered preview from the consumer endpoint (`templates-preview-url`).
	 *
	 * `list` and `index` identify the template the way the neutral list does:
	 * a title is translated and not unique, an index alone says nothing. The
	 * server resolves the translations and the components and answers
	 * `{status: 'ok', html, css}`.
	 */
	function fetchTemplatePreview(editor, item) {
		var sy = settings(editor);
		var body = new URLSearchParams();
		body.set('list', item.list);
		body.set('index', String(item.index));
		if (typeof sy.translateLang === 'string' && sy.translateLang !== '') body.set('lang', sy.translateLang);
		return fetch(sy.previewUrl, {
			method: 'POST',
			credentials: 'same-origin',
			body: body
		}).then(function (response) {
			return response.ok ? response.json() : null;
		}).then(function (data) {
			if (!data || data.status !== 'ok' || typeof data.html !== 'string') {
				throw new Error('SyWysiwyg: template preview failed');
			}
			return data;
		});
	}

	/**
	 * Preview one entry: rendered by the consumer when it declared an endpoint,
	 * the raw snippet otherwise (and whenever the render fails).
	 *
	 * The dialog previews on every selection change, and a rendered preview is
	 * an asynchronous round trip: a slow answer for the entry picked first would
	 * land after the answer for the entry picked second. The counter makes the
	 * latest request the only one allowed to draw, whichever resolves first.
	 */
	var previewRequest = 0;

	function previewTemplate(editor, frame, item) {
		if (!frame || !item) return;
		var sy = settings(editor);
		var request = ++previewRequest;
		var remote = typeof sy.previewUrl === 'string' && sy.previewUrl !== '' &&
			typeof item.list === 'string' && typeof item.index === 'number';
		if (!remote) {
			renderTemplatePreview(editor, frame, item.content);
			return;
		}
		fetchTemplatePreview(editor, item).then(function (data) {
			if (request !== previewRequest) return;
			renderTemplatePreview(editor, frame, data.html, data.css);
		}).catch(function () {
			if (request !== previewRequest) return;
			// A preview is not worth losing the dialog: fall back to the source.
			renderTemplatePreview(editor, frame, item.content);
		});
	}

	/** The preview iframe of the dialog currently open. */
	function previewFrame(win) {
		var element = win && typeof win.getEl === 'function' ? win.getEl() : null;
		var scope = element || (typeof document !== 'undefined' ? document : null);
		return scope && scope.querySelector ? scope.querySelector('.sy-template-preview iframe') : null;
	}

	/** Insert a snippet after the block holding the caret. */
	function insertTemplateAtCaret(editor, item) {
		if (!item) return null;
		var node = editor.selection && typeof editor.selection.getNode === 'function' ? editor.selection.getNode() : null;
		var block = blockOf(editor, node);
		var root = editor.getBody();
		var anchor = block ? afterAnchor(block) : (root ? {parent: root, before: null} : null);
		return insertHtmlAt(editor, anchor, item.content);
	}

	function openTemplateDialog(editor) {
		loadTemplates(editor).then(function (list) {
			if (list.length === 0) {
				report(editor, 'Aucun modèle disponible');
				return;
			}

			var items = list.map(function (item, index) {
				return {text: item.title, value: String(index)};
			});
			var current = list[0];

			function selected(api) {
				var value = Number(api.getData().template);
				return list[value] || current;
			}

			var win = editor.windowManager.open({
				title: 'Insérer un modèle',
				size: 'large',
				body: {
					type: 'panel',
					items: [
						{type: 'selectbox', name: 'template', label: 'Modèle', items: items},
						{
							type: 'htmlpanel',
							html: '<div class="sy-template-preview" style="margin-top:.6rem">'
								+ '<iframe sandbox="allow-same-origin" title="Aperçu du modèle" style="display:block;width:100%;height:360px;'
								+ 'border:1px solid rgba(17,24,39,.16);border-radius:.4rem;background:#fff"></iframe>'
								+ '</div>'
						}
					]
				},
				buttons: [
					{type: 'cancel', name: 'cancel', text: 'Annuler'},
					{type: 'submit', name: 'insert', text: 'Insérer', primary: true}
				],
				initialData: {template: '0'},
				onChange: function (api, details) {
					if (details && details.name && details.name !== 'template') return;
					current = selected(api);
					previewTemplate(editor, previewFrame(win), current);
				},
				onSubmit: function (api) {
					var item = selected(api);
					api.close();
					insertTemplateAtCaret(editor, item);
				}
			});

			// The iframe is in the DOM as soon as the dialog is drawn.
			var frame = previewFrame(win);
			if (frame) previewTemplate(editor, frame, current);
			else {
				setTimeout(function () {
					previewTemplate(editor, previewFrame(win), current);
				}, 0);
			}
		});
	}

	/** Toolbar button: snippets with a live preview, styled by the site CSS. */
	function registerTemplates(editor) {
		var raw = templatesParam(editor);
		var has = (typeof raw === 'string' && raw !== '') ||
			(Object.prototype.toString.call(raw) === '[object Array]' && raw.length > 0);
		if (!has) return;

		var registry = editor.ui && editor.ui.registry;
		if (!registry || typeof registry.addButton !== 'function') return;
		registerIcons(registry);

		var spec = {tooltip: 'Insérer un modèle', onAction: function () {
			openTemplateDialog(editor);
		}};
		if (typeof registry.addIcon === 'function') spec.icon = 'template';
		else spec.text = 'Modèle';
		registry.addButton('sytemplate', spec);
	}

	function insertEntries(editor, anchor, origin) {
		function menuAt() {
			if (origin) return origin;
			var node = anchor && anchor.before
				? anchor.before
				: (anchor && anchor.parent ? anchor.parent.lastChild : null);
			var rect = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null;
			return rect ? {x: Math.round(rect.left), y: Math.round(rect.bottom + 4)} : {x: 12, y: 12};
		}

		var entries = [{
			label: 'Paragraphe',
			icon: 'paragraph',
			run: function () {
				insertBlockAt(editor, anchor, 'p');
			}
		}];

		var components = settings(editor).components || {};
		if (components.enabled !== false && allowlist(editor).length > 0) {
			entries.push({
				label: 'Composant…',
				icon: 'sycomponent',
				run: function () {
					openComponentDialog(editor, null, null, anchor);
				}
			});
		}

		entries.push({
			label: 'Image…',
			icon: 'image',
			run: function () {
				insertWithDialog(editor, anchor, function () {
					editor.execCommand('mceImage');
				});
			}
		});
		entries.push({
			label: 'Tableau…',
			icon: 'table',
			run: function () {
				insertWithDialog(editor, anchor, function () {
					// `mceInsertTable` inserts a table from its arguments;
					// the dialog is `mceInsertTableDialog`.
					editor.execCommand('mceInsertTableDialog');
				});
			}
		});
		var rawTemplates = templatesParam(editor);
		var hasTemplates = (typeof rawTemplates === 'string' && rawTemplates !== '')
			|| (Object.prototype.toString.call(rawTemplates) === '[object Array]' && rawTemplates.length > 0);
		if (hasTemplates) {
			entries.push({
				label: 'Modèle…',
				icon: 'template',
				run: function () {
					var at = menuAt();
					loadTemplates(editor).then(function (list) {
						if (list.length === 0) {
							report(editor, 'Aucun modèle disponible');
							return;
						}
						// A second menu lists the snippets: one click inserts.
						openMenu(editor, at.x, at.y, list.map(function (item) {
							return {
								label: item.title,
								icon: 'template',
								run: function () {
									insertHtmlAt(editor, anchor, item.content);
								}
							};
						}));
					});
				}
			});
		}
		entries.push({
			label: 'Div…',
			icon: 'plus',
			run: function () {
				insertWithDialog(editor, anchor, function (node) {
					openDivDialog(editor, node);
				});
			}
		});
		return entries;
	}

	/**
	 * Attach the insertion affordances to one editor.
	 *
	 * @returns {{hide: Function, gutter: Element, endBar: Element, blockAt: Function}}
	 */
	function installInsertLine(editor) {
		var doc = editor.getDoc();
		var root = editor.getBody();
		if (!doc || !root) return null;
		insertStyle(editor);
		// A framed editor reloads its content on save: resync the palette then,
		// since the host theme may have changed meanwhile.
		editor.on('SetContent', function () { syncHostTheme(doc); });
		// A live switch never reaches the framed document on its own: follow the
		// host attribute, so the palette changes with the rest of the page
		// instead of waiting for the next content reload.
		var themeObserver = null;
		if (doc !== document && typeof MutationObserver === 'function' && document.documentElement) {
			themeObserver = new MutationObserver(function () { syncHostTheme(doc); });
			themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: [THEME_ATTRIBUTE]});
		}

		function overlay(tag, className, content) {
			var element = doc.createElement(tag);
			element.className = className;
			element.setAttribute('contenteditable', 'false');
			element.setAttribute('data-mce-bogus', 'all');
			element.setAttribute('data-visible', '0');
			if (content !== undefined) element.textContent = content;
			doc.body.appendChild(element);
			return element;
		}

		function addButton(label) {
			var button = overlay('button', INSERT_ADD_CLASS, '+');
			button.type = 'button';
			button.setAttribute('aria-label', label);
			button.setAttribute('title', label);
			return button;
		}

		// Every affordance lives in the page, not in the editable body: none of
		// them belongs to the content, the selection or the undo stack.
		var hover = overlay('div', INSERT_HOVER_CLASS);
		var frame = overlay('div', INSERT_FRAME_CLASS);
		var line = overlay('div', INSERT_LINE_CLASS);
		var before = addButton('Insérer un bloc avant');
		var after = addButton('Insérer un bloc après');
		var up = overlay('button', INSERT_UP_CLASS, '\u2303');
		up.type = 'button';
		up.setAttribute('aria-label', 'Remonter d\'un niveau');
		up.setAttribute('title', 'Remonter d\'un niveau (Alt+\u2191)');

		var hovered = null;    // block under the pointer, ring drawn around it
		var deepest = null;    // deepest block around the caret
		var raised = null;     // block the author climbed to, if any
		var current = null;    // framed block, the insertion reference

		function show(element, visible) {
			element.setAttribute('data-visible', visible ? '1' : '0');
		}

		function hideLine() {
			show(line, false);
		}

		function hide() {
			deepest = null;
			raised = null;
			current = null;
			show(hover, false);
			show(frame, false);
			show(before, false);
			show(after, false);
			show(up, false);
			hideLine();
		}

		/**
		 * Dashed ring on the block the pointer is over: it announces what a
		 * click would frame, and where a "+" would insert.
		 *
		 * Drawn as a `position: fixed` overlay around the block box, so no
		 * class or attribute ever lands in the content (nothing to strip on
		 * save, nothing in the undo stack).
		 */
		function hoverBlock(block) {
			if (!block || block === current || !block.getBoundingClientRect || doc.querySelector('.tox-dialog')) {
				hovered = null;
				show(hover, false);
				return;
			}
			hovered = block;
			var rect = block.getBoundingClientRect();
			hover.style.top = Math.round(rect.top) + 'px';
			hover.style.left = Math.round(rect.left) + 'px';
			hover.style.width = Math.round(rect.width) + 'px';
			hover.style.height = Math.round(rect.height) + 'px';
			show(hover, true);
		}

		function hideHover() {
			hovered = null;
			show(hover, false);
		}

		/** Deepest block around `node` (module helper, see `blockOf`). */
		function blockOfNode(node) {
			return blockOf(editor, node);
		}

		/** Frame `block`, with one "+" on each horizontal edge and the level button. */
		function place(block) {
			var rect = block.getBoundingClientRect();
			var view = doc.defaultView || window;
			var height = (doc.documentElement && doc.documentElement.clientHeight) || view.innerHeight || 0;

			frame.style.top = Math.round(rect.top) + 'px';
			frame.style.left = Math.round(rect.left) + 'px';
			frame.style.width = Math.round(rect.width) + 'px';
			frame.style.height = Math.round(rect.height) + 'px';
			show(frame, true);

			// Each "+" straddles its edge, centred on the block width: half in,
			// half out.
			var view_width = (doc.documentElement && doc.documentElement.clientWidth) || view.innerWidth || 0;
			var nested = block.parentNode && block.parentNode !== root;
			// The "+" is dead centred on the edge; the level button sits just
			// to its left, still on the same line.
			var centre_left = Math.round(rect.left + rect.width / 2 - INSERT_ADD_SIZE / 2);
			if (centre_left < 4) centre_left = 4;
			if (view_width && centre_left + INSERT_ADD_SIZE > view_width - 4) centre_left = view_width - INSERT_ADD_SIZE - 4;

			var half = Math.round(INSERT_ADD_SIZE / 2);
			var top = Math.round(rect.top - half);
			var bottom = Math.round(rect.bottom - half);
			// A one line block is barely taller than one "+": slide the buttons
			// outwards instead of letting them cover the text.
			if (bottom < top + INSERT_ADD_SIZE + 4) {
				top = Math.round(rect.top - INSERT_ADD_SIZE + 4);
				bottom = Math.round(rect.bottom - 4);
			}
			if (top < 2) top = 2;
			if (height && bottom + INSERT_ADD_SIZE > height - 2) bottom = height - INSERT_ADD_SIZE - 2;

			before.style.left = centre_left + 'px';
			before.style.top = top + 'px';
			after.style.left = centre_left + 'px';
			after.style.top = bottom + 'px';
			show(before, true);
			show(after, true);

			// Nested block: a small "one level up" button beside the top "+",
			// so `.col > p` can climb to `.col`, then to `.row`.
			if (nested) {
				var up_left = centre_left - INSERT_UP_SIZE - 4;
				if (up_left < 2) up_left = centre_left + INSERT_ADD_SIZE + 4;
				up.style.left = up_left + 'px';
				up.style.top = Math.round(rect.top - INSERT_UP_SIZE / 2) + 'px';
			}
			show(up, nested);
		}

		/** Preview where the block will land when hovering one of the "+". */
		function showLine(side) {
			if (!current) return;
			var rect = current.getBoundingClientRect();
			line.style.left = Math.round(rect.left) + 'px';
			line.style.width = Math.round(rect.width) + 'px';
			line.style.top = Math.round(side === 'top' ? rect.top - 1 : rect.bottom - 1) + 'px';
			show(line, true);
		}

		/** Follow the caret: the framed block is the insertion reference. */
		function update() {
			if (doc.querySelector('.tox-dialog')) {
				hide();
				return;
			}
			var node = editor.selection && typeof editor.selection.getNode === 'function' ? editor.selection.getNode() : null;
			var block = blockOfNode(node);
			if (!block) {
				hide();
				return;
			}
			// A new caret position forgets the level the author climbed to.
			if (block !== deepest) {
				deepest = block;
				raised = null;
			}
			if (raised && raised.isConnected !== false && root.contains(raised)) {
				current = raised;
				place(raised);
				return;
			}
			current = block;
			place(block);
		}

		/** Frame the parent block: the author wants a sibling at that level. */
		function raise() {
			var block = current || deepest;
			if (!block) return;
			var parent = block.parentNode;
			if (!parent || parent === root) return;
			if (!parent.matches || !parent.matches(INSERT_SELECTOR)) return;
			raised = parent;
			current = parent;
			place(parent);
		}

		/** Back to the deepest block around the caret. */
		function lower() {
			raised = null;
			if (!deepest || deepest.isConnected === false) {
				hide();
				return;
			}
			current = deepest;
			place(deepest);
		}

		function openFrom(side, button) {
			var block = current;
			if (!block || block.isConnected === false) return;
			var box = button.getBoundingClientRect();
			var anchor = side === 'top' ? beforeAnchor(block) : afterAnchor(block);
			hide();
			openMenu(editor, Math.round(box.right + 6), Math.round(box.top),
				insertEntries(editor, anchor, {x: Math.round(box.right + 6), y: Math.round(box.top)}));
		}

		[[before, 'top'], [after, 'bottom']].forEach(function (pair) {
			var button = pair[0];
			var side = pair[1];
			button.addEventListener('mouseenter', function () {
				showLine(side);
			});
			button.addEventListener('mouseleave', hideLine);
			button.addEventListener('mousedown', function (event) {
				// Never move the caret out of the editor.
				event.preventDefault();
				event.stopPropagation();
			});
			button.addEventListener('click', function (event) {
				event.preventDefault();
				event.stopPropagation();
				openFrom(side, button);
			});
		});

		up.addEventListener('mousedown', function (event) {
			event.preventDefault();
			event.stopPropagation();
		});
		up.addEventListener('click', function (event) {
			event.preventDefault();
			event.stopPropagation();
			raise();
		});

		function onKeyDown(event) {
			if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
			if (!root.contains(event.target)) return;
			// Caught on the document: HugeRTE takes Alt+Arrow for itself on the
			// body and stops the propagation of the event.
			event.preventDefault();
			event.stopPropagation();
			if (event.key === 'ArrowUp') raise();
			else lower();
		}

		function onScroll() {
			// The scroll moves the content under a still pointer: re-measuring
			// keeps the ring on the block a click would frame, instead of
			// dropping it until the next mouse move.
			measure();
			if (current) place(current);
		}

		var hoverFrame = 0;
		var hoverPoint = null;   // last pointer position, kept across scrolls

		/** One measurement per animation frame, whatever the pointer rate. */
		function onMouseMove(event) {
			hoverPoint = {x: event.clientX, y: event.clientY, target: event.target};
			measure();
		}

		/** Re-measure the ring for the last pointer position. */
		function measure() {
			if (hoverFrame) return;
			var view = doc.defaultView || window;
			var schedule = typeof view.requestAnimationFrame === 'function'
				? function (cb) { return view.requestAnimationFrame(cb); }
				: function (cb) { return setTimeout(cb, 16); };
			hoverFrame = schedule(function () {
				hoverFrame = 0;
				if (!hoverPoint) {
					hideHover();
					return;
				}
				hoverBlock(blockOf(editor, nodeUnder(hoverPoint)));
			});
		}

		/**
		 * The node a click would put the caret in.
		 *
		 * `event.target` is the box under the pointer, not the caret host: in
		 * the empty padding of a column it is the column, while the click
		 * lands in the nearest paragraph. `caretRangeFromPoint()` answers the
		 * click question, so the dashed block is the one that gets framed.
		 */
		function nodeUnder(point) {
			var range = null;
			try {
				if (typeof doc.caretRangeFromPoint === 'function') {
					range = doc.caretRangeFromPoint(point.x, point.y);
				} else if (typeof doc.caretPositionFromPoint === 'function') {
					var position = doc.caretPositionFromPoint(point.x, point.y);
					if (position) range = {startContainer: position.offsetNode};
				}
			} catch (error) {
				range = null;
			}
			var node = range && range.startContainer ? range.startContainer : point.target;
			// Text nodes have no `parentNode` issues here, but `blockOf` needs
			// an element: climb once.
			if (node && node.nodeType === 3) node = node.parentNode;
			// A locked island (`sycomponent`, `data-sylock`) is one block: a
			// click selects the island, never a `<p>` rendered inside it.
			var locked = node && node.closest && node.closest(LOCKED_SELECTOR);
			return locked && root.contains(locked) ? locked : node;
		}

		function onMouseLeave() {
			hoverPoint = null;
			hideHover();
		}

		/** A click outside both the content and the affordances drops the frame. */
		function onDocMouseDown(event) {
			if (root.contains(event.target)) return;
			if (before.contains(event.target) || after.contains(event.target) || up.contains(event.target)) return;
			hide();
		}

		// SetContent() rewrites the body: the frame refers to a node that no
		// longer exists.
		editor.on('SetContent', hide);
		editor.on('NodeChange', update);
		editor.on('focus', update);
		doc.addEventListener('keydown', onKeyDown, true);
		doc.addEventListener('mousedown', onDocMouseDown, true);
		doc.addEventListener('scroll', onScroll, true);
		root.addEventListener('mousemove', onMouseMove);
		root.addEventListener('mouseleave', onMouseLeave);
		doc.defaultView && doc.defaultView.addEventListener('resize', onScroll);

		editor.on('remove', function () {
			doc.removeEventListener('keydown', onKeyDown, true);
			doc.removeEventListener('mousedown', onDocMouseDown, true);
			doc.removeEventListener('scroll', onScroll, true);
			root.removeEventListener('mousemove', onMouseMove);
			root.removeEventListener('mouseleave', onMouseLeave);
			if (doc.defaultView) doc.defaultView.removeEventListener('resize', onScroll);
			if (themeObserver) {
				themeObserver.disconnect();
				themeObserver = null;
			}
			[hover, frame, line, before, after, up].forEach(function (element) {
				if (element.parentNode) element.parentNode.removeChild(element);
			});
		});

		var api = {
			hide: hide,
			update: update,
			raise: raise,
			lower: lower,
			frame: frame,
			hover: hover,
			line: line,
			before: before,
			after: after,
			up: up,
			blockOf: blockOfNode,
			block: function () {
				return current;
			},
			hovered: function () {
				return hovered;
			},
			entries: function (element) {
				return insertEntries(editor, afterAnchor(element));
			}
		};
		editor.__syInsertLine = api;
		return api;
	}

	/**
	 * Enter on a selected component adds a block after it.
	 *
	 * A locked component cannot take the caret, so the usual "ArrowRight then
	 * Enter" detour was the only way to continue below a trailing component.
	 *
	 * Bound to `keyup`: HugeRTE's own Enter handling runs on `keydown`, and a
	 * block inserted from that same event is dropped when the key is released.
	 * On `keyup` the editor is done with the key, and Enter on a locked block
	 * is otherwise a no-op, so nothing else competes with the insertion.
	 */
	function installInsertKeys(editor) {
		var root = editor.getBody();
		if (!root) return;

		root.addEventListener('keyup', function (event) {
			var isEnter = event.key === 'Enter' || event.keyCode === 13;
			if (!isEnter || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
			var node = editor.selection && typeof editor.selection.getNode === 'function' ? editor.selection.getNode() : null;
			var component = componentAt(editor, node);
			if (!component) return;
			insertBlockAt(editor, afterAnchor(component), 'p');
		});
	}

	/* ---------------------------------------------------------------------
	 * Component button, context menu and double click
	 * ------------------------------------------------------------------ */

	/**
	 * Resolve a component that may be HugeRTE's offscreen clone.
	 *
	 * Selecting a `contenteditable=false` block makes HugeRTE copy it into
	 * `.mce-offscreen-selection` (`data-mce-bogus`); editing or inserting
	 * relative to that copy has no visible effect. The original is the same
	 * component, outside any bogus subtree.
	 */
	function realComponent(editor, element) {
		if (!element) return null;
		if (!(element.closest && element.closest('[data-mce-bogus]'))) return element;
		var key = componentKey(element);
		var found = null;
		Array.prototype.forEach.call(editor.getBody().querySelectorAll('[data-sycomponent]'), function (node) {
			if (found || (node.closest && node.closest('[data-mce-bogus]'))) return;
			if (componentKey(node) === key) found = node;
		});
		return found;
	}

	/** The component that wraps `node`, if any. */
	function componentAt(editor, node) {
		if (!node) return null;
		// A click lands on a text node or on a box of the rendered fragment.
		if (node.nodeType !== 1) node = node.parentNode;
		if (!node || node.nodeType !== 1) return null;
		if (node.matches && node.matches('[data-sycomponent]')) return realComponent(editor, node);
		return realComponent(editor, editor.dom.getParent(node, '[data-sycomponent]', editor.getBody()));
	}

	function emit(editor, name, payload) {
		if (typeof editor.fire === 'function') editor.fire(name, payload);
		else if (typeof editor.dispatch === 'function') editor.dispatch(name, payload);
	}

	/** Edit a component: the consumer's dialog when it listens, ours otherwise. */
	function editComponent(editor, element) {
		if (!element) return;
		if (typeof editor.hasEventListeners === 'function' && editor.hasEventListeners('sycomponentedit')) {
			emit(editor, 'sycomponentedit', {target: element});
			return;
		}
		openComponentDialog(editor, element);
	}

	function insertComponentDialog(editor) {
		openComponentDialog(editor, null);
	}

	function registerComponents(editor, sy) {
		if (!sy.components || typeof sy.components !== 'object' || sy.components.enabled === false) return;
		var registry = editor.ui && editor.ui.registry;
		if (!registry) return;

		registerIcons(registry);
		if (typeof registry.addButton === 'function') {
			// HugeRTE renders `icon` *and* `text` when both are set: a label
			// would widen the button. The icon alone, with a tooltip, matches
			// the native buttons; `text` is only the fallback for a registry
			// without `addIcon()`.
			var popup = {tooltip: 'Insérer un composant', onAction: function () {
				insertComponentDialog(editor);
			}};
			if (typeof registry.addIcon === 'function') popup.icon = 'sycomponent';
			else popup.text = 'Composant';
			registry.addButton('sycomponent', popup);
		}

		editor.on('dblclick', function (event) {
			var element = componentAt(editor, event.target);
			if (!element) return;
			event.preventDefault();
			editComponent(editor, element);
		});
	}

	function registerTranslation(editor, sy) {
		// No dictionary and no endpoint: the button would only open an empty
		// dialog (the article editor, for instance, has no placeholder).
		var values = sy.translations;
		var hasKeys = false;
		if (values && typeof values === 'object') {
			for (var key in values) {
				if (Object.prototype.hasOwnProperty.call(values, key)) { hasKeys = true; break; }
			}
		}
		if (!hasKeys && (typeof sy.translateUrl !== 'string' || sy.translateUrl === '')) return;
		var text = labels(editor);

		var registry = editor.ui.registry;
		registerIcons(registry);
		var popup = {tooltip: text.add, onAction: function () {
			openDialog(editor);
		}};
		if (typeof registry.addIcon === 'function') popup.icon = 'sytranslate';
		else popup.text = 'Traduire';
		registry.addButton('sytranslate', popup);

		// A double click on an existing span edits it, like the widget dialog.
		editor.on('dblclick', function (event) {
			var span = editor.dom.getParent(event.target, 'span.sytranslate[data-key]', editor.getBody());
			if (!span) return;
			event.preventDefault();
			openDialog(editor, span);
		});
	}

	/* ---------------------------------------------------------------------
	 * Component dialog (source: sycomponent.js, the CKEditor widget)
	 *
	 * The dialog is metadata driven: `components.metadata` (embedded by
	 * Config when there is no endpoint) or `components.metadata-url` gives a
	 * `class => {label, slot, parameters}` map, and every constructor
	 * parameter becomes one field. Arguments are stored as JSON in
	 * `data-sycomponent-args`, exactly like the CKEditor plugin, so a page
	 * edited by either engine saves the same source.
	 * ------------------------------------------------------------------ */

	function humanize(value) {
		var label = String(value)
			.replace(/[_-]+/g, ' ')
			.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
			.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
			.replace(/\s+/g, ' ')
			.trim();
		return label.charAt(0).toUpperCase() + label.slice(1);
	}

	function components(editor) {
		var configured = settings(editor).components;
		return configured && typeof configured === 'object' ? configured : {};
	}

	function catalogue(editor) {
		var configured = components(editor);
		var embedded = configured.metadata;
		if (embedded && typeof embedded === 'object' && !Array.isArray(embedded) && Object.keys(embedded).length > 0) {
			return Promise.resolve(embedded);
		}
		var url = configured.metadataUrl;
		if (typeof url !== 'string' || url === '') return Promise.resolve({});

		return fetch(url, {
			method: 'GET',
			credentials: 'same-origin',
			headers: {Accept: 'application/json'}
		}).then(function (response) {
			if (!response.ok) throw new Error('HTTP ' + response.status);
			return response.json();
		}).then(function (data) {
			return data && data.components && typeof data.components === 'object' && !Array.isArray(data.components)
				? data.components
				: {};
		}).catch(function () {
			// A missing catalogue never blocks the editor: labels fall back to
			// the class name and the dialog to a JSON textarea.
			return {};
		});
	}

	function allowlist(editor) {
		var list = components(editor).allowlist;
		if (!Array.isArray(list)) return [];
		return list.map(function (name) {
			return String(name).replace(/^\\+/, '');
		});
	}

	function metaFor(editor, component, map) {
		var normalized = String(component || '').replace(/^\\+/, '');
		var catalogue_ = map || components(editor).metadata || {};
		return catalogue_[normalized] || catalogue_[component] || null;
	}

	function labelFor(editor, component, map) {
		var meta = metaFor(editor, component, map);
		return meta && meta.label ? meta.label : humanize(String(component || '').split('\\').pop());
	}

	function slotFor(editor, component, map) {
		var meta = metaFor(editor, component, map);
		if (meta && meta.slot) return meta.slot;
		var short = String(component || '').split('\\').pop();
		var snake = humanize(short).replace(/\s+/g, '_').toUpperCase();
		return '{' + (snake || 'SLOT') + '}';
	}

	function parametersFor(editor, component, map) {
		var meta = metaFor(editor, component, map);
		return meta && Array.isArray(meta.parameters) ? meta.parameters : null;
	}

	function parseArgs(raw) {
		if (!raw) return null;
		try {
			var value = JSON.parse(raw);
			return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
		} catch (error) {
			return null;
		}
	}

	/* ---------------------------------------------------------------------
	 * Toolbar icons
	 *
	 * HugeRTE has no icon file convention: `addIcon()` takes the SVG markup.
	 * Both paths are drawn in `currentColor` so the button follows hover and
	 * disabled states.
	 * ------------------------------------------------------------------ */

	var ICONS = {
		sycomponent: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="2 2 17 17"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" transform="translate(3 3)"><path d="m8.49227788 1.06701593 5.00000002 2.85714286c.62315.35608571 1.0077221 1.01877259 1.0077221 1.73648628v4.67870983c0 .7177137-.3845721 1.3804006-1.0077221 1.7364863l-5.00000002 2.8571429c-.61486534.3513516-1.36969042.3513516-1.98455576 0l-5-2.8571429c-.62314999-.3560857-1.00772212-1.0187726-1.00772212-1.7364863v-4.67870983c0-.71771369.38457213-1.38040057 1.00772212-1.73648628l5-2.85714286c.61486534-.35135162 1.36969042-.35135162 1.98455576 0z"/><path d="m7.5 8.5v6.5"/><path d="m1 5 5.55180035 2.98943096c.59195265.31874373 1.30444665.31874373 1.8963993 0l5.55180035-2.98943096"/></g></svg>',
		sytranslate: '<svg width="24" height="24" viewBox="0 0 21 21" xmlns="http://www.w3.org/2000/svg"><g fill="none" fill-rule="evenodd" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" transform="translate(2 2)"><path d="m16.5 8.5v-6c0-1.1045695-.8954305-2-2-2h-6c-1.1045695 0-2 .8954305-2 2v6c0 1.1045695.8954305 2 2 2h6c1.1045695 0 2-.8954305 2-2z"/><path d="m4.5 6.50344846h-2.00001427c-1.1045695 0-2 .8954305-2 2v5.99943324c0 1.1045695.8954305 2 2 2h.00345627l6.00001428-.0103718c1.10321833-.0019065 1.99654372-.8967771 1.99654372-1.999997v-1.9925129"/><g transform="translate(2.502 9.5)"><path d="m2.998 1.003h-3"/><path d="m4.49841597 2.5c-.33333333.33333333-.66666667.66666667-1 1s-1.16666667.83333333-2.5 1.5"/><path d="m.99841597 1.00316806c.33333333 1.16613866.83333333 1.99894398 1.5 2.49841597s1.5.99894398 2.5 1.49841597"/></g><g transform="translate(8.5 2.5)"><path d="m3 0-3 6"/><path d="m3 0 3 6"/><path d="m3 2v4" transform="matrix(0 1 -1 0 7 1)"/></g></g></svg>'
	};

	/** Register the `sy*` icons once per editor registry. */
	function registerIcons(registry) {
		if (!registry || typeof registry.addIcon !== 'function') return;
		Object.keys(ICONS).forEach(function (name) {
			registry.addIcon(name, ICONS[name]);
		});
	}

	/** Dialog field suffix: `p:` keeps our names apart from `component`. */
	var FIELD = 'p:';

	function fieldItem(parameter) {
		var label = humanize(parameter.name) + (parameter.required ? ' *' : '');
		if (parameter.type === 'bool') {
			return {
				type: 'selectbox',
				name: FIELD + parameter.name,
				label: label,
				items: [
					{text: 'Défaut', value: ''},
					{text: 'Oui', value: '1'},
					{text: 'Non', value: '0'}
				]
			};
		}
		if (parameter.type === 'array' || parameter.type === 'json') {
			return {type: 'textarea', name: FIELD + parameter.name, label: label};
		}
		return {type: 'input', name: FIELD + parameter.name, label: label};
	}

	function initialFieldValue(parameter, values) {
		var has = values && Object.prototype.hasOwnProperty.call(values, parameter.name);
		var value = has ? values[parameter.name] : (parameter.hasDefault ? parameter.default : undefined);

		if (parameter.type === 'bool') {
			if (value === true) return '1';
			if (value === false) return '0';
			return '';
		}
		if (parameter.type === 'array' || parameter.type === 'json') {
			if (value === undefined || value === null) return parameter.type === 'array' ? '[]' : '{}';
			try {
				return JSON.stringify(value);
			} catch (error) {
				return parameter.type === 'array' ? '[]' : '{}';
			}
		}
		return value === undefined || value === null ? '' : String(value);
	}

	/**
	 * Read the dialog values back into an arguments JSON string.
	 *
	 * An empty field is omitted unless the parameter is required: omitting it
	 * is what lets the component constructor apply its own default.
	 */
	function readArguments(editor, parameters, data) {
		var values = {};
		for (var i = 0; i < parameters.length; i++) {
			var parameter = parameters[i];
			var raw = data[FIELD + parameter.name];
			var value = raw === undefined || raw === null ? '' : String(raw);

			if (parameter.type === 'bool') {
				if (value === '') {
					if (parameter.required) {
						report(editor, humanize(parameter.name) + ' est obligatoire');
						return null;
					}
					continue;
				}
				values[parameter.name] = value === '1';
				continue;
			}

			if (value.trim() === '') {
				if (parameter.required) {
					report(editor, humanize(parameter.name) + ' est obligatoire');
					return null;
				}
				continue;
			}

			if (parameter.type === 'int') {
				if (!/^-?\d+$/.test(value.trim())) {
					report(editor, humanize(parameter.name) + ' doit être un entier');
					return null;
				}
				values[parameter.name] = parseInt(value, 10);
			} else if (parameter.type === 'float') {
				if (isNaN(Number(value))) {
					report(editor, humanize(parameter.name) + ' doit être un nombre');
					return null;
				}
				values[parameter.name] = parseFloat(value);
			} else if (parameter.type === 'array' || parameter.type === 'json') {
				var parsed = null;
				try {
					parsed = JSON.parse(value);
				} catch (error) {
					report(editor, humanize(parameter.name) + ' n’est pas un JSON valide');
					return null;
				}
				if (parameter.type === 'array' && !Array.isArray(parsed)) {
					report(editor, humanize(parameter.name) + ' doit être un tableau JSON');
					return null;
				}
				values[parameter.name] = parsed;
			} else {
				values[parameter.name] = value;
			}
		}
		return JSON.stringify(values);
	}

	/** POST the component to `render-url` and show what the server returns. */
	function refreshComponent(editor, element) {
		var configured = components(editor);
		var url = configured.renderUrl;
		if (typeof url !== 'string' || url === '') {
			maskOneComponent(editor, element);
			return Promise.resolve(null);
		}

		var body = new URLSearchParams();
		body.append('component', element.getAttribute('data-sycomponent') || '');
		body.append('args', element.getAttribute('data-sycomponent-args') || '{}');

		return fetch(url, {
			method: 'POST',
			credentials: 'same-origin',
			headers: {'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'},
			body: body.toString()
		}).then(function (response) {
			if (!response.ok) throw new Error('HTTP ' + response.status);
			return response.json();
		}).then(function (data) {
			if (!data || data.status !== 'ok' || typeof data.html !== 'string') {
				maskOneComponent(editor, element);
				return null;
			}
			var rendered = settings(editor).rendered || (settings(editor).rendered = {});
			rendered[componentKey(element)] = data.html;
			// Without its slot the component would save its rendered HTML: keep
			// the source placeholder on the element until `GetContent`.
			if (element.getAttribute('data-sycomponent-slot') === null) {
				element.setAttribute('data-sycomponent-slot', slotFor(editor, element.getAttribute('data-sycomponent')));
			}
			element.innerHTML = data.html;
			element.setAttribute('contenteditable', 'false');
			element.classList.add('mceNonEditable');
			return data.html;
		}).catch(function () {
			maskOneComponent(editor, element);
			return null;
		});
	}

	/** Show the source slot of one component while its render is missing. */
	function maskOneComponent(editor, element) {
		var slot = element.getAttribute('data-sycomponent-slot');
		if (slot === null) {
			slot = slotFor(editor, element.getAttribute('data-sycomponent'));
			element.setAttribute('data-sycomponent-slot', slot);
		}
		element.textContent = slot;
		element.setAttribute('contenteditable', 'false');
		element.classList.add('mceNonEditable');
	}

	/**
	 * Insert a component.
	 *
	 * @param {Object}  editor    HugeRTE editor.
	 * @param {string}  component Component class.
	 * @param {string}  args      JSON arguments (`'{}'` for none).
	 * @param {Object}  [anchor]  `{parent, before}` insertion point; defaults to
	 *                            the caret. The insertion menu passes the point
	 *                            under the pointer, so the component lands where
	 *                            the user aimed, even from a menu.
	 */
	function insertComponent(editor, component, args, anchor) {
		var doc = editor.getDoc();
		var element = doc.createElement('div');
		element.setAttribute('data-sycomponent', component);
		if (args && args !== '{}') element.setAttribute('data-sycomponent-args', args);

		var slots = settings(editor).slots || (settings(editor).slots = {});
		var slot = slotFor(editor, component);
		slots[componentKey(element)] = slot;
		element.textContent = slot;

		if (anchor && anchor.parent && anchor.parent.isConnected !== false) {
			// In-place insertion: keep the rendered DOM path, the component is
			// masked by `refreshComponent()` right after.
			releaseFakeSelection(editor, anchor);
			anchor.parent.insertBefore(element, beforeOf(anchor.parent, anchor.before));
			refreshComponent(editor, element);
			return element;
		}

		editor.insertContent(element.outerHTML);

		// The component name contains backslashes, so it cannot go into a CSS
		// selector: compare attribute values instead.
		var nodes = editor.getBody().querySelectorAll('[data-sycomponent]');
		for (var i = nodes.length - 1; i >= 0; i--) {
			if (nodes[i].getAttribute('data-sycomponent') !== component) continue;
			refreshComponent(editor, nodes[i]);
			return nodes[i];
		}
		return null;
	}

	/**
	 * Open the dialog.
	 *
	 * @param {Object}      editor   HugeRTE editor.
	 * @param {Element}     [editing] Component to edit, `null` to insert one.
	 * @param {string}      [wanted]  Component preselected when inserting.
	 * @param {Object}      [anchor]  `{parent, before}` insertion point.
	 */
	function openComponentDialog(editor, editing, wanted, anchor) {
		catalogue(editor).then(function (map) {
			var list = allowlist(editor);
			var start = editing
				? editing.getAttribute('data-sycomponent')
				: (wanted && list.indexOf(String(wanted)) !== -1 ? wanted : list[0]);

			if (!editing && list.indexOf(String(start)) === -1) {
				report(editor, list.length === 0 ? 'Aucun composant autorisé' : 'Composant non autorisé : ' + start);
				return;
			}

			/**
			 * Dialog body for one component.
			 *
			 * HugeRTE renders the body once: switching the component needs a new
			 * spec, which `onChange` hands to `api.redial()`.
			 */
			function specFor(component) {
				var names = list.slice();
				// Editing never hides an existing component, even when the
				// allowlist has moved on since it was inserted.
				if (names.indexOf(String(component)) === -1) names.unshift(String(component));

				var parameters = parametersFor(editor, component, map);
				var unchanged = editing && editing.getAttribute('data-sycomponent') === component;
				var values = unchanged ? parseArgs(editing.getAttribute('data-sycomponent-args')) : null;

				var items = [{
					type: 'selectbox',
					name: 'component',
					label: 'Composant',
					items: names.map(function (name) {
						return {text: labelFor(editor, name, map), value: name};
					})
				}];
				var initialData = {component: component};

				if (parameters === null) {
					items.push({type: 'textarea', name: FIELD + 'json', label: 'Arguments (JSON)'});
					var raw = unchanged ? editing.getAttribute('data-sycomponent-args') : '';
					initialData[FIELD + 'json'] = raw || '{}';
				} else {
					parameters.forEach(function (parameter) {
						items.push(fieldItem(parameter));
						initialData[FIELD + parameter.name] = initialFieldValue(parameter, values);
					});
				}

				return {
					title: editing ? 'Modifier le composant' : 'Insérer un composant',
					size: 'normal',
					body: {type: 'panel', items: items},
					buttons: [
						{type: 'cancel', name: 'cancel', text: 'Annuler'},
						{type: 'submit', name: 'save', text: 'OK', primary: true}
					],
					initialData: initialData,
					onChange: function (api, details) {
						// `details` only carries the field name; the value comes
						// from `getData()`.
						if (!details || details.name !== 'component') return;
						var selected = String(api.getData().component || '');
						if (selected === '' || selected === String(component)) return;
						api.redial(specFor(selected));
					},
					onSubmit: function (api) {
						var data = api.getData();
						var args;

						if (parameters === null) {
							var json = String(data[FIELD + 'json'] || '{}').trim() || '{}';
							try {
								var parsed = JSON.parse(json);
								if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
									report(editor, 'Les arguments doivent être un objet JSON');
									return;
								}
							} catch (error) {
								report(editor, 'Arguments JSON invalides');
								return;
							}
							args = json;
						} else {
							args = readArguments(editor, parameters, data);
							if (args === null) return;
						}

						if (editing) {
							// The class may have changed through the selectbox:
							// the widget keeps its place and takes the new
							// component, its arguments and its source slot.
							var oldKey = componentKey(editing);
							var oldComponent = editing.getAttribute('data-sycomponent');
							editing.setAttribute('data-sycomponent', component);
							if (args === '{}') editing.removeAttribute('data-sycomponent-args');
							else editing.setAttribute('data-sycomponent-args', args);

							var slots = settings(editor).slots || (settings(editor).slots = {});
							var newKey = componentKey(editing);
							var rendered = settings(editor).rendered || (settings(editor).rendered = {});
							if (typeof slots[newKey] === 'undefined') {
								slots[newKey] = oldComponent === component && typeof slots[oldKey] === 'string'
									? slots[oldKey]
									: slotFor(editor, component);
							}
							// A new class means a new source slot: the saved HTML
							// must not keep the previous `{SLOT}`.
							editing.setAttribute('data-sycomponent-slot', slots[newKey]);
							// The arguments are the identity of the render: drop
							// the stale one instead of keeping a copy per set.
							if (oldKey !== newKey) delete rendered[oldKey];
							refreshComponent(editor, editing);
						} else {
							insertComponent(editor, component, args, anchor);
						}
						api.close();
					}
				};
			}

			editor.windowManager.open(specFor(start));
		});
	}

	/* ---------------------------------------------------------------------
	 * `<div>` wrapper (CKEditor's `CreateDiv`, absent from HugeRTE)
	 *
	 * Article and Place toolbars list `CreateDiv`; HugeRTE has no equivalent,
	 * so the button wraps the selection in a `div` and offers a Bootstrap
	 * class field. It is registered by this plugin, loaded as soon as a
	 * consumer lists `creatediv` in `extra-plugins`.
	 * ------------------------------------------------------------------ */

	function escapeAttribute(value) {
		return String(value).replace(/[&"<>]/g, function (character) {
			return {'&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;'}[character];
		});
	}

	/**
	 * Wrap the selection in a `<div>`, or replace `target` when the insertion
	 * menu already reserved the block at the aimed position.
	 */
	function wrapInDiv(editor, classes, target) {
		if (target && target.parentNode) {
			var doc = editor.getDoc();
			var wrapper = doc.createElement('div');
			if (classes !== '') wrapper.className = classes;
			wrapper.appendChild(doc.createElement('br'));
			var replace = function () {
				target.parentNode.insertBefore(wrapper, target);
				target.parentNode.removeChild(target);
			};
			if (editor.undoManager && typeof editor.undoManager.transact === 'function') editor.undoManager.transact(replace);
			else replace();
			focusBlock(editor, wrapper);
			return;
		}

		var inner = '';
		if (editor.selection && typeof editor.selection.getContent === 'function') {
			inner = editor.selection.getContent({format: 'html'}) || '';
		}
		if (inner === '') inner = '<p><br></p>';

		var html = '<div' + (classes === '' ? '' : ' class="' + escapeAttribute(classes) + '"') + '>'
			+ inner + '</div>';
		var run = function () {
			editor.insertContent(html);
		};
		if (editor.undoManager && typeof editor.undoManager.transact === 'function') editor.undoManager.transact(run);
		else run();
	}

	function openDivDialog(editor, target) {
		editor.windowManager.open({
			title: 'Insérer un bloc div',
			size: 'normal',
			body: {
				type: 'panel',
				items: [
					{type: 'input', name: 'classes', label: 'Classes CSS'},
					{
						type: 'htmlpanel',
						html: '<p>Une classe par espace. Bootstrap : <code>row</code>, <code>col-md-6</code>, '
							+ '<code>alert alert-info</code>, <code>card p-3</code>.</p>'
					}
				]
			},
			buttons: [
				{type: 'cancel', name: 'cancel', text: 'Annuler'},
				{type: 'submit', name: 'save', text: 'Insérer', primary: true}
			],
			initialData: {classes: ''},
			onSubmit: function (api) {
				wrapInDiv(editor, String(api.getData().classes || '').trim(), target);
				api.close();
			}
		});
	}

	function registerDiv(editor) {
		var registry = editor.ui && editor.ui.registry;
		if (!registry || typeof registry.addButton !== 'function') return;

		registry.addButton('creatediv', {
			text: 'Div',
			tooltip: 'Envelopper la sélection dans un div',
			onAction: function () {
				openDivDialog(editor);
			}
		});
	}

	/* ---------------------------------------------------------------------
	 * Spacing (margins and paddings)
	 *
	 * `style_formats` is read by the theme, but HugeRTE 1.0.15 has no
	 * `styles` plugin (its URL answers 404) and therefore no toolbar entry:
	 * the Formats menu only exists through the menubar, which every consumer
	 * here disables. The dialog is ours, and it works on an image too.
	 *
	 * One property (margin above, padding below, centring...) and one scale
	 * per pass. Every class the option manages is rewritten at once, inside
	 * one undo level, so `mb-2` never stacks with `mb-4`.
	 * ------------------------------------------------------------------ */

	/** Bootstrap 5 spacing, used when `sy.spacing` is a bare `true`. */
	var SPACING_DEFAULT = {
		scales: ['0', '1', '2', '3', '4', '5'],
		groups: [
			{title: 'Marge au-dessus', prefix: 'mt'},
			{title: 'Marge en dessous', prefix: 'mb'},
			{title: 'Marge à gauche', prefix: 'ms'},
			{title: 'Marge à droite', prefix: 'me'},
			{title: 'Marge gauche/droite', prefix: 'mx'},
			{title: 'Marge haut/bas', prefix: 'my'},
			{title: 'Marge sur tous les côtés', prefix: 'm'},
			{title: 'Padding sur tous les côtés', prefix: 'p'},
			{title: 'Padding au-dessus', prefix: 'pt'},
			{title: 'Padding en dessous', prefix: 'pb'},
			{title: 'Padding gauche/droite', prefix: 'px'},
			{title: 'Padding haut/bas', prefix: 'py'},
			{title: 'Centrer horizontalement', 'class': 'mx-auto'},
			{title: 'Pousser à droite', 'class': 'ms-auto'},
			{title: 'Pousser à gauche', 'class': 'me-auto'}
		]
	};

	var SPACING_SELECTOR = INSERT_SELECTOR + ',img';

	/** `{scales, groups}` from `sy.spacing`, `null` when disabled. */
	function spacingOption(editor) {
		var value = settings(editor).spacing;
		if (value === true) return SPACING_DEFAULT;
		if (!value || typeof value !== 'object') return null;
		var groups = Array.isArray(value.groups) ? value.groups : SPACING_DEFAULT.groups;
		var scales = Array.isArray(value.scales) && value.scales.length > 0 ? value.scales : SPACING_DEFAULT.scales;
		if (groups.length === 0) return null;
		return {scales: scales, groups: groups};
	}

	/**
	 * The element a spacing change applies to.
	 *
	 * An image wins over its paragraph (a margin on the wrapper moves the
	 * text, not the picture), then the framed block, then the block around
	 * the caret. `data-sylock` islands are skipped: their attributes are
	 * snapshotted and restored on save, so a class added there would not
	 * survive the round trip.
	 */
	function spacingTarget(editor) {
		var body = editor.getBody();
		if (!body) return null;
		var node = editor.selection && typeof editor.selection.getNode === 'function' ? editor.selection.getNode() : null;
		var image = node ? (node.nodeName === 'IMG' ? node : editor.dom.getParent(node, 'img', body)) : null;
		if (image && body.contains(image) && !image.closest('[data-sylock]')) return image;

		var api = editor.__syInsertLine;
		var framed = api && typeof api.block === 'function' ? api.block() : null;
		if (framed && framed !== body && body.contains(framed) && !framed.closest('[data-sylock]')) return framed;
		if (!node) return null;
		if (node.nodeType !== 1) node = node.parentNode;
		if (!node || node.nodeType !== 1 || !body.contains(node) || node === body) return null;
		var block = editor.dom.getParent(node, SPACING_SELECTOR, body);
		if (!block || block === body || block.closest('[data-sylock]')) return null;
		return block;
	}

	/** Every class the option owns: replaced, never appended. */
	function spacingManaged(option) {
		var managed = {};
		option.groups.forEach(function (group) {
			if (typeof group['class'] === 'string' && group['class'] !== '') {
				group['class'].split(/\s+/).forEach(function (name) { if (name) managed[name] = true; });
				return;
			}
			if (typeof group.prefix !== 'string' || group.prefix === '') return;
			option.scales.forEach(function (scale) { managed[group.prefix + '-' + scale] = true; });
		});
		return managed;
	}

	function classesOf(element) {
		var value = element && element.getAttribute ? element.getAttribute('class') : '';
		return String(value || '').split(/\s+/).filter(Boolean);
	}

	/** Current `{group, scale}` of `element`, from the classes it carries. */
	function spacingCurrent(element, option) {
		var classes = classesOf(element);
		var found = {group: '', scale: ''};
		option.groups.forEach(function (group, index) {
			if (found.group !== '') return;
			if (typeof group['class'] === 'string' && group['class'] !== '') {
				var wanted = group['class'].split(/\s+/).filter(Boolean);
				var has = wanted.every(function (name) { return classes.indexOf(name) >= 0; });
				if (has) found = {group: String(index), scale: ''};
				return;
			}
			if (typeof group.prefix !== 'string' || group.prefix === '') return;
			option.scales.forEach(function (scale) {
				if (found.group !== '') return;
				if (classes.indexOf(group.prefix + '-' + scale) >= 0) found = {group: String(index), scale: String(scale)};
			});
		});
		return found;
	}

	/**
	 * Rewrite the spacing classes of `element`.
	 *
	 * `group` is an index in `option.groups` (the empty string means "no
	 * spacing at all"), `scale` one entry of `option.scales` — ignored by a
	 * group that carries a fixed class.
	 */
	function applySpacing(editor, element, option, group, scale) {
		if (!element || !element.getAttribute) return;
		var managed = spacingManaged(option);
		var index = parseInt(group, 10);
		var chosen = isNaN(index) ? null : option.groups[index];
		var classes = classesOf(element).filter(function (name) { return !managed[name]; });

		if (chosen) {
			if (typeof chosen['class'] === 'string' && chosen['class'] !== '') {
				chosen['class'].split(/\s+/).filter(Boolean).forEach(function (name) { classes.push(name); });
			} else if (typeof chosen.prefix === 'string' && chosen.prefix !== '' && String(scale) !== '') {
				classes.push(chosen.prefix + '-' + scale);
			}
		}

		var run = function () {
			if (classes.length === 0) element.removeAttribute('class');
			else element.setAttribute('class', classes.join(' '));
		};
		if (editor.undoManager && typeof editor.undoManager.transact === 'function') editor.undoManager.transact(run);
		else run();
		emit(editor, 'change');
	}

	function spacingNotice(editor, text) {
		if (!editor.notificationManager || typeof editor.notificationManager.open !== 'function') return;
		editor.notificationManager.open({text: text, type: 'info', timeout: 2500});
	}

	function openSpacingDialog(editor, element) {
		var option = spacingOption(editor);
		if (!option) return;
		if (!element) {
			spacingNotice(editor, 'Sélectionnez un bloc ou une image.');
			return;
		}

		var current = spacingCurrent(element, option);
		var groupItems = [{text: 'Aucun espacement', value: ''}];
		option.groups.forEach(function (group, index) {
			groupItems.push({text: group.title, value: String(index)});
		});
		var scaleItems = [{text: 'Aucun', value: ''}];
		option.scales.forEach(function (scale) {
			scaleItems.push({text: String(scale), value: String(scale)});
		});

		editor.windowManager.open({
			title: 'Espacement',
			size: 'normal',
			body: {
				type: 'panel',
				items: [
					{type: 'listbox', name: 'group', label: 'Espacement', items: groupItems},
					{type: 'listbox', name: 'scale', label: 'Valeur', items: scaleItems},
					{
						type: 'htmlpanel',
						html: '<p>Marges et paddings Bootstrap : la valeur est ignorée par les entrées '
							+ '« Centrer » et « Pousser », qui posent une classe fixe. '
							+ 'Les classes d\'espacement déjà posées sont remplacées.</p>'
					}
				]
			},
			buttons: [
				{type: 'cancel', name: 'cancel', text: 'Annuler'},
				{type: 'submit', name: 'save', text: 'Appliquer', primary: true}
			],
			initialData: current,
			onSubmit: function (api) {
				var data = api.getData();
				applySpacing(editor, element, option, data.group, data.scale);
				api.close();
			}
		});
	}

	function registerSpacing(editor, sy) {
		if (!spacingOption(editor)) return;
		var registry = editor.ui && editor.ui.registry;
		if (!registry || typeof registry.addButton !== 'function') return;

		var button = {
			tooltip: 'Espacement',
			onAction: function () {
				openSpacingDialog(editor, spacingTarget(editor));
			}
		};
		if (typeof registry.addIcon === 'function') button.icon = 'resize';
		else button.text = 'Espacement';
		registry.addButton('syspacing', button);

		// An image keeps the native context menu (link, image options…): the
		// entry is *added* to it. The button alone cannot tell the picture
		// from the paragraph holding it.
		if (typeof registry.addContextMenu === 'function') {
			registry.addContextMenu('syspacing', {
				update: function (element) {
					var body = editor.getBody();
					if (!element || element.nodeType !== 1 || !body || !body.contains(element)) return [];
					var image = element.nodeName === 'IMG' ? element : editor.dom.getParent(element, 'img', body);
					if (!image) return [];
					return [{
						type: 'item',
						text: 'Espacement de l\'image…',
						icon: 'resize',
						onAction: function () {
							openSpacingDialog(editor, image);
						}
					}];
				}
			});
		}
	}

	/* ---------------------------------------------------------------------
	 * Plugin
	 * ------------------------------------------------------------------ */

	function initialize(editor) {
		var sy = settings(editor);

		function mask() {
			var body = editor.getBody();
			if (!body) return;
			// Locked blocks first: they are opaque, nothing else may rewrite them.
			restoreLocks(editor, body);
			if (sy.components && sy.components.enabled !== false) maskComponents(editor, body, sy);
			maskTranslations(editor, body, sy);
			lockTranslations(body);
			storeAttributes(body);
			lockHtmlBlocks(body);
		}

		// A locked block never reaches the parser nor the serializer.
		editor.on('BeforeSetContent', function (event) {
			if (!event || typeof event.content !== 'string') return;
			event.content = swapLocksForCarriers(editor, event.content);
		});

		editor.on('SetContent', mask);

		editor.on('BeforeGetContent', function () {
			editor.__syDetachedLocks = detachLocks(editor, editor.getBody());
		});
		// Reused by the snippet insertion: a template can bring a component or
		// a `data-sylock` block.
		editor.__syMask = mask;
		// The body and the document only exist once the editor is initialized:
		// the context menu cannot be installed from the plugin initializer.
		var menuInstalled = false;
		editor.on('init', function () {
			if (!menuInstalled) {
				menuInstalled = true;
				installContextMenu(editor);
				// The ghost block needs the body and the document of the
				// editor: it cannot be attached from the plugin initializer.
				if (insertLineEnabled(editor)) {
					installInsertLine(editor);
					// Enter on a locked component adds the block the author
					// expects, in place of the ArrowRight + Enter detour.
					installInsertKeys(editor);
				}
			}
			mask();
		});

		editor.on('GetContent', function (event) {
			var detached = editor.__syDetachedLocks;
			editor.__syDetachedLocks = null;
		
			reattachLocks(detached);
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

			event.content = expandLocks(editor, root.innerHTML);
		});

		registerDiv(editor);
		registerSpacing(editor, sy);
		registerComponents(editor, sy);
		registerTranslation(editor, sy);
		registerTemplates(editor);
	}

	window.hugerte.PluginManager.add('syplugins', initialize);
})();
