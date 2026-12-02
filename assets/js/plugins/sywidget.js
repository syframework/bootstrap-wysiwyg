/**
 * CKEditor 4 widget preserving server-locked attributes (`data-sylock`).
 *
 * `data-sylock="attributes"` snapshots the element attributes (recursively for
 * nested locked elements) into `data-sylock-attributes` while editing; the
 * downcast restores them, so the editor cannot rewrite a link, a form action or
 * any attribute the CMS owns. `sy/bootstrap-wysiwyg` never interprets the
 * marker itself: the consumer writes it, usually in edit mode only.
 *
 * A locked block also keeps its markup. The ACF (`toHtml`, priority 6) unwraps
 * every element outside `CKEDITOR.dtd` before the widget upcast (priority 8)
 * runs, so a block holding custom markup (`<sl-include>`, a web component, an
 * unknown wrapper) lost it and the widget snapshotted an empty `data.html`.
 * The plugin marks the block with `data-cke-filter="off"` between the parser
 * (priority 5) and the ACF (priority 6): the ACF then skips the block and its
 * descendants. `data-cke-filter` is an editing artefact, never written back.
 */
(function () {
	'use strict';

	/** Attributes owned by the editor, never part of a snapshot nor an output. */
	var ARTEFACTS = {'data-cke-filter': true};

	/** Element attributes minus the editing artefacts. */
	function snapshotAttributes(element) {
		var snapshot = {};
		Object.keys(element.attributes).forEach(function (name) {
			if (ARTEFACTS[name]) return;
			snapshot[name] = element.attributes[name];
		});
		return snapshot;
	}

	function storeAttributes(element) {
		element.attributes['data-sylock-attributes'] = JSON.stringify(snapshotAttributes(element));

		if (typeof element.attributes['data-sylock'] !== 'undefined' && element.attributes['data-sylock'] !== 'attributes') return;

		element.children.forEach(function (child) {
			if (child.type === CKEDITOR.NODE_ELEMENT) {
				storeAttributes(child);
			}
		});
	}

	function restoreAttributes(element) {
		if (typeof element.attributes['data-sylock-attributes'] !== 'undefined') {
			element.attributes = JSON.parse(element.attributes['data-sylock-attributes']);
			delete element.attributes['data-sylock-attributes'];
		}

		element.children.forEach(function (child) {
			if (child.type === CKEDITOR.NODE_ELEMENT) {
				restoreAttributes(child);
			}
		});
	}

	/** `true` when the element carries the lock marker, whatever its value. */
	function locked(element) {
		return element.type === CKEDITOR.NODE_ELEMENT
			&& typeof element.attributes['data-sylock'] !== 'undefined';
	}

	/**
	 * Shield every locked block from the ACF before it runs:
	 * `data-cke-filter="off"` excludes the element and its descendants from
	 * `CKEDITOR.filter`, so their arbitrary markup survives the filter.
	 *
	 * The priority sits between the parser (5) and the ACF (6) — after it, the
	 * custom markup is already unwrapped and cannot be recovered.
	 */
	function protectFromAcl(editor) {
		editor.on('toHtml', function (evt) {
			var fragment = evt.data && evt.data.dataValue;
			if (!fragment || typeof fragment.forEach !== 'function') return;
			fragment.forEach(function (element) {
				if (locked(element)) element.attributes['data-cke-filter'] = 'off';
			}, CKEDITOR.NODE_ELEMENT, true);
		}, null, null, 5.5);
	}

	/**
	 * Strip the ACF marker from the output. The widget downcast already rebuilds
	 * its element from a clean snapshot; this covers a locked block nested in
	 * another widget (sycomponent), which keeps its element untouched. The
	 * priority runs after the outgoing ACF (11) and before the widget downcast
	 * (13), so no downcast can reintroduce the attribute.
	 */
	function stripFilterMarker(editor) {
		editor.on('toDataFormat', function (evt) {
			var fragment = evt.data && evt.data.dataValue;
			if (!fragment || typeof fragment.forEach !== 'function') return;
			fragment.forEach(function (element) {
				if (locked(element)) delete element.attributes['data-cke-filter'];
			}, CKEDITOR.NODE_ELEMENT, true);
		}, null, null, 12);
	}

	CKEDITOR.plugins.add('sywidget', {
		requires: 'widget',

		init: function (editor) {
			protectFromAcl(editor);
			stripFilterMarker(editor);

			editor.widgets.add('sywidget', {
				upcast: function (element, data) {
					if (typeof element.attributes['data-sylock'] !== 'undefined') {
						if (element.attributes['data-sylock'] === 'attributes') {
							storeAttributes(element);
						} else {
							data.html = element.getHtml();
							data.attributes = snapshotAttributes(element);
						}
						return true;
					}
					return false;
				},

				downcast: function (element) {
					if (typeof element.attributes['data-sylock-attributes'] !== 'undefined' && element.attributes['data-sylock'] === 'attributes') {
						if (this.editables.content) {
							element.setHtml(this.editables.content.getData());
						}
						restoreAttributes(element);
						var res = new CKEDITOR.htmlParser.element(element.name, element.attributes);
						res.setHtml(element.getHtml());
					} else {
						var html = this.data.html;
						var res = new CKEDITOR.htmlParser.element(element.name, this.data.attributes);
						res.setHtml(html);
					}
					return res;
				},

				editables: {
					content: '[data-sylock="attributes"]'
				}
			});
		}
	});
})();
