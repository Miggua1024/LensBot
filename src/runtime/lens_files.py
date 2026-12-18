"""Locate numbered DeepLens outputs across previews, reporting and tool calls."""

from pathlib import Path


def _index(directory: Path) -> int:
    # Attempt names include the stage, e.g. attempt-10-curriculum.
    kind, _, number = directory.name.partition("-")
    if kind == "attempt":
        number = number.partition("-")[0]
    try:
        return int(number)
    except ValueError:
        return 0


def next_index(directory: Path, prefix: str) -> int:
    return 1 + max((_index(path) for path in directory.glob(f"{prefix}-*")), default=0)


def _latest(directory: Path, pattern: str, filename: str) -> Path | None:
    files = (p for p in directory.glob(f"{pattern}/{filename}") if p.is_file())
    return max(files, key=lambda path: _index(path.parent), default=None)


def latest_attempt(root: Path, filename: str) -> Path | None:
    return _latest(root / "engines" / "deeplens" / "attempts", "attempt-*-*", filename)


def latest_candidate(root: Path, filename: str) -> Path | None:
    return _latest(root / "candidates", "candidate-*", filename)
