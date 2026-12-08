<?php
namespace Sy\Bootstrap\Wysiwyg\Preset;

/**
 * Bootstrap 5 presets shared by every consumer of the engine.
 *
 * The three editors (`bootstrap-article`, `bootstrap-cms`, `sybootstrap`)
 * must answer the same question the same way: which class aligns, which
 * classes an image may carry, which spacing utilities the dialog offers. Keeping the lists here stops them drifting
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
		// Spacing presets: the dialog can always add them by hand, but the
		// common "centred image with air around it" is one click here.
		['title' => 'Centrée + marge basse', 'class' => 'mx-auto mb-4'],
		['title' => 'Petite marge basse', 'class' => 'mb-2'],
	];

	/**
	 * `link-classes`: classes offered in the link dialog.
	 *
	 * Same shape as `image-classes`, without a mandatory class: a link does
	 * not need one. The first entry (empty) removes the class.
	 *
	 * @var array<int, array{title: string, class: string}>
	 */
	public const LINK_CLASSES = [
		['title' => 'Aucune', 'class' => ''],
		['title' => 'Bouton', 'class' => 'btn btn-primary'],
		['title' => 'Bouton secondaire', 'class' => 'btn btn-secondary'],
		['title' => 'Bouton contour', 'class' => 'btn btn-outline-primary'],
		['title' => 'Bouton discret', 'class' => 'btn btn-link'],
	];

	/**
	 * `spacing` scales: the value appended to a prefix (`mt-3`, `p-0`).
	 *
	 * Bootstrap 5 stops at 5; a project with a custom scale passes its own.
	 */
	public const SPACING_SCALES = ['0', '1', '2', '3', '4', '5'];

	/**
	 * `spacing` groups: one entry per property the dialog offers.
	 *
	 * A group carries either a `prefix` (the value comes from the scales,
	 * `mt-3`) or a fixed `class` (`mx-auto`, where a scale would make no
	 * sense). The dialog rewrites every managed class of the target at
	 * once, so this list is also the contract: a class produced by an
	 * entry missing here would pile up instead of being replaced.
	 *
	 * @var array<int, array{title: string, prefix?: string, class?: string}>
	 */
	public const SPACING_GROUPS = [
		['title' => 'Marge au-dessus', 'prefix' => 'mt'],
		['title' => 'Marge en dessous', 'prefix' => 'mb'],
		['title' => 'Marge à gauche', 'prefix' => 'ms'],
		['title' => 'Marge à droite', 'prefix' => 'me'],
		['title' => 'Marge gauche/droite', 'prefix' => 'mx'],
		['title' => 'Marge haut/bas', 'prefix' => 'my'],
		['title' => 'Marge sur tous les côtés', 'prefix' => 'm'],
		['title' => 'Padding sur tous les côtés', 'prefix' => 'p'],
		['title' => 'Padding au-dessus', 'prefix' => 'pt'],
		['title' => 'Padding en dessous', 'prefix' => 'pb'],
		['title' => 'Padding gauche/droite', 'prefix' => 'px'],
		['title' => 'Padding haut/bas', 'prefix' => 'py'],
		['title' => 'Centrer horizontalement', 'class' => 'mx-auto'],
		['title' => 'Pousser à droite', 'class' => 'ms-auto'],
		['title' => 'Pousser à gauche', 'class' => 'me-auto'],
	];

	/**
	 * `spacing`: the whole option, ready to pass to a consumer config.
	 *
	 * @var array{scales: string[], groups: array<int, array{title: string, prefix?: string, class?: string}>}
	 */
	public const SPACING = ['scales' => self::SPACING_SCALES, 'groups' => self::SPACING_GROUPS];

}
