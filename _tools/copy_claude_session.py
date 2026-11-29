"""Copy a Claude Code session from one tree to another, so it resumes there.

    python _tools/copy_claude_session.py <from-tree> <to-tree> [--session ID]

Copied from the SpecScout API repo (scripts/maintenance/copy_claude_session.py,
where its tests live); keep the two in step. Not published (``_tools/``).

Claude Code keeps a session under ``~/.claude/projects/<encoded tree path>/``:
the transcript ``<session id>.jsonl``, a folder ``<session id>/`` (subagent
transcripts, saved tool outputs) and the project's ``memory/``. A session is
listed and resumed only in the tree whose encoded path holds it, so a session
started in a worktree is gone from view once you work in the main tree again.

This copies the session into the other tree's project folder and rewrites
every path of the old tree in it to the new tree's (in each form a transcript
holds: ``c:\\...``, JSON-escaped ``c:\\\\...``, ``C:/...``, git-bash
``/c/...`` and the encoded folder name), so the resumed session reads and
edits files in the tree it now runs in. Only whole paths are rewritten:
``worktrees/topic-before`` is a different tree and stays as it is. The text is
rewritten in place, never parsed and re-serialized, so every byte that holds
no path stays as it was; each transcript line is then parsed to prove the
rewrite kept it valid JSON.

The project's memory is merged too: a memory file the target lacks is copied
(paths rewritten) and its index line appended to the target's ``MEMORY.md``;
a file both hold with different text is left alone and reported, for the
resumed session to reconcile by hand.

The copy is a snapshot: whatever the session does after it is not in it. Run
it as the session's last step, then resume in the target tree
(``claude --resume <session id>``, or the session list of a VS Code window
opened on that tree) and check the session is there before removing the old
tree (``git worktree remove <tree>``). The source is never changed. It refuses a
target that already holds the session unless ``--overwrite`` is given.
The scratchpad folder a session names is per tree and is not copied; it is
temporary by design.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path, PurePath

DEFAULT_PROJECTS_DIR = Path.home() / ".claude" / "projects"
MEMORY_DIR_NAME = "memory"
MEMORY_INDEX_NAME = "MEMORY.md"
TRANSCRIPT_SUFFIX = ".jsonl"
#: Claude Code hashes project folder names longer than this; the copy cannot
#: name such a folder, so it refuses rather than guess.
MAXIMUM_ENCODED_NAME_LENGTH = 200
#: A path ends where no path character follows; a '.' ends it only when no
#: name character follows (end of a sentence, not ``tree.backup``).
PATH_END = r"(?![\w-]|\.\w)"
#: An index line names its file as a markdown link target: ``](file.md)``.
MEMORY_INDEX_LINK_PATTERN = re.compile(r"\]\(([^)]+\.md)\)")


class SessionCopyError(Exception):
    """A refusal: the message says what is wrong and what to do."""


@dataclass
class CopyReport:
    """What a copy did, for the summary it prints."""

    session_id: str
    target_transcript: Path
    files_copied: int = 0
    paths_rewritten: int = 0
    memory_files_added: list[str] = field(default_factory=list)
    memory_files_differing: list[str] = field(default_factory=list)


def encoded_project_dir_name(tree_path: PurePath) -> str:
    """The folder name Claude Code gives a tree: every character but a letter or digit becomes '-'."""
    encoded_name = re.sub(r"[^A-Za-z0-9]", "-", str(tree_path))
    if len(encoded_name) > MAXIMUM_ENCODED_NAME_LENGTH:
        raise SessionCopyError(
            f"the tree path is too long for a plain project folder name ({len(encoded_name)} characters); "
            "Claude Code hashes such names and this script cannot reproduce that"
        )
    return encoded_name


def project_dir_of(tree_path: Path, projects_dir: Path) -> Path:
    """The tree's project folder, matched without regard to case (the drive letter's case varies by client)."""
    encoded_name = encoded_project_dir_name(tree_path)
    if projects_dir.is_dir():
        for existing_dir in projects_dir.iterdir():
            if existing_dir.is_dir() and existing_dir.name.lower() == encoded_name.lower():
                return existing_dir
    return projects_dir / encoded_name


def tree_path_pattern(tree_path: PurePath) -> re.Pattern[str]:
    """Matches the tree's absolute path in any separator style a transcript holds.

    Named groups: ``drive`` (kept as matched, since clients disagree on its
    case) and ``separator`` (one style per occurrence: one or more
    backslashes, or '/'), or ``bash_drive`` for the git-bash form ``/c/...``;
    a POSIX tree matches as itself, case-sensitively. A match that continues
    into the tree's own worktrees folder is skipped: copying from the main
    tree, ``<main>/.claude/worktrees/<topic>`` names a worktree, not a path
    under the main tree.
    """
    path_parts = [re.escape(part) for part in tree_path.parts[1:]]
    if not tree_path.drive:
        return re.compile(
            rf"(?<![\w./-])/{'/'.join(path_parts)}{PATH_END}(?!/\.claude/worktrees(?![\w-]))"
        )
    drive_letter = tree_path.drive.rstrip(":")
    if len(drive_letter) != 1:
        raise SessionCopyError(f"expected a drive-letter path, got {tree_path}")
    drive = re.escape(drive_letter)
    return re.compile(
        rf"(?:(?P<drive>{drive}):(?P<separator>\\+|/){'(?P=separator)'.join(path_parts)}{PATH_END}"
        rf"(?!(?P=separator)\.claude(?P=separator)worktrees(?![\w-]))"
        rf"|/(?P<bash_drive>{drive})/{'/'.join(path_parts)}{PATH_END}(?!/\.claude/worktrees(?![\w-])))",
        re.IGNORECASE,
    )


@dataclass(frozen=True)
class PathRewrite:
    """Rewrites one tree's paths and project folder name to another's."""

    source_tree: PurePath
    target_tree: PurePath
    source_project_dir_name: str
    target_project_dir_name: str

    def __post_init__(self) -> None:
        if bool(self.source_tree.drive) != bool(self.target_tree.drive):
            raise SessionCopyError("source and target must both be Windows paths or both POSIX paths")

    def apply(self, text: str) -> tuple[str, int]:
        """The text with every source path replaced, and how many were replaced."""
        target_parts = self.target_tree.parts[1:]

        def replace_tree_path(match: re.Match[str]) -> str:
            if not self.source_tree.drive:
                return "/" + "/".join(target_parts)
            if match.group("bash_drive") is not None:
                return "/" + match.group("bash_drive") + "/" + "/".join(target_parts)
            separator = match.group("separator")
            return match.group("drive") + ":" + separator + separator.join(target_parts)

        rewritten_text, tree_path_count = tree_path_pattern(self.source_tree).subn(replace_tree_path, text)
        project_dir_name_pattern = re.compile(
            rf"(?<![A-Za-z0-9-]){re.escape(self.source_project_dir_name)}(?![A-Za-z0-9-])", re.IGNORECASE
        )
        rewritten_text, project_dir_name_count = project_dir_name_pattern.subn(
            lambda _match: self.target_project_dir_name, rewritten_text
        )
        return rewritten_text, tree_path_count + project_dir_name_count


def rewritten_file_bytes(source_file: Path, path_rewrite: PathRewrite) -> tuple[bytes, int]:
    """One file's bytes with its paths rewritten when it is UTF-8 text, and how many were rewritten.

    A transcript (``.jsonl``) must still parse line by line after the rewrite,
    or the copy is refused.
    """
    source_bytes = source_file.read_bytes()
    try:
        source_text = source_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return source_bytes, 0
    rewritten_text, rewrite_count = path_rewrite.apply(source_text)
    if source_file.suffix == TRANSCRIPT_SUFFIX:
        # Split on "\n" only: splitlines() also splits on U+2028 and the like,
        # which JSON allows raw inside a string.
        for line_number, line in enumerate(rewritten_text.split("\n"), start=1):
            if not line.strip():
                continue
            try:
                json.loads(line)
            except json.JSONDecodeError as error:
                raise SessionCopyError(
                    f"rewriting paths broke line {line_number} of {source_file.name} ({error.msg}); nothing written"
                ) from error
    return rewritten_text.encode("utf-8"), rewrite_count


@dataclass(frozen=True)
class PlannedWrite:
    """One file the copy writes, decided before anything is written."""

    target_file: Path
    content: bytes
    #: The file whose timestamps the copy keeps; None for a merged index.
    source_file: Path | None


def write_planned(planned_writes: list[PlannedWrite]) -> None:
    for planned_write in planned_writes:
        planned_write.target_file.parent.mkdir(parents=True, exist_ok=True)
        planned_write.target_file.write_bytes(planned_write.content)
        if planned_write.source_file is not None:
            shutil.copystat(planned_write.source_file, planned_write.target_file)


def newest_session_id(project_dir: Path) -> str:
    transcripts = sorted(project_dir.glob(f"*{TRANSCRIPT_SUFFIX}"), key=lambda path: path.stat().st_mtime)
    if not transcripts:
        raise SessionCopyError(f"no session transcript in {project_dir}")
    return transcripts[-1].stem


def planned_memory_merge(
    source_memory_dir: Path, target_memory_dir: Path, path_rewrite: PathRewrite, report: CopyReport
) -> list[PlannedWrite]:
    """The writes that copy the memory files the target lacks and append their index lines.

    A file both hold with different text is reported, not written.
    """
    if not source_memory_dir.is_dir():
        return []
    planned_writes: list[PlannedWrite] = []
    source_index_lines = (
        (source_memory_dir / MEMORY_INDEX_NAME).read_text(encoding="utf-8").splitlines()
        if (source_memory_dir / MEMORY_INDEX_NAME).is_file()
        else []
    )
    index_lines_to_append: list[str] = []
    for source_memory_file in sorted(source_memory_dir.glob("*.md")):
        if source_memory_file.name == MEMORY_INDEX_NAME:
            continue
        target_memory_file = target_memory_dir / source_memory_file.name
        if target_memory_file.exists():
            rewritten_text, _ = path_rewrite.apply(source_memory_file.read_text(encoding="utf-8"))
            if rewritten_text != target_memory_file.read_text(encoding="utf-8"):
                report.memory_files_differing.append(source_memory_file.name)
            continue
        content, rewrite_count = rewritten_file_bytes(source_memory_file, path_rewrite)
        planned_writes.append(PlannedWrite(target_memory_file, content, source_memory_file))
        report.paths_rewritten += rewrite_count
        report.memory_files_added.append(source_memory_file.name)
        index_lines_to_append.extend(
            line
            for line in source_index_lines
            if any(link == source_memory_file.name for link in MEMORY_INDEX_LINK_PATTERN.findall(line))
        )
    if index_lines_to_append:
        target_index = target_memory_dir / MEMORY_INDEX_NAME
        existing_index_text = target_index.read_text(encoding="utf-8") if target_index.is_file() else ""
        separator = "" if not existing_index_text or existing_index_text.endswith("\n") else "\n"
        merged_index_text = existing_index_text + separator + "\n".join(index_lines_to_append) + "\n"
        planned_writes.append(PlannedWrite(target_index, merged_index_text.encode("utf-8"), None))
    return planned_writes


def copy_session(
    source_tree: Path,
    target_tree: Path,
    *,
    session_id: str | None = None,
    projects_dir: Path = DEFAULT_PROJECTS_DIR,
    overwrite: bool = False,
) -> CopyReport:
    """Copy one session (transcript, its folder, the project's memory) from one tree's project folder to another's."""
    source_project_dir = project_dir_of(source_tree, projects_dir)
    target_project_dir = project_dir_of(target_tree, projects_dir)
    if source_project_dir == target_project_dir:
        raise SessionCopyError("source and target are the same tree")
    if not source_project_dir.is_dir():
        raise SessionCopyError(f"no Claude Code project folder for {source_tree} (looked for {source_project_dir})")
    chosen_session_id = session_id or newest_session_id(source_project_dir)
    source_transcript = source_project_dir / f"{chosen_session_id}{TRANSCRIPT_SUFFIX}"
    if not source_transcript.is_file():
        raise SessionCopyError(f"no session {chosen_session_id} in {source_project_dir}")
    target_transcript = target_project_dir / source_transcript.name
    if target_transcript.exists() and not overwrite:
        raise SessionCopyError(f"{target_transcript} exists already; pass --overwrite to replace it")

    path_rewrite = PathRewrite(
        source_tree=source_tree,
        target_tree=target_tree,
        source_project_dir_name=source_project_dir.name,
        target_project_dir_name=target_project_dir.name,
    )
    report = CopyReport(session_id=chosen_session_id, target_transcript=target_transcript)
    session_files = [source_transcript]
    source_session_dir = source_project_dir / chosen_session_id
    if source_session_dir.is_dir():
        # Everything but a folder is copied, so a file Windows cannot stat (a
        # path past 260 characters reads as neither file nor folder) fails the
        # copy loudly instead of being left out.
        session_files.extend(path for path in sorted(source_session_dir.rglob("*")) if not path.is_dir())
    # Everything is read and rewritten before the first write, so a file that
    # cannot be read or a transcript the rewrite would break leaves the target
    # untouched instead of holding half a session.
    planned_writes: list[PlannedWrite] = []
    for source_file in session_files:
        content, rewrite_count = rewritten_file_bytes(source_file, path_rewrite)
        planned_writes.append(
            PlannedWrite(target_project_dir / source_file.relative_to(source_project_dir), content, source_file)
        )
        report.paths_rewritten += rewrite_count
        report.files_copied += 1
    planned_writes.extend(
        planned_memory_merge(
            source_project_dir / MEMORY_DIR_NAME, target_project_dir / MEMORY_DIR_NAME, path_rewrite, report
        )
    )
    write_planned(planned_writes)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source_tree", type=Path, help="the tree the session ran in")
    parser.add_argument("target_tree", type=Path, help="the tree to resume it in")
    parser.add_argument("--session", help="session id (default: the newest session of the source tree)")
    parser.add_argument("--projects-dir", type=Path, default=DEFAULT_PROJECTS_DIR, help=argparse.SUPPRESS)
    parser.add_argument("--overwrite", action="store_true", help="replace the session if the target has it")
    arguments = parser.parse_args(argv)
    try:
        report = copy_session(
            arguments.source_tree.resolve(),
            arguments.target_tree.resolve(),
            session_id=arguments.session,
            projects_dir=arguments.projects_dir,
            overwrite=arguments.overwrite,
        )
    except SessionCopyError as error:
        print(f"refused: {error}", file=sys.stderr)
        return 1
    print(f"copied session {report.session_id}: {report.files_copied} files, {report.paths_rewritten} paths rewritten")
    print(f"  transcript: {report.target_transcript}")
    if report.memory_files_added:
        print(f"  memory added: {', '.join(report.memory_files_added)}")
    if report.memory_files_differing:
        print(f"  memory differs, left alone (reconcile by hand): {', '.join(report.memory_files_differing)}")
    print(f"resume it in the target tree: claude --resume {report.session_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
