<?php
namespace Sy\Bootstrap\Wysiwyg\Preset;

/**
 * Bootstrap 5 presets shared by every consumer of the engine.
 *
 * The three editors (`bootstrap-article`, `bootstrap-cms`, `sybootstrap`)
 * must answer the same question the same way: which class aligns, which
 * classes an image may carry. Keeping the lists here stops them drifting
 * apart, and a project that wants something else still passes its own
 * `align-classes` / `image-classes`.
 */
final class Bootstrap5 {

	/**
	 * `align-classes`: left, center, right, justify.
	 *
	 * Bootstrap 5 names (`text-start` / `text-end`), not the Bootstrap 4
	 * `text-left` / `text-right` still present in older themes.
	 */
	public const ALIGN_CLASSES = ['text-start', 'text-center', 'text-end', 'text-justify'];

	/**
	 * `image-classes`: offered in the image dialog, on top of
	 * `image-class` (always applied by the engine, so no entry repeats it).
	 *
	 * @var array<int, array{title: string, class: string}>
	 */
	public const IMAGE_CLASSES = [
		['title' => 'Pleine largeur', 'class' => ''],
		['title' => 'Arrondie', 'class' => 'rounded'],
		['title' => 'Ombre', 'class' => 'shadow'],
		['title' => 'Arrondie et ombre', 'class' => 'rounded shadow'],
		['title' => 'Bordure', 'class' => 'img-thumbnail'],
		['title' => 'Cercle', 'class' => 'rounded-circle'],
		['title' => 'Flottante à gauche', 'class' => 'float-start'],
		['title' => 'Flottante à droite', 'class' => 'float-end'],
	];

}
