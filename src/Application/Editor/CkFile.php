<?php
namespace Sy\Bootstrap\Application\Editor;

/**
 * Deprecated alias of `FileManager`.
 *
 * The trait browses and uploads editor files; it never spoke to CKEditor 4
 * itself, only to the callback URL the editor opened. It keeps the old name
 * so a project that did `use CkFile;` still compiles.
 *
 * @deprecated since 1.17.0, use FileManager
 */
trait CkFile {
	use FileManager;
}
