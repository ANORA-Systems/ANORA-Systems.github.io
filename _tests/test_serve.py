"""The preview server (_tools/serve.py) builds into its own folders and only switches to a finished build.

The real build is swapped for a fake one that writes a single page: whether the build works is
checked by the other tests, these only check how the server handles its build folders.

Run from the repo root (Python 3.9+, standard library only):

    python -m unittest discover -s _tests -v
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "_tools"))
import serve  # noqa: E402


def fake_build(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    (out / "index.html").write_text("ok", encoding="utf-8")


def broken_build(out: Path) -> None:
    raise RuntimeError("broken edit")


def rebuild(build=fake_build) -> str:
    """Rebuilds with a fake build; returns the last line the server printed."""
    # rebuild() reloads the build code; keep the module as it is so the fake stays in place
    with mock.patch.object(serve.importlib, "reload", lambda module: module), \
            mock.patch.object(serve.build, "build", build), mock.patch("builtins.print") as printed:
        serve.rebuild()
    return printed.call_args.args[0]


class RebuildTest(unittest.TestCase):
    def test_a_rebuild_switches_to_a_new_folder_and_keeps_one_previous(self) -> None:
        rebuild()
        first = serve.SITE
        self.assertTrue((first / "index.html").is_file())
        self.assertTrue(first.is_relative_to(serve.BUILDS))
        rebuild()
        second = serve.SITE
        self.assertNotEqual(second, first)
        self.assertEqual(serve.PREVIOUS, first)
        self.assertTrue((first / "index.html").is_file(), "the previous build must stay until the next switch")
        rebuild()
        self.assertFalse(first.exists())
        self.assertEqual(serve.PREVIOUS, second)

    def test_a_failed_build_keeps_the_last_good_one(self) -> None:
        rebuild()
        good = serve.SITE
        before = set(serve.BUILDS.iterdir())
        rebuild(broken_build)
        self.assertEqual(serve.SITE, good)
        self.assertTrue((good / "index.html").is_file())
        self.assertEqual(set(serve.BUILDS.iterdir()), before, "the failed build's folder must be deleted")


LOADER = "js/human-check.js"
LOCAL_CAP = "http://127.0.0.1:3999/key/"


def build_with_loader(out: Path) -> None:
    fake_build(out)
    (out / "js").mkdir()
    (out / LOADER).write_bytes((serve.REPO / LOADER).read_bytes())


def build_without_endpoint(out: Path) -> None:
    fake_build(out)
    (out / "js").mkdir()
    (out / LOADER).write_text("const OTHER = '';", encoding="utf-8")


class CapOptionTest(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch.object(serve, "CAP", LOCAL_CAP)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_cap_changes_the_served_copy_only(self) -> None:
        source = (serve.REPO / LOADER).read_bytes()
        rebuild(build_with_loader)
        served = (serve.SITE / LOADER).read_text(encoding="utf-8")
        self.assertIn(f'const ENDPOINT = "{LOCAL_CAP}";', served)
        self.assertNotIn("https://cap.anora-systems.com/", served)
        self.assertEqual((serve.REPO / LOADER).read_bytes(), source)

    def test_without_cap_the_script_is_served_unchanged(self) -> None:
        with mock.patch.object(serve, "CAP", None):
            rebuild(build_with_loader)
        self.assertEqual((serve.SITE / LOADER).read_bytes(), (serve.REPO / LOADER).read_bytes())

    def test_cap_without_an_endpoint_to_replace_fails(self) -> None:
        rebuild(build_with_loader)
        good = serve.SITE
        message = rebuild(build_without_endpoint)
        self.assertEqual(serve.SITE, good)
        self.assertRegex(message, "Build failed: --cap: .*human-check.js.*ENDPOINT")

    def test_the_command_line(self) -> None:
        self.assertEqual(vars(serve.arguments([])), {"port": 8000, "cap": None})
        self.assertEqual(vars(serve.arguments(["8080", "--cap", LOCAL_CAP])), {"port": 8080, "cap": LOCAL_CAP})
        with mock.patch("sys.stderr"), self.assertRaises(SystemExit):
            serve.arguments(["--cap", "127.0.0.1:3999/key/"])


if __name__ == "__main__":
    unittest.main()
