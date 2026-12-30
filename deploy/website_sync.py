#!/usr/bin/env python3
"""Fetch the finished public website (raivanglobal.com) onto this server.

Cron runs it every few minutes as the `deploy` user (docs/WEBSITE_GO_LIVE.md):

    website_sync.py                      install a newly published build, if any
    website_sync.py list                 show the versions kept, and which is live
    website_sync.py rollback [version]   go back, and PAUSE updates
    website_sync.py resume               allow updates again and fetch the newest

The website repo is public and changes without review, so its files are treated
as untrusted: they are downloaded, checked and copied, never run. A build that
fails a check is refused and the site that is live stays up. Caddy serves
`<WEBSITE_DIR>/current`, a link that is replaced in one step.
"""

import datetime
import fcntl
import gzip
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_URL = os.environ.get(
    "WEBSITE_REPO_URL", "https://github.com/ai-borne/raivanglobal-website.git"
)
ARCHIVE_URL = os.environ.get(
    "WEBSITE_ARCHIVE_URL", "https://codeload.github.com/ai-borne/raivanglobal-website/tar.gz"
)
BRANCH_REF = "refs/heads/published"
ROOT = Path(os.environ.get("WEBSITE_DIR", Path.home() / "website"))
RELEASES = ROOT / "releases"
CURRENT = ROOT / "current"
PAUSED = ROOT / "paused"
REFUSED = ROOT / "refused"  # "<commit> <reason>": not downloaded again

MAX_BYTES = int(os.environ.get("WEBSITE_MAX_BYTES", 100 * 1024 * 1024))
MAX_FILES = 2000
KEEP = 5
TIMEOUT_SECONDS = 30  # per network wait
DOWNLOAD_SECONDS = 180  # whole download
CHUNK = 64 * 1024


class RefusedError(Exception):
    """The build itself is bad: trying again will not help."""


class FailedError(Exception):
    """Something around it went wrong: the next run may succeed."""


def log(message: str) -> None:
    now = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    print(f"{now} {message}", flush=True)


def published_commit() -> str:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    try:
        result = subprocess.run(
            ["git", "ls-remote", REPO_URL, BRANCH_REF],
            capture_output=True,
            text=True,
            timeout=TIMEOUT_SECONDS,
            env=env,
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise FailedError("GitHub did not answer in time") from error
    match = re.match(r"([0-9a-f]{40})\t", result.stdout)
    if result.returncode != 0 or not match:
        raise FailedError("could not read the published branch from GitHub")
    return match.group(1)


def copy_limited(source, target) -> None:
    """Copy a stream, giving up when it is too large or too slow."""
    deadline = time.monotonic() + DOWNLOAD_SECONDS
    total = 0
    while chunk := source.read(CHUNK):
        total += len(chunk)
        if total > MAX_BYTES:
            raise RefusedError(f"the build is too large (limit {MAX_BYTES} bytes)")
        if time.monotonic() > deadline:
            raise FailedError("the download took too long")
        target.write(chunk)
    target.seek(0)


def download(commit: str, target) -> None:
    try:
        with urllib.request.urlopen(f"{ARCHIVE_URL}/{commit}", timeout=TIMEOUT_SECONDS) as reply:
            copy_limited(reply, target)
    except (urllib.error.URLError, OSError) as error:
        raise FailedError(f"download failed: {error}") from error


def safe_path(name: str, top: str) -> Path | None:
    """Path inside the site, or None for the archive's single top folder."""
    first, *parts = name.split("/")
    if first != top or first in ("", ".", ".."):
        raise RefusedError(f"unexpected path: {name!r}")
    for part in parts:
        if not part or part.startswith(".") or "\\" in part or not part.isprintable():
            raise RefusedError(f"hidden or unsafe file name: {name!r}")
    return Path(*parts) if parts else None


def unpack(archive, stage: Path) -> None:
    """Write only plain files and folders; anything else refuses the whole build."""
    # Unzip to disk first, so the size limit covers everything tarfile will read.
    with tempfile.TemporaryFile(dir=ROOT) as plain:
        with gzip.GzipFile(fileobj=archive) as unzipped:
            copy_limited(unzipped, plain)
        with tarfile.open(fileobj=plain, mode="r:") as tar:
            top = None
            for count, member in enumerate(tar, start=1):
                if count > MAX_FILES:
                    raise RefusedError(f"too many files (limit {MAX_FILES})")
                top = top or member.name.split("/")[0]
                path = safe_path(member.name, top)
                if member.isdir():
                    (stage / (path or ".")).mkdir(mode=0o755, parents=True, exist_ok=True)
                elif member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.issparse():
                    if path is None:
                        raise RefusedError("unexpected file at the top")
                    write_file(tar.extractfile(member), stage / path)
                else:
                    raise RefusedError(f"links and special files are not allowed: {member.name!r}")
    index = stage / "index.html"
    if not index.is_file() or index.stat().st_size == 0:
        raise RefusedError("index.html is missing or empty")


def write_file(source, target: Path) -> None:
    target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    with open(target, "xb") as out:  # x: a second file with the same name is an error
        shutil.copyfileobj(source, out)
    target.chmod(0o644)


def versions() -> list[str]:
    """Kept versions, oldest first (names start with the time)."""
    return sorted(entry.name for entry in RELEASES.iterdir() if entry.is_dir())


def live_version() -> str:
    return Path(os.readlink(CURRENT)).name if CURRENT.is_symlink() else ""


def switch_to(version: str) -> None:
    """Replace the link in one step. Relative, so it also works inside Caddy's container."""
    fresh = ROOT / ".current-new"
    fresh.unlink(missing_ok=True)
    fresh.symlink_to(Path("releases") / version)
    fresh.replace(CURRENT)


def install(commit: str) -> None:
    stage = Path(tempfile.mkdtemp(prefix=".staging-", dir=ROOT))
    try:
        with tempfile.TemporaryFile(dir=ROOT) as archive:
            download(commit, archive)
            try:
                unpack(archive, stage)
            except (
                tarfile.TarError,
                EOFError,
                gzip.BadGzipFile,
                FileExistsError,
                NotADirectoryError,
                IsADirectoryError,
                ValueError,
            ) as error:
                raise RefusedError(f"damaged archive: {error}") from error
        stage.chmod(0o755)
        stamp = datetime.datetime.now(datetime.UTC).strftime("%Y%m%dT%H%M%S%fZ")
        version = f"{stamp}-{commit[:12]}"
        stage.rename(RELEASES / version)
    finally:
        shutil.rmtree(stage, ignore_errors=True)
    switch_to(version)
    for old in versions()[:-KEEP]:
        shutil.rmtree(RELEASES / old)
    log(f"OK: website version {version} is live")


def sync() -> None:
    if PAUSED.exists():
        return
    commit = published_commit()
    if live_version().endswith(f"-{commit[:12]}"):
        return
    if REFUSED.exists():
        refused_commit, _, reason = REFUSED.read_text().partition(" ")
        if refused_commit == commit:
            raise FailedError(f"still refused, waiting for a new build: {reason}")
        REFUSED.unlink()
    try:
        install(commit)
    except RefusedError as error:
        REFUSED.write_text(f"{commit} {error}")
        raise FailedError(f"build {commit[:12]} refused: {error}") from error


def show_versions() -> None:
    for version in versions():
        print(f"{'LIVE  ' if version == live_version() else '      '}{version}")
    if PAUSED.exists():
        print("Updates are PAUSED. To allow them again: website_sync.py resume")
    if REFUSED.exists():
        print(f"Last build refused: {REFUSED.read_text()}")


def rollback(wanted: str | None) -> None:
    kept = versions()
    if wanted is None:
        older = kept[: kept.index(live_version())] if live_version() in kept else []
        if not older:
            raise FailedError("there is no older version to go back to")
        wanted = older[-1]
    if wanted not in kept:
        raise FailedError(f"no such version: {wanted!r} (see: website_sync.py list)")
    PAUSED.touch()  # first, so a cron run cannot put the newer version back
    switch_to(wanted)
    log(f"OK: went back to {wanted}. Updates are PAUSED until: website_sync.py resume")


def resume() -> None:
    PAUSED.unlink(missing_ok=True)
    REFUSED.unlink(missing_ok=True)
    log("Updates are allowed again")
    sync()


def main(args: list[str]) -> int:
    os.umask(0o022)
    command = args[0] if args else "sync"
    actions = {
        "sync": sync,
        "list": show_versions,
        "rollback": lambda: rollback(args[1] if len(args) > 1 else None),
        "resume": resume,
    }
    if command not in actions or len(args) > (2 if command == "rollback" else 1):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        RELEASES.mkdir(mode=0o755, parents=True, exist_ok=True)
        with open(ROOT / ".lock", "w") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | (fcntl.LOCK_NB if command == "sync" else 0))
            except BlockingIOError:
                return 0  # the previous run is still downloading
            for leftover in ROOT.glob(".staging-*"):  # from a run that was cut off
                shutil.rmtree(leftover, ignore_errors=True)
            actions[command]()
    except (FailedError, OSError) as error:
        log(f"ERROR: {error}. The website that is live now stays up.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
