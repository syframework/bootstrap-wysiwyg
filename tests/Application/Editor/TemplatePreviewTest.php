<?php
namespace Sy\Test\Application\Editor;

use PHPUnit\Framework\TestCase;
use Sy\Bootstrap\Application\Editor\TemplatePreview;
use Sy\Test\Fixtures\PreviewComponent;

// The trait default reads the page language from the application container;
// the package ships no `Project\` class, so the test brings its own double.
require_once __DIR__ . '/../../Fixtures/ProjectContainer.php';

/**
 * Consumer used as the subject: it records the response instead of writing it
 * and keeps the two consumer hooks at their test values.
 */
class TemplatePreviewEndpoint extends \Sy\Bootstrap\Component\Api {

	use TemplatePreview;

	public const COMPONENT_ALLOWLIST = [PreviewComponent::class];

	public $code = null;

	public $data = null;

	public function security() {}

	public function response($code, $data = null) {
		$this->code = $code;
		$this->data = $data;
	}

	protected function templatePreviewLanguage(): string {
		return 'fr';
	}

	protected function templatePreviewTranslators(string $lang): array {
		return [__DIR__ . '/../../Fixtures/lang'];
	}

	public function path($list) {
		return $this->templatePreviewFile($list);
	}

	public function root() {
		return $this->templatePreviewRoot();
	}

}

/**
 * Consumer that keeps the language default: no hook, so the preview language
 * comes from the dialog when it names one and from the page otherwise.
 */
class TemplatePreviewLanguageEndpoint extends \Sy\Bootstrap\Component\Api {

	use TemplatePreview;

	public function security() {}

	public function response($code, $data = null) {}

	public function language() {
		return $this->templatePreviewLanguage();
	}

}

class TemplatePreviewTest extends TestCase {

	private $root;

	private $post;

	private $request;

	private $documentRoot;

	protected function setUp(): void {
		$this->post = $_POST;
		$this->request = $_REQUEST;
		$this->documentRoot = $_SERVER['DOCUMENT_ROOT'] ?? null;
		$_POST = [];
		$_REQUEST = [];

		// The endpoint resolves its lists from the document root, which
		// `TemplatePreviewEndpoint` is instantiated against here.
		$this->root = sys_get_temp_dir() . '/sy-wysiwyg-preview-' . getmypid() . '-' . uniqid();
		mkdir($this->root . '/webroot/assets/wysiwyg/templates', 0777, true);
		$_SERVER['DOCUMENT_ROOT'] = $this->root;
	}

	protected function tearDown(): void {
		$_POST = $this->post;
		$_REQUEST = $this->request;
		if ($this->documentRoot === null) {
			unset($_SERVER['DOCUMENT_ROOT']);
		} else {
			$_SERVER['DOCUMENT_ROOT'] = $this->documentRoot;
		}
		$this->remove($this->root);
	}

	private function remove($path) {
		if (!is_dir($path)) {
			if (is_file($path)) unlink($path);
			return;
		}
		foreach (scandir($path) as $entry) {
			if ($entry === '.' or $entry === '..') continue;
			$this->remove($path . '/' . $entry);
		}
		rmdir($path);
	}

	/**
	 * URL of a list, as the editor reads it in `config.templates`.
	 */
	private function url($name = 'neutral.json') {
		return '/webroot/assets/wysiwyg/templates/' . $name;
	}

	private function writeList($name, array $templates, $url = null) {
		$path = $this->root . '/webroot/assets/wysiwyg/templates/' . $name;
		if ($url !== null) $path = $this->root . $url;
		$dir = dirname($path);
		if (!is_dir($dir)) mkdir($dir, 0777, true);
		file_put_contents($path, json_encode(['templates' => $templates]));
	}

	private function endpoint() {
		return new TemplatePreviewEndpoint();
	}

	public function testRendersTranslationsComponentsAndTheirCss() {
		$this->writeList('neutral.json', [[
			'title'   => 'Neutral',
			'content' => '<div class="row"><h2>{"preview.title"}</h2><div data-sycomponent="Sy\Test\Fixtures\PreviewComponent">{SLOT}</div></div>',
		]]);
		$_POST = ['list' => $this->url(), 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(200, $endpoint->code);
		$this->assertSame('ok', $endpoint->data['status']);
		$this->assertStringContainsString('<h2>Mon titre</h2>', $endpoint->data['html']);
		$this->assertStringContainsString('<span class="preview">Aperçu</span>', $endpoint->data['html']);
		$this->assertSame(['/assets/css/preview.css'], $endpoint->data['css']);
	}

	/**
	 * A same-origin URL may be absolute: only its path is significant.
	 */
	public function testAcceptsAnAbsoluteUrl() {
		$this->writeList('neutral.json', [['content' => '<p>hello</p>']]);
		$_POST = ['list' => 'https://example.test' . $this->url(), 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(200, $endpoint->code);
		$this->assertSame('<p>hello</p>', $endpoint->data['html']);
		$this->assertSame([], $endpoint->data['css']);
	}

	public function testRefusesAMissingList() {
		$_POST = ['index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Missing template list', $endpoint->data['message']);
	}

	public function testRefusesANonNumericIndex() {
		$_POST = ['list' => $this->url(), 'index' => 'a'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Invalid template index', $endpoint->data['message']);
	}

	public function testRefusesAListOutsideTheTemplateRoot() {
		$this->writeList('neutral.json', [['content' => '<p>hello</p>']]);
		$_POST = ['list' => '/webroot/assets/wysiwyg/other.json', 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Unknown template list', $endpoint->data['message']);
	}

	/**
	 * The prefix check runs on the request path, the `realpath()` one on the
	 * resolved file: a `..` that escapes the root must not reach the reader.
	 */
	public function testRefusesADirectoryTraversal() {
		$this->writeList('neutral.json', [['content' => '<p>hello</p>']], '/webroot/assets/neutral.json');
		$_POST = ['list' => '/webroot/assets/wysiwyg/templates/../../../assets/neutral.json', 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Unknown template list', $endpoint->data['message']);
	}

	public function testRefusesANonJsonFile() {
		$this->writeList('neutral.php', [['content' => '<?php echo 1;']]);
		$_POST = ['list' => $this->url('neutral.php'), 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Unknown template list', $endpoint->data['message']);
	}

	/**
	 * Without a document root there is no file to resolve, so no list can be
	 * accepted: the endpoint answers a request error instead of reading a path
	 * it cannot contain.
	 */
	public function testRefusesEveryListWithoutADocumentRoot() {
		$this->writeList('neutral.json', [['content' => '<p>hello</p>']]);
		$_POST = ['list' => $this->url(), 'index' => '0'];
		unset($_SERVER['DOCUMENT_ROOT']);

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Unknown template list', $endpoint->data['message']);
	}

	/**
	 * The dialog names the language of the preview; a value it cannot use — or
	 * no value at all — falls back to the page language, which is the service
	 * value.
	 */
	public function testLanguageComesFromTheDialogThenFromThePage() {
		$container = \Project\Service\Container::getInstance();
		$container->lang = new class {

			public function getLang() {
				return 'de';
			}

		};

		$endpoint = new TemplatePreviewLanguageEndpoint();

		$_POST = ['lang' => 'EN'];
		$this->assertSame('en', $endpoint->language());
		$_POST = ['lang' => 'pt_BR'];
		$this->assertSame('pt-br', $endpoint->language());
		$_POST = ['lang' => 'x1'];
		$this->assertSame('de', $endpoint->language());
		$_POST = [];
		$this->assertSame('de', $endpoint->language());
	}

	public function testRefusesAnUnknownIndex() {
		$this->writeList('neutral.json', [['content' => '<p>hello</p>']]);
		$_POST = ['list' => $this->url(), 'index' => '5'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Unknown template', $endpoint->data['message']);
	}

	public function testRefusesAnEmptyContent() {
		$this->writeList('neutral.json', [['title' => 'Empty']]);
		$_POST = ['list' => $this->url(), 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(400, $endpoint->code);
		$this->assertSame('Unknown template', $endpoint->data['message']);
	}

	public function testResolvesAListToItsRealPath() {
		$this->writeList('neutral.json', [['content' => '<p>hello</p>']]);

		$endpoint = $this->endpoint();

		$this->assertSame(
			realpath($this->root . '/webroot/assets/wysiwyg/templates/neutral.json'),
			$endpoint->path($this->url())
		);
		$this->assertSame('/assets/wysiwyg/templates', $endpoint->root());
	}

	/**
	 * `ComponentFilter` neutralizes what the consumer did not allow: the
	 * preview must not widen the editor allowlist.
	 */
	public function testDoesNotRenderAComponentOutsideTheAllowlist() {
		$this->writeList('neutral.json', [[
			'content' => '<div data-sycomponent="Sy\Test\Fixtures\AssetComponent">asset</div>',
		]]);
		$_POST = ['list' => $this->url(), 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertSame(200, $endpoint->code);
		$this->assertStringNotContainsString('data-sycomponent', $endpoint->data['html']);
		$this->assertStringContainsString('asset', $endpoint->data['html']);
	}

	/**
	 * The iframe gets `<link>` tags only: inline CSS and JS stay out of the
	 * preview, where they would leak into the editor page.
	 */
	public function testDoesNotReturnJsNorInlineCss() {
		$this->writeList('neutral.json', [[
			'content' => '<div data-sycomponent="Sy\Test\Fixtures\PreviewComponent">{SLOT}</div>',
		]]);
		$_POST = ['list' => $this->url(), 'index' => '0'];

		$endpoint = $this->endpoint();
		$endpoint->templatePreviewAction();

		$this->assertArrayNotHasKey('js', $endpoint->data);
		$this->assertSame(['/assets/css/preview.css'], $endpoint->data['css']);
		$this->assertStringNotContainsString('color: blue', implode('', $endpoint->data['css']));
	}

	public function testDefaultsToTheProjectTemplateRoot() {
		$this->assertSame('/assets/wysiwyg/templates', $this->endpoint()->root());
	}

}