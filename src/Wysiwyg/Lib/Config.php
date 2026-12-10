<?php
namespace Sy\Bootstrap\Wysiwyg\Lib;

use InvalidArgumentException;

/**
 * Validated, JSON-safe view of the editor component options.
 *
 * The component options are the PHP contract; the JSON produced here is the JS
 * contract (§2.2 of the plan). Every key is written once, in resolve(): the
 * engine never reads a PHP option name, and an unknown PHP option is ignored
 * rather than forwarded.
 *
 * Nothing in the output can be a PHP object. `config` carries the editor
 * configuration that the engine merges into its own options, so an object
 * would silently become `{}` in JSON; values are checked recursively.
 */
class Config {

	const ELEMENT_ID_PATTERN = '/^[A-Za-z][A-Za-z0-9_-]*$/';

	/** @var string[] */
	const MODES = ['inline', 'classic'];

	/**
	 * Editor implementations the engine can drive.
	 *
	 * HugeRTE is the only library since 3.0.0: `auto` picks it, and the
	 * explicit name is only useful to a test that injects its own driver.
	 */
	const DRIVERS = ['auto', 'hugerte'];

	/** @var string[] */
	const UPLOAD_MODES = ['ajax', 'dialog'];

	/** @var string[] */
	const UPLOAD_TYPES = ['image', 'file'];

	/** Written by the engine itself (§2.4): a consumer must not shadow them. */
	const RESERVED_SAVE_KEYS = ['content', 'csrf'];

	const RESERVED_LOAD_KEYS = ['ts'];

	/** @var array */
	private $options;

	private function __construct(array $options) {
		$this->options = $options;
	}

	/**
	 * Validate raw component options and map them to the JS keys.
	 *
	 * @param array $raw
	 * @return self
	 * @throws InvalidArgumentException
	 */
	public static function resolve(array $raw) {
		$id = self::elementId($raw);
		$assets = self::assets($raw);
		$components = self::components($raw);
		$config = self::editorConfig($raw, $assets);

		if ($components['enabled'] and $assets['plugins'] === '') {
			throw new InvalidArgumentException('assets.plugins is required when components.enabled is true');
		}

		return new self([
			// Identity
			'id'        => $id,
			'mode'      => self::enum($raw, 'mode', self::MODES, 'inline'),
			'driver'    => self::enum($raw, 'driver', self::DRIVERS, 'auto'),
			'container' => self::bool($raw, 'container', true),
			'editable'  => self::bool($raw, 'editable', true),
			'content'   => self::string($raw, 'content', ''),

			// Network
			'loadUrl'     => self::nullableString($raw, 'load-url'),
			'loadData'    => self::scalarMap($raw, 'load-data', self::RESERVED_LOAD_KEYS),
			'saveUrl'     => self::nullableString($raw, 'save-url'),
			'saveData'    => self::scalarMap($raw, 'save-data', self::RESERVED_SAVE_KEYS),
			'csrf'        => self::nullableString($raw, 'csrf'),
			'csrfUrl'     => self::nullableString($raw, 'csrf-url'),
			'csrfRefresh' => self::int($raw, 'csrf-refresh', 0, 0),
			'request'     => [
				'credentials' => self::string($raw, 'request.credentials', 'same-origin'),
				'headers'     => self::scalarMap($raw, 'request.headers'),
			],

			// Uploads
			'upload' => self::upload($raw),

			// Editor
			'config'               => $config,
			'preserveEmpty'        => self::stringList($raw, 'preserve-empty', ['span', 'i']),
			'normalizeEmptyBlocks' => self::bool($raw, 'normalize-empty-blocks', true),
			'templatesJson'        => self::templatesJson($raw),
			// Endpoint that renders a template for the dialog preview: the
			// consumer resolves its own translations and components.
			'templatesPreviewUrl'  => self::nullableString($raw, 'templates-preview-url'),
			'extraPlugins'         => self::stringList($raw, 'extra-plugins', []),
			'removePlugins'        => self::stringList($raw, 'remove-plugins', []),

			// Presentation: applied by the driver, so consumers no longer
			// touch `dataProcessor` from their `wysiwyg:ready` handler.
			'imageClass'      => self::string($raw, 'image-class', ''),
			'imageStripStyle' => self::bool($raw, 'image-strip-style', false),
			// Extra classes offered in the image dialog, on top of
			// `image-class` (always applied): `[{title, class}]`.
			'imageClasses'    => self::imageClasses($raw),
			// Classes offered in the link dialog (`[{title, class}]`), on the
			// same pattern as the image ones, without a mandatory class.
			'linkClasses'     => self::linkClasses($raw),
			'blocksIndent'    => self::bool($raw, 'blocks-indent', false),
			// Insertion affordances: the selected block is framed and gets a
			// "+" on each edge, plus one level up (ex-CKEditor magicline, ex
			// ghost block), see `syplugins.js`.
			'insertLine'      => self::bool($raw, 'insert-line', false),
			// left, center, right, justify: Bootstrap classes instead of the
			// inline `style` that `HtmlSanitizer` drops on save.
			'alignClasses'    => self::alignClasses($raw),
			// Spacing utilities offered by the `syspacing` dialog
			// (`{scales, groups}`, null when the consumer does not want it).
			'spacing'         => self::spacing($raw),
			// HugeRTE toolbar overflow: `sliding` (default, a `…` button whose
			// drawer floats over the content), `wrap` (rows that grow the bar
			// in flow), `scrolling` or `floating`.
			'toolbarMode'     => self::toolbarMode($raw),
			// UI theme of the editor chrome: `light`, `dark`, or `auto` (follow
			// the operating system, resolved by the driver at init). The content
			// is not themed here: an inline editor inherits the page.
			'theme'           => self::theme($raw),

			// Components
			'components' => $components,

			// Misc
			'translations'    => self::scalarMap($raw, 'translations'),
			// Per-language dictionary (`{lang: {key: value}}`) and the languages
			// the dialog offers (`[{code, name}]`): both empty keeps the
			// single-language dialog the CMS uses.
			'translationsByLang' => self::translationsByLang($raw, 'translate-values'),
			'translateLanguages' => self::translateLanguages($raw, 'translate-languages'),
			'translateUrl'    => self::nullableString($raw, 'translate-url'),
			'translateLang'   => self::nullableString($raw, 'translate-lang'),
			// Only an endpoint that reads `value === ''` as a removal offers the
			// Delete button: the CMS endpoint upserts it as an empty translation.
			'translateDelete' => self::bool($raw, 'translate-delete', false),
			'translateLabels' => self::scalarMap($raw, 'translate-labels'),
			'guardUnload'     => self::bool($raw, 'guard-unload', true),
			'autosave'        => self::autosave($raw),
			'assets'          => $assets,
		]);
	}

	/**
	 * The consumer `config`, plus the UI language file when we ship it.
	 *
	 * `language: 'fr'` makes HugeRTE load `<base_url>/langs/fr.js`, which the
	 * CDN build does not publish (404, and the UI silently stays English).
	 * The package ships the French pack next to the `sy*` plugin instead, so
	 * the URL is the plugin directory's sibling. A `language_url` set by the
	 * consumer always wins, and a language we do not ship is left alone
	 * rather than pointing at a 404.
	 *
	 * @param array $raw
	 * @param array $assets
	 * @return array
	 */
	private static function editorConfig(array $raw, array $assets) {
		$config = self::jsonSafe($raw['config'] ?? [], 'config');
		if (isset($config['language_url'])) return $config;
		$language = isset($config['language']) ? strtolower((string) $config['language']) : '';
		// `fr_FR`, `fr-FR` and `fr` all name the same shipped file.
		$code = preg_split('/[_-]/', $language)[0] ?? '';
		if ($code === '' || $code === 'en') return $config;
		if ($assets['plugins'] === '') return $config;
		// src/Wysiwyg/Lib -> package root.
		$file = dirname(__DIR__, 3) . '/assets/js/plugins/hugerte/langs/' . $code . '.js';
		if (!is_file($file)) return $config;

		$url = rtrim($assets['plugins'], '/') . '/hugerte/langs/' . rawurlencode($code) . '.js';
		$version = EditorAssets::version();
		if ($version !== '') $url .= '?v=' . rawurlencode($version);
		$config['language_url'] = $url;
		return $config;
	}

	/**
	 * `image-classes`: extra classes offered in the image dialog.
	 *
	 * Shape: `[['title' => 'Arrondie', 'class' => 'rounded'], ...]`. The
	 * mandatory `image-class` is prefixed to every value by the driver, so
	 * the dialog can only ever produce classes that carry the base one.
	 *
	 * @param array $raw
	 * @return array<int, array{title: string, class: string}>
	 */
	private static function imageClasses(array $raw) {
		$entries = $raw['image-classes'] ?? [];
		if ($entries === [] || $entries === null) return [];
		if (!is_array($entries) || array_is_list($entries) === false) {
			throw new InvalidArgumentException('image-classes must be a list of {title, class} entries');
		}
		$out = [];
		foreach ($entries as $entry) {
			if (!is_array($entry) || !isset($entry['title']) || !is_string($entry['title']) || trim($entry['title']) === '') {
				throw new InvalidArgumentException('image-classes: every entry needs a non empty "title"');
			}
			$class = $entry['class'] ?? '';
			if (!is_string($class)) {
				throw new InvalidArgumentException('image-classes: "class" must be a string');
			}
			$out[] = ['title' => trim($entry['title']), 'class' => trim($class)];
		}
		return $out;
	}

	/**
	 * `link-classes`: classes offered in the link dialog.
	 *
	 * Shape: `[['title' => 'Bouton', 'class' => 'btn btn-primary'], ...]`.
	 * Unlike `image-classes`, no class is mandatory: an entry with an empty
	 * `class` removes the attribute, which is how a link goes back to a
	 * plain one.
	 *
	 * @param array $raw
	 * @return array<int, array{title: string, class: string}>
	 */
	private static function linkClasses(array $raw) {
		$entries = $raw['link-classes'] ?? [];
		if ($entries === [] || $entries === null) return [];
		if (!is_array($entries) || array_is_list($entries) === false) {
			throw new InvalidArgumentException('link-classes must be a list of {title, class} entries');
		}
		$out = [];
		foreach ($entries as $entry) {
			if (!is_array($entry) || !isset($entry['title']) || !is_string($entry['title']) || trim($entry['title']) === '') {
				throw new InvalidArgumentException('link-classes: every entry needs a non empty "title"');
			}
			$class = $entry['class'] ?? '';
			if (!is_string($class)) {
				throw new InvalidArgumentException('link-classes: "class" must be a string');
			}
			$out[] = ['title' => trim($entry['title']), 'class' => trim($class)];
		}
		return $out;
	}

	/**
	 * `toolbar-mode`: a HugeRTE `toolbar_mode` value, or null for its default.
	 *
	 * @param array $raw
	 * @return string|null
	 */
	private static function toolbarMode(array $raw) {
		$mode = self::nullableString($raw, 'toolbar-mode');
		if ($mode === null) return null;
		$allowed = ['floating', 'sliding', 'scrolling', 'wrap'];
		if (!in_array($mode, $allowed, true)) {
			throw new InvalidArgumentException('toolbar-mode must be one of: ' . implode(', ', $allowed));
		}
		return $mode;
	}

	/**
	 * `theme`: the UI theme of the editor chrome.
	 *
	 * HugeRTE ships `skins/ui/oxide` and `skins/ui/oxide-dark`; the driver maps
	 * this option onto `skin` (`oxide-dark` for `dark`). `auto` is resolved in
	 * the browser — only it knows the system preference — so the value is passed
	 * through untouched. A consumer that sets `config.skin` keeps the last word.
	 *
	 * @param  array $raw
	 * @return string light | dark | auto
	 */
	private static function theme(array $raw) {
		$theme = self::nullableString($raw, 'theme');
		if ($theme === null) return 'light';

		$allowed = ['light', 'dark', 'auto'];
		if (!in_array($theme, $allowed, true)) {
			throw new InvalidArgumentException('theme must be one of: ' . implode(', ', $allowed));
		}
		return $theme;
	}

	/**
	 * `align-classes`: up to four classes for left, center, right, justify.
	 *
	 * @param array $raw
	 * @return string[]
	 */
	private static function alignClasses(array $raw) {
		$classes = self::stringList($raw, 'align-classes', []);
		if (count($classes) > 4) {
			throw new InvalidArgumentException('align-classes accepts at most 4 entries (left, center, right, justify)');
		}
		foreach ($classes as $class) {
			if (trim($class) === '') throw new InvalidArgumentException('align-classes must not contain an empty class');
		}
		return $classes;
	}

	/**
	 * `spacing`: the utilities the `syspacing` dialog offers.
	 *
	 * Shape: `['scales' => ['0', ..., '5'], 'groups' => [['title' => 'Marge
	 * au-dessus', 'prefix' => 'mt'], ['title' => 'Centrer', 'class' =>
	 * 'mx-auto'], ...]]`. A group carries either a `prefix` (the value is a
	 * scale: `mt-3`) or a fixed `class`. The dialog rewrites every class it
	 * manages at once, so a listed prefix is also a promise: an unlisted
	 * `mb-*` would be appended, never replaced. `null` (absent) means "no
	 * dialog".
	 *
	 * @param array $raw
	 * @return array{scales: string[], groups: array<int, array{title: string, prefix?: string, class?: string}>}|null
	 */
	private static function spacing(array $raw) {
		$value = $raw['spacing'] ?? null;
		if ($value === null || $value === false || $value === []) return null;
		if (!is_array($value)) {
			throw new InvalidArgumentException('spacing must be an array of {scales, groups}');
		}

		$scales = $value['scales'] ?? ['0', '1', '2', '3', '4', '5'];
		if (!is_array($scales) || $scales === []) {
			throw new InvalidArgumentException('spacing: "scales" must be a non empty list');
		}
		$cleanScales = [];
		foreach ($scales as $scale) {
			if (!is_string($scale) && !is_int($scale)) {
				throw new InvalidArgumentException('spacing: every scale must be a string');
			}
			$scale = trim((string) $scale);
			if ($scale === '') throw new InvalidArgumentException('spacing: "scales" must not contain an empty value');
			$cleanScales[] = $scale;
		}

		$groups = $value['groups'] ?? [];
		if (!is_array($groups) || $groups === [] || array_is_list($groups) === false) {
			throw new InvalidArgumentException('spacing: "groups" must be a non empty list of {title, prefix} or {title, class}');
		}
		$cleanGroups = [];
		foreach ($groups as $group) {
			if (!is_array($group) || !isset($group['title']) || !is_string($group['title']) || trim($group['title']) === '') {
				throw new InvalidArgumentException('spacing: every group needs a non empty "title"');
			}
			$title = trim($group['title']);
			$prefix = isset($group['prefix']) ? trim((string) $group['prefix']) : '';
			$class = isset($group['class']) ? trim((string) $group['class']) : '';
			if (($prefix === '') === ($class === '')) {
				throw new InvalidArgumentException('spacing: "' . $title . '" needs either a "prefix" or a "class", not both and not none');
			}
			if ($prefix !== '' && preg_match('/^[a-z]+$/', $prefix) !== 1) {
				throw new InvalidArgumentException('spacing: "prefix" must be a lowercase class prefix, got "' . $prefix . '"');
			}
			if ($class !== '' && preg_match('/^[A-Za-z0-9_-]+(\s+[A-Za-z0-9_-]+)*$/', $class) !== 1) {
				throw new InvalidArgumentException('spacing: "class" must be a list of classes, got "' . $class . '"');
			}
			$cleanGroups[] = $prefix !== ''
				? ['title' => $title, 'prefix' => $prefix]
				: ['title' => $title, 'class' => $class];
		}

		return ['scales' => $cleanScales, 'groups' => $cleanGroups];
	}

	/**
	 * Neutral template lists (`templates-json`).
	 *
	 * `{LANG}` is substituted by PHP; the driver resolves every relative URL
	 * against the JSON file itself, so a project never has to bake its asset
	 * root into the templates.
	 *
	 * @param array $raw
	 * @return string[]
	 */
	private static function templatesJson(array $raw) {
		$files = self::stringList($raw, 'templates-json', []);
		$lang = defined('LANG') ? LANG : '';
		foreach ($files as $i => $file) {
			$files[$i] = str_replace('{LANG}', $lang, $file);
		}
		return $files;
	}

	/**
	 * The JS contract, safe to inline in a `<script>` block.
	 *
	 * JSON_HEX_TAG is what keeps a `</script>` inside `config` or `content`
	 * from closing the block.
	 *
	 * @return string
	 */
	public function json() {
		$json = json_encode(
			$this->options,
			JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE
		);
		if ($json === false) {
			throw new InvalidArgumentException('Options are not JSON encodable: ' . json_last_error_msg());
		}
		return $json;
	}

	/**
	 * @return array
	 */
	public function toArray() {
		return $this->options;
	}

	/**
	 * @return string
	 */
	public function id() {
		return $this->options['id'];
	}

	/**
	 * @return string
	 */
	public function mode() {
		return $this->options['mode'];
	}

	/**
	 * @return bool
	 */
	public function container() {
		return $this->options['container'];
	}

	/**
	 * @return bool
	 */
	public function editable() {
		return $this->options['editable'];
	}

	/**
	 * @return string
	 */
	public function content() {
		return $this->options['content'];
	}

	/**
	 * @param string $key engine, editorJs, plugins
	 * @return string
	 */
	public function asset($key) {
		return $this->options['assets'][$key];
	}

	/**
	 * Value at a dot-separated path, null when absent.
	 *
	 * A dotted path is what lets one option name (`components.enabled`) be read
	 * from the nested array without a manual `??` at every level.
	 *
	 * @param array $raw
	 * @param string $path
	 * @return mixed
	 */
	private static function dig(array $raw, $path) {
		$value = $raw;
		foreach (explode('.', $path) as $part) {
			if (!is_array($value) or !array_key_exists($part, $value)) return null;
			$value = $value[$part];
		}
		return $value;
	}

	/**
	 * @param array $raw
	 * @return string
	 */
	private static function elementId(array $raw) {
		$id = self::dig($raw, 'element-id');
		if (!is_string($id) or !preg_match(self::ELEMENT_ID_PATTERN, $id)) {
			throw new InvalidArgumentException('element-id is required and must match ' . self::ELEMENT_ID_PATTERN);
		}
		return $id;
	}

	/**
	 * @param array $raw
	 * @param string $key
	 * @param string[] $allowed
	 * @param string $default
	 * @return string
	 */
	private static function enum(array $raw, $key, array $allowed, $default) {
		$value = self::dig($raw, $key);
		if ($value === null) return $default;
		if (!is_string($value) or !in_array($value, $allowed, true)) {
			throw new InvalidArgumentException("$key must be one of: " . implode(', ', $allowed));
		}
		return $value;
	}

	/**
	 * @param array $raw
	 * @param string $key
	 * @param bool $default
	 * @return bool
	 */
	private static function bool(array $raw, $key, $default) {
		$value = self::dig($raw, $key);
		if ($value === null) return $default;
		if (!is_bool($value)) throw new InvalidArgumentException("$key must be a boolean");
		return $value;
	}

	/**
	 * @param array $raw
	 * @param string $key
	 * @param int $default
	 * @param int $min
	 * @return int
	 */
	private static function int(array $raw, $key, $default, $min) {
		$value = self::dig($raw, $key);
		if ($value === null) return $default;
		if (!is_int($value) or $value < $min) {
			throw new InvalidArgumentException("$key must be an integer >= $min");
		}
		return $value;
	}

	/**
	 * @param array $raw
	 * @param string $key
	 * @param string $default
	 * @return string
	 */
	private static function string(array $raw, $key, $default) {
		$value = self::dig($raw, $key);
		if ($value === null) return $default;
		if (!is_string($value)) throw new InvalidArgumentException("$key must be a string");
		return $value;
	}

	/**
	 * An empty string means "not set": no consumer should have to write null.
	 *
	 * @param array $raw
	 * @param string $key
	 * @return string|null
	 */
	private static function nullableString(array $raw, $key) {
		$value = self::string($raw, $key, '');
		return $value === '' ? null : $value;
	}

	/**
	 * @param array $raw
	 * @param string $key
	 * @param string[] $default
	 * @return string[]
	 */
	private static function stringList(array $raw, $key, array $default) {
		$value = self::dig($raw, $key);
		if ($value === null) return $default;
		if (!is_array($value) or !array_is_list($value)) {
			throw new InvalidArgumentException("$key must be a list of strings");
		}
		foreach ($value as $item) {
			if (!is_string($item)) throw new InvalidArgumentException("$key must contain strings only");
		}
		return array_values($value);
	}

	/**
	 * A map with string keys and scalar values: the shape of a query string or
	 * a POST body.
	 *
	 * @param array $raw
	 * @param string $key
	 * @param string[] $reserved Keys the engine writes itself
	 * @return array
	 */
	/**
	 * `{lang: {key: value}}`: the dictionary of every language the dialog edits.
	 *
	 * Empty when the consumer is mono-language. A flat `translations` map cannot
	 * carry this shape, and `scalarMap()` refuses nested arrays on purpose.
	 *
	 * @param  array $raw
	 * @param  string $key
	 * @return array
	 */
	private static function translationsByLang(array $raw, $key) {
		$value = self::dig($raw, $key);
		if ($value === null) return [];
		if (!is_array($value)) throw new InvalidArgumentException("$key must be an array");

		$result = [];
		foreach ($value as $lang => $dictionary) {
			if (!is_string($lang) or preg_match('/^[a-z]{2,3}$/', $lang) !== 1) {
				throw new InvalidArgumentException("$key keys must be language codes");
			}
			if (!is_array($dictionary)) throw new InvalidArgumentException("$key.$lang must be an array");
			$result[$lang] = self::scalarMap([$key => $dictionary], $key);
		}
		return $result;
	}

	/**
	 * `[{code, name}]`: the languages the dialog offers, in display order.
	 *
	 * The engine knows no `LANGS` constant: the consumer names the languages,
	 * and a name is optional (the code is used when it is missing).
	 *
	 * @param  array $raw
	 * @param  string $key
	 * @return array
	 */
	private static function translateLanguages(array $raw, $key) {
		$value = self::dig($raw, $key);
		if ($value === null) return [];
		if (!is_array($value) or array_values($value) !== $value) {
			throw new InvalidArgumentException("$key must be a list");
		}

		$result = [];
		foreach ($value as $item) {
			if (!is_array($item) or !isset($item['code']) or !is_string($item['code'])) {
				throw new InvalidArgumentException("$key items must carry a code");
			}
			if (preg_match('/^[a-z]{2,3}$/', $item['code']) !== 1) {
				throw new InvalidArgumentException("$key codes must be language codes");
			}
			// `and` binds looser than `?:`, which would store a boolean here.
			$name = isset($item['name']) && is_scalar($item['name']) ? (string) $item['name'] : $item['code'];
			$result[] = ['code' => $item['code'], 'name' => $name];
		}
		return $result;
	}

	private static function scalarMap(array $raw, $key, array $reserved = []) {
		$value = self::dig($raw, $key);
		if ($value === null) return [];
		if (!is_array($value)) throw new InvalidArgumentException("$key must be an array");

		$result = [];
		foreach ($value as $k => $v) {
			if (!is_string($k)) throw new InvalidArgumentException("$key keys must be strings");
			if (in_array($k, $reserved, true)) {
				throw new InvalidArgumentException("$key must not contain the reserved key \"$k\"");
			}
			if (!is_scalar($v) and !is_null($v)) {
				throw new InvalidArgumentException("$key values must be scalars");
			}
			$result[$k] = $v;
		}
		return $result;
	}

	/**
	 * Editor configuration: any structure of scalars and arrays, no object.
	 *
	 * @param mixed $value
	 * @param string $name
	 * @return mixed
	 */
	private static function jsonSafe($value, $name) {
		if (is_scalar($value) or is_null($value)) return $value;
		if (!is_array($value)) throw new InvalidArgumentException("$name must be JSON-safe (scalars and arrays only)");
		$result = [];
		foreach ($value as $k => $v) {
			if (!is_string($k) and !is_int($k)) throw new InvalidArgumentException("$name keys must be strings or integers");
			$result[$k] = self::jsonSafe($v, $name . '.' . $k);
		}
		return $result;
	}

	/**
	 * @param array $raw
	 * @return array
	 */
	private static function upload(array $raw) {
		$upload = [];
		foreach (self::UPLOAD_TYPES as $type) {
			$upload[$type] = [
				'browse' => self::nullableString($raw, "upload.$type.browse"),
				'upload' => self::nullableString($raw, "upload.$type.upload"),
				'mode'   => self::enum($raw, "upload.$type.mode", self::UPLOAD_MODES, 'ajax'),
				'window' => [
					'width'  => self::int($raw, "upload.$type.window.width", 400, 1),
					'height' => self::int($raw, "upload.$type.window.height", 400, 1),
				],
			];
		}
		return $upload;
	}

	/**
	 * @param array $raw
	 * @return array
	 */
	private static function components(array $raw) {
		$allowlist = [];
		foreach (self::stringList($raw, 'components.allowlist', []) as $class) {
			$class = ltrim(trim($class), '\\');
			if ($class !== '') $allowlist[] = $class;
		}
		$allowlist = array_values(array_unique($allowlist));

		$components = [
			'enabled'     => self::bool($raw, 'components.enabled', false),
			'allowlist'   => $allowlist,
			'renderUrl'   => self::nullableString($raw, 'components.render-url'),
			'metadataUrl' => self::nullableString($raw, 'components.metadata-url'),
			'strict'      => self::bool($raw, 'components.strict', false),
		];

		// Two transports, one description: this embedded map and the
		// `ComponentRegistry` payload served by `editor/<item>/metadata` both
		// delegate to `ComponentMeta`, so they cannot disagree. A consumer
		// serving the endpoint gets the catalogue on demand instead, and the
		// payload is not embedded in every page.
		if ($components['enabled'] and $components['metadataUrl'] === null) {
			$metadata = ComponentMeta::describe($allowlist);
			if ($metadata !== []) $components['metadata'] = $metadata;
		}

		return $components;
	}

	/**
	 * @param array $raw
	 * @return array
	 */
	private static function autosave(array $raw) {
		return [
			'interval'      => self::int($raw, 'autosave.interval', 0, 0),
			'onBlur'        => self::bool($raw, 'autosave.on-blur', false),
			'onDialogClose' => self::bool($raw, 'autosave.on-dialog-close', false),
		];
	}

	/**
	 * @param array $raw
	 * @return array
	 */
	private static function assets(array $raw) {
		$engine = self::string($raw, 'assets.engine', '');
		if ($engine === '') throw new InvalidArgumentException('assets.engine is required');

		$editorJs = self::string($raw, 'assets.editor-js', '');
		if ($editorJs === '') throw new InvalidArgumentException('assets.editor-js is required');

		return [
			'engine'   => $engine,
			'editorJs' => $editorJs,
			'plugins'  => self::string($raw, 'assets.plugins', ''),
		];
	}

}
