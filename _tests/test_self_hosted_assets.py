"""Every page of anora-systems.com loads its fonts, icons, styles and scripts from this site.

A font, icon or script loaded from a CDN sends every visitor's IP address to that
provider. Google Fonts loaded that way has cost German sites court rulings and warning
letters, and the privacy policy (datenschutz.html, B.2) promises the site loads nothing
from other servers. The site used Google Fonts, the Tailwind CDN and Font Awesome from
cdnjs until October 2026; see "Self-hosted assets only" in README.md.

The checks run on the built site (_tests/site_build.py), which is exactly what gets published.
Run from the repo root (Python 3.9+, standard library only):

    python -m unittest discover -s _tests -v

The folder starts with an underscore so it is never published.
"""

from __future__ import annotations

import hashlib
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

from site_build import built_site

SITE = built_site()
OWN_ORIGIN = "https://anora-systems.com"

# Hosts that serve fonts, icons or front-end libraries. Script code mentioning one is a runtime load.
FONT_AND_ICON_HOSTS = (
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "fonts.bunny.net",
    "use.typekit.net",
    "p.typekit.net",
    "api.fontshare.com",
    "api.iconify.design",
    "api.simplesvg.com",
    "api.unisvg.com",
    "code.iconify.design",
    "kit.fontawesome.com",
    "use.fontawesome.com",
    "ka-f.fontawesome.com",
    "cdnjs.cloudflare.com",
    "cdn.jsdelivr.net",
    "unpkg.com",
    "cdn.tailwindcss.com",
)

# <link rel> values that make the browser fetch the href. canonical/alternate are only metadata.
FETCHING_LINK_RELS = {
    "stylesheet",
    "icon",
    "shortcut",
    "apple-touch-icon",
    "mask-icon",
    "manifest",
    "preload",
    "modulepreload",
    "prefetch",
    "preconnect",
    "dns-prefetch",
}
SRC_TAGS = {"script", "img", "source", "iframe", "embed", "video", "audio", "track", "input"}
CSS_URL = re.compile(r"url\(\s*['\"]?([^'\")]+)['\"]?\s*\)")
CSS_REMOTE_IMPORT = re.compile(r"@import\s+(?:url\()?\s*['\"]?(?:https?:)?//", re.IGNORECASE)

# The human check (Cap) in assets/cap/, byte for byte as published on npm: @cap.js/widget 0.1.67,
# @cap.js/wasm 0.0.8 and pako 2.1.0. The dashboard and the web UI use the same versions.
CAP_SHA256 = {
    "cap.min.js": "bbdacd5a50140f3c0e092db5b9e27db1b7104fd28a93c066fe03ff99f59ea58e",
    "cap_wasm_bg.wasm": "e4f3c00246a775193661f9277ca1288cd310a6514de166ecc2176ccd26fb06a9",
    "hashwx.wasm": "b1a0dbb3ef444d3c7069e0a5e0a0273ffa4cf8fef62cbbe43761c02f7cd6aff5",
    "pako_inflate.min.js": "fa226c8e1e3556993260e6a5c1fe94e225da59b3418a06811fdc51d308f8bb43",
}


def published_files(suffix: str) -> list[Path]:
    """Files of the built site, skipping any whose path has a part starting with '.' or '_'."""
    return sorted(
        path
        for path in SITE.rglob(f"*{suffix}")
        if not any(part.startswith((".", "_")) for part in path.relative_to(SITE).parts)
    )


class ResourceCollector(HTMLParser):
    """Collects the URLs a page makes the browser fetch, plus inline <style> and <script> code."""

    def __init__(self) -> None:
        super().__init__()
        self.urls: list[str] = []
        self.inline_code: list[str] = []
        self._in_code = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = {name: value or "" for name, value in attrs}
        if tag == "link":
            rels = set(attributes.get("rel", "").lower().split())
            if rels & FETCHING_LINK_RELS and attributes.get("href"):
                self.urls.append(attributes["href"])
        if tag in SRC_TAGS and attributes.get("src"):
            self.urls.append(attributes["src"])
        if tag == "object" and attributes.get("data"):
            self.urls.append(attributes["data"])
        if attributes.get("srcset"):
            self.urls.extend(entry.split()[0] for entry in attributes["srcset"].split(",") if entry.strip())
        if attributes.get("style"):
            self.urls.extend(CSS_URL.findall(attributes["style"]))
        self._in_code = tag in {"style", "script"} and not attributes.get("src")

    def handle_endtag(self, tag: str) -> None:
        if tag in {"style", "script"}:
            self._in_code = False

    def handle_data(self, data: str) -> None:
        if self._in_code:
            self.inline_code.append(data)


def local_target(url: str, base: Path) -> Path | None:
    """The repo file a URL points at, or None if it points at another server."""
    if url.startswith(OWN_ORIGIN + "/"):
        url = url[len(OWN_ORIGIN):]
    parts = urlsplit(url)
    if parts.scheme or parts.netloc:
        return None
    path = unquote(parts.path)
    target = SITE / path.lstrip("/") if path.startswith("/") else base / path
    return target / "index.html" if target.is_dir() else target


class SelfHostedAssetsTest(unittest.TestCase):
    def test_pages_load_resources_only_from_this_repo(self) -> None:
        problems = []
        for page in published_files(".html"):
            collector = ResourceCollector()
            collector.feed(page.read_text(encoding="utf-8"))
            for url in collector.urls:
                if url.startswith("data:"):
                    continue
                target = local_target(url, page.parent)
                name = page.relative_to(SITE).as_posix()
                if target is None:
                    problems.append(f"{name} loads {url} from another server")
                elif not target.exists():
                    problems.append(f"{name} loads {url}, which is not in the repo")
        self.assertEqual(problems, [], "Self-host it under assets/ instead.")

    def test_stylesheets_load_fonts_and_images_only_from_this_repo(self) -> None:
        problems = []
        sources = [(css, css.read_text(encoding="utf-8")) for css in published_files(".css")]
        for page in published_files(".html"):
            collector = ResourceCollector()
            collector.feed(page.read_text(encoding="utf-8"))
            sources.append((page, "\n".join(collector.inline_code)))
        for path, css in sources:
            name = path.relative_to(SITE).as_posix()
            if CSS_REMOTE_IMPORT.search(css):
                problems.append(f"{name} @imports a remote stylesheet")
            if path.suffix != ".css":
                continue  # url() in inline scripts is usually not CSS; inline <style> has none today.

            def check(url: str, must_exist: bool) -> None:
                if url.startswith(("data:", "#")):
                    return
                target = local_target(url.split("?")[0].split("#")[0], path.parent)
                if target is None:
                    problems.append(f"{name} loads {url} from another server")
                elif must_exist and not target.exists():
                    problems.append(f"{name} loads {url}, which is not in the repo")

            # In an @font-face src list the browser takes the first format it supports, so the
            # first file must exist; later fallbacks (Font Awesome's .ttf after its .woff2) are
            # never requested by a current browser and need not ship. None may be remote.
            for face in re.findall(r"@font-face\s*{[^}]*}", css):
                for declaration in re.findall(r"\bsrc\s*:([^;}]*)", face):
                    for index, url in enumerate(CSS_URL.findall(declaration)):
                        check(url, must_exist=index == 0)
            for url in CSS_URL.findall(re.sub(r"@font-face\s*{[^}]*}", "", css)):
                check(url, must_exist=True)
        self.assertEqual(problems, [])

    def test_scripts_fetch_no_font_or_icon_cdn(self) -> None:
        # Only a URL is a load, so a host named in a comment or message would pass.
        problems = []
        scripts = [(js, js.read_text(encoding="utf-8")) for js in published_files(".js")]
        for page in published_files(".html"):
            collector = ResourceCollector()
            collector.feed(page.read_text(encoding="utf-8"))
            scripts.append((page, "\n".join(collector.inline_code)))
        for path, code in scripts:
            # The unchanged Cap widget names three jsDelivr files as its defaults. Our loader
            # js/human-check.js replaces all three with the files beside it, and has its own test.
            if path.relative_to(SITE).as_posix() == "assets/cap/cap.min.js":
                continue
            for host in FONT_AND_ICON_HOSTS:
                if re.search(rf"(?:https?:)?//{re.escape(host)}", code):
                    problems.append(f"{path.relative_to(SITE).as_posix()} loads from {host}")
        self.assertEqual(problems, [])

    def test_cap_files_are_the_pinned_versions(self) -> None:
        cap = SITE / "assets" / "cap"
        for name, expected in CAP_SHA256.items():
            with self.subTest(name):
                self.assertTrue((cap / name).is_file(), f"assets/cap/{name} is missing")
                self.assertEqual(hashlib.sha256((cap / name).read_bytes()).hexdigest(), expected)

    def test_the_human_check_licences_are_linked_and_complete(self) -> None:
        cap = SITE / "assets" / "cap"
        # hashwx.wasm is HashWX under the LGPL, not Cap's Apache 2.0, though its npm package
        # says otherwise. The LGPL builds on the GPL, so both texts ship, with the source commit.
        hashwx_source = "tevador/hashwx/tree/74b567a31276a4c5d7cb232a5b7639467f49f961"
        parts = {
            "LICENSE-cap.txt": ("Apache License", "Copyright 2025 Tiago"),
            "LICENSE-hashwx.txt": (
                "GNU LESSER GENERAL PUBLIC LICENSE",
                "GNU GENERAL PUBLIC LICENSE",
                "Copyright (c) 2020-2026 tevador",
                f"https://github.com/{hashwx_source}",
            ),
            "LICENSE-pako.txt": ("The MIT License", "Jean-loup Gailly"),
        }
        for licence, texts in parts.items():
            for page in ("open-source-lizenzen.html", "en/open-source-licenses.html"):
                with self.subTest(page=page, licence=licence):
                    html = (SITE / page).read_text(encoding="utf-8")
                    self.assertIn(f'assets/cap/{licence}"', html)
                    self.assertIn(f'href="https://github.com/{hashwx_source}"', html)
            with self.subTest(licence=licence):
                self.assertTrue((cap / licence).is_file(), f"assets/cap/{licence} is missing")
                text = (cap / licence).read_text(encoding="utf-8")
                for part in texts:
                    self.assertIn(part, text)

    def test_the_cap_loader_replaces_the_widgets_jsdelivr_addresses(self) -> None:
        # The widget reads these settings from window; without them it loads the files from jsDelivr
        # and names our origin in its link to trycap.dev.
        code = (SITE / "js" / "human-check.js").read_text(encoding="utf-8")
        request = "script.src = capFile('cap.min.js')"
        self.assertEqual(code.count(request), 1)
        before = code[:code.index(request)]
        for name in ("CAP_CUSTOM_WASM_URL", "CAP_CUSTOM_HASHWX_URL", "CAP_PAKO_URL"):
            with self.subTest(name):
                files = re.findall(rf"window\.{name} = capFile\('([^']+)'\);", before)
                self.assertEqual(len(files), 1, f"js/human-check.js must set {name} before it requests the widget")
                self.assertTrue((SITE / "assets" / "cap" / files[0]).is_file(), f"assets/cap/{files[0]} is missing")
        self.assertIn("window.CAP_DISABLE_WIDGET_REF = true;", before)
        self.assertRegex(before, r"window\.CAP_CUSTOM_FETCH = fetchWithin\(")

    def test_every_page_links_the_fonts_and_the_compiled_css(self) -> None:
        # The Tailwind config sets Inter; without fonts.css a page falls back to Arial, and
        # without site.css it has no styles at all.
        missing = [
            f"{page.relative_to(SITE).as_posix()} does not link {stylesheet}"
            for page in published_files(".html")
            for stylesheet in ("assets/fonts/fonts.css", "assets/css/site.css")
            if stylesheet not in page.read_text(encoding="utf-8")
        ]
        self.assertEqual(missing, [])

    def test_no_page_loads_the_tailwind_play_script(self) -> None:
        # The play script compiled CSS in every visitor's browser; the build compiles it once.
        self.assertEqual(
            [p.relative_to(SITE).as_posix() for p in published_files(".html") if "tailwindcss-play" in p.read_text(encoding="utf-8")],
            [],
        )

    def test_font_stylesheet_declares_fonts_that_exist(self) -> None:
        fonts_css = SITE / "assets" / "fonts" / "fonts.css"
        faces = re.findall(r"@font-face\s*{[^}]*}", fonts_css.read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(faces), 7, "Inter, Outfit and Fira Code should all be declared")
        for face in faces:
            for url in CSS_URL.findall(face):
                self.assertTrue((fonts_css.parent / url).exists(), f"fonts.css points at missing {url}")


if __name__ == "__main__":
    unittest.main()
