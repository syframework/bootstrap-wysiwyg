<?php
namespace Project\Service;

/**
 * Stand-in for the application container.
 *
 * `Application\Editor\TemplatePreview` reads the page language from the real
 * container when the dialog sends none, and the package itself ships no
 * `Project\` class: the trait default is exercised against this double, which
 * carries the one service it reads.
 */
class Container {

	public $lang = null;

	public static $instance = null;

	public static function getInstance() {
		if (self::$instance === null) self::$instance = new self();
		return self::$instance;
	}

}