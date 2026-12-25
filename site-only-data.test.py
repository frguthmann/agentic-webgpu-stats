import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
import zipfile

mod = runpy.run_path(str(Path(__file__).with_name("site-only-data.py")))
FILES = mod["FILES"]
restore = mod["restore_snapshot"]


class SnapshotTests(unittest.TestCase):
    def archive(self, directory, *, extra=(), omitted=(), bad_json=False):
        tar = io.BytesIO()
        with tarfile.open(fileobj=tar, mode="w") as archive:
            for name in sorted(FILES - set(omitted)):
                raw = b"invalid" if bad_json and name == "timeline.json" else json.dumps(
                    {"fixture": name}).encode()
                member = tarfile.TarInfo("./" + name)
                member.size = len(raw)
                archive.addfile(member, io.BytesIO(raw))
            # Historical static paths are ignored even when present.
            old = b"old javascript"
            member = tarfile.TarInfo("./timeline/app.js")
            member.size = len(old)
            archive.addfile(member, io.BytesIO(old))
            for member, raw in extra:
                archive.addfile(member, io.BytesIO(raw) if raw is not None else None)
        path = Path(directory) / "source.zip"
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as out:
            out.writestr("artifact.tar", tar.getvalue())
        return path

    def test_only_exact_public_data(self):
        with tempfile.TemporaryDirectory() as d:
            output = Path(d) / "staging"
            restore(self.archive(d), output)
            files = {f.relative_to(output).as_posix() for f in output.rglob("*") if f.is_file()}
            self.assertEqual(files, FILES)
            self.assertEqual(json.loads((output / "timeline.json").read_text()),
                             {"fixture": "timeline.json"})

    def assert_rejected(self, **kwargs):
        with tempfile.TemporaryDirectory() as d:
            output = Path(d) / "staging"
            with self.assertRaises((ValueError, json.JSONDecodeError)):
                restore(self.archive(d, **kwargs), output)
            self.assertFalse(output.exists())

    def test_missing_data(self):
        self.assert_rejected(omitted={"timeline/summary.json"})

    def test_broken_data(self):
        self.assert_rejected(bad_json=True)

    def test_parent_traversal(self):
        member = tarfile.TarInfo("../outside")
        self.assert_rejected(extra=[(member, b"")])

    def test_absolute_path(self):
        member = tarfile.TarInfo("/etc/outside")
        self.assert_rejected(extra=[(member, b"")])

    def test_duplicate_path(self):
        member = tarfile.TarInfo("loop.json")
        self.assert_rejected(extra=[(member, b"")])

    def test_symbolic_link(self):
        member = tarfile.TarInfo("alias")
        member.type = tarfile.SYMTYPE
        member.linkname = "../../outside"
        self.assert_rejected(extra=[(member, None)])

    def test_hard_link(self):
        member = tarfile.TarInfo("alias")
        member.type = tarfile.LNKTYPE
        member.linkname = "loop.json"
        self.assert_rejected(extra=[(member, None)])


if __name__ == "__main__":
    unittest.main()
