<?php
namespace Sy\Test\Fixtures;

use Sy\Component\WebComponent;

/**
 * Component used by the `Editor\TemplatePreview` tests: it translates one
 * label, ships one CSS link, one inline CSS rule and one JS link, so the test
 * can check what the preview returns and what it drops.
 */
class PreviewComponent extends WebComponent {

	public function __construct() {
		parent::__construct();
		$this->setTemplateContent('<span class="preview">{"preview.label"}</span>');
		$this->addCssLink('/assets/css/preview.css');
		$this->addCssCode('.preview { color: blue; }');
		$this->addJsLink('/assets/js/preview.js');
	}

}
