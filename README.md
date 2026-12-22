# anora-systems.com

The public website of ANORA Systems. A small Python script (standard library only) builds it into plain HTML and CSS; GitHub Actions builds `main` and publishes it with GitHub Pages. There is no npm and no framework; Node runs only the script tests (see Tests).

## Build and preview

```bash
python _tools/serve.py        # builds, serves http://localhost:8000, rebuilds on every change
python _build/build.py        # only builds, into _site/
```

The first build downloads Tailwind's standalone CLI (version and SHA-256 pinned in `_build/build.py`) into `_build/bin/`. `_site/` and `_build/bin/` are not committed.

The preview server builds into its own temporary folder and switches to a new build only once it has succeeded, so several servers can run side by side and a reload during a rebuild still shows the last good version. It does not update `_site/`; `python _build/build.py` does.

## How a page is made

Every `*.html` in the repo root (German) and in `en/` (English) is a page source: a front matter block, an optional `<head>` block with tags only this page needs, then the page body.

```html
---
title: Impressum | Anora Systems
description: Optional meta description.
nav: full          (full: the site menu; none: no menu)
footer: yes
---
<main>...</main>
```

The build wraps it in `_build/layouts/page.html`. That layout adds the shared `<head>` (canonical URL, `hreflang` alternates, link preview tags, favicons, stylesheets), the menu and the footer, whose text comes from `_build/pages.py` in both languages. Change the menu or footer there once, not in every page.

The link preview image of each language (`media/social-share-de.png`, `media/social-share-en.png`) is drawn by `python _tools/make_share_images.py`; run it again after changing the homepage headline.

An icon is written as `<i data-lucide="check" class="h-4 w-4"></i>`; the build replaces it with the SVG from `assets/lucide/`.

A code example is written as plain escaped text in `<pre><code class="language-json">…</code></pre>` (also `language-bash`, `language-python`, `language-http`); the build colours it. Add `code-dark` to the `<pre>` of a dark code box so it gets the lighter colours. The colours are in `_build/site.css`.

The example search (`js/example-box.js`) is a search form over the results in `demo/examples.json`, which are in the API's response shape; the site never calls the API. Product name, brand and category are separate searchable dropdowns of the available examples, and results appear after "Search" and a short pause with a spinner. On the homepage the search sits in the dark hero card, which expands to show the result; the Re-commerce page has a light box. The API excerpt on the homepage is built from the same file. The examples are recorded results of the October 2026 benchmark runs (42 products in 16 categories), taken unchanged from the stored search records.

`_build/pages.py` also lists every page with its counterpart in the other language. The build stops on a page that is missing there, and it writes `sitemap.xml` from that list, with each page's `lastmod` taken from its last commit.

## Self-hosted assets only

The site loads nothing from other servers. Fonts, icons and styles ship with it:

| What | Where |
|---|---|
| Fonts (Inter, Outfit, Fira Code) | `assets/fonts/`, declared in `assets/fonts/fonts.css` |
| Icons (Lucide, the apps' set; Font Awesome Free on pages not yet redesigned) | `assets/lucide/` (inlined by the build, see its README), `assets/fontawesome/` |
| Styles (Tailwind CSS 3.4.17) | compiled by the build into `assets/css/site.css`; config in `_build/tailwind.config.js` |
| Images, logos, favicons | `media/` |

The layout links all three stylesheets on every page. Never link a CDN such as Google Fonts, cdnjs, jsDelivr, unpkg, the Tailwind CDN or an icon API. A file loaded from another server sends every visitor's IP address to that provider, and the privacy policy (`datenschutz.html`, section B.2) says the site does not do this. New fonts or icons go into `assets/` with their licence file, and into the "Website" table on both open-source licence pages.

The one exception is the contact form, the Enterprise request and the call request, which talk to two servers of our own: `cap.anora-systems.com` for the human check (Cap), from the moment the visitor starts using a form and not before, and `api.anora-systems.com`, which gets what they typed when they submit it. The check's own files are served from `assets/cap/` (see its README).

## Clean URLs

Pages are files like `contact.html`, but every URL we write leaves out the extension: `https://anora-systems.com/contact`, `en/privacy`. GitHub Pages serves `contact.html` at both addresses. Links, `<link rel="canonical">`, `hreflang` alternates and `sitemap.xml` all use the clean form; a homepage is its folder (`./`, `../`, `en/`, never `index.html`). A link to `contact.html` would still work, but it shows the extension in the address bar and Google reports the page as a duplicate. `python _tools/serve.py` resolves clean URLs the way GitHub Pages does.

## Tests

**Run both suites after every change that could break something**: any change to a page, layout, stylesheet, script, font, icon or image, and any move or rename of a file. Only pure text edits inside one page need no extra run while you work.

**They also run before every commit**, through the pre-commit hook in `.githooks/`. Enable it once per clone:

```bash
git config core.hooksPath .githooks
```

A failing test blocks the commit: fix the cause, never the test, unless the test itself is wrong. `git commit --no-verify` skips the hook; use it only for a failure you understand and that your commit does not touch, and say so in the commit message.

To run them by hand, from the repo root, with no dependencies to install:

```bash
python -m unittest discover -s _tests -v   # Python 3.9+: builds the site, then checks it
node --test                                # Node 20+: call scheduler slots, contact sending, language switch
```

`package.json` is not an npm project. It only tells Node to read `js/*.js` and the tests as CommonJS, so `node --test` does not depend on a `package.json` in a folder above the repo (one there with `"type": "module"` made every test fail with "require is not defined in ES module scope"). The build does not publish it; keep it.

| Test | Checks |
|---|---|
| `_tests/test_build.py` | The templates render as intended; the example data has the shape the example box reads; every built page is its own canonical URL, German and English pages point at each other, the sitemap lists every indexed page and no archived one, and every contact form has a text for each error the sending can answer. |
| `_tests/test_self_hosted_assets.py` | No built page, stylesheet or script loads anything from another server, and every local file a page points at exists. |
| `_tests/test_clean_urls.py` | Links between our pages, canonical and `hreflang` URLs and the sitemap use clean URLs without `.html`, and each one points at a page that exists. |
| `_tests/call-slots.test.js` | The call scheduler (`js/call-slots.js`) offers only valid times: weekdays 9:00 to 16:30 Berlin time without lunch, no public holidays, next-day bookings until 17:30, at most six weeks ahead, correct across the clock changes and in the visitor's time zone. |
| `_tests/keep-fields.test.js` | The language switch (`js/keep-fields.js`) carries only what the visitor changed: an untouched dropdown counts as unchanged (the option it loads on follows the browser's rule, past disabled options and groups), passwords, the honeypot and the fields of a form already sent stay behind, a step of the call request that is not shown keeps its text, a field switched off by "no account yet" keeps its text, and the other page gets every value back and reacts as if it had been typed; a value of the wrong type is left out. The reload link of the human check keeps the same, and with it the times chosen in the call scheduler. |
| `_tests/time-calculator.test.js` | The time calculator in the benchmark page's hero (`js/time-calculator.js`): SpecScout runs up to three products at a time, so one, two or three products take as long as one and no count comes out faster than that; by hand, products take one after the other; the times read as the build writes them before the script runs (seconds, then minutes, then hours, working days from one full day on, in German and English); only whole counts from 1 to 100,000 are taken. |
| `_tests/contact-api.test.js` | Sending the contact form and the call request (`js/contact-api.js`): the request the backend expects, the backend's length limits counted as it counts them (an emoji once; a message over 5000 characters is not sent and says by how much, a subject over 200 is cut, never inside an emoji, and in browsers with `Intl.Segmenter` (all current ones) never inside a flag or an accented letter either), the 20-second timeout, and the wait after a 429: the `Retry-After` header is read as whole seconds (anything else means no wait), the countdown ends on time, and one wait holds the send buttons of both forms. |
| `_tests/human-check.test.js` | The human check in front of the forms (`js/human-check.js`): a form may send only with a solved check, each error of Cap's widget leads to the right text, Cap is contacted only once the visitor uses the form, and the German and English texts are complete. |
| `_tests/forms.test.js` | The two form scripts (`js/contact-form.js`, `js/call-scheduler.js`) with stand-ins for the page and the check: what each answer of the API shows, a wait shared by both forms, late answers, where the focus goes, and the email fallback when a script did not load. |

The Python tests build the site into a temporary folder (`_tests/site_build.py`), so they always check what would be published. Folders starting with `_` are never published. The contact form and call request also have a manual check: after changing `js/contact-api.js`, `js/contact-form.js`, `js/call-scheduler.js`, the contact pages or the Enterprise pages, open `/contact`, `/en/contact`, `/enterprise` and `/en/enterprise` in the preview server, open the scheduler, pick a time and step through the form. Sending only works from https://anora-systems.com, so a local copy always ends on the email fallback. To see the wait after a 429 locally, tick the human check first (see below), then run `fetch = async () => new Response('{"code":"contact_request_rate_limit_exceeded"}', {status: 429, headers: {'Retry-After': '75'}})` in the browser console and send: the send buttons count down from 1:15 and come back at zero.

The human check (`js/human-check.js`) needs a Cap server that allows the preview's address; ours allows only https://anora-systems.com. Run one locally, create a site key there for `http://localhost:8010`, and start the preview with `python _tools/serve.py 8010 --cap http://127.0.0.1:<port>/<site key>/`, which changes the served copy only. After changing the script, the forms or Cap's version, check in a browser: nothing goes to Cap while the page is only read or scrolled; sending without the tick is refused with the focus on the box; ticking works with the mouse and with the space bar, and with one click when the box is the first thing touched; with `cap.min.js` blocked, the line under the box offers a reload and an email; and at 280, 320 and 360 px wide no text in the box is cut off. Until the form is used the box is a still copy, which ignores clicks made by a script (`element.click()`), so an automated check has to use real mouse and keyboard input.

The language switch (`js/keep-fields.js`) also has a manual check for the page side, which the test does not reach: after changing it, a form's fields or the language links, fill some fields of `/enterprise` (a dropdown, a tick box, and an account address with "no account yet" ticked) and of `/contact`, then switch the language. The fields come back on the other page, and unticking "no account yet" shows the address again. Switching from an untouched form loads the other page at the top with nothing filled in, and a form already sent stays empty. For the human check's reload link, block `cap.min.js` in the browser's network tools, fill a form (or pick a time in the call scheduler and fill its details) and select "laden Sie die Seite neu" under the box: the text, the chosen times, the open dialog and the scroll position come back.

## Publishing

`.github/workflows/deploy-pages.yml` runs the tests, builds and deploys on every push to `main`. It needs Pages > Build and deployment > Source set to "GitHub Actions" in the repo settings, and that switch must happen before the build reaches `main`; in "Deploy from a branch" mode Pages would publish the page sources as they are.
