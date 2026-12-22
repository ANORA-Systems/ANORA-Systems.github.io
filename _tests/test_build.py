"""The build (_build/build.py) renders its templates correctly and gives every page its SEO tags.

Canonical, hreflang and sitemap.xml come from _build/pages.py. These checks make sure each
built page names itself as canonical, that a German page and its English counterpart point at
each other, and that the sitemap lists every indexed page and no archived one.

Run from the repo root (Python 3.9+, standard library only):

    python -m unittest discover -s _tests -v
"""

from __future__ import annotations

import datetime
import json
import re
import unittest

from site_build import build, built_site

SITE = built_site()


def render(template: str, **values) -> str:
    return build.render(build.parse(template, "test"), [values], "test")


class TemplateTest(unittest.TestCase):
    def test_values_blocks_and_loops(self) -> None:
        self.assertEqual(render("{{ a }}-{{ t.b }}", a="x", t={"b": "y"}), "x-y")
        self.assertEqual(render("{{# if on }}yes{{ else }}no{{/ if }}", on=False), "no")
        self.assertEqual(render("{{# each items }}[{{ n }}{{ sep }}]{{/ each }}", items=[{"n": 1}, {"n": 2}], sep=";"), "[1;][2;]")

    def test_a_block_tag_alone_on_its_line_takes_the_line(self) -> None:
        self.assertEqual(render("a\n    {{# if on }}\nb\n    {{/ if }}\nc\n", on=True), "a\nb\nc\n")

    def test_mistakes_stop_the_build(self) -> None:
        for template in ("{{ missing }}", "{{# if on }}open", "{{/ if }}", "{{# loop x }}{{/ loop }}"):
            with self.subTest(template=template), self.assertRaises(build.BuildError):
                render(template, on=True)


class HighlightTest(unittest.TestCase):
    """highlight_code() colours code blocks without changing a character of the code."""

    SAMPLES = {
        "json": '{\n  "name": "a \\"true\\" <b> // no comment",  // a comment\n  "unit": null, "n": [-1, 2e3, 0.8], "ok": true\n}',
        "bash": "curl -G https://api.anora-systems.com/x \\\n  -H \"x_api_key: $KEY\" --max-time 180 \\\n  --data-urlencode 'a=[{\"b\": 1}]'\n\n# {\"valid\": true}",
        "python": 'import json\nfor spec in r.json()["specs"]:  # loop\n    print({"a": 1}, None, \'x\')',
        "http": 'POST /api/v2/specifications\nx_api_key: <API_KEY>\n\n{"name": "Weight"}\n\n// 200: {"ok": true}',
    }

    def plain(self, html: str) -> str:
        return build.unescape(re.sub(r"</?span[^>]*>", "", html))

    def test_the_text_is_unchanged(self) -> None:
        for lang, text in self.SAMPLES.items():
            with self.subTest(lang=lang):
                self.assertEqual(self.plain(build.highlight(text, lang)), text)

    def test_tokens_get_their_kind(self) -> None:
        html = build.highlight(self.SAMPLES["json"], "json")
        self.assertIn('<span class="tok-key">"name"</span>', html)
        self.assertIn('<span class="tok-str">"a \\"true\\" &lt;b&gt; // no comment"</span>', html)
        self.assertIn('<span class="tok-com">// a comment</span>', html)
        self.assertIn('<span class="tok-lit">null</span>', html)
        self.assertIn('<span class="tok-num">0.8</span>', html)
        bash = build.highlight(self.SAMPLES["bash"], "bash")
        self.assertIn('<span class="tok-lit">curl</span>', bash)
        self.assertIn('<span class="tok-lit">--max-time</span>', bash)
        self.assertIn('<span class="tok-com"># {"valid": true}</span>', bash)
        http = build.highlight(self.SAMPLES["http"], "http")
        self.assertIn('<span class="tok-lit">POST</span> /api/v2/specifications', http)
        self.assertIn('<span class="tok-key">x_api_key</span>: &lt;API_KEY&gt;', http)

    def test_unknown_languages_and_markup_stop_the_build(self) -> None:
        for html in ('<code class="language-cobol">x</code>', '<code class="language-json"><b>x</b></code>'):
            with self.subTest(html=html), self.assertRaises(build.BuildError):
                build.highlight_code(html, "test")

    def test_every_code_block_on_the_api_page_is_coloured(self) -> None:
        html = (SITE / "en" / "api-documentation.html").read_text(encoding="utf-8")
        blocks = re.findall(r"<pre[^>]*>\s*<code([^>]*)>", html)
        self.assertGreater(len(blocks), 40)
        for attrs in blocks:
            self.assertRegex(attrs, r"\blanguage-[a-z]+\b")
        self.assertIn('<span class="tok-key">', html)
        css = (SITE / "assets" / "css" / "site.css").read_text(encoding="utf-8")
        for kind in ("key", "str", "num", "lit", "com"):
            self.assertRegex(css, rf"(^|}})\.tok-{kind}{{", f"the light colour for tok-{kind} is missing")
            self.assertIn(f".code-dark .tok-{kind}{{", css)


class ExampleDataTest(unittest.TestCase):
    """demo/examples.json holds search results in the API's response shape (js/example-box.js)."""

    def test_examples_have_the_shape_the_example_box_reads(self) -> None:
        data = json.loads((build.REPO / "demo" / "examples.json").read_text(encoding="utf-8"))
        self.assertIsInstance(data.get("placeholder"), bool)
        self.assertGreaterEqual(len(data["examples"]), 1)
        for example in data["examples"]:
            with self.subTest(example=example.get("slug")):
                self.assertEqual(set(example["input"]), {"product_name", "brand"})
                self.assertEqual(set(example["category"]), {"de", "en"})
                if "typical_listing" in example:  # optional illustration
                    self.assertEqual(set(example["typical_listing"]), {"de", "en"})
                datetime.date.fromisoformat(example["recorded_at"])
                self.assertGreater(example["duration_ms"], 0)
                response = example["response"]
                for spec in response["specs"]:
                    self.assertTrue(spec["value"], f"{spec['name']} is in specs without a value")
                    for value in spec["value"]:
                        self.assertTrue(0 <= value["confidence"] <= 1)
                        self.assertTrue(value["sources"])
                for spec in response["not_found"]:
                    self.assertEqual(spec["value"], [])

    def test_listing_values_read_as_in_the_example_box(self) -> None:
        self.assertEqual(build.format_spec_value(2815.0, "mAh", "de"), "2.815 mAh")
        self.assertEqual(build.format_spec_value(2815.0, "mAh", "en"), "2,815 mAh")
        self.assertEqual(build.format_spec_value([7.4, 71.5, 146.7], "mm", "de"), "7,4 × 71,5 × 146,7 mm")
        self.assertEqual(build.format_spec_value([1920, 1080], None, "de", grouped=False), "1920 × 1080")
        self.assertEqual(build.format_spec_value("True", None, "de"), "Ja")
        self.assertEqual(build.format_spec_value("Apple A14 Bionic", None, "en"), "Apple A14 Bionic")


class BenchmarkTest(unittest.TestCase):
    """The benchmark page's numbers (_build/benchmark.json) and its raw data CSV (_tools/make_benchmark.py)."""

    def test_numbers_read_as_on_the_page(self) -> None:
        self.assertEqual(build.format_percent(0.9219, "de"), "92,2 %")
        self.assertEqual(build.format_percent(0.9219, "en"), "92.2%")
        self.assertEqual(build.format_percent(1.0, "de"), "100 %")
        self.assertEqual(build.format_count(1656, "de"), "1.656")
        self.assertEqual(build.leader(0.95, 0.95), {"ss_bold": True, "man_bold": True, "ss_only": False, "man_only": False})
        self.assertTrue(build.leader(0.028, 0.036, higher_is_better=False)["ss_only"])

    def test_the_page_shows_the_numbers_and_links_the_csv(self) -> None:
        data = json.loads(build.BENCHMARK_FILE.read_text(encoding="utf-8"))
        for page, lang in (("benchmark.html", "de"), ("en/benchmark.html", "en")):
            with self.subTest(page=page):
                html = (SITE / page).read_text(encoding="utf-8")
                self.assertIn(build.format_percent(data["compare"]["specscout"]["found"], lang), html)
                self.assertEqual(html.count("<circle "), len(data["confidence"]["bands"]))
                self.assertIn('downloads/specscout-benchmark.csv"', html)
        self.assertTrue((SITE / "downloads" / "specscout-benchmark.csv").is_file())

    def test_the_time_calculator_starts_with_the_scripts_values(self) -> None:
        # The same cases as _tests/time-calculator.test.js: what the build writes before the
        # script runs must read exactly as what js/time-calculator.js writes.
        self.assertEqual(build.calc_duration(18.5, "de"), "18,5 s")
        self.assertEqual(build.calc_duration(37, "de"), "37 s")
        self.assertEqual(build.calc_duration(90, "de"), "~2 min")
        self.assertEqual(build.calc_duration(3600, "de"), "~1 h")
        self.assertEqual(build.calc_duration(5 * 3600 + 900, "en"), "~5.3 h")
        self.assertEqual(build.calc_duration(5000 * 23.0135 * 60, "en"), "~1,918 h")
        self.assertEqual(build.calc_working_days(7.9 * 3600, "de"), "")
        self.assertEqual(build.calc_working_days(8 * 3600, "en"), "≈ 1 working day")
        self.assertEqual(build.calc_working_days(100 * 23.0135 * 60, "de"), "≈ 4,8 Arbeitstage")
        for page, lang in (("benchmark.html", "de"), ("en/benchmark.html", "en")):
            with self.subTest(page=page):
                html = (SITE / page).read_text(encoding="utf-8")
                context = build.benchmark_context(lang)
                self.assertIn("data-time-calculator", html)
                self.assertIn(f'data-out="specscout">{context["calc_ss"]}<', html)
                self.assertIn(f'data-out="manual">{context["calc_manual"]}<', html)
                self.assertIn("js/time-calculator.js", html)

    def test_the_csv_leaves_out_the_customers_products(self) -> None:
        import csv
        import importlib.util

        spec = importlib.util.spec_from_file_location("make_benchmark", build.REPO / "_tools" / "make_benchmark.py")
        make_benchmark = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(make_benchmark)
        data = json.loads(build.BENCHMARK_FILE.read_text(encoding="utf-8"))
        text = (build.REPO / "downloads" / "specscout-benchmark.csv").read_text(encoding="utf-8-sig")
        rows = list(csv.DictReader(text.splitlines()))
        self.assertEqual(len(rows), data["csv"]["specs"])
        self.assertEqual(len({row["product"] for row in rows}), data["csv"]["products"])
        self.assertLess(data["csv"]["specs"], data["test_set"]["specs"])
        self.assertTrue(make_benchmark.CSV_EXCLUDED_CATEGORIES)
        self.assertFalse([row for row in rows if row["category"] in make_benchmark.CSV_EXCLUDED_CATEGORIES])
        self.assertNotIn("(withheld)", text)


class PagesTest(unittest.TestCase):
    def test_no_template_tag_is_left_in_a_page(self) -> None:
        leftovers = [p.relative_to(SITE).as_posix() for p in SITE.rglob("*.html") if "{{" in p.read_text(encoding="utf-8")]
        self.assertEqual(leftovers, [])

    def test_every_page_is_its_own_canonical_and_pairs_point_at_each_other(self) -> None:
        for pair in build.PAIRS:
            pages = [p for p in (pair.de, pair.en) if p]
            expected_alternates = (
                [("de", build.url_of(pair.de)), ("en", build.url_of(pair.en)), ("x-default", build.url_of(pair.en))]
                if len(pages) == 2 else []
            )
            for page in pages:
                with self.subTest(page=page):
                    html = (SITE / page).read_text(encoding="utf-8")
                    self.assertEqual(re.findall(r'<link rel="canonical" href="([^"]+)">', html), [build.url_of(page)])
                    alternates = re.findall(r'<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">', html)
                    self.assertEqual(alternates, expected_alternates)
                    self.assertEqual(re.search(r'<html lang="(\w+)"', html).group(1), "en" if page.startswith("en/") else "de")

    def test_german_frames_keep_visitors_on_the_german_site(self) -> None:
        for frame, source in build.FRAMED.items():
            with self.subTest(frame=frame):
                html = (SITE / frame).read_text(encoding="utf-8")
                english = (SITE / source).read_text(encoding="utf-8")
                self.assertEqual(re.findall(r'<link rel="canonical" href="([^"]+)">', html), [build.url_of(source)])
                self.assertNotIn('hreflang="', html.split("</head>")[0])
                self.assertEqual(re.search(r'<html lang="(\w+)"', html).group(1), "de")
                self.assertIn(f'href="{build.STRINGS["de"]["imprint_href"]}"', html)  # German footer
                self.assertIn(f'aria-current="page" class="text-sm font-medium text-anoraTeal transition hover:text-anoraTeal">{build.STRINGS["de"]["docs"]}<', html)
                self.assertIn(f'<a href="{build.relative_href(frame, source)}" hreflang="en"', html)
                self.assertIn(f'<a href="{build.relative_href(source, frame)}" hreflang="de"', english)
                self.assertNotIn(build.url_of(frame), (SITE / "sitemap.xml").read_text(encoding="utf-8"))
        for page in SITE.glob("*.html"):
            if page.name in build.FRAMED:  # a frame's EN switch leads to the English page
                continue
            with self.subTest(page=page.name):
                self.assertNotRegex(page.read_text(encoding="utf-8"), r'href="en/(' + "|".join(re.escape(s[3:-5]) for s in build.FRAMED.values()) + r')\b',
                                    "a German page links the English page instead of its German frame")

    def test_every_page_has_a_link_preview_in_its_language(self) -> None:
        for page in SITE.rglob("*.html"):
            relative = page.relative_to(SITE).as_posix()
            with self.subTest(page=relative):
                html = page.read_text(encoding="utf-8")
                lang = "en" if relative.startswith("en/") else "de"
                images = re.findall(r'<meta property="og:image" content="([^"]+)">', html)
                self.assertEqual(images, [f"{build.SITE}/media/social-share-{lang}.png"])
                self.assertTrue((SITE / "media" / f"social-share-{lang}.png").is_file())
                self.assertEqual(re.findall(r'<meta property="og:url" content="([^"]+)">', html), [build.url_of(relative)])

    def test_every_contact_form_has_a_text_for_each_error(self) -> None:
        # js/contact-form.js showError() shows the [data-error-text] of the kind
        # send() answered and writes the count into the tooLong text's
        # [data-over]. A page without one would show an empty box, or none.
        kinds = ["failed", "busy", "wait", "tooLong"]
        pages = [p for p in sorted(SITE.rglob("*.html")) if "data-contact-form" in p.read_text(encoding="utf-8")]
        self.assertEqual(len(pages), 4, [p.relative_to(SITE).as_posix() for p in pages])
        for page in pages:
            with self.subTest(page=page.relative_to(SITE).as_posix()):
                html = page.read_text(encoding="utf-8")
                self.assertEqual(re.findall(r'data-error-text="(\w+)"', html), kinds)
                self.assertRegex(html, r'data-error-text="tooLong"[^>]*>[^<]*<span data-over></span>')

    def test_a_form_without_its_script_sends_nothing(self) -> None:
        # If js/contact-form.js does not load, the browser submits the form itself. Without a
        # method that is a GET, which puts the name, email address and message into the page's
        # address. "dialog" does nothing for a form that is not inside a <dialog>.
        for page in ("contact.html", "enterprise.html", "en/contact.html", "en/enterprise.html"):
            with self.subTest(page=page):
                html = (SITE / page).read_text(encoding="utf-8")
                forms = re.findall(r"<form[^>]*>", html)
                self.assertEqual(len(forms), 1)
                self.assertIn(' method="dialog"', forms[0])
                self.assertNotIn("formmethod", html)
                self.assertNotIn("<dialog", html)

    def test_every_form_page_has_the_human_check(self) -> None:
        # js/human-check.js fills the [data-human-check] of js/contact-form.js. A page
        # without one, or with the scripts in another order, has a form that cannot send.
        css = (SITE / "assets" / "css" / "site.css").read_text(encoding="utf-8")
        self.assertTrue(".min-h-14{" in css, "the class that reserves the box's height is not in site.css")
        for page in ("contact.html", "enterprise.html", "en/contact.html", "en/enterprise.html"):
            with self.subTest(page=page):
                html = (SITE / page).read_text(encoding="utf-8")
                boxes = re.findall(r"<div data-human-check[^>]*></div>", html)
                self.assertEqual(len(boxes), 1)
                self.assertEqual(html.count("data-human-check"), 1)
                # As high as the box, so nothing jumps when the script fills it.
                self.assertRegex(boxes[0], r'class="[^"]*\bmin-h-14\b')
                trap, box, error = (html.index(part) for part in ('name="website"', "data-human-check", "data-error>"))
                self.assertLess(trap, box)
                self.assertLess(box, error)
                scripts = re.findall(r'<script src="(?:\.\./)?js/([\w-]+\.js)', html)
                for form in ("contact-form.js", "call-scheduler.js"):
                    self.assertLess(scripts.index("human-check.js"), scripts.index(form))

    def test_privacy_pages_name_the_human_check_of_the_forms(self) -> None:
        # B.2 to B.4 describe what the forms do; each has to point at the check in A.13.
        for page in ("datenschutz.html", "en/privacy.html"):
            html = (SITE / page).read_text(encoding="utf-8")
            for section, following in (("B.2", "B.3"), ("B.3", "B.4"), ("B.4", "C.1")):
                with self.subTest(page=page, section=section):
                    text = html.split(f">{section} ", 1)[1].split(f">{following} ", 1)[0]
                    self.assertIn("(A.13)", text)

    def test_structured_data_is_valid_json(self) -> None:
        for page in SITE.rglob("*.html"):
            for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', page.read_text(encoding="utf-8"), re.S):
                with self.subTest(page=page.relative_to(SITE).as_posix()):
                    self.assertEqual(json.loads(block)["@context"], "https://schema.org")

    def test_sitemap_lists_indexed_pages_and_no_archived_ones(self) -> None:
        sitemap = (SITE / "sitemap.xml").read_text(encoding="utf-8")
        listed = re.findall(r"<loc>([^<]+)</loc>", sitemap)
        expected = [build.url_of(p) for pair in build.PAIRS if pair.sitemap for p in (pair.de, pair.en) if p]
        self.assertEqual(sorted(listed), sorted(expected))
        for page in SITE.rglob("*.html"):
            if 'name="robots" content="noindex' in page.read_text(encoding="utf-8"):
                self.assertNotIn(build.url_of(page.relative_to(SITE).as_posix()), listed)


if __name__ == "__main__":
    unittest.main()
