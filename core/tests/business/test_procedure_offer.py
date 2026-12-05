from datetime import datetime, timezone

from eventmem.core.engine import Engine
from eventmem.core.models import Scope, SourceInput

from kin_mind.memory import MemoryContinuity
from kin_mind.procedures import Procedures
from kin_mind.state import Mind


def _env(tmp_path):
    clock = [datetime(2026, 12, 5, 4, 0, tzinfo=timezone.utc)]
    engine = Engine(tmp_path / "db")
    scope = Scope(persona="procedure-offer-synthetic")
    mind = Mind(engine, scope, clock=lambda: clock[0].isoformat(timespec="microseconds"))
    sid = engine.receive(SourceInput(
        namespace="synthetic", key="init", scope=scope, text="Synthetic init",
        authority="explicit", occurred_at=mind.clock(), extract=False,
        metadata={"host_event": "message", "role": "user"},
    ))["id"]
    mind.initialize(agent_version="offer-v1", evidence_ids=[sid])
    MemoryContinuity(mind).configure({"records": True, "semantic": True, "procedure_learning": True})
    return engine, mind


def test_read_marks_a_current_candidate_offerable_without_making_it_active(tmp_path):
    engine, mind = _env(tmp_path)
    procedures = Procedures(mind)
    with engine.db.connect() as conn:
        procedures._save(conn, {
            "id": "procedure_synthetic", "revision": 1, "status": "candidate",
            "title": "整理资料先核对目录和命名", "applicable_when": "要把一批文件归档时",
            "steps": ["先看目录结构", "再按日期命名"], "tools": [], "environment": {},
            "success_criteria": "文件都在", "counterexamples": [], "evidence": [],
        })

    rows = {p["id"]: p for p in procedures.read(limit=5)["procedures"]}
    candidate = rows["procedure_synthetic"]
    assert candidate["status"] == "candidate"
    assert candidate["executable"] is False
    assert candidate["offerable"] is True
