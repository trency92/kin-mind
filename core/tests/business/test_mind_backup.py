"""Her nightly backup: one verified archive, a week of days and a month of weeks, and a status
her page can read. The archive format itself is covered by test_backup_restore.py."""
import json
import os
import tarfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from eventmem.core import Engine
from eventmem.core.models import Scope, SourceInput
from eventmem.core.transfer import restore
from kin_mind import backup


def make_engine(tmp_path):
    engine = Engine(tmp_path / "live")
    engine.receive(SourceInput(namespace="kin-owner-input", key="k1", text="合成记忆", scope=Scope(),
                               authority="explicit", extract=False,
                               metadata={"role": "user", "host_event": "message"}))
    return engine


def test_a_backup_is_written_verified_and_restorable(tmp_path):
    engine = make_engine(tmp_path)
    result = backup.create(engine)
    assert result["state"] == "ok"
    folder = backup.directory(engine)
    assert folder == tmp_path / "backups"
    archives = list(folder.glob("mind-*.tar.gz"))
    assert len(archives) == 1
    with tarfile.open(archives[0]) as saved:
        assert "memory.sqlite3" in saved.getnames()
        assert "manifest.json" in saved.getnames()
    sidecar = json.loads(archives[0].with_name(archives[0].name[:-7] + ".json").read_text())
    assert sidecar["integrity"] == "ok"

    report = backup.status(folder)
    assert report["state"] == "ok" and report["count"] == 1
    assert report["latest"]["integrity"] == "ok"

    # The archive is not just well-formed: it restores into an empty store.
    restore(archives[0], tmp_path / "restored")
    assert (tmp_path / "restored" / "memory.sqlite3").is_file()


def test_a_corrupt_archive_is_reported_not_counted_as_good(tmp_path):
    engine = make_engine(tmp_path)
    assert backup.create(engine)["state"] == "ok"
    archive = next(backup.directory(engine).glob("mind-*.tar.gz"))
    archive.write_bytes(archive.read_bytes()[:200])
    assert backup.verify(archive)[0] is False
    assert backup.status(backup.directory(engine))["state"] == "failed"


def test_an_existing_archive_is_never_overwritten_or_deleted(tmp_path):
    engine = make_engine(tmp_path)
    when = datetime(2026, 12, 5, 4, 0, tzinfo=timezone.utc)
    first = backup.create(engine, now=when)
    assert first["state"] == "ok"
    archive = backup.directory(engine) / first["archive"]
    before = archive.read_bytes()
    second = backup.create(engine, now=when)
    assert second == {"state": "skipped", "reason": "exists", "archive": archive.name}
    assert archive.read_bytes() == before
    assert backup.verify(archive)[0]
    assert not list(backup.directory(engine).glob("*.part"))


def test_an_archive_without_a_verification_record_is_not_trusted(tmp_path):
    engine = make_engine(tmp_path)
    folder = backup.directory(engine)
    folder.mkdir()
    (folder / "mind-20990101T000000Z.tar.gz").write_bytes(b"not a backup")
    report = backup.status(folder)
    assert report["state"] == "unverified"
    assert report["latest"]["integrity"] == "unknown"


def test_a_failed_verification_is_visible_even_beside_a_good_backup(tmp_path, monkeypatch):
    engine = make_engine(tmp_path)
    assert backup.create(engine, now=datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc))["state"] == "ok"

    def junk(engine, output):
        Path(output).write_bytes(b"not a tar")
        return {"files": 0}

    monkeypatch.setattr(backup, "store_backup", junk)
    result = backup.create(engine, now=datetime(2026, 12, 5, 4, 0, tzinfo=timezone.utc))
    assert result["state"] == "failed"
    report = backup.status(backup.directory(engine))
    # The newest attempt is the failed one, not the older good archive that is still fresh.
    assert report["state"] == "failed"
    assert report["latest"]["integrity"] == "failed"


def test_stale_staging_from_a_killed_run_is_swept(tmp_path):
    engine = make_engine(tmp_path)
    folder = backup.directory(engine)
    folder.mkdir(parents=True)
    part = folder / ".mind-20200101T000000Z.tar.gz.dead.part"
    part.write_bytes(b"x")
    stage = folder / ".staging" / "memorypalace-backup-old"
    stage.mkdir(parents=True)
    old = time.time() - 7200
    os.utime(part, (old, old))
    os.utime(stage, (old, old))
    assert backup.create(engine)["state"] == "ok"
    assert not part.exists() and not stage.exists()


def test_the_host_persona_is_copied_beside_the_archive(tmp_path):
    engine = make_engine(tmp_path)
    (tmp_path / "persona.md").write_text("合成人设")
    result = backup.create(engine)
    assert result["state"] == "ok" and result["persona"] is True
    archive = backup.directory(engine) / result["archive"]
    assert archive.with_name(archive.name[:-7] + ".persona.md").read_text() == "合成人设"


def test_rotation_keeps_a_week_and_one_per_older_week(tmp_path):
    engine = make_engine(tmp_path)
    start = datetime(2026, 11, 1, 4, 0, tzinfo=timezone.utc)
    for day in range(14):
        result = backup.create(engine, keep_daily=3, keep_weekly=2, now=start + timedelta(days=day))
        assert result["state"] == "ok"
    folder = backup.directory(engine)
    names = sorted(path.name for path in folder.glob("mind-*.tar.gz"))
    # Three daily (Nov 12–14), then the newest archive of each of the two older weeks (Nov 11 and Nov 8).
    assert len(names) == 5
    assert "20261108" in names[0] and "20261111" in names[1]
    assert all(day in name for name, day in zip(names[2:], ("20261112", "20261113", "20261114")))


def test_status_without_a_backup(tmp_path):
    engine = make_engine(tmp_path)
    assert backup.status(backup.directory(engine)) == {"state": "none", "count": 0, "age_hours": None}


def test_staging_a_restore_verifies_and_leaves_a_marker(tmp_path):
    engine = make_engine(tmp_path)
    created = backup.create(engine)
    staged = backup.stage_restore(engine, created["archive"])

    target = Path(staged["staged"]["target"])
    assert target.parent == tmp_path / "restore-staged"
    assert (target / "memory.sqlite3").is_file()
    pending = backup.pending_restore(engine)
    assert pending and pending["archive"] == created["archive"]

    assert backup.cancel_restore(engine) is True
    assert backup.pending_restore(engine) is None
    assert not target.exists()


def test_a_broken_pending_marker_does_not_block_a_new_stage(tmp_path):
    engine = make_engine(tmp_path)
    created = backup.create(engine)
    for broken in ("null", "{}", '{"target": 3}', '{"target": ""}', '{"target": "/tmp/not-ours"}', '{"target": "<staged>/missing"}'):
        (tmp_path / "restore-pending.json").write_text(broken)
        assert backup.pending_restore(engine) is None
        staged = backup.stage_restore(engine, created["archive"])
        assert Path(staged["staged"]["target"]).joinpath("memory.sqlite3").is_file()
        pending = backup.pending_restore(engine)
        assert pending and pending["archive"] == created["archive"]
        assert backup.cancel_restore(engine) is True


def test_a_restore_must_come_from_her_own_backups(tmp_path):
    engine = make_engine(tmp_path)
    with pytest.raises(ValueError):
        backup.stage_restore(engine, "../mind-20260101T000000Z.tar.gz")
    with pytest.raises(ValueError):
        backup.stage_restore(engine, "not-a-backup.tar.gz")
