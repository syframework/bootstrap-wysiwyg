/**
 * Configuration handed to the editor: the consumer `config` is the base and is
 * never rewritten, and the neutral options reach the `syplugins` plugin through
 * the `sy` object the engine builds.
 *
 * The assertions are made on the init object the HugeRTE stub recorded, so they
 * also prove the engine never bypasses the driver.
 */

import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {installHugerte} from './stubs/hugerte.js';
import {cleanup, createInstance, createNet, destroyAll, flush, mount} from './helpers.js';

const ASSETS = {
	engine: '/assets/js/wysiwyg.js',
	editorJs: '/hugerte.min.js',
	plugins: '/assets/js/plugins',
};

async function resolvedConfig(overrides = {}) {
	const element = mount();
	const instance = createInstance(element, overrides, {net: createNet({})});
	await instance.start();
	await flush();
	const config = window.hugerte.__calls[0].init;
	instance.destroy();
	return config;
}

beforeEach(() => {
	cleanup();
	delete window.hugerte;
	installHugerte();
});

afterEach(() => {
	destroyAll();
});

describe('consumer config', () => {
	it('keeps every consumer key and never rewrites toolbar', async () => {
		const toolbar = [['Bold', 'Italic']];
		const config = await resolvedConfig({config: {toolbar, language: 'fr', entities: false}});

		expect(config.toolbar).toEqual(toolbar);
		expect(config.language).toBe('fr');
		expect(config.entities).toBe(false);
	});

	it('forwards every option the consumer sets, schema options included', async () => {
		// `config` is the consumer's own escape hatch: the neutral options are
		// never translated into library keys, so case and type must survive.
		const options = {
			valid_elements: '*[*]',
			extended_valid_elements: 'span[*],i[*]',
			invalid_elements: 'script,style',
			relative_urls: false,
			menubar: false,
			height: 480,
			entity_encoding: 'raw',
			plugins: 'link lists table',
		};

		const config = await resolvedConfig({config: options});

		Object.keys(options).forEach((key) => {
			expect(config[key]).toEqual(options[key]);
		});
	});

	it('does not invent a toolbar from the options', async () => {
		const config = await resolvedConfig();

		expect('toolbar' in config).toBe(false);
	});

	it('derives base_url and theme_url from the editor script', async () => {
		const config = await resolvedConfig({
			assets: {engine: '/assets/js/wysiwyg.js', editorJs: 'https://cdn.example/hugerte.min.js', plugins: ''},
		});

		expect(config.base_url).toBe('https://cdn.example');
		expect(config.theme_url).toBe('https://cdn.example/themes/silver/theme.min.js');
	});
});

describe('component options', () => {
	it('keeps the component render URL', async () => {
		const config = await resolvedConfig({
			components: {enabled: true, allowlist: ['A\\B'], renderUrl: '/editor/render'},
			extraPlugins: ['sycomponent'],
			assets: ASSETS,
		});

		expect(config.sy.components.renderUrl).toBe('/editor/render');
	});

	it('keeps the component metadata URL', async () => {
		const config = await resolvedConfig({
			components: {enabled: true, allowlist: ['A\\B'], metadataUrl: '/editor/article/metadata'},
			extraPlugins: ['sycomponent'],
			assets: ASSETS,
		});

		expect(config.sy.components.metadataUrl).toBe('/editor/article/metadata');
	});

	it('keeps the opt-in strict mode', async () => {
		const config = await resolvedConfig({
			components: {enabled: true, allowlist: ['A\\B'], strict: true},
			extraPlugins: ['sycomponent'],
			assets: ASSETS,
		});

		expect(config.sy.components.strict).toBe(true);
	});

	it('keeps the component metadata map as-is', async () => {
		const metadata = {'A\\B': {label: 'A B', slot: '{B}', parameters: []}};
		const config = await resolvedConfig({
			components: {enabled: true, allowlist: ['A\\B'], metadata},
			extraPlugins: ['sycomponent'],
			assets: ASSETS,
		});

		expect(config.sy.components.metadata).toEqual(metadata);
	});

	it('registers syplugins only once, with the versioned asset URL', async () => {
		const config = await resolvedConfig({
			components: {enabled: true, allowlist: ['A']},
			config: {plugins: 'link syplugins'},
			assets: ASSETS,
		});

		expect(config.plugins).toBe('link syplugins');
		expect(config.external_plugins.syplugins).toContain('/assets/js/plugins/hugerte/syplugins.js');
	});
});

describe('sytranslate options', () => {
	it('forwards the endpoint, labels and content language to the plugin', async () => {
		const config = await resolvedConfig({
			translateUrl: '/editor/article/translate',
			translateLang: 'fr',
			translateLabels: {save: 'Save'},
		});

		expect(config.sy.translateUrl).toBe('/editor/article/translate');
		expect(config.sy.translateLang).toBe('fr');
		expect(config.sy.labels).toEqual({save: 'Save'});
	});

	it('does not build the plugin payload when nothing asks for it', async () => {
		const config = await resolvedConfig();

		expect(config.sy).toBeUndefined();
	});
});
