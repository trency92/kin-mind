"""Re-attribute the review prompts a plugin wrote into her memory as the owner's own words.

A plugin's review sessions (``mnemon-review-v1-*``) ran under KIN's preset, and before `record()` learned to leave
those prompts alone, every one of them was ingested with ``speaker_person_id: person:<owner>``, ``role: user`` and
``conversation_key: app``. Core then read them back as things the owner said in his desktop chat.

This repair moves them where they belong: an internal-review namespace, spoken by KIN's own agent id, scoped to the
review session instead of the owner's conversation. The text itself is untouched, so nothing is lost — it just stops
being his sentence.

Usage:
    python -m scripts.repair_review_prompts --db /root/.kin/db/memory.sqlite3            # dry run
    python -m scripts.repair_review_prompts --db /root/.kin/db/memory.sqlite3 --apply    # one transaction
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys

SESSION_PREFIX = "mnemon-review"
INTERNAL_NAMESPACE = "host:internal-review"
KIN = "agent:kin"


def _json(text: str | None) -> dict:
    try:
        value = json.loads(text or "{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def review_sources(con: sqlite3.Connection) -> list[tuple[str, str]]:
    return list(con.execute("select id, session from sources where session like ?", (SESSION_PREFIX + "%",)))


def record_sessions(con: sqlite3.Connection, source_ids: list[str]) -> dict[str, str]:
    """Every record derived from a review source, and the review session it belongs to."""
    if not source_ids:
        return {}
    marks = ",".join("?" * len(source_ids))
    found: dict[str, str] = {}
    for record_id, session in con.execute(
        f"select e.record_id, s.session from evidence e join sources s on s.id = e.source_id "
        f"where e.source_id in ({marks})", source_ids
    ):
        found.setdefault(record_id, session)
    return found


def moved(metadata: dict, session: str) -> dict:
    metadata["conversation_key"] = "session:" + session
    metadata["speaker_person_id"] = KIN
    metadata["recipient_person_id"] = KIN
    metadata["host_event"] = "internal-review"
    return metadata


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Re-attribute a plugin's review prompts from the owner to internal review.")
    parser.add_argument("--db", default="/root/.kin/db/memory.sqlite3")
    parser.add_argument("--apply", action="store_true", help="write the change (default: dry run)")
    args = parser.parse_args(argv)

    con = sqlite3.connect(args.db, isolation_level=None)
    sources = review_sources(con)
    records = record_sessions(con, [source_id for source_id, _ in sources])
    print(f"sources: {len(sources)} · derived records: {len(records)}")

    if not args.apply:
        print("dry run: add --apply to write")
        return 0

    con.execute("begin")
    try:
        for source_id, session in sources:
            data = _json(con.execute("select data from sources where id = ?", (source_id,)).fetchone()[0])
            data["namespace"] = INTERNAL_NAMESPACE
            data["metadata"] = moved(dict(data.get("metadata") or {}), session)
            con.execute("update sources set namespace = ?, data = ? where id = ?",
                        (INTERNAL_NAMESPACE, json.dumps(data, ensure_ascii=False), source_id))
        for record_id, session in records.items():
            data = _json(con.execute("select data from records where id = ?", (record_id,)).fetchone()[0])
            if not data:
                continue
            data["attributes"] = moved(dict(data.get("attributes") or {}), session)
            con.execute("update records set data = ? where id = ?",
                        (json.dumps(data, ensure_ascii=False), record_id))
        con.execute("commit")
    except Exception:
        con.execute("rollback")
        raise
    print("applied")
    return 0


if __name__ == "__main__":
    sys.exit(main())
