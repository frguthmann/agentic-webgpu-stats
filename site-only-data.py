#!/usr/bin/env python3
"""Read only five previously public JSON files from a verified Pages artifact.

Never extract archive paths. The current checkout provides the static site.
"""
import io
import json
from pathlib import Path, PurePosixPath
import sys
import tarfile
import zipfile

FILES = frozenset({
    "loop.json", "roadmap.json", "timeline.json",
    "timeline/insights.json", "timeline/summary.json",
})
ZIP_LIMIT = 32 * 1024 * 1024
TAR_LIMIT = 64 * 1024 * 1024
FILE_LIMIT = 16 * 1024 * 1024


def read_snapshot(archive):
    if Path(archive).stat().st_size > ZIP_LIMIT:
        raise ValueError("Pages zip is unexpectedly large")
    with zipfile.ZipFile(archive) as outer:
        entries = outer.infolist()
        if len(entries) != 1 or entries[0].filename != "artifact.tar":
            raise ValueError("Expected the GitHub Pages artifact.tar")
        info = entries[0]
        if info.file_size > TAR_LIMIT:
            raise ValueError("Pages tar is unexpectedly large")
        with outer.open(info) as source:
            tar_bytes = source.read(TAR_LIMIT + 1)
        if len(tar_bytes) != info.file_size or len(tar_bytes) > TAR_LIMIT:
            raise ValueError("Invalid tar size")
    found, seen = {}, set()
    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:") as inner:
        for index, member in enumerate(inner):
            if index >= 1000:
                raise ValueError("Unexpectedly many archive entries")
            path = PurePosixPath(member.name)
            if path.is_absolute() or ".." in path.parts or "\\" in member.name:
                raise ValueError("Unsafe archive path")
            name = path.as_posix()
            if name in seen:
                raise ValueError("Duplicate archive path")
            seen.add(name)
            if member.isdir():
                if name in FILES:
                    raise ValueError("Snapshot entry is not a file")
                continue
            if not member.isfile() or member.issparse():
                raise ValueError("Unexpected archive member type")
            if name not in FILES:
                continue
            if member.size > FILE_LIMIT:
                raise ValueError("Snapshot file is unexpectedly large")
            with inner.extractfile(member) as source:
                data = source.read(FILE_LIMIT + 1)
            if len(data) != member.size or len(data) > FILE_LIMIT:
                raise ValueError("Invalid snapshot file size")
            # Refuse broken UTF-8/JSON and non-standard numeric values.
            def invalid_constant(_):
                raise ValueError("Invalid JSON numeric value")
            json.loads(data.decode("utf-8"), parse_constant=invalid_constant)
            found[name] = data
    if set(found) != FILES:
        raise ValueError("Missing required public snapshot file")
    return found


def restore_snapshot(archive, output):
    # The caller provides a new temporary directory, not the live site.
    found = read_snapshot(archive)
    output = Path(output)
    output.mkdir(parents=False, exist_ok=False)
    (output / "timeline").mkdir()
    for name, data in found.items():
        (output / name).write_bytes(data)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: site-only-data.py ARCHIVE.zip NEW_SNAPSHOT_DIRECTORY")
    restore_snapshot(sys.argv[1], sys.argv[2])
