<?php
namespace Sy\Test;

use InvalidArgumentException;
use PHPUnit\Framework\TestCase;
use Sy\Bootstrap\Wysiwyg\Lib\Config;

/**
 * Config is the only place that reads PHP option names. Every rejection here
 * is a bug caught before a page renders, instead of an undefined key in the
 * browser.
 */
class ConfigTest extends TestCase {

	/**
	 * @param array $overrides
	 * @return array
	 */
	private function options(array $overrides = []) {
		return array_merge([
			'element-id' => 'article-content',
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js'   => 'https://cdn.jsdelivr.net/npm/hugerte@1.0.15/hugerte.min.js',
			],
		], $overrides);
	}

	public function testDefaults() {
		$config = Config::resolve($this->options())->toArray();

		$this->assertSame('article-content', $config['id']);
		$this->assertSame('inline', $config['mode']);
		$this->assertSame('auto', $config['driver']);
		$this->assertTrue($config['container']);
		$this->assertTrue($config['editable']);
		$this->assertSame('', $config['content']);
		$this->assertNull($config['loadUrl']);
		$this->assertSame([], $config['loadData']);
		$this->assertSame([], $config['saveData']);
		$this->assertNull($config['csrf']);
		$this->assertSame(0, $config['csrfRefresh']);
		$this->assertSame([], $config['config']);
		$this->assertSame(['span', 'i'], $config['preserveEmpty']);
		$this->assertTrue($config['normalizeEmptyBlocks']);
		$this->assertSame([], $config['templatesJson']);
		// No endpoint by default: the template dialog keeps its raw preview.
		$this->assertNull($config['templatesPreviewUrl']);
		$this->assertSame([], $config['extraPlugins']);
		$this->assertSame([], $config['removePlugins']);
		$this->assertSame('', $config['imageClass']);
		$this->assertFalse($config['imageStripStyle']);
		$this->assertFalse($config['blocksIndent']);
		// The ghost insertion block is opt-in: a consumer keeps the plain
		// toolbar path until it asks for it.
		$this->assertFalse($config['insertLine']);
		$this->assertTrue($config['guardUnload']);
		$this->assertFalse($config['components']['enabled']);
		$this->assertArrayNotHasKey('reportOnly', $config['components']);
		$this->assertSame(['interval' => 0, 'onBlur' => false, 'onDialogClose' => false], $config['autosave']);
		$this->assertSame('same-origin', $config['request']['credentials']);
	}

	/**
	 * Lot 1.1: presentation belongs to the engine, not to the consumer
	 * `wysiwyg:ready` handler.
	 */
	public function testPresentationOptions() {
		$config = Config::resolve($this->options([
			'image-class'       => 'img-fluid',
			'image-strip-style' => true,
			'blocks-indent'     => true,
			'align-classes'     => ['text-start', 'text-center', 'text-end', 'text-justify'],
		]))->toArray();

		$this->assertSame('img-fluid', $config['imageClass']);
		$this->assertTrue($config['imageStripStyle']);
		$this->assertTrue($config['blocksIndent']);
		$this->assertSame(['text-start', 'text-center', 'text-end', 'text-justify'], $config['alignClasses']);
	}

	/** The ghost block is its own option, independent from `blocks-indent`. */
	public function testInsertLineOption() {
		$config = Config::resolve($this->options(['insert-line' => true]))->toArray();

		$this->assertTrue($config['insertLine']);
		$this->assertFalse($config['blocksIndent']);
	}

	/** `image-classes`: extra classes offered in the image dialog. */
	public function testImageClassesOption() {
		$this->assertSame([], Config::resolve($this->options([]))->toArray()['imageClasses']);

		$config = Config::resolve($this->options([
			'image-class'   => 'img-fluid',
			'image-classes' => [
				['title' => 'Arrondie', 'class' => 'rounded'],
				['title' => 'Pleine largeur'],
			],
		]))->toArray();

		$this->assertSame('img-fluid', $config['imageClass']);
		$this->assertSame([
			['title' => 'Arrondie', 'class' => 'rounded'],
			['title' => 'Pleine largeur', 'class' => ''],
		], $config['imageClasses']);
	}

	public function testImageClassesRejectsAnEntryWithoutTitle() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('image-classes');
		Config::resolve($this->options(['image-classes' => [['class' => 'rounded']]]));
	}

	/**
	 * `language`: the French pack ships with the package.
	 *
	 * The CDN build publishes no `langs/` directory, so `language: 'fr'`
	 * used to request a 404 and leave the UI in English.
	 */
	public function testLanguageUrlPointsAtTheShippedPack() {
		$config = Config::resolve($this->options([
			'config' => ['language' => 'fr'],
			'assets' => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'   => '/assets/js/plugins',
			],
		]))->toArray();

		$this->assertMatchesRegularExpression(
			'#^/assets/js/plugins/hugerte/langs/fr\.js(\?v=[^/]*)?$#',
			$config['config']['language_url']
		);
	}

	public function testLanguageUrlNormalizesARegionalCode() {
		$config = Config::resolve($this->options([
			'config' => ['language' => 'fr_FR'],
			'assets' => ['engine' => '/e.js', 'editor-js' => '/h.js', 'plugins' => '/assets/js/plugins/'],
		]))->toArray();

		$this->assertStringStartsWith('/assets/js/plugins/hugerte/langs/fr.js', $config['config']['language_url']);
	}

	public function testLanguageUrlIsLeftAloneForEnglishOrUnshippedLanguages() {
		$english = Config::resolve($this->options([
			'config' => ['language' => 'en'],
			'assets' => ['engine' => '/e.js', 'editor-js' => '/h.js', 'plugins' => '/assets/js/plugins'],
		]))->toArray();
		$this->assertArrayNotHasKey('language_url', $english['config']);

		// No pack shipped: no URL pointing at a 404.
		$german = Config::resolve($this->options([
			'config' => ['language' => 'de'],
			'assets' => ['engine' => '/e.js', 'editor-js' => '/h.js', 'plugins' => '/assets/js/plugins'],
		]))->toArray();
		$this->assertArrayNotHasKey('language_url', $german['config']);
	}

	public function testLanguageUrlNeverOverridesTheConsumer() {
		$config = Config::resolve($this->options([
			'config' => ['language' => 'fr', 'language_url' => '/perso/fr.js'],
			'assets' => ['engine' => '/e.js', 'editor-js' => '/h.js', 'plugins' => '/assets/js/plugins'],
		]))->toArray();

		$this->assertSame('/perso/fr.js', $config['config']['language_url']);
	}

	/** `link-classes`: classes offered in the link dialog. */
	public function testLinkClassesOption() {
		$this->assertSame([], Config::resolve($this->options([]))->toArray()['linkClasses']);

		$config = Config::resolve($this->options([
			'link-classes' => [
				['title' => 'Aucune'],
				['title' => 'Bouton', 'class' => ' btn btn-primary '],
			],
		]))->toArray();

		$this->assertSame([
			['title' => 'Aucune', 'class' => ''],
			['title' => 'Bouton', 'class' => 'btn btn-primary'],
		], $config['linkClasses']);
	}

	public function testLinkClassesRejectsAnEntryWithoutTitle() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('link-classes');
		Config::resolve($this->options(['link-classes' => [['class' => 'btn']]]));
	}

	/** `spacing`: the utilities the `syspacing` dialog offers. */
	public function testSpacingOption() {
		$this->assertNull(Config::resolve($this->options([]))->toArray()['spacing']);

		$config = Config::resolve($this->options([
			'spacing' => [
				'scales' => ['0', '1', '2'],
				'groups' => [
					['title' => 'Marge en dessous', 'prefix' => 'mb'],
					['title' => 'Centrer horizontalement', 'class' => 'mx-auto'],
					['title' => 'Padding', 'prefix' => 'p', 'auto' => true],
				],
			],
		]))->toArray();

		$this->assertSame([
			'scales' => ['0', '1', '2'],
			'groups' => [
				['title' => 'Marge en dessous', 'prefix' => 'mb'],
				['title' => 'Centrer horizontalement', 'class' => 'mx-auto'],
				['title' => 'Padding', 'prefix' => 'p'],
			],
		], $config['spacing']);
	}

	/** The scales default to the Bootstrap 5 range when only groups are given. */
	public function testSpacingDefaultsToTheBootstrapScale() {
		$config = Config::resolve($this->options([
			'spacing' => ['groups' => [['title' => 'Marge', 'prefix' => 'm']]],
		]))->toArray();

		$this->assertSame(['0', '1', '2', '3', '4', '5'], $config['spacing']['scales']);
	}

	public function testSpacingRequiresAPrefixOrAClass() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('spacing');
		Config::resolve($this->options([
			'spacing' => ['groups' => [['title' => 'Marge']]],
		]));
	}

	public function testSpacingRejectsBothPrefixAndClass() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('spacing');
		Config::resolve($this->options([
			'spacing' => ['groups' => [['title' => 'Marge', 'prefix' => 'mb', 'class' => 'mx-auto']]],
		]));
	}

	public function testSpacingRejectsAnUppercasePrefix() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('spacing');
		Config::resolve($this->options([
			'spacing' => ['groups' => [['title' => 'Marge', 'prefix' => 'MB']]],
		]));
	}

	/** `theme`: UI theme of the editor chrome, light by default. */
	public function testTheme() {
		$default = Config::resolve($this->options([]))->toArray();
		$this->assertSame('light', $default['theme']);

		foreach (['dark', 'auto'] as $theme) {
			$this->assertSame($theme, Config::resolve($this->options(['theme' => $theme]))->toArray()['theme']);
		}

		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('theme');
		Config::resolve($this->options(['theme' => 'sepia']));
	}

	/** `toolbar-mode`: HugeRTE `toolbar_mode`, null when the consumer is silent. */
	public function testToolbarModeOption() {
		$this->assertNull(Config::resolve($this->options([]))->toArray()['toolbarMode']);
		$this->assertSame('wrap', Config::resolve($this->options(['toolbar-mode' => 'wrap']))->toArray()['toolbarMode']);
	}

	public function testToolbarModeRejectsAnUnknownValue() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('toolbar-mode');
		Config::resolve($this->options(['toolbar-mode' => 'sticky']));
	}

	public function testAlignClassesRejectsMoreThanFourEntries() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('align-classes');
		Config::resolve($this->options(['align-classes' => ['a', 'b', 'c', 'd', 'e']]));
	}

	public function testAlignClassesRejectsAnEmptyClass() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('align-classes');
		Config::resolve($this->options(['align-classes' => ['text-start', ' ']]));
	}

	/**
	 * Lot 1.3: the neutral template list is a plain URL, independent of the
	 * editor assets root, with `{LANG}` substituted by PHP.
	 */
	public function testTemplatesJsonIsAListOfUrls() {
		$config = Config::resolve($this->options([
			'templates-json' => ['/assets/wysiwyg/templates/article/{LANG}.json'],
		]))->toArray();

		// tests/conf.php defines LANG = 'fr'.
		$this->assertSame(['/assets/wysiwyg/templates/article/fr.json'], $config['templatesJson']);
	}

	public function testTemplatesJsonMustBeAListOfStrings() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('templates-json');
		Config::resolve($this->options(['templates-json' => ['a' => '/x.json']]));
	}

	public function testImageClassMustBeAString() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('image-class');
		Config::resolve($this->options(['image-class' => ['img-fluid']]));
	}

	public function testImageStripStyleMustBeABoolean() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('image-strip-style');
		Config::resolve($this->options(['image-strip-style' => 'yes']));
	}

	public function testBlocksIndentMustBeABoolean() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('blocks-indent');
		Config::resolve($this->options(['blocks-indent' => 1]));
	}

	public function testElementIdIsRequired() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('element-id');
		Config::resolve($this->options(['element-id' => '']));
	}

	/**
	 * The id ends up in an HTML attribute and in a getElementById() call.
	 */
	public function testElementIdMustMatchPattern() {
		foreach (['1-article', 'article content', 'article.content', 'article#content'] as $id) {
			try {
				Config::resolve($this->options(['element-id' => $id]));
				$this->fail("element-id \"$id\" should have been rejected");
			} catch (InvalidArgumentException $e) {
				$this->assertStringContainsString('element-id', $e->getMessage());
			}
		}
	}

	public function testEngineIsRequired() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('assets.engine');
		Config::resolve(['element-id' => 'article-content', 'assets' => ['editor-js' => '/hugerte.min.js']]);
	}

	public function testEditorJsIsRequired() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('assets.editor-js');
		Config::resolve(['element-id' => 'article-content', 'assets' => ['engine' => '/wysiwyg.js']]);
	}

	/**
	 * The editor script has one neutral name (`assets.editor-js`), with no
	 * driver-specific alias.
	 */
	public function testEditorJsHasANeutralName() {
		$config = Config::resolve([
			'element-id' => 'article-content',
			'assets'     => ['engine' => '/wysiwyg.js', 'editor-js' => 'https://cdn.example/hugerte.min.js'],
		])->toArray();

		$this->assertSame('https://cdn.example/hugerte.min.js', $config['assets']['editorJs']);
		$this->assertSame(['engine', 'editorJs', 'plugins'], array_keys($config['assets']));
	}

	public function testDriverDefaultsToAutoAndRejectsAnUnknownOne() {
		$this->assertSame('auto', Config::resolve($this->options())->toArray()['driver']);
		$this->assertSame('hugerte', Config::resolve($this->options(['driver' => 'hugerte']))->toArray()['driver']);

		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('driver');
		Config::resolve($this->options(['driver' => 'tinymce']));
	}

	/**
	 * A typo in an option name must not silently reach the browser.
	 */
	public function testUnknownOptionsAreIgnored() {
		$config = Config::resolve($this->options(['toolbar' => [['Bold']], 'load_url' => '/x']));

		$this->assertArrayNotHasKey('toolbar', $config->toArray());
		$this->assertArrayNotHasKey('load_url', $config->toArray());
	}

	public function testModeIsValidated() {
		$this->assertSame('classic', Config::resolve($this->options(['mode' => 'classic']))->mode());

		$this->expectException(InvalidArgumentException::class);
		Config::resolve($this->options(['mode' => 'dialog']));
	}

	public function testBooleansAreValidated() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('container');
		Config::resolve($this->options(['container' => 'yes']));
	}

	public function testSaveDataAcceptsScalars() {
		$config = Config::resolve($this->options([
			'save-data' => ['id' => 12, 'lang' => 'fr', 'published' => true, 'draft' => null, 'ratio' => 1.5],
			'load-data' => ['id' => 12, 'lang' => 'fr'],
		]));

		$this->assertSame(
			['id' => 12, 'lang' => 'fr', 'published' => true, 'draft' => null, 'ratio' => 1.5],
			$config->toArray()['saveData']
		);
		$this->assertSame(['id' => 12, 'lang' => 'fr'], $config->toArray()['loadData']);
	}

	public function testSaveDataRejectsArrays() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('scalars');
		Config::resolve($this->options(['save-data' => ['id' => ['12']]]));
	}

	/**
	 * The engine writes content and csrf itself; a consumer key with the same
	 * name would be silently overwritten in the POST body.
	 */
	public function testSaveDataRejectsReservedKeys() {
		foreach (Config::RESERVED_SAVE_KEYS as $key) {
			try {
				Config::resolve($this->options(['save-data' => [$key => 'x']]));
				$this->fail("save-data \"$key\" should have been rejected");
			} catch (InvalidArgumentException $e) {
				$this->assertStringContainsString('reserved', $e->getMessage());
			}
		}
	}

	public function testLoadDataRejectsReservedKey() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('reserved');
		Config::resolve($this->options(['load-data' => ['ts' => 1]]));
	}

	/**
	 * The JSON is inlined in a <script> block: a tag inside a tool label or the
	 * initial content must not close it.
	 */
	public function testJsonEscapesScriptTags() {
		$config = Config::resolve($this->options([
			'content' => '</script><p>ok</p>',
			'config'  => ['toolbar' => [['Bold']]],
		]));

		$this->assertStringNotContainsString('</script>', $config->json());
		$this->assertStringNotContainsString('<p>', $config->json());
		$this->assertStringContainsString('\u003C', $config->json());
	}

	public function testPluginsIsRequiredWhenComponentsAreEnabled() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('assets.plugins');
		Config::resolve($this->options(['components' => ['enabled' => true, 'allowlist' => ['A\B']]]));
	}

	public function testNormalizeEmptyBlocksDefaultsToTrue() {
		$this->assertTrue(Config::resolve($this->options())->toArray()['normalizeEmptyBlocks']);
		$this->assertFalse(Config::resolve($this->options(['normalize-empty-blocks' => false]))->toArray()['normalizeEmptyBlocks']);
	}

	public function testEveryConsumerConfigKeySurvivesTheMapping() {
		$options = [
			'valid_elements'          => '*[*]',
			'extended_valid_elements' => 'span[*],i[*]',
			'invalid_elements'        => 'script,style',
			'block_formats'           => 'Paragraphe=p;Titre 1=h1',
			'menubar'                 => false,
			'height'                  => 480,
			'entity_encoding'         => 'raw',
			'relative_urls'           => false,
		];

		$config = Config::resolve($this->options(['config' => $options]))->toArray();

		$this->assertSame($options, $config['config']);
	}

	public function testComponentsMapping() {
		$config = Config::resolve($this->options([
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'     => '/assets/js/plugins',
			],
			'components' => [
				'enabled'     => true,
				'allowlist'   => ['Sy\Bootstrap\Component\Place\Map'],
			],
		]))->toArray();

		$this->assertTrue($config['components']['enabled']);
		$this->assertSame(['Sy\Bootstrap\Component\Place\Map'], $config['components']['allowlist']);
		$this->assertArrayNotHasKey('reportOnly', $config['components']);
		$this->assertNull($config['components']['renderUrl']);
	}

	public function testComponentsMetadataIsNotBuiltWhenDisabled() {
		$config = Config::resolve($this->options([
			'components' => [
				'allowlist' => ['Sy\Test\Fixtures\Form\Contact'],
			],
		]))->toArray();

		$this->assertFalse($config['components']['enabled']);
		$this->assertArrayNotHasKey('metadata', $config['components']);
	}

	public function testComponentsRenderUrl() {
		$config = Config::resolve($this->options([
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'     => '/assets/js/plugins',
			],
			'components' => [
				'enabled'    => true,
				'allowlist'  => ['A\B'],
				'render-url' => '/editor/render',
			],
		]))->toArray();

		$this->assertSame('/editor/render', $config['components']['renderUrl']);
	}

	public function testTemplatesPreviewUrl() {
		$config = Config::resolve($this->options([
			'assets'    => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'   => '/assets/js/plugins',
			],
			'templates-json'         => ['/assets/wysiwyg/templates/{LANG}.json'],
			'templates-preview-url'  => '/editor/place/template-preview',
		]))->toArray();

		$this->assertSame(['/assets/wysiwyg/templates/fr.json'], $config['templatesJson']);
		$this->assertSame('/editor/place/template-preview', $config['templatesPreviewUrl']);
	}

	public function testComponentsMetadataUrlDisablesTheEmbeddedPayload() {
		$config = Config::resolve($this->options([
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'     => '/assets/js/plugins',
			],
			'components' => [
				'enabled'      => true,
				'allowlist'    => ['Sy\\Test\\Fixtures\\Form\\Contact'],
				'metadata-url' => '/editor/article/metadata',
			],
		]))->toArray();

		$this->assertSame('/editor/article/metadata', $config['components']['metadataUrl']);
		// The endpoint is the transport: the catalogue is not serialized into
		// every page once the consumer serves it.
		$this->assertArrayNotHasKey('metadata', $config['components']);
	}

	public function testComponentsStrictDefaultsToFalse() {
		$config = Config::resolve($this->options([
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'     => '/assets/js/plugins',
			],
			'components' => ['enabled' => true, 'allowlist' => ['A\\B']],
		]))->toArray();

		$this->assertFalse($config['components']['strict']);
	}

	public function testComponentsStrictIsOptIn() {
		$config = Config::resolve($this->options([
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'     => '/assets/js/plugins',
			],
			'components' => ['enabled' => true, 'allowlist' => ['A\\B'], 'strict' => true],
		]))->toArray();

		$this->assertTrue($config['components']['strict']);
	}

	public function testComponentsMetadataUrlDefaultsToNull() {
		$config = Config::resolve($this->options([
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'     => '/assets/js/plugins',
			],
			'components' => [
				'enabled'   => true,
				'allowlist' => ['Sy\\Test\\Fixtures\\Form\\Contact'],
			],
		]))->toArray();

		$this->assertNull($config['components']['metadataUrl']);
		$this->assertArrayHasKey('metadata', $config['components']);
	}

	public function testTranslationOptions() {
		$config = Config::resolve($this->options([
			'assets'          => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
			'translations'    => ['hello' => 'bonjour'],
			'translate-url'   => '/api/content-translation',
			'translate-lang'  => 'fr',
			'translate-labels' => ['language' => 'Langue', 'key' => 'Clé'],
		]))->toArray();

		$this->assertSame(['hello' => 'bonjour'], $config['translations']);
		$this->assertSame('/api/content-translation', $config['translateUrl']);
		$this->assertSame('fr', $config['translateLang']);
		$this->assertSame(['language' => 'Langue', 'key' => 'Clé'], $config['translateLabels']);
	}

	public function testMultiLanguageTranslationOptions() {
		$config = Config::resolve($this->options([
			'assets' => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
			'translate-url'       => '/editor/place/translate?id=7',
			'translate-lang'      => 'fr',
			'translate-values'    => [
				'fr' => ['hello' => 'bonjour'],
				'en' => ['hello' => 'hello'],
			],
			'translate-languages' => [
				['code' => 'fr', 'name' => 'Français'],
				['code' => 'en'],
			],
		]))->toArray();

		$this->assertSame([
			'fr' => ['hello' => 'bonjour'],
			'en' => ['hello' => 'hello'],
		], $config['translationsByLang']);
		// A missing name falls back to the code: the engine knows no LANGS.
		$this->assertSame([
			['code' => 'fr', 'name' => 'Français'],
			['code' => 'en', 'name' => 'en'],
		], $config['translateLanguages']);
	}

	public function testTranslationDeleteDefaultsToFalse() {
		$config = Config::resolve($this->options([
			'assets' => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
		]))->toArray();
		// Only an endpoint that deletes on an empty value may offer the button.
		$this->assertFalse($config['translateDelete']);

		$config = Config::resolve($this->options([
			'assets' => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
			'translate-delete' => true,
		]))->toArray();
		$this->assertTrue($config['translateDelete']);
	}

	public function testMultiLanguageTranslationOptionsDefaultToEmpty() {
		$config = Config::resolve($this->options([
			'assets' => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
		]))->toArray();

		// Empty keeps the single `value` field of a mono-language consumer.
		$this->assertSame([], $config['translationsByLang']);
		$this->assertSame([], $config['translateLanguages']);
	}

	public function testTranslationValuesRefusesANonLanguageKey() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('translate-values keys must be language codes');

		Config::resolve($this->options([
			'assets' => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
			'translate-values' => ['Français' => ['hello' => 'bonjour']],
		]));
	}

	public function testTranslateLanguagesRefusesAMap() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('translate-languages must be a list');

		Config::resolve($this->options([
			'assets' => [
				'engine'    => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
			'translate-languages' => ['fr' => ['code' => 'fr']],
		]));
	}

	public function testTranslateLangDefaultsToNull() {
		$config = Config::resolve($this->options([
			'assets' => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
			],
		]))->toArray();

		$this->assertNull($config['translateLang']);
	}

	public function testComponentsMetadata() {
		$config = Config::resolve($this->options([
			'assets'     => [
				'engine'      => '/assets/js/wysiwyg.js',
				'editor-js' => '/hugerte.min.js',
				'plugins'     => '/assets/js/plugins',
			],
			'components' => [
				'enabled'   => true,
				'allowlist' => [' \\Sy\\Test\\Fixtures\\Form\\Contact ', '\\Sy\\Test\\Fixtures\\Form\\Contact'],
			],
		]))->toArray();

		$this->assertSame(['Sy\Test\Fixtures\Form\Contact'], $config['components']['allowlist']);
		$this->assertArrayHasKey('Sy\Test\Fixtures\Form\Contact', $config['components']['metadata']);
		$this->assertSame('Form Contact', $config['components']['metadata']['Sy\Test\Fixtures\Form\Contact']['label']);
		$this->assertSame('{CONTACT}', $config['components']['metadata']['Sy\Test\Fixtures\Form\Contact']['slot']);
	}

	public function testUploadMapping() {
		$config = Config::resolve($this->options([
			'upload' => ['image' => ['browse' => '/browse?type=image', 'window' => ['width' => 800]]],
		]))->toArray();

		$this->assertSame('/browse?type=image', $config['upload']['image']['browse']);
		$this->assertNull($config['upload']['image']['upload']);
		$this->assertSame('ajax', $config['upload']['image']['mode']);
		$this->assertSame(800, $config['upload']['image']['window']['width']);
		$this->assertSame(400, $config['upload']['image']['window']['height']);

		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('upload.image.window.width');
		Config::resolve($this->options(['upload' => ['image' => ['window' => ['width' => 0]]]]));
	}

	public function testAutosaveMapping() {
		$config = Config::resolve($this->options([
			'autosave' => ['interval' => 60000, 'on-blur' => true, 'on-dialog-close' => true],
		]))->toArray();

		$this->assertSame(['interval' => 60000, 'onBlur' => true, 'onDialogClose' => true], $config['autosave']);

		$this->expectException(InvalidArgumentException::class);
		Config::resolve($this->options(['autosave' => ['interval' => -1]]));
	}

	public function testConfigMustBeJsonSafe() {
		$this->expectException(InvalidArgumentException::class);
		$this->expectExceptionMessage('JSON-safe');
		Config::resolve($this->options(['config' => ['toolbar' => [new \stdClass()]]]));
	}

}
