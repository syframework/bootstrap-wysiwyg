<?php
namespace Sy\Bootstrap\Application\Editor;

use Sy\Bootstrap\Wysiwyg\Lib\ComponentFilter;
use Sy\Bootstrap\Wysiwyg\Lib\ComponentRenderer;
use Sy\Component;
use Sy\Component\WebComponent;

/**
 * Shared `editor/<item>/template-preview` endpoint.
 *
 * The template dialog used to show the raw snippet: a neutral list carries
 * `{"key"}` translation markers and `data-sycomponent` wrappers, which read as
 * source, not as a page. This endpoint renders one entry of one neutral list
 * the way the page would:
 *
 *   - the translation dictionary is resolved through a throw-away component,
 *     exactly like a page template (`Component::render()` pushes it as vars);
 *   - the components go through `ComponentFilter` then `ComponentRenderer`,
 *     with the same allowlist as `editor/<item>/render`;
 *   - their CSS links come back with the HTML, so the preview iframe shows the
 *     real layout.
 *
 * A consumer only writes:
 *
 *   class Place extends \Sy\Bootstrap\Component\Api {
 *       use FileManager;
 *       use TemplatePreview;
 *   }
 *
 * and declares `templates-preview-url` in its `EditorConfig`. No business rule
 * is added here: `Application\Editor::dispatch()` checks the same origin and
 * the consumer's `security()` runs before the action, as for `render`.
 */
trait TemplatePreview {

	use EditorAllowlist;

	/**
	 * Render one template of one neutral list for the dialog preview.
	 *
	 * The request names the list (`list`, the URL the editor read) and the
	 * entry (`index`, its position in that list): a title is translated and not
	 * unique, an index alone means nothing.
	 */
	public function templatePreviewAction() {
		$list  = $this->post('list');
		$index = $this->post('index');

		if (!is_string($list) || $list === '') {
			return $this->requestError(['message' => 'Missing template list']);
		}
		if (!is_string($index) || !ctype_digit($index)) {
			return $this->requestError(['message' => 'Invalid template index']);
		}

		$file = $this->templatePreviewFile($list);
		if ($file === null) {
			return $this->requestError(['message' => 'Unknown template list']);
		}

		$content = $this->templatePreviewContent($file, (int)$index);
		if ($content === null) {
			return $this->requestError(['message' => 'Unknown template']);
		}

		$allowlist = $this->renderAllowlist();
		$lang      = $this->templatePreviewLanguage();
		foreach ($this->templatePreviewTranslators($lang) as $directory) {
			$this->addTranslator($directory, 'php', $lang);
		}

		$container = new WebComponent();
		$container->addTranslators($this->getTranslators());

		try {
			$html = $this->templatePreviewRender($content, $allowlist, $container);
		} catch (\Throwable $e) {
			$this->logWarning($e);
			return $this->requestError(['message' => 'Template render failed']);
		}

		return $this->ok([
			'status' => 'ok',
			'html'   => $html,
			'css'    => $this->templatePreviewCss($container),
		]);
	}

	/**
	 * Filesystem path of a neutral list, or null when it is not one.
	 *
	 * The request carries a URL, never a path: the only accepted URLs are JSON
	 * files under the template root, which `realpath()` then keeps inside that
	 * root. A consumer that stores its lists elsewhere overrides
	 * `templatePreviewRoot()`.
	 *
	 * @param  string $list
	 * @return string|null
	 */
	protected function templatePreviewFile(string $list): ?string {
		$path = parse_url($list, PHP_URL_PATH);
		if (!is_string($path) || $path === '') return null;

		$prefix = rtrim(WEB_ROOT, '/') . $this->templatePreviewRoot();
		if (strpos($path, $prefix . '/') !== 0) return null;
		if (strtolower(pathinfo($path, PATHINFO_EXTENSION)) !== 'json') return null;

		$documentRoot = rtrim((string)($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
		if ($documentRoot === '') return null;

		$realRoot = realpath($documentRoot . $prefix);
		$realFile = realpath($documentRoot . $path);
		if ($realRoot === false || $realFile === false) return null;
		if (strncmp($realFile, $realRoot . DIRECTORY_SEPARATOR, strlen($realRoot) + 1) !== 0) return null;

		return $realFile;
	}

	/**
	 * Content of one entry of a neutral list, or null when it does not exist.
	 *
	 * @param  string $file
	 * @param  int    $index
	 * @return string|null
	 */
	protected function templatePreviewContent(string $file, int $index): ?string {
		$raw = @file_get_contents($file);
		if (!is_string($raw)) return null;

		$data = json_decode($raw, true);
		if (!is_array($data) || !isset($data['templates']) || !is_array($data['templates'])) return null;

		$item = $data['templates'][$index] ?? null;
		if (!is_array($item) || !isset($item['content']) || !is_string($item['content'])) return null;
		if ($item['content'] === '') return null;

		return $item['content'];
	}

	/**
	 * Render the snippet: translations, then components, then their assets.
	 *
	 * @param  string            $content
	 * @param  array             $allowlist
	 * @param  WebComponent      $container Collects the CSS/JS of the components
	 * @return string
	 */
	protected function templatePreviewRender(string $content, array $allowlist, WebComponent $container): string {
		$html = $this->templatePreviewTranslate($content);
		$html = ComponentFilter::sanitize($html, $allowlist);
		return ComponentRenderer::render($html, $allowlist, $container);
	}

	/**
	 * Resolve every `{"key"}` marker with the consumer translator.
	 *
	 * `Component::render()` pushes the whole translation dictionary as template
	 * vars and the template engine substitutes `{"<key>"}`: a throw-away
	 * component is therefore the exact page behaviour, unresolved markers
	 * included (`{"Unknown"}` prints its key).
	 *
	 * @param  string $content
	 * @return string
	 */
	protected function templatePreviewTranslate(string $content): string {
		if (strpos($content, '{"') === false) return $content;

		$component = new Component();
		$component->setTemplateContent($content);
		$component->addTranslators($this->getTranslators());

		return (string)$component;
	}

	/**
	 * CSS links collected from the rendered components, ready for the iframe.
	 *
	 * @param  WebComponent $container
	 * @return string[]
	 */
	protected function templatePreviewCss(WebComponent $container): array {
		$urls = [];
		foreach ($container->getCssLinks() as $links) {
			foreach ($links as $link) {
				$url = is_array($link) ? ($link['url'] ?? '') : $link;
				if (!is_string($url) || $url === '') continue;
				if (!in_array($url, $urls, true)) $urls[] = $url;
			}
		}
		return $urls;
	}

	/**
	 * Web path of the template root, relative to `WEB_ROOT`.
	 *
	 * @return string
	 */
	protected function templatePreviewRoot(): string {
		return '/assets/wysiwyg/templates';
	}

	/**
	 * Language of the preview: the editor content language when the dialog
	 * sends one, the page language otherwise.
	 *
	 * @return string
	 */
	protected function templatePreviewLanguage(): string {
		$lang = $this->post('lang');
		// Normalized before it is validated: the dialog sends `fr` today, but a
		// consumer may forward `FR` or `pt_BR`, which are the same language.
		if (is_string($lang) && $lang !== '') {
			$lang = strtolower(str_replace('_', '-', $lang));
			if (preg_match('/^[a-z]{2}(?:-[a-z]{2,4})?$/', $lang) === 1) return $lang;
		}

		$service = \Project\Service\Container::getInstance();
		return $service->lang->getLang();
	}

	/**
	 * Translation directories of the preview, most specific last.
	 *
	 * Same hook shape as `Render::renderTranslators()`: the default is the page
	 * translator, which is what a neutral list interpolates.
	 *
	 * @param  string $lang
	 * @return string[]
	 */
	protected function templatePreviewTranslators(string $lang): array {
		return [LANG_DIR];
	}

}