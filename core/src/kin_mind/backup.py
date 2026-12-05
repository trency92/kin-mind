"""Her mind's own backups: one verified archive a day, the last week kept and four weeks behind it.

The archive is eventmem's (`transfer.backup`): one consistent SQLite snapshot taken while every
writer carries on, the blobs it still references, and the store's persona/configuration files,
closed by a digest manifest. This module adds what a resident character needs on top of that:

- a place (`<dataDir>/backups`), outside the store so a snapshot never copies itself;
- a staging name and a check after writing, because a backup nobody ever read is a hope, and a
  half-written file that carries the final name would be mistaken for one;
- rotation by day and by ISO week, so a month of history survives a nightly job;
- a cheap `status` her health page can read without opening a tar;
- her host-side `persona.md` copied beside the archive: the store has its own copy, but a boot
  writes the host's file back into the store, so a restore into a fresh dataDir needs both.

Only the mind and the persona travel. `channels.json`, `calendar.json` and the owner's
credentials are host state: they are re-entered or re-scanned, and the store's restore format
never accepted them.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tarfile
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from eventmem.core.transfer import backup as store_backup, restore as store_restore

NAME = "mind-%Y%m%dT%H%M%SZ"
SUFFIX = ".tar.gz"
SIDECAR = ".json"
PERSONA = "persona.md"
CHUNK = 1024 * 1024
# Do not start a snapshot that could fill the disk it is written to.
SPACE_FACTOR = 3
SPACE_FLOOR = 64 * 1024 * 1024
# Evidence of failed verifications is kept for a look, not forever.
FAILED_KEEP = 3
# A killed backup (the 15-minute runner cap, a crash) leaves its private staging behind; a later
# run sweeps anything older than this.
STAGING_MAX_AGE = 3600


def directory(engine) -> Path:
    """Beside the store, not in it: `<dataDir>/backups` for a store at `<dataDir>/db`."""
    return Path(engine.db.root).parent / "backups"


def _archives(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    return sorted(folder.glob("mind-*" + SUFFIX))


def _sidecar(archive: Path) -> Path:
    return archive.with_name(archive.name[: -len(SUFFIX)] + SIDECAR)


def _persona_copy(archive: Path) -> Path:
    return archive.with_name(archive.name[: -len(SUFFIX)] + ".persona.md")


def _digest(handle) -> str:
    found = hashlib.sha256()
    while chunk := handle.read(CHUNK):
        found.update(chunk)
    return found.hexdigest()


def verify(archive: Path) -> tuple[bool, str]:
    """Every file the manifest names is in the archive with the digest it was written with.

    The whole archive is read once more: the cost of a nightly job, and the only way a silent
    corruption (a half-written disk, a truncated upload) is found before a restore needs it.
    """
    try:
        with tarfile.open(archive) as saved:
            members = {member.name: member for member in saved.getmembers() if member.isfile()}
            if "manifest.json" not in members or "memory.sqlite3" not in members:
                return False, "missing database or manifest"
            manifest = json.load(saved.extractfile(members["manifest.json"]))
            if not isinstance(manifest, dict) or manifest.get("format") != "memorypalace-1":
                return False, "unknown backup format"
            files = manifest.get("files")
            if not isinstance(files, dict) or set(files) != set(members) - {"manifest.json"}:
                return False, "manifest does not describe the archive"
            for name, expected in files.items():
                if _digest(saved.extractfile(members[name])) != expected:
                    return False, name
    except (OSError, EOFError, ValueError, tarfile.TarError, KeyError) as error:
        return False, str(error)
    return True, ""


def _store_bytes(engine) -> int:
    """The snapshot also carries every referenced blob, so the disk check must count them."""
    total = 0
    blobs = Path(engine.db.blobs)
    if blobs.is_dir():
        for path in blobs.rglob("*"):
            try:
                if path.is_file() and not path.is_symlink():
                    total += path.stat().st_size
            except OSError:
                continue
    return total


def _read_sidecar(archive: Path) -> dict | None:
    try:
        saved = json.loads(_sidecar(archive).read_text())
        return saved if isinstance(saved, dict) else None
    except (OSError, ValueError):
        return None


def _write_sidecar(archive: Path, data: dict) -> None:
    _sidecar(archive).write_text(json.dumps(data, ensure_ascii=False) + "\n")
    _sidecar(archive).chmod(0o600)


def _sweep_staging(folder: Path, *, max_age: float = STAGING_MAX_AGE) -> None:
    """Remove what a killed backup left: a private `.part` and eventmem's staging directory.

    A clean run removes both itself; only SIGKILL or the runner's timeout leaves them behind, and
    without this a store too large to finish inside the cap would accumulate a full snapshot a day.
    """
    cutoff = time.time() - max_age
    for path in folder.glob(".mind-*.part"):
        try:
            if path.stat().st_mtime < cutoff:
                path.unlink(missing_ok=True)
        except OSError:
            continue
    staging = folder / ".staging"
    if not staging.is_dir():
        return
    for path in staging.iterdir():
        try:
            if path.stat().st_mtime >= cutoff:
                continue
            if path.is_dir():
                shutil.rmtree(path, ignore_errors=True)
            else:
                path.unlink(missing_ok=True)
        except OSError:
            continue


def _publish(staging: Path, archive: Path) -> str:
    """Give the finished archive its final name without ever replacing an existing one.

    A hard link is atomic and cheap on the store's own filesystem. Where hard links are not
    supported, the name is claimed with O_EXCL and the bytes copied into it: slower, but a
    concurrent writer still cannot be overwritten.
    """
    try:
        os.link(staging, archive)
        return "ok"
    except FileExistsError:
        return "exists"
    except OSError:
        try:
            fd = os.open(archive, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            return "exists"
        except OSError as error:
            return "failed: " + str(error)
        try:
            with os.fdopen(fd, "wb") as out, open(staging, "rb") as src:
                shutil.copyfileobj(src, out, CHUNK)
                out.flush()
                os.fsync(out.fileno())
        except OSError as error:
            archive.unlink(missing_ok=True)
            return "failed: " + str(error)
        return "ok"


def _prune(folder: Path, keep_daily: int, keep_weekly: int) -> int:
    """Newest `keep_daily` good archives, the first good archive of each of the last `keep_weekly`
    weeks, and no more than `FAILED_KEEP` failed attempts — a failure never displaces a good day."""
    archives = _archives(folder)
    good: list[Path] = []
    failed: list[Path] = []
    for archive in archives:
        info = _read_sidecar(archive)
        (good if info and info.get("integrity") == "ok" else failed).append(archive)
    keep = set(good[-keep_daily:]) if keep_daily > 0 else set()
    weeks: list[tuple[int, int]] = []
    for archive in reversed(good[: max(0, len(good) - keep_daily)]):
        try:
            stamp = archive.name[5 : -len(SUFFIX)]
            when = datetime(int(stamp[0:4]), int(stamp[4:6]), int(stamp[6:8]),
                            int(stamp[9:11]), int(stamp[11:13]), int(stamp[13:15]), tzinfo=timezone.utc)
        except ValueError:
            keep.add(archive)
            continue
        week = tuple(when.isocalendar()[:2])
        if week in weeks:
            continue
        if len(weeks) >= keep_weekly:
            break
        weeks.append(week)
        keep.add(archive)
    keep |= set(failed[-FAILED_KEEP:])
    removed = 0
    for archive in archives:
        if archive in keep:
            continue
        archive.unlink(missing_ok=True)
        _sidecar(archive).unlink(missing_ok=True)
        _persona_copy(archive).unlink(missing_ok=True)
        removed += 1
    return removed


def create(engine, *, keep_daily: int = 7, keep_weekly: int = 4, now: datetime | None = None) -> dict:
    """One archive, verified, then rotation. Returns what happened without raising for ordinary faults."""
    folder = directory(engine)
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    _sweep_staging(folder)
    when = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    archive = folder / (when.strftime(NAME) + SUFFIX)
    if archive.exists():
        # Never overwrite, and never delete, an archive another run already wrote.
        return {"state": "skipped", "reason": "exists", "archive": archive.name}
    source = Path(engine.db.path)
    db_bytes = source.stat().st_size if source.exists() else 0
    needed = db_bytes + _store_bytes(engine)
    free = shutil.disk_usage(folder).free
    if free < needed * SPACE_FACTOR + SPACE_FLOOR:
        return {"state": "skipped", "reason": "disk-space", "free_bytes": free, "db_bytes": needed}

    # A private staging name: the final name appears only after the archive verified, so a status
    # read (or another instance) can never mistake a half-written file for a good backup.
    staging_dir = folder / ".staging"
    staging_dir.mkdir(exist_ok=True, mode=0o700)
    staging = folder / f".{archive.name}.{uuid.uuid4().hex[:8]}.part"
    # eventmem stages its snapshot in a temporary directory; keep it on the same filesystem as the
    # archive, so a large store does not fill /tmp (often tmpfs) before the disk check can help.
    previous = tempfile.tempdir
    tempfile.tempdir = str(staging_dir)
    try:
        report = store_backup(engine, staging)
    except Exception as error:  # noqa: BLE001 - a failed backup is reported to her page, not raised into a turn
        staging.unlink(missing_ok=True)
        return {"state": "failed", "reason": str(error)}
    finally:
        tempfile.tempdir = previous

    ok, detail = verify(staging)
    staging.chmod(0o600)
    # A completed-but-invalid archive keeps its final name and a failed sidecar: the newest attempt
    # is what status and her page see, even when an older good archive is still within the day.
    published = _publish(staging, archive)
    staging.unlink(missing_ok=True)
    if published == "exists":
        return {"state": "skipped", "reason": "exists", "archive": archive.name}
    if published != "ok":
        return {"state": "failed", "reason": published}
    if not ok:
        _write_sidecar(archive, {
            "state": "failed", "created_at": when.isoformat(), "bytes": archive.stat().st_size,
            "db_bytes": db_bytes, "integrity": "failed", "detail": detail,
        })
        removed = _prune(folder, keep_daily, keep_weekly)
        return {"state": "failed", "reason": "verify: " + detail, "archive": archive.name, "removed": removed}

    # The store keeps its own persona copy, but a boot writes the host file back over it; a restore
    # into a fresh dataDir needs this file beside the archive (eventmem's format never carries it).
    persona = Path(engine.db.root).parent / PERSONA
    persona_saved = False
    if persona.is_file():
        try:
            target = _persona_copy(archive)
            shutil.copyfile(persona, target)
            target.chmod(0o600)
            persona_saved = True
        except OSError:
            pass

    sidecar = {
        "state": "ok",
        "created_at": when.isoformat(),
        "bytes": archive.stat().st_size,
        "db_bytes": db_bytes,
        "files": report.get("files"),
        "store_files": report.get("store_files"),
        "integrity": "ok",
        "detail": None,
        "persona": persona_saved,
    }
    _write_sidecar(archive, sidecar)
    removed = _prune(folder, keep_daily, keep_weekly)
    return {"state": "ok", "archive": archive.name, "bytes": sidecar["bytes"],
            "files": sidecar["files"], "removed": removed, "persona": persona_saved}


def stage_restore(engine, name: str) -> dict:
    """Prepare an archive for the next start, without touching the live store.

    A restore replaces the database under a running mind: nothing safe can do that in place. The
    archive is verified, restored into an empty directory beside the store, integrity-checked, and
    a marker is written. The host applies the swap before it opens the store on the next start and
    keeps the previous store as `db.before-restore-<stamp>` for a manual rollback.
    """
    folder = directory(engine)
    raw = str(name)
    archive = folder / raw
    if Path(raw).name != raw or not archive.name.startswith("mind-") or not archive.name.endswith(SUFFIX):
        raise ValueError("只能从她自己的备份恢复")
    if archive.is_symlink() or not archive.is_file():
        raise FileNotFoundError("找不到这份备份")
    if archive.resolve().parent != folder.resolve():
        raise ValueError("只能从她自己的备份目录恢复")
    ok, detail = verify(archive)
    if not ok:
        raise ValueError("这份备份没有通过校验：" + detail)
    data_dir = folder.parent
    marker = data_dir / "restore-pending.json"
    try:
        pending = pending_restore(engine)
    except OSError as error:
        raise ValueError("恢复标记读不出来（检查数据目录权限）：" + str(error)) from error
    if pending:
        raise ValueError("已经有一份恢复在等重启；先取消它再换一份")
    if marker.exists():
        # A marker that does not parse would otherwise block every future stage.
        marker.replace(marker.with_name(f"restore-pending.bad-{int(time.time())}.json"))
    stage_root = data_dir / "restore-staged"
    if stage_root.exists() and (stage_root.is_symlink() or not stage_root.is_dir()):
        raise ValueError("暂存目录不安全，先检查 " + str(stage_root))
    stage_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    # A killed stage can leave a half-written target or transfer's own staging directory behind.
    # Sweep before the space check: an old large target must not make every new stage look full.
    for stale in stage_root.iterdir():
        try:
            if time.time() - stale.stat().st_mtime > 3600:
                shutil.rmtree(stale) if stale.is_dir() else stale.unlink()
        except OSError:
            continue
    with tarfile.open(archive) as saved:
        needed = sum(member.size for member in saved.getmembers() if member.isfile())
    if shutil.disk_usage(data_dir).free < needed + 64 * 1024 * 1024:
        raise ValueError("磁盘余量不够恢复（需要约 " + str(needed // (1024 * 1024)) + "MB 再加 64MB）")
    target = stage_root / (datetime.now(timezone.utc).strftime(NAME) + "-" + uuid.uuid4().hex[:8])
    try:
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        store_restore(archive, target)
        persona = _persona_copy(archive)
        if persona.is_file() and not persona.is_symlink():
            shutil.copyfile(persona, target / PERSONA)
        import sqlite3
        with sqlite3.connect(target / "memory.sqlite3") as db:
            state = db.execute("PRAGMA integrity_check").fetchone()[0]
        if state != "ok":
            raise ValueError("恢复出来的库没通过完整性检查：" + str(state))
        staged = {
            "archive": archive.name,
            "target": str(target),
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        temporary = marker.with_name(f"{marker.name}.{uuid.uuid4().hex}.part")
        # O_EXCL|O_NOFOLLOW: a predictable name must not follow a planted symlink out of the data dir.
        descriptor = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "w") as handle:
            handle.write(json.dumps(staged) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, marker)
    except Exception:
        shutil.rmtree(target, ignore_errors=True)
        raise
    return {"staged": staged, "bytes": target.joinpath("memory.sqlite3").stat().st_size}


def pending_restore(engine) -> dict | None:
    """The staged restore, or None when there is no readable, well-formed marker.

    A read failure is raised rather than treated as 'no marker': callers must not rename or sweep
    a valid pending record just because the disk was momentarily unavailable.
    """
    marker = directory(engine).parent / "restore-pending.json"
    try:
        text = marker.read_text()
    except FileNotFoundError:
        return None
    try:
        value = json.loads(text)
    except ValueError:
        return None
    if not isinstance(value, dict) or not isinstance(value.get("target"), str) or not value["target"].strip():
        return None
    target = Path(value["target"])
    root = (directory(engine).parent / "restore-staged").resolve()
    try:
        resolved = target.resolve()
    except OSError:
        return None
    database = resolved / "memory.sqlite3"
    if target.is_symlink() or not target.is_dir() or resolved.parent != root:
        return None
    if database.is_symlink() or not database.is_file():
        return None
    return value


def cancel_restore(engine) -> bool:
    data_dir = directory(engine).parent
    marker = data_dir / "restore-pending.json"
    try:
        pending = pending_restore(engine)
    except OSError:
        pending = None
    try:
        marker.unlink()
    except FileNotFoundError:
        return False
    if pending:
        target = Path(str(pending.get("target") or ""))
        root = (data_dir / "restore-staged").resolve()
        try:
            if target.resolve().parent == root:
                shutil.rmtree(target, ignore_errors=True)
        except OSError:
            pass
    return True


def status(folder: Path) -> dict:
    """What her page needs: when the newest archive was written, how big, whether it verified."""
    folder = Path(folder)
    archives = _archives(folder)
    if not archives:
        return {"state": "none", "count": 0, "age_hours": None}
    latest = archives[-1]
    written = latest.stat()
    info = _read_sidecar(latest)
    if info is None:
        # No sidecar means no verification was recorded: it is not a good backup, whatever it is.
        state, integrity, detail = "unverified", "unknown", "no verification record"
    else:
        # A file that no longer matches its recorded size was damaged after it was verified.
        intact = info.get("integrity") == "ok" and info.get("bytes") == written.st_size
        state, integrity, detail = ("ok", "ok", None) if intact else ("failed", str(info.get("integrity")), info.get("detail"))
    age = max(0.0, (datetime.now(timezone.utc).timestamp() - written.st_mtime) / 3600)
    return {
        "state": state,
        "count": len(archives),
        "age_hours": round(age, 1),
        "latest": {
            "name": latest.name,
            "bytes": written.st_size,
            "created_at": info.get("created_at") if info else None,
            "integrity": integrity,
            "files": info.get("files") if info else None,
            "detail": detail,
        },
    }
