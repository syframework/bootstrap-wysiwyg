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

	function lockHtmlBlocks(root) {
		Array.prototype.forEach.call(root.querySelectorAll('[data-sylock="html"]'), function (node) {
			lockNonEditable(node);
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

	function styleMenu(menu, items) {
		menu.style.cssText = 'position:fixed;z-index:2147483000;min-width:190px;padding:0 4px;margin:0;'
			+ 'background:#fff;border:1px solid rgba(0,0,0,0);border-radius:6px;'
			+ 'box-shadow:0 0 2px rgba(34,47,62,.2),0 4px 8px rgba(34,47,62,.15);'
			+ 'font:400 14px/24px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Oxygen-Sans,Ubuntu,Cantarell,"Helvetica Neue",sans-serif;'
			+ 'display:block;list-style:none;color:#222';
		items.forEach(function (button) {
			button.style.cssText = 'display:flex;align-items:center;gap:8px;width:100%;padding:4px 8px;'
				+ 'border:0;border-radius:3px;background:transparent;text-align:left;cursor:pointer;'
				+ 'font:inherit;color:' + (button.dataset.danger === '1' ? '#a61b29' : 'inherit');
			button.addEventListener('mouseenter', function () {
				button.style.background = button.dataset.danger === '1' ? '#fbe9eb' : '#f0f0f0';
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
		styleMenu(menu, buttons);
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
					openMenu(editor, rect.right - 8, rect.bottom + 4, insertEntries(editor, afterAnchor(component)));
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
	 * Insert line: ghost block in the flow (CKEditor's magicline)
	 *
	 * No HugeRTE option provides it. While the pointer aims at an empty band
	 * between two blocks — or after the last one, which is the only way to add
	 * a block below a trailing component — a placeholder is inserted **in the
	 * flow**, pushing the next blocks down, so the preview is faithful.
	 *
	 * Clicking it inserts a block and puts the caret inside; the `chevron`
	 * opens the same insertion menu as the component context menu (paragraph,
	 * component, image, table, div), so the wanted block is inserted at the
	 * aimed position instead of through the toolbar afterwards.
	 *
	 * The ghost is `contenteditable=false` and `data-mce-bogus`: it never
	 * reaches `getContent()`.
	 * ------------------------------------------------------------------ */

	var INSERT_STYLE_ID = 'sy-insert-style';
	var INSERT_GHOST_CLASS = 'sy-insert-ph';
	var INSERT_SELECTOR = 'p,div,h1,h2,h3,h4,h5,h6,ul,ol,table,blockquote,figure,pre';
	var INSERT_CONTAINERS = 'div,section,article,main,td,li,blockquote,figure,body';
	var INSERT_MIN_GAP = 2;        // empty band (px) before offering an insertion
	var INSERT_EDGE_TOLERANCE = 6; // accept a point a few px away from the band
	var INSERT_EDGE_BAND = 28;     // band above the first / below the last block
	var INSERT_HIDE_DELAY = 180;
	// Phrasing parents: inserting a block there would break the structure.
	var INSERT_PHRASING = /^(P|H[1-6]|A|SPAN|LI|TD|TH|DT|DD|FIGCAPTION|PRE|BUTTON|LABEL|SUMMARY)$/;
	// Subtrees never used as a boundary.
	var INSERT_BLOCKED = '[data-sycomponent],[data-sylock="html"],span.sytranslate';
	// Component chrome: a child block there is not a boundary.
	var INSERT_CHROME = '.accordion-header,.card-header,.card-footer,nav,thead,tbody,tfoot,tr,.tox';
	// Opaque containers: no boundary between their children, nor at their end.
	var INSERT_OPAQUE = '.accordion,.accordion-item,.card,.list-group,.carousel,.table-responsive,.modal,.offcanvas,.dropdown-menu,.nav';

	var INSERT_CSS = '.sy-insert-ph{display:flex;align-items:center;gap:.5rem;box-sizing:border-box;'
		+ 'margin:.4rem 0;padding:.25rem .6rem;border:2px dashed rgba(99,102,241,.55);border-radius:.5rem;'
		+ 'background:repeating-linear-gradient(135deg,rgba(99,102,241,.07) 0 8px,rgba(99,102,241,.02) 8px 16px);'
		+ 'cursor:pointer;user-select:none;box-shadow:0 0 0 3px rgba(99,102,241,.06)}'
		+ '.sy-insert-ph:hover{border-color:rgba(79,70,229,.85);'
		+ 'background:repeating-linear-gradient(135deg,rgba(99,102,241,.13) 0 8px,rgba(99,102,241,.04) 8px 16px)}'
		+ '.sy-insert-ph-plus{flex:none;width:24px;height:24px;display:inline-flex;align-items:center;'
		+ 'justify-content:center;border-radius:50%;background:#6366f1;color:#fff;'
		+ 'font:700 15px/1 system-ui,sans-serif;box-shadow:0 1px 4px rgba(49,46,129,.28)}'
		+ '.sy-insert-ph-label{font:700 .8rem/1 system-ui,sans-serif;color:#4338ca;'
		+ 'background:rgba(255,255,255,.95);padding:.24rem .55rem;border-radius:999px;white-space:nowrap}'
		+ '.sy-insert-ph-hint{font:.72rem/1 system-ui,sans-serif;color:#4f46e5;'
		+ 'background:rgba(255,255,255,.85);padding:.22rem .5rem;border-radius:999px;'
		+ 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
		+ '.sy-insert-ph-hint:empty{display:none}'
		+ '.sy-insert-ph-more{flex:none;margin-left:auto;padding:3px 7px;cursor:pointer;'
		+ 'border:1px solid rgba(99,102,241,.5);border-radius:.4rem;background:#fff;color:#4338ca;'
		+ 'font:700 12px/1 system-ui,sans-serif}'
		+ '.sy-insert-ph-more:hover{background:#eef2ff}'
		+ '.sy-insert-frame{position:fixed;z-index:1599;display:none;pointer-events:none;'
		+ 'border:1px dashed rgba(99,102,241,.4);border-radius:.4rem;box-shadow:0 0 0 3px rgba(99,102,241,.05)}';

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

		// `anchor.before` may be the ghost or a HugeRTE helper: it can leave the
		// DOM at any moment, so only trust a node that still has this parent.
		var before = anchor.before;
		while (before && before.nodeType === 1 && before.closest && before.closest('[data-mce-bogus]')) {
			before = before.nextSibling;
		}
		if (before && before.parentNode !== anchor.parent) before = null;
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

	function insertStyle(editor) {
		var doc = editor.getDoc();
		if (!doc || !doc.head || doc.getElementById(INSERT_STYLE_ID)) return;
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
	function insertEntries(editor, anchor) {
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
				var node = insertBlockAt(editor, anchor, 'p');
				if (node) editor.execCommand('mceImage');
			}
		});
		entries.push({
			label: 'Tableau…',
			icon: 'table',
			run: function () {
				var node = insertBlockAt(editor, anchor, 'p');
				if (node) editor.execCommand('mceInsertTable');
			}
		});
		entries.push({
			label: 'Div…',
			icon: 'plus',
			run: function () {
				var node = insertBlockAt(editor, anchor, 'p');
				if (node) openDivDialog(editor, node);
			}
		});
		return entries;
	}

	/** Human readable name of a block, used by the ghost hint. */
	function blockLabel(element) {
		if (!element) return 'contenu';
		if (element.getAttribute && element.getAttribute('data-sycomponent')) {
			return 'composant « ' + element.getAttribute('data-sycomponent') + ' »';
		}
		if (element.getAttribute && element.getAttribute('data-sylock') === 'html') return 'bloc verrouillé';
		var name = (element.tagName || 'div').toLowerCase();
		if (name === 'p') return 'paragraphe';
		if (/^h[1-6]$/.test(name)) return 'titre ' + name;
		if (name === 'ul' || name === 'ol') return 'liste';
		if (name === 'table') return 'tableau';
		if (name === 'blockquote') return 'citation';
		if (name === 'figure') return 'figure';
		if (name === 'pre') return 'code';
		return 'section';
	}

	function containerLabel(element, root) {
		if (!element || element === root) return 'le contenu';
		if (element.id) return '#' + element.id;
		var cls = (element.getAttribute('class') || '').split(/\s+/).filter(Boolean)[0];
		return cls ? '.' + cls : (element.tagName || 'div').toLowerCase();
	}

	/**
	 * Attach the ghost block to one editor: gap detection, preview, insertion.
	 *
	 * @returns {{hide: Function, gaps: Function, gapAt: Function, placeholder: Element}}
	 */
	function installInsertLine(editor) {
		var doc = editor.getDoc();
		var root = editor.getBody();
		if (!doc || !root) return null;
		insertStyle(editor);

		var frame = doc.createElement('div');
		frame.className = 'sy-insert-frame';
		frame.setAttribute('contenteditable', 'false');
		frame.setAttribute('data-mce-bogus', 'all');
		doc.body.appendChild(frame);

		var ghost = doc.createElement('div');
		ghost.className = INSERT_GHOST_CLASS;
		ghost.setAttribute('contenteditable', 'false');
		ghost.setAttribute('data-mce-bogus', 'all');
		ghost.setAttribute('draggable', 'false');
		ghost.innerHTML = '<span class="sy-insert-ph-plus" aria-hidden="true">+</span>'
			+ '<span class="sy-insert-ph-label">Nouveau bloc</span>'
			+ '<span class="sy-insert-ph-hint"></span>'
			+ '<button type="button" class="sy-insert-ph-more" aria-label="Choisir le type de bloc">▾</button>';

		var hint = ghost.querySelector('.sy-insert-ph-hint');
		var more = ghost.querySelector('.sy-insert-ph-more');
		var anchor = null;
		var hideTimer = null;

		function detach() {
			if (!ghost.parentNode) return;
			var run = function () {
				ghost.parentNode.removeChild(ghost);
			};
			if (editor.undoManager && typeof editor.undoManager.ignore === 'function') editor.undoManager.ignore(run);
			else run();
		}

		function hide() {
			clearTimeout(hideTimer);
			detach();
			frame.style.display = 'none';
			anchor = null;
		}

		function scheduleHide() {
			clearTimeout(hideTimer);
			hideTimer = setTimeout(hide, INSERT_HIDE_DELAY);
		}

		function cancelHide() {
			clearTimeout(hideTimer);
		}

		function visible(element) {
			var rect = element.getBoundingClientRect();
			if (!rect.width && !rect.height) return false;
			var style = doc.defaultView.getComputedStyle(element);
			return style.display !== 'none' && style.visibility !== 'hidden';
		}

		function depthOf(element) {
			var depth = 0;
			while (element && element !== root) {
				depth++;
				element = element.parentElement;
			}
			return depth;
		}

		function isBlock(element) {
			return element && element.nodeType === 1 && element !== ghost && element.matches
				&& !(element.closest && element.closest('[data-mce-bogus]'))
				&& element.matches(INSERT_SELECTOR) && visible(element);
		}

		function canInsertAround(element) {
			var parent = element.parentElement;
			if (!parent || parent === root) return true;
			if (INSERT_PHRASING.test(parent.tagName)) return false;
			if (parent.closest && parent.closest(INSERT_BLOCKED)) return false;
			if (element.closest && element.closest(INSERT_CHROME)) return false;
			return true;
		}

		function paddingOf(element, side) {
			var style = doc.defaultView.getComputedStyle(element);
			return parseFloat(style['padding' + side] || '0') || 0;
		}

		/** Empty bands where a block may be inserted, deepest first. */
		function collectGaps() {
			var containers = [root];
			Array.prototype.forEach.call(root.querySelectorAll(INSERT_CONTAINERS), function (element) {
				if (element !== ghost) containers.push(element);
			});

			var gaps = [];

			containers.forEach(function (container) {
				// Opaque when the container or its direct parent is: `.accordion-body`
				// stays editable, `.accordion-item` does not.
				if (container !== root && container.matches && (
					container.matches(INSERT_OPAQUE)
					|| (container.parentElement && container.parentElement.matches && container.parentElement.matches(INSERT_OPAQUE))
				)) return;
				var children = Array.prototype.filter.call(container.children, function (element) {
					return isBlock(element);
				});
				if (!children.length) return;

				var box = container.getBoundingClientRect();
				var firstTop = children[0].getBoundingClientRect().top;
				var lastBottom = children[children.length - 1].getBoundingClientRect().bottom;
				// Edge band: offer an insertion zone above the first and below the last
				// block even without a margin, otherwise a trailing component can never
				// be followed by a new block.
				var top = Math.max(box.top + paddingOf(container, 'Top'), firstTop - INSERT_EDGE_BAND);
				var bottom = Math.min(
					Math.max(box.bottom - paddingOf(container, 'Bottom'), lastBottom + INSERT_EDGE_BAND),
					lastBottom + INSERT_EDGE_BAND * 2
				);

				children.forEach(function (child, index) {
					var rect = child.getBoundingClientRect();
					var prev = children[index - 1] || null;

					if (!canInsertAround(child)) {
						top = rect.bottom;
						return;
					}

					if (rect.top - top >= INSERT_MIN_GAP) {
						gaps.push({
							top: top,
							bottom: rect.top,
							left: rect.left,
							right: rect.right,
							prev: prev && canInsertAround(prev) ? prev : null,
							next: child,
							depth: depthOf(child)
						});
					}
					top = rect.bottom;
				});

				var last = children[children.length - 1];
				if (canInsertAround(last) && bottom - top >= INSERT_MIN_GAP) {
					gaps.push({
						top: top,
						bottom: bottom,
						left: last.getBoundingClientRect().left,
						right: last.getBoundingClientRect().right,
						prev: last,
						next: null,
						depth: depthOf(last)
					});
				}
			});

			return gaps;
		}

		/**
		 * Gap that appends at the end of the content (outermost `next === null`).
		 *
		 * A layout container such as a Bootstrap `.row > .col` exposes its own
		 * end band inside the row: below the last block of the page the author
		 * means "after everything", not "inside the last column".
		 */
		function endGap(gaps) {
			var best = null;
			gaps.forEach(function (gap) {
				if (gap.next !== null) return;
				if (!best || gap.depth < best.depth) best = gap;
			});
			return best;
		}

		function covers(gap, event) {
			return event.clientX >= gap.left - 8 && event.clientX <= gap.right + 8
				&& event.clientY >= gap.top - INSERT_EDGE_TOLERANCE
				&& event.clientY <= gap.bottom + INSERT_EDGE_TOLERANCE;
		}

		function gapAt(event) {
			var gaps = collectGaps();
			// Below the last block the author means "after everything": the end
			// band wins over the nested ones. The reference comes from the gap
			// itself, not from `root.lastChild` — HugeRTE leaves markers such as
			// `.mce-visual-caret` in the body.
			var tail = endGap(gaps);
			if (tail && tail.prev && covers(tail, event)
				&& event.clientY >= tail.prev.getBoundingClientRect().bottom - 2) return tail;

			var best = null;
			gaps.forEach(function (gap) {
				if (!covers(gap, event)) return;
				if (!best) {
					best = gap;
					return;
				}
				// The most local (deepest) band wins, then the thinnest one.
				if (gap.depth > best.depth) {
					best = gap;
					return;
				}
				if (gap.depth === best.depth && (gap.bottom - gap.top) < (best.bottom - best.top)) best = gap;
			});
			return best;
		}

		function paintFrame(container) {
			if (!container) {
				frame.style.display = 'none';
				return;
			}
			var box = container.getBoundingClientRect();
			frame.style.display = 'block';
			frame.style.top = Math.round(box.top) + 'px';
			frame.style.left = Math.round(box.left) + 'px';
			frame.style.width = Math.round(box.width) + 'px';
			frame.style.height = Math.round(box.height) + 'px';
		}

		function showPreview(gap) {
			anchor = gap;
			ghost.style.height = Math.max(34, Math.min(44, Math.round(Math.min(gap.bottom - gap.top, 44)))) + 'px';

			var reference = gap.next || gap.prev;
			var container = reference ? reference.parentElement : null;
			var alreadyThere = ghost.parentNode && (
				gap.next ? ghost.nextSibling === gap.next : ghost.previousSibling === gap.prev
			);

			if (!alreadyThere) {
				var run = function () {
					if (gap.next) gap.next.parentNode.insertBefore(ghost, gap.next);
					else if (gap.prev) gap.prev.parentNode.insertBefore(ghost, gap.prev.nextSibling);
				};
				if (editor.undoManager && typeof editor.undoManager.ignore === 'function') editor.undoManager.ignore(run);
				else run();
			}

			hint.textContent = (gap.next ? 'avant ' : 'après ') + blockLabel(reference)
				+ ' · dans ' + containerLabel(container, root);
			paintFrame(container);
		}

		function inGhost(event) {
			if (!ghost.parentNode) return false;
			var box = ghost.getBoundingClientRect();
			return event.clientX >= box.left - 2 && event.clientX <= box.right + 2
				&& event.clientY >= box.top - 2 && event.clientY <= box.bottom + 2;
		}

		/** Insertion point of the current gap. */
		function currentAnchor() {
			if (!anchor) return null;
			if (anchor.next) return beforeAnchor(anchor.next);
			return afterAnchor(anchor.prev);
		}

		function insertParagraph() {
			var point = currentAnchor();
			if (!point) return;
			// Insert while the ghost is still attached: it may be the node the
			// block is inserted before, and `hide()` removes it.
			insertBlockAt(editor, point, 'p');
			hide();
		}

		// The last insertion band lies **below** the editable element: listening
		// on `root` only would never see it. The gap geometry keeps the ghost
		// inside the text column, so a document listener is safe.
		var lastMove = 0;

		function onMove(event) {
			cancelHide();
			if (event.buttons) {
				hide();
				return;
			}
			if (editor.mode && typeof editor.mode.get === 'function' && editor.mode.get() !== 'design') {
				hide();
				return;
			}
			if (doc.querySelector('.tox-dialog')) {
				hide();
				return;
			}
			if (inGhost(event)) return;

			var now = Date.now();
			if (now - lastMove < 40) return;
			lastMove = now;

			var gap = gapAt(event);
			if (!gap) {
				scheduleHide();
				return;
			}
			if (!anchor || anchor.next !== gap.next || anchor.prev !== gap.prev) showPreview(gap);
		}

		function onRootLeave(event) {
			if (event.relatedTarget && ghost.contains(event.relatedTarget)) return;
			scheduleHide();
		}

		function onScroll() {
			if (!anchor) return;
			var reference = anchor.next || anchor.prev;
			if (reference && reference.parentElement) paintFrame(reference.parentElement);
		}

		function onMouseDown(event) {
			if (!ghost.contains(event.target)) hide();
		}

		function onDocumentMouseUp(event) {
			if (!ghost.contains(event.target)) hide();
		}

		doc.addEventListener('mousemove', onMove);
		if (doc.documentElement) doc.documentElement.addEventListener('mouseleave', onRootLeave);
		root.addEventListener('mousedown', onMouseDown, true);
		doc.addEventListener('scroll', onScroll, true);
		doc.addEventListener('mouseup', onDocumentMouseUp, true);
		doc.addEventListener('dragstart', hide, true);
		doc.addEventListener('drop', hide, true);
		doc.addEventListener('dragend', hide, true);

		ghost.addEventListener('mouseenter', cancelHide);
		ghost.addEventListener('mouseleave', scheduleHide);
		ghost.addEventListener('mousedown', function (event) {
			// Never let the ghost take the caret: the click inserts the block.
			event.preventDefault();
			event.stopPropagation();
		});
		ghost.addEventListener('click', function (event) {
			event.preventDefault();
			event.stopPropagation();
			if (more.contains(event.target)) {
				var point = currentAnchor();
				if (!point) return;
				var box = more.getBoundingClientRect();
				openMenu(editor, Math.round(box.left), Math.round(box.bottom + 4), insertEntries(editor, point));
				return;
			}
			insertParagraph();
		});

		editor.on('remove', function () {
			doc.removeEventListener('mousemove', onMove);
			if (doc.documentElement) doc.documentElement.removeEventListener('mouseleave', onRootLeave);
			root.removeEventListener('mousedown', onMouseDown, true);
			doc.removeEventListener('scroll', onScroll, true);
			doc.removeEventListener('mouseup', onDocumentMouseUp, true);
			doc.removeEventListener('dragstart', hide, true);
			doc.removeEventListener('drop', hide, true);
			doc.removeEventListener('dragend', hide, true);
			hide();
			if (frame.parentNode) frame.parentNode.removeChild(frame);
		});

		var api = {
			hide: hide,
			gaps: collectGaps,
			gapAt: gapAt,
			placeholder: ghost,
			insertAt: function (point) {
				return insertBlockAt(editor, point, 'p');
			},
			entries: function (point) {
				return insertEntries(editor, point);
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
		if (!sy.translations || typeof sy.translations !== 'object') return;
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
	 * The two paths below mirror `assets/js/plugins/sycomponent.svg` and
	 * `sytranslate.svg` (still used by the CKEditor plugins), drawn in
	 * `currentColor` so the button follows hover and disabled states.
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
			anchor.parent.insertBefore(element, anchor.before || null);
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
	 * Plugin
	 * ------------------------------------------------------------------ */

	function initialize(editor) {
		var sy = settings(editor);

		function mask() {
			var body = editor.getBody();
			if (!body) return;
			if (sy.components && sy.components.enabled !== false) maskComponents(editor, body, sy);
			maskTranslations(editor, body, sy);
			lockTranslations(body);
			storeAttributes(body);
			lockHtmlBlocks(body);
		}

		editor.on('SetContent', mask);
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

		registerDiv(editor);
		registerComponents(editor, sy);
		registerTranslation(editor, sy);
	}

	window.hugerte.PluginManager.add('syplugins', initialize);
})();
