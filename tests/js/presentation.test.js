/**
 * Presentation options (Lot 1.1): `blocks-indent`, `image-class` and
 * `image-strip-style` are applied by the CKEditor driver, so the three
 * consumers no longer duplicate `dataProcessor` plumbing in their
 * `wysiwyg:ready` handler.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {installCkeditor} from './stubs/ckeditor.js';
import {cleanup, createInstance, createNet, destroyAll, flush, mount} from './helpers.js';

let ck;

beforeEach(() => {
	cleanup();
	ck = installCkeditor();
});

afterEach(() => {
	destroyAll();
	vi.unstubAllGlobals();
});

/** A CKEditor element wrapper, as `htmlFilter` / `insertElement` receive it. */
function element(name = 'img') {
	return {
		attributes: {},
		classes: [],
		addClass(value) {
			this.classes.push(value);
		},
		setAttribute(key, value) {
			this.attributes[key] = value;
		},
		getName() {
			return name;
		},
	};
}

async function started(overrides = {}) {
	const instance = createInstance(mount('article-content', '<p>page</p>'), overrides, {
		net: createNet({}),
	});
	await instance.start();
	await flush();
	return ck.__calls[0];
}

describe('defaults', () => {
	it('touches neither the writer nor the html filter', async () => {
		const call = await started();

		expect(call.writer.rules).toEqual({});
		expect(call.htmlFilter.rules).toHaveLength(0);
	});

	it('leaves an inserted image untouched', async () => {
		const call = await started();
		const img = element();

		call.editor.fire('insertElement', {data: img});

		expect(img.classes).toEqual([]);
		expect(img.attributes).toEqual({});
	});
});

describe('blocks-indent', () => {
	it('pretty-prints p and div only when enabled', async () => {
		const call = await started({blocksIndent: true});

		expect(call.writer.rules).toEqual({
			p: {
				indent: true,
				breakBeforeOpen: true,
				breakAfterOpen: true,
				breakBeforeClose: true,
				breakAfterClose: true,
			},
			div: {
				indent: true,
				breakBeforeOpen: true,
				breakAfterOpen: true,
				breakBeforeClose: true,
				breakAfterClose: true,
			},
		});
	});
});

describe('image-class', () => {
	it('adds the class on serialization', async () => {
		const call = await started({imageClass: 'img-fluid'});
		const img = element();

		call.htmlFilter.rules[0].elements.img(img);

		expect(img.classes).toEqual(['img-fluid']);
	});

	it('adds the class to an inserted image and ignores other elements', async () => {
		const call = await started({imageClass: 'img-fluid'});
		const img = element();
		const paragraph = element('p');

		call.editor.fire('insertElement', {data: img});
		call.editor.fire('insertElement', {data: paragraph});

		expect(img.classes).toEqual(['img-fluid']);
		expect(paragraph.classes).toEqual([]);
	});
});

describe('image-strip-style', () => {
	it('drops the inline style, on serialization and on insertion', async () => {
		const call = await started({imageStripStyle: true, imageClass: 'img-fluid'});
		const serialized = element();
		serialized.attributes.style = 'width: 300px';

		call.htmlFilter.rules[0].elements.img(serialized);

		expect(serialized.attributes.style).toBe('');
		expect(serialized.classes).toEqual(['img-fluid']);

		const inserted = element();
		inserted.attributes.style = 'height: 200px';
		call.editor.fire('insertElement', {data: inserted});

		expect(inserted.attributes.style).toBe('');
	});
});
