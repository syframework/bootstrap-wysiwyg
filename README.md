# sy/bootstrap-wysiwyg

Shared WYSIWYG engine and `/editor` backend for the `sy/bootstrap-*` plugins.

The package owns the browser engine (driving HugeRTE, the MIT fork of TinyMCE
6), the PHP component, the `/editor` browse/upload backend, the editor asset
locations, the upload extension policy and the server-side component filter. It
depends on `sy/bootstrap` for the generic API, upload and image helpers;
`sy/bootstrap` never depends on this package.

`3.0.0` removed the CKEditor 4 driver: `assets/js/wysiwyg.js` only knows
HugeRTE, the CKEditor 4 plugin files are gone (their behaviour lives in
`assets/js/plugins/hugerte/syplugins.js`), the `{ '@dtd': true }` ACF dialect
is gone, and the schema is expressed with the native HugeRTE keys
(`valid_elements`, `extended_valid_elements`, `invalid_elements`) passed
through the `config` option.

## Requirements

- PHP >= 8.1
- `ext-dom`
- `ext-json`
- `masterminds/html5 ^2.8`
- `sy/bootstrap ^2.0 || ^3.0`

HugeRTE itself is loaded from jsDelivr by default
(`https://cdn.jsdelivr.net/npm/hugerte@1.0.15/hugerte.min.js`), so the browser
needs network access unless a project sets `WYSIWYG_EDITOR_JS` or `HUGERTE_JS`
to a self-hosted build.

The `sy*` features (component dialog, translation widget, locks, insertion
frame, spacing dialog) ship as one HugeRTE plugin, `syplugins.js`, copied next
to the engine under `assets/js/plugins/hugerte/`.

## Installation

```
composer require sy/bootstrap-wysiwyg
```

### Assets

Two files must be reachable from the public directory, at the path
`Wysiwyg\Lib\EditorAssets::engine()` and `::plugins()` return — by default
`/assets/js/wysiwyg.js` and `/assets/js/plugins`:

```
vendor/sy/bootstrap-wysiwyg/assets/js/wysiwyg.js  →  <project>/assets/js/wysiwyg.js
vendor/sy/bootstrap-wysiwyg/assets/js/plugins/    →  <project>/assets/js/plugins/
```

`@sy install` copies them (`sy/project` 8.0.0, `sy/bootstrap` ≥ 2.2, wired on
`post-install-cmd` and `post-update-cmd`), refreshing a file only when the vendor copy is
newer. That replaces both the manual copy and `Project\Composer\Installer::postPackages`,
the per-package bridge dropped in `sy/project 7.0.1`: on a project older than that, run
`composer sy install` after the `composer require`, and again after every upgrade of this
package.

When the engine asset is missing, the browser console reports
`SyWysiwyg engine is not loaded: check assets.engine` and the editor stays
inactive — the page itself keeps working.

## Usage

```php
use Sy\Bootstrap\Wysiwyg\Editor;
use Sy\Bootstrap\Wysiwyg\Lib\EditorAssets;

$editor = new Editor([
    'element-id' => 'article-content',
    'mode'       => 'inline',
    'content'    => $sanitizedHtml,
    'load-url'   => Url::build('api', 'article'),
    'load-data'  => ['id' => $id, 'lang' => $lang],
    'save-url'   => Url::build('api', 'article'),
    'save-data'  => ['id' => $id, 'lang' => $lang],
    'csrf'       => $service->user->getCsrfToken(),
    'upload'     => [
        'image' => ['browse' => $browseUrl, 'upload' => $uploadUrl, 'mode' => 'ajax'],
        'file'  => ['browse' => $browseUrl, 'upload' => $uploadUrl, 'mode' => 'ajax'],
    ],
    'assets' => [
        'engine'    => EditorAssets::engine(),
        'editor-js' => EditorAssets::hugerte(),
    ],
]);

echo $editor; // <div id="article-content">…</div>
```

The component renders the container, loads `assets.editor-js` then
`assets.engine`, and emits a single inline call:

```js
SyWysiwyg.create(document.getElementById("article-content"), { … });
```

`EditorAssets` lives in this package: the engine never guesses a URL from
`WEB_ROOT`. The component still requires explicit `assets.*` options, so a
project can use a CDN or rename its build.

The component loads the engine as `…/wysiwyg.js?v=<stamp>`
(`EditorAssets::version()` — the installed tag, the engine file mtime for a
`dev-*` install, or the `WYSIWYG_VERSION` constant), and the engine forwards
that stamp to the `syplugins` URL it registers. This matters because a CDN
asset answers with a long TTL that no release changes: without the stamp, an
upgraded install keeps running the engine or the plugin the browser cached
first, and a new feature can silently look absent (for example
`components.metadata-url` never being fetched).

### Instance registry

`SyWysiwyg.get(elementId)` returns the instance created for that container, or
`null` after `destroy()`. Consumer adapters use it to drive their own
start/stop buttons without creating a second editor.

### Options

| Option | Type | Default | Role |
|---|---|---|---|
| `element-id` | string | — | required, `/^[A-Za-z][A-Za-z0-9_-]*$/` |
| `mode` | `inline\|classic` | `inline` | `inline: true` on the editable, or a classic editor on a hidden textarea |
| `driver` | `auto\|hugerte` | `auto` | editor library to drive; `hugerte` is the only one since 3.0.0, `auto` resolves to it |
| `container` | bool | `true` | render the element, or attach to an existing one |
| `editable` | bool | `true` | `false` renders the container with no scripts |
| `content` | string | `''` | server-rendered snapshot, already sanitized; re-applied on start when no `load-url` |
| `load-url` / `load-data` | string / array | `null` / `[]` | GET on start; authoritative source of the editable content |
| `save-url` / `save-data` | string / array | `null` / `[]` | POST on save |
| `csrf` / `csrf-url` / `csrf-refresh` | string / string / int | `null` / `null` / `0` | token handling |
| `upload.{image,file}.{browse,upload,mode,window}` | — | `ajax`, 400×400 | upload dialog mapping |
| `config` | array | `[]` | raw HugeRTE init options, forwarded untouched (`valid_elements`, `plugins`, `toolbar`, `style_formats`, …) |
| `theme` | `light\|dark\|auto` | `light` | UI theme of the editor chrome: the driver maps it onto HugeRTE's `skin` (`oxide` / `oxide-dark`) at init; `auto` follows the system preference in the browser; a `skin` set in `config` keeps the last word |
| `preserve-empty` | string[] | `['span','i']` | tags HugeRTE would drop when empty, declared through `extended_valid_elements` |
| `normalize-empty-blocks` | bool | `true` | drop empty `<p>` from the payload |
| `templates-json` | string[] | `[]` | neutral template lists, loaded by the engine before the editor mounts (see §Templates); `{LANG}` is substituted by PHP |
| `templates-preview-url` | string | `null` | endpoint that renders a template for the dialog preview; without it the dialog shows the raw snippet (see §Templates) |
| `extra-plugins` / `remove-plugins` | string[] | `[]` | union with `config` |
| `image-class` | string | `''` | class added to every `<img>`, at insertion and on serialization (e.g. `img-fluid`) |
| `image-strip-style` | bool | `false` | drop the inline `style` of an inserted `<img>` (width/height baked by the dialog) |
| `blocks-indent` | bool | `false` | pretty-print `p` / `div` (indent, line breaks) in `getData()` |
| `components.*` | — | disabled | component filtering, insertion-dialog metadata and optional `render-url` preview / `metadata-url` catalogue / `strict` mode (Place, CMS, Article); `assets.plugins` required when enabled |
| `translations` / `translate-url` / `translate-lang` / `translate-labels` | — | `{}` / null / null / `{}` | `sytranslate` widget: current values, POST endpoint, content language, dialog labels |
| `guard-unload` | bool | `true` | single global `beforeunload` listener |
| `autosave.{interval,on-blur,on-dialog-close}` | — | `0`, false, false | autosave |
| `assets.{engine,editor-js,plugins}` | string | — | `engine` and `editor-js` are required; the CKEditor 4 aliases are gone |

Unknown options are ignored; a mistyped option name never reaches the browser.
Invalid types, reserved `save-data` keys (`content`, `csrf`), a reserved
`load-data` key (`ts`) and non-scalar values throw `InvalidArgumentException`.

### Events

All events are dispatched on `document`, with `elementId` in the detail (never
`id`, which is the business identity carried by `save-data`):

`wysiwyg:ready`, `wysiwyg:start`, `wysiwyg:change`, `wysiwyg:save`,
`wysiwyg:saved`, `wysiwyg:error`, `wysiwyg:stopped`, `wysiwyg:destroyed`.

`wysiwyg:ready` is the only extension point for editor customisation (HugeRTE
options, `editor.on(...)`, schema rules), and `detail.editor` is the library
instance: listeners must filter on
`detail.elementId`, because several editors can live on the same page.
`wysiwyg:save` carries a mutable `detail.content`: a listener may replace it
before the POST.

## Engine lifecycle

```text
start()   GET load-url (authoritative) or content snapshot -> hugerte.init({target, inline}) -> ready -> start
save()    POST save-url {content, csrf, ...save-data} -> saved | error
stop()    save when dirty, then restore and destroy -> stopped
destroy() clears timers and listeners -> destroyed (idempotent)
```

- `load-url` is authoritative: a failed, invalid or content-less load aborts
  `start()`; the engine never falls back to the page DOM. Without `load-url`,
  a non-empty `content` snapshot is re-applied before the editor starts, so
  runtime-injected markup (ads, widgets) is never imported into the editor;
- the body is always `content`, `csrf`, then `save-data`: the engine adds no
  `id`, business identity travels through `save-data`;
- `lastSaved` is an object `{content: string}` or `null`, never a string, and
  `stop()` restores `lastSaved.content`, then the pre-load HTML, then
  `editor.getData()` — in that order, never `undefined`;
- a `status: "ko"` response carrying a fresh `csrf` is replayed exactly once;
  4xx (400/403/404/413) are fatal (restore + destroy), network errors, 429 and
  5xx stay retryable;
- `wysiwyg:stopped` is an end-of-editing event, not a re-render: a consumer
  whose stored HTML differs from its rendered HTML reloads the page.

### Editor driver

The lifecycle above is driver agnostic. A driver owns one editor library and
implements a narrow contract:

```text
prepare(options)                    globals to change before init (dtd, plugins)
config(options, context)            library configuration, engine keys included
mount(element, id, options, config) -> adapter | null
```

An adapter exposes `raw` (the library instance published in `wysiwyg:*
detail.editor`), `ready`, `config`, `getData()`, `setData()`, `destroy()`,
`isDirty()`, `resetDirty()`, `onChange()`, `onBlur()` and `onDialogClose()`.
HugeRTE is the only registered driver since 3.0.0 — the CKEditor 4 driver and
its global-state preparation are gone; `dependencies.driver` (an object) injects
another one, which is how the test suite runs the whole lifecycle without an
editor library. `detail.editor` is always the
library instance, never the adapter, so a consumer that needs library-specific
wiring keeps working unchanged.

Presentation options (`image-class`, `image-strip-style`, `blocks-indent`) are
applied by the driver, so a consumer never repeats that plumbing.

### HugeRTE driver

`driver: "auto"` and `driver: "hugerte"` name the same driver: **HugeRTE**, the
MIT fork of TinyMCE 6. `Editor` loads `assets.editor-js` before the engine.

```php
[
	'driver' => 'hugerte',
	'assets' => [
		'engine'    => EditorAssets::engine(),
		'editor-js' => EditorAssets::hugerte(), // pinned jsDelivr build
		'plugins'   => EditorAssets::plugins(),
	],
]
```

What the driver maps:

| Neutral option | HugeRTE |
|---|---|
| `mode` | `inline: true` + `target`, or a classic editor |
| `config.valid_elements` / `invalid_elements` | forwarded as-is: the schema belongs to the consumer, the engine never translates it |
| `preserve-empty` | `extended_valid_elements: 'span[*],i[*]'` |
| `templates-json` | `templates: [{title, description, content}]` (the screenshot field is dropped) |
| `image-class` | added on `SetContent`, `ExecCommand` and in `GetContent` |
| `image-strip-style` | drops `width` / `height` (attributes and CSS) at the same hooks |
| `upload.image.upload` | `images_upload_handler` → multipart `POST` to `FileManager`, JSON answer |
| `upload.*.browse` | `file_picker_callback` + the `sy-wysiwyg:file-selected` `postMessage` |
| `autosave.on-blur` / `on-dialog-close` | `blur` event; `CloseWindow` (HugeRTE carries no dialog name, any modal close counts) |
| `config` | the raw HugeRTE init object, consumer keys always win |
| `components`, `translations`, `translate-*` | `syplugins`, see below |

`blocks-indent` is ignored: HugeRTE serializes blocks itself.
`image-strip-style` is stricter than the CKEditor driver (which empties the
whole `style` attribute): it removes `width`/`height` only and keeps the rest.

### sy plugins on HugeRTE

`assets/js/plugins/hugerte/syplugins.js` is the HugeRTE port of `sycomponent`,
`sytranslate` and `sywidget`. The driver loads it through `external_plugins`
(the URL is made absolute — HugeRTE would otherwise resolve it against
`base_url`, i.e. against the CDN) and hands it one `sy` object: components,
slots, rendered HTML, translations, `translate-url`, `translate-lang`, labels.

| Source | On screen | Saved |
|---|---|---|
| `<div data-sycomponent="Contact">{CONTACT}</div>` | the rendered HTML, `contenteditable="false"` | the `{CONTACT}` slot, exactly as received |
| `{"key"}` | `<span class="sytranslate" data-key="key">value</span>` | `{"key"}` |
| `data-sylock="attributes"` | a snapshot in `data-sylock-attributes` on the block **and its whole subtree**, editing allowed inside | the original attributes of the subtree |
| `data-sylock="html"` | `contenteditable="false"`, `.mceNonEditable` | the whole block, verbatim |
| `data-sylock` (no value, or any value but `attributes`) | `contenteditable="false"`, `.mceNonEditable` | the whole block, verbatim |

`data-sylock="html"` and the bare `data-sylock` are the same full lock: the
explicit value is the documented one, the bare attribute is the CKEditor 4
form kept for stored content. Any other value locks the block too.

`data-sylock="attributes"` covers the subtree, as the CKEditor 4 widget did:
one lock on an accordion is enough, its links and panels keep `href` and
`data-bs-*` while the editor rewrites them. Every descendant carries its own
snapshot, so the descent stops on a full lock (saved verbatim, nothing to
store). Editing artefacts (`contenteditable`, `spellcheck`, `data-mce-*`) are
never snapshotted nor written back.

**A full lock is opaque for the engine.** HugeRTE rewrites whatever it parses:
with `valid_elements` / `custom_elements` a custom element still loses its
attributes, a `<template>` loses its content, and `v-*` / `{{ mustache }}`
disappear — measured on 1.0.15, no option combination preserves them. So the
block never reaches the parser: `BeforeSetContent` swaps it for an inert
carrier (`div[data-sy-lock-raw]`), `SetContent` rebuilds the real node from the
captured markup, `BeforeGetContent` puts the carrier back and `GetContent`
writes the markup verbatim in place of it. Consequences:

- the saved HTML is the author markup, byte for byte (attribute quoting
  aside), whatever the editor or a plugin did inside meanwhile;
- a component (`data-sycomponent`) or a translation slot placed *inside* a full
  lock is not masked: it is saved as written, the lock wins;
- `data-sylock="attributes"` is **not** opaque: its content stays editable, so
  a web component subtree belongs under a full lock, not under `attributes`.

`sytranslate` adds a toolbar button (icon only, tooltip *Insert a translation*):
it inserts a new slot at the selection, or edits the slot under the caret
(prefilled), POSTs `key`, `value`
and `lang` to `translate-url`, updates every occurrence and reports a refusal
in a HugeRTE notification instead of losing the value.

`sycomponent` ships its own dialog, driven by the catalogue: its toolbar button
(icon only, tooltip *Insérer un composant*) inserts, a double click and the
context-menu entry (*Modifier le composant*) edit. The catalogue comes from `components.metadata`
(embedded by `Config` when there is no endpoint) or `components.metadataUrl`
(`{components: {Class: {label, slot, parameters}}}`); one field is rendered per
constructor parameter (`string`, `text`, `int`, `float`, `bool`, `array`,
`json`), with `*` on required ones and defaults prefilled. Arguments are
sent as JSON in `data-sycomponent-args`; an empty optional field is omitted so
the constructor applies its own default. Editing keeps the source slot, POSTs
`component` + `args` to `render-url` (`{status: 'ok', html}`) and replaces the
locked rendering; a component that is no longer in the allowlist is still
editable (the select is extended with it) but cannot be created.

A consumer that wants its own dialog keeps it: listen to `sycomponentedit` on
the editor (from `wysiwyg:ready`, `event.detail.editor`) and the plugin
delegates the double click instead of opening its own.

The context menu is not `editor.ui.registry.addContextMenu()`: HugeRTE never
opens that one on a `contenteditable="false"` block. Components and
translations therefore get a small menu owned by the plugin (created while it
is shown, `data-mce-bogus="all"`, so it never reaches the saved content), with
*Modifier / Supprimer* entries. Editable text keeps the native menu.

HugeRTE's skin does not paint that menu — the plugin draws it — so it carries
its own palette (`MENU_COLORS`): light, or dark, from the same theme the
translations grid resolves.

Two HugeRTE pitfalls this dialog had to work around: a dialog dropdown is a
`selectbox` (a `select` item throws *The chosen schema did not exist* and no
dialog appears), and `editor.getBody()` is still `null` in a plugin
initializer — the menu is installed on `init`.

#### Insertion palette

The selection frame, the hover ring and the insertion line are 1px strokes
drawn over the content, so they cannot use one fixed colour: a near-black
disappears on a dark page, a near-white on a light one. They take theirs from
CSS variables rather than from hard-coded values:

```css
:root{--sy-insert-ink:17,24,39;--sy-insert-surface:243,244,246;…}
html[data-bs-theme="dark"]{--sy-insert-ink:236,239,243;--sy-insert-surface:30,41,59;…}
```

`data-bs-theme` is Bootstrap 5.3's attribute, already set on `<html>` by the
`sy/project` skeleton and switched live by its theme button. In inline mode the
content document *is* the page, so the palette follows the theme with no code
at all — a switch applies immediately. A classic editor and the CMS edit in
their own iframe, where the attribute does not exist: `insertStyle()` copies it
into the content document, `installInsertLine()` watches the host attribute so a
live switch reaches the frame, and `SetContent` refreshes it after a reload. A
frame opened on a dark page is dark, and turning the page dark turns the frame
dark too. A project that themes its page another way simply overrides the four
variables in its own stylesheet.

#### Translations grid

*All the translations* — the footer button of the translation dialog — opens
the whole dictionary: one row per key, one column per language, a frozen header
row and key column, a filter matching keys and values with accents folded, and a
*missing only* switch. No dialog body can carry that: HugeRTE has no table
widget, and the fields of an `htmlpanel` never reach `api.getData()`. The grid
is therefore an overlay drawn in the content document, `data-mce-bogus="all"`,
and the sheet that paints it is removed when it closes.

That sheet carries two palettes on `--sy-tr-*` variables, like the insertion
affordances:

```css
.sy-wysiwyg-translations{--sy-tr-surface:#fff;…;color-scheme:light}
.sy-wysiwyg-translations[data-bs-theme="dark"]{--sy-tr-surface:#1e293b;…;color-scheme:dark}
```

The overlay carries the theme it resolved on itself, so the dark block is a
selector match and never a second sheet. The theme is the page's
`data-bs-theme` when there is one — `syncHostTheme()` reports it in a CMS frame,
where the attribute does not cross the boundary — and otherwise the skin of the
editor, so a consumer that asked for a dark chrome over an unthemed page
(`theme: 'dark'`) does not get a white panel inside a dark editor.
`color-scheme` hands the same choice to what the browser paints by itself:
scrollbars of the scrolling body, caret and selection of the cells.

### Templates

`templates-json` takes URLs of neutral lists — no per-library template script,
no asset root baked in:

```json
{
	"name": "bootstrap-article",
	"templates": [
		{
			"title": "Article exemple",
			"description": "Structure standard d'un article.",
			"content": "<h1>Title 1</h1>"
		}
	]
}
```

- `name` defaults to the file name without `.json`;
- every entry needs a `title` and a `content`, otherwise it is skipped;
- the lists are fetched before the editor mounts (a template is configuration,
  not content) and `config.templates` is filled from their names unless the
  consumer names its own templates;
- a file that fails to load is skipped: a broken list never prevents editing.

`EditorAssets::templates()` returns the conventional root,
`<web>/assets/wysiwyg/templates`, which `@sy install` copies with the other
assets. The list carries `title`, `description` and `content` only: there is no
screenshot to ship.

#### Rendered preview

The snippet is source, not a page: it may hold `{"key"}` translation markers and
`data-sycomponent` wrappers, which the dialog cannot resolve on its own (the
translations live server-side and the component classes are only known to the
consumer). A consumer that declares `templates-preview-url` gets a real preview;
without it — or when the request fails — the dialog falls back to the raw
snippet, never to an empty panel.

The dialog POSTs `list` (the URL of the neutral list, as the engine read it) and
`index` (the position in that list); a title is translated and not unique, so
the pair identifies the template, not a label. An optional `lang` carries the
content language. The endpoint answers:

```json
{"status": "ok", "html": "<h2>Mon titre</h2>", "css": ["/assets/css/app.css"]}
```

`html` is the translated and component-rendered fragment; `css` are the `<link>`
URLs the rendered components contributed, appended to the page stylesheets
cloned from the editor document. Nothing else crosses the boundary: no JS, no
inline CSS — the preview runs in an iframe with `sandbox="allow-same-origin"`.

The endpoint itself is the shared `Application\Editor\TemplatePreview` trait:

```php
class Place extends \Sy\Bootstrap\Component\Api {
	use FileManager;
	use Render;
	use Metadata;
	use TemplatePreview;
}
```

It only reads a list under the template root (`templatePreviewRoot()`,
`/assets/wysiwyg/templates` by default) and refuses anything else: the URL must
be a `.json` below that root, checked on the path *and* on `realpath()`, so a
`..` never escapes it. Translations go through the page translator
(`templatePreviewTranslators()`, overridden when a consumer has its own
directories) and components through `ComponentFilter` then `ComponentRenderer`
with the same allowlist as `editor/<item>/render`. The same-origin check and the
consumer `security()` run before the action, exactly as for `render`.

## /editor backend

The endpoints below are editor-free since 2.0.0: no `<script>` callback, no
`CKEditorFuncNum` parameter, no `CkFile` trait (`FileManager` carries the code).

`Sy\Bootstrap\Application\Editor` serves the `/editor` browse and upload
actions. The class lives in this package, so bootstrap's
`Application::controllerClass()` resolves the route without knowing where the
backend is implemented. Plugin classes stay in the consuming packages
(`Sy\Bootstrap\Application\Editor\Article`, `...\Content`, `...\Place`) and use
the `FileManager` trait from the same namespace. Browse deletes require the session
CSRF token (`csrf`) in addition to the same-origin check; `browseAction()`
rejects a missing or mismatched token before touching the file.

## Component filtering

`Sy\Bootstrap\Wysiwyg\Lib\ComponentFilter` neutralizes the server-side
components (`data-sycomponent`) that are not in the consumer allowlist. It is
not an HTML sanitizer: run `Sy\Bootstrap\Lib\HtmlSanitizer` first on untrusted
input. An empty allowlist denies every component; Article's default is empty,
so a project must opt in explicitly.

A project adds its own components with `WYSIWYG_COMPONENT_ALLOWLIST`, keyed by
editor type:

```php
define('WYSIWYG_COMPONENT_ALLOWLIST', [
    'article' => ['Project\\Component\\Article\\Map'],
    'content' => ['Project\\Component\\Cms\\Widget'],
    'place'   => ['MAP'],
]);
```

`ComponentFilter::allowlist($editor, $default)` merges these entries with the
consumer default; an absent or invalid entry keeps the default. The package
default is never removed, so the security baseline remains.

`ComponentRenderer::render($html, $allowlist, $container)` instantiates the
allowlisted components, replaces the placeholder by their output and merges
their CSS/JS assets. The `data-sycomponent` wrapper is kept, so the component is
rebuilt on the next render even if `HtmlSanitizer` removed its form controls on
save. The renderer also passes the consumer translators to each component before
rendering, so form labels and component strings follow the page language; it
uses `addTranslators()` rather than `setVar()` to avoid source-slot collisions.

`syplugins.js` masks the rendered component while editing. The engine passes
the source slots and the trusted rendered HTML in the `sy` object
(`config.sy.slots`, `config.sy.rendered`); the plugin injects the rendered HTML
after the editor parsed the content (outside the schema), so component inline
styles are preserved, then restores the source slot on save. A save stores the
source slot, not the rendered form.

`Sy\Bootstrap\Wysiwyg\Lib\ComponentMeta` describes the allowlisted classes for
the insertion dialog. `Config` exposes the result as `components.metadata`:
a human label (`Form Contact`, `Test InlineStyle`), a generated source slot
(`{CONTACT}`, `{INLINE_STYLE}`) and the constructor parameters. The dialog
renders typed fields (string, int, float, bool, array, JSON), validates required
parameters and sends named arguments. Components without a constructor hide the
arguments area; classes that cannot be inspected fall back to a JSON textarea.
The dialog reuses an existing source slot for the same component and arguments,
so inserting a second instance never rewrites the first one.

A consumer can set `components.render-url` to preview the final component before
a save. After an insertion or an edit, the plugin POSTs `component` and `args` to
that URL and replaces the widget content with the returned `html`. The source
slot is untouched, so the next save still serializes the slot. The endpoint must
check the same-origin request, the consumer allowlist and the user permissions;
the engine ships the endpoint as the `Sy\Bootstrap\Application\Editor\Render`
trait, so a consumer only declares its language and translator directories
(`renderLanguage()`, `renderTranslators()`); Article, CMS and any future plugin
share the same implementation. Without a render URL, the
widget keeps the `(save to render)` mask until the next page load.

`Sy\Bootstrap\Wysiwyg\Lib\ComponentRegistry::describe($editor, $allowlist)`
returns the same map as a payload — `{editor, ts, components}` — so the
catalogue can travel on demand: `ts` is the last modification time of the
described classes plus the metadata algorithm itself, kept as information. The
engine ships the endpoint as the `Sy\Bootstrap\Application\Editor\Metadata`
trait; it reuses the same `EditorAllowlist` hooks as `Render`
(`renderAllowlist()`, `renderEditorKey()`, `renderDefaultAllowlist()`), so the
render and metadata endpoints of a consumer can never diverge, and it answers
`304` to a revalidating `If-None-Match` instead of resending the catalogue. The
`ETag` is derived from `{editor, components}` and never from `ts`: a validator
must describe the catalogue, not the clock — a redeploy that only touches mtimes
would otherwise bust every client cache, and a deployment that preserves mtimes
while changing a class would leave clients on a stale catalogue.

A consumer that serves that route declares it as `components.metadata-url`
(e.g. `/editor/article/metadata`) on the editor instance. The embedded
`components.metadata` map is then left out of the payload — the catalogue is no
longer serialized into every page — and `sycomponent` fetches it the first time
the insertion dialog is opened, not when the editor starts, so a page that is
merely read never pays for it. The result is kept for the lifetime of the editor
instance, and the `Cache-Control: private, max-age=0, must-revalidate` header of
the endpoint makes the browser revalidate instead of refetching: a `304` costs
one round-trip and no body. When the request fails, the dialog still opens with
the documented fallbacks (humanized class name, generated source slot) and the
next opening retries. Options that omit `metadata-url` keep the embedded map.

```php
new \Sy\Bootstrap\Wysiwyg\Component('article-content', [
	// …
	'components' => [
		'enabled'      => true,
		'allowlist'    => WYSIWYG_COMPONENT_ALLOWLIST['article'],
		'render-url'   => Url::build('editor', 'article', ['action' => 'render']),
		'metadata-url' => Url::build('editor', 'article', ['action' => 'metadata']),
	],
]);
```

### Component arguments

`data-sycomponent-args` is a JSON **object** keyed by constructor parameter
name, and both render paths spread it as named arguments
(`new $class(...$args)`). That is what lets a reordered constructor keep the
values already stored, and it is why the payload is validated before it reaches
the class (`Wysiwyg\Lib\ComponentArgs`):

| Payload | Result |
|---|---|
| `{"lat":"48.1","lng":"-1.6"}` | accepted |
| `["48.1","-1.6"]` | refused — a positional array would bind by position |
| `{"foo bar":1}` | refused — not a parameter name (`/^[A-Za-z_][A-Za-z0-9_]*$/`) |
| `{"oldName":1}` on a renamed parameter | refused — the class no longer declares it |

`editor/<item>/render` answers `400` with the reason
(`Invalid component arguments: unknown argument "oldName" for …`), and
`ComponentRenderer` logs it and leaves the wrapper in place: a renamed parameter
now names itself in the log instead of disappearing behind `Unknown named
parameter`. A class the metadata cannot describe is not refused here — PHP stays
the judge, and the dialog already falls back to the JSON textarea.

The dialog also distinguishes an **absent** argument from an **empty** one: an
optional string field the user never filled is omitted (the constructor default
applies), while a field the user edited keeps its `""` — so a
`?string $value = 'x'` can genuinely be set to the empty string. Typed
parameters keep falling back to their default, since `""` is not a valid `int`.

### Strict mode

`components.strict` is off by default: the dialog keeps its documented fallbacks
(a JSON textarea for a class it cannot describe, the `(save to render)` mask when
no preview URL is configured). A project can opt in with the
`WYSIWYG_COMPONENT_STRICT` constant, which the Article, CMS and Place
`EditorConfig` forward to the editor:

```php
define('WYSIWYG_COMPONENT_STRICT', true);
```

In strict mode a fallback that would hide a failure is replaced by a visible
error: an undescribed component shows a red notice in the dialog instead of the
JSON textarea and cannot be inserted, a catalogue that never loaded says so
explicitly, and a failed preview displays `(preview unavailable)` instead of
`(save to render)`. Strings are provided by `lang/en.js` and `lang/fr.js`
(`strictUnknown`, `strictCatalogue`, `renderUnavailable`).

An existing component is edited with a double-click or the **Edit component**
context-menu entry. The dialog is prefilled from the current
`data-sycomponent` / `data-sycomponent-args` attributes, and the widget is
re-rendered through the same endpoint. The dialog only edits components still
present in the allowlist; a widget whose component was removed shows a localized
notice and is left untouched. The toolbar icon is the cube SVG at
`assets/js/plugins/sycomponent.svg`, copied next to the plugin file.

The UI language pack is `assets/js/plugins/hugerte/langs/fr.js`: HugeRTE loads
`<base_url>/langs/<code>.js`, which the CDN build does not publish, so `Config`
points `language_url` at the shipped file when the consumer asks for a language
we ship (English is the HugeRTE default and needs no file). A `language_url` set
by the consumer always wins, and an unknown language is left alone rather than
pointed at a 404. The dialog labels come from the same pack. `sycomponent` only
touches the nodes carrying `data-sycomponent`: the mask/unmask pass walks the
editing DOM between `SetContent` and `GetContent`, so any other markup is left
as the author wrote it. The Article consumer uses the connected user's
`language` when available and falls back to the display language for guests.

### Translation and locked-widget plugins

Both behaviours live in `syplugins.js`, described above: the `sytranslate`
button edits `{"key"}` slots in place (POST `key`, `value` and `lang` to
`translate-url`, refusal shown as a notification), and the lock machinery keeps
`data-sylock` blocks and their attributes as the author wrote them. The plugin
reads its payload from `config.sy` — the engine builds it from `translations`,
`translate-url`, `translate-lang` and `translate-labels`, so an option that is
not forwarded leaves the endpoint undefined and the POST never runs.

HugeRTE loads the plugin through `external_plugins`, made absolute against the
page: a relative URL would be resolved against the CDN `base_url`. The button
of every feature the `sy` payload carries is registered by the plugin itself, so
a consumer toolbar only has to name the item it wants to show.

### Adapter-loaded source (CMS)

When the consumer loads the source itself (CMS iframe adapter, no `load-url`),
it replaces the DOM with the source and passes the rendering captured before
that replacement:

```js
instance.setRenderedComponents({ 'Sy\\Bootstrap\\Component\\Place\\Map': '<div>...</div>' });
instance.start();
```

The keys are `data-sycomponent` + `data-sycomponent-args` (newline separated),
the same key the `sycomponent` widget uses. The values win over the ones the
engine could collect from the DOM, because the DOM now contains the `{SLOT}`
source instead of the rendered component. Without that call the components are
masked until the next page load.

## Upload extensions

`Sy\Bootstrap\Wysiwyg\Lib\UploadPolicy` owns the server-side whitelist. The
package defaults live in `UploadPolicy::DEFAULT`; a project can override them
with `WYSIWYG_UPLOAD_EXTENSIONS`, globally or per editor:

```php
define('WYSIWYG_UPLOAD_EXTENSIONS', [
    'image' => ['jpg', 'jpeg', 'png', 'webp'],
    'article' => ['image' => ['jpg', 'jpeg', 'png', 'webp', 'avif']],
    'content' => ['image' => ['jpg', 'png']],
    'place' => ['image' => ['jpg', 'jpeg', 'png'], 'file' => ['pdf']],
]);
```

The `article`, `content` and `place` keys are editor types, not record ids.
Executable extensions (`php`, `html`, `svg`, `js`, ...) are always rejected.
Validation is server-side; the editor is not trusted.

## Tests

```
composer test    # PHP: engine, backend, upload policy and component rendering
npm test         # JS: engine, on jsdom with a HugeRTE stub (npm install first)
```

## License

MIT
