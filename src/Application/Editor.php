<?php
namespace Sy\Bootstrap\Application;

/**
 * Editor backend controller (`/editor`): file browser and upload endpoints
 * shared by every editor driver.
 *
 * Plugin classes deliberately stay in the legacy consumer namespace
 * `Sy\Bootstrap\Application\Editor\{Action}` so Article, CMS and Place can
 * provide their own browse/upload actions without living in this package.
 */
class Editor extends \Sy\Bootstrap\Component\Api {

	use Editor\FileManager;

	public function security() {
		$origin = isset($_SERVER['HTTP_ORIGIN']) ? $_SERVER['HTTP_ORIGIN'] : null;
		if (empty($origin) and isset($_SERVER['HTTP_REFERER'])) {
			$origin = $_SERVER['HTTP_REFERER'];
		}
		if (empty($origin)) {
			throw new \Sy\Bootstrap\Component\Api\ForbiddenException('No HTTP origin found');
		}
		if ($_SERVER['SERVER_NAME'] !== parse_url($origin)['host']) {
			throw new \Sy\Bootstrap\Component\Api\ForbiddenException('Server name do not match with HTTP origin');
		}
	}

	public function dispatch() {
		// Check if a plugin editor class exists
		$class = 'Sy\\Bootstrap\\Application\\Editor\\' . $this->action;
		if (class_exists($class)) {
			// Plugin classes replace the generic dispatch, so the same-origin
			// check performed by Component\Api::dispatch() would be skipped
			$this->security();
			$this->setVar('RESPONSE', new $class());
			return;
		}
		parent::dispatch();
	}

}