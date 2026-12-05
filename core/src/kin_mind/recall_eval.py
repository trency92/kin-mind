"""A small, synthetic recall benchmark for the question KIN's whole promise rests on: does she
bring back the right thing?

Every case names the source it expects. The fixture is invented — no owner text — and rebuilt in a
temporary store, so the benchmark is repeatable and safe to run in CI or after a prompt/model
change. It measures the path that actually feeds a reply (`Contexts.build`), not only raw retrieval,
and reports lexical, speaker, temporal and paraphrase cases separately: a paraphrase miss is a
retrieval gap, a lexical miss is a regression.

Run it as an operator:

    PYTHONPATH=core/src core/.venv/bin/python -m kin_mind.recall_eval

Exit code is non-zero when a gated category falls below its floor.
"""

from __future__ import annotations

import json
import statistics
import sys
import tempfile
import time
from dataclasses import dataclass, field

from eventmem.core import Engine
from eventmem.core.models import RecallRequest, Scope, SourceInput

from .context import Contexts
from .memory import MemoryContinuity
from .state import Mind

# State records the context always carries; they are not remembered experience and never count.
NOISE = {"affect", "current-reply-context", "host-runtime", "current-intent"}

NOW = "2026-12-05T12:00:00+00:00"

FIXTURE = (
    ("m1", "小光上周三在杭州的湖边说过，他最喜欢雨后的桂花味。", "2026-11-26T09:00:00+00:00"),
    ("m2", "小光提过下个月要去成都出差，住在春熙路附近。", "2026-12-01T09:00:00+00:00"),
    ("m3", "阿泽喜欢在深夜打游戏，最常玩的是赛车。", "2026-11-20T23:00:00+00:00"),
    ("m4", "小光在阳台上养了一排多肉，每天早上都要看一遍。", "2026-10-12T08:00:00+00:00"),
    ("m5", "阿泽上次去青岛吃了海鲜，说比家里的做法鲜。", "2026-09-30T19:00:00+00:00"),
    ("m6", "小光在书房翻出一张旧唱片，放了一下午。", "2026-11-05T15:00:00+00:00"),
    ("m7", "林姨十月二十号要去医院复查，别忘了问她结果。", "2026-10-20T10:00:00+00:00"),
    ("m8", "小光说公司年会定在十二月三号，要穿正装。", "2026-12-03T11:00:00+00:00"),
    ("m9", "阿泽新买了一个相机镜头，整天在擦。", "2026-11-11T21:00:00+00:00"),
    ("m10", "小光老家院子里有棵石榴树，八月十五回去摘过。", "2026-08-15T17:00:00+00:00"),
    ("m11", "林姨在菜市场买了桂花糕，说小时候常吃。", "2026-09-09T09:30:00+00:00"),
    ("m12", "小光十二月四号夜里睡不着，起来听了会儿雨。", "2026-12-04T02:00:00+00:00"),
    ("m13", "小光说他小时候养过一只叫豆豆的狗，后来跑丢了。", "2026-07-20T18:00:00+00:00"),
    ("m14", "阿泽把周末都花在修一辆旧自行车上。", "2026-10-28T14:00:00+00:00"),
)


@dataclass(frozen=True)
class Case:
    query: str
    expect: str | None
    kind: str


CASES = (
    Case("杭州 桂花", "m1", "lexical"),
    Case("成都 出差 住哪", "m2", "lexical"),
    Case("谁喜欢赛车", "m3", "lexical"),
    Case("多肉 阳台", "m4", "lexical"),
    Case("林姨 复查", "m7", "lexical"),
    Case("公司 年会 正装", "m8", "lexical"),
    Case("阿泽 青岛 海鲜", "m5", "speaker"),
    Case("阿泽 相机 镜头", "m9", "speaker"),
    Case("上周三 湖边", "m1", "temporal"),
    Case("十二月四号 夜里", "m12", "temporal"),
    Case("雨后的花香", "m1", "paraphrase"),
    Case("半夜还在玩竞速游戏", "m3", "paraphrase"),
    Case("那盆小小的植物", "m4", "paraphrase"),
    Case("量子计算 区块链", None, "negative"),
    Case("火星殖民计划", None, "negative"),
)

FLOORS = {"lexical": 0.8, "speaker": 0.8, "temporal": 0.6, "negative": 1.0}


@dataclass
class Result:
    query: str
    kind: str
    expect: str | None
    engine_rank: int | None
    context_rank: int | None
    false_positive: bool
    ms: float


@dataclass
class Report:
    results: list[Result] = field(default_factory=list)

    @property
    def gated(self) -> list[Result]:
        return [r for r in self.results if r.kind in FLOORS]

    def summary(self) -> dict:
        by_kind: dict[str, dict] = {}
        for kind in sorted({r.kind for r in self.results}):
            rows = [r for r in self.results if r.kind == kind]
            if kind == "negative":
                hit = sum(1 for r in rows if not r.false_positive) / len(rows)
                mrr = 0.0
            else:
                hit = sum(1 for r in rows if (r.context_rank or 99) <= 5) / len(rows)
                mrr = statistics.fmean([1 / r.context_rank if r.context_rank else 0 for r in rows])
            by_kind[kind] = {"cases": len(rows), "hit@5": round(hit, 3), "mrr": round(mrr, 3)}
        scored = [r for r in self.results if r.expect]
        return {
            "cases": len(self.results),
            "hit@5": round(sum(1 for r in scored if (r.context_rank or 99) <= 5) / len(scored), 3) if scored else 0,
            "mrr": round(statistics.fmean([1 / r.context_rank if r.context_rank else 0 for r in scored]), 3) if scored else 0,
            "false_positives": sum(1 for r in self.results if r.false_positive),
            "p50_ms": round(statistics.median([r.ms for r in self.results]), 1),
            "by_kind": by_kind,
        }

    def failures(self) -> list[str]:
        out = []
        for kind, floor in FLOORS.items():
            rows = [r for r in self.results if r.kind == kind]
            if not rows:
                continue
            hit = (sum(1 for r in rows if not r.false_positive) / len(rows) if kind == "negative"
                   else sum(1 for r in rows if (r.context_rank or 99) <= 5) / len(rows))
            if hit < floor:
                out.append(f"{kind}: hit@5 {hit:.2f} < floor {floor:.2f}")
        return out


def build_store(root: str) -> tuple[Mind, dict[str, str]]:
    """The synthetic store, rebuilt from nothing: one source per fixture row, initialized."""
    mind = Mind(Engine(root), Scope(persona="synthetic-recall-eval"), clock=lambda: NOW)
    sources: dict[str, str] = {}
    for key, text, at in FIXTURE:
        sources[key] = mind.engine.receive(SourceInput(
            namespace="synthetic-recall-eval", key=key, text=text, scope=mind.scope,
            occurred_at=at, extract=False, authority="explicit", kind="observation",
            metadata={"role": "user"}, version="1",
        ))["id"]
    mind.initialize(agent_version="synthetic-recall-eval-v1", evidence_ids=list(sources.values()))
    MemoryContinuity(mind).configure({
        "context": True, "graph_recall": False, "dreams": False,
        "adaptive_recall": False, "recall_admission": "off", "recall_reranker": False,
    })
    return mind, sources


def _records_by_source(mind: Mind) -> dict[str, set[str]]:
    """Record ids that carry each source: recall items name records, a case names its source."""
    found: dict[str, set[str]] = {}
    with mind.engine.db.connect() as conn:
        for row in conn.execute("SELECT id, data FROM records WHERE deleted=0 AND kind='observation'"):
            for source_id in json.loads(row["data"]).get("source_ids") or ():
                found.setdefault(source_id, set()).add(row["id"])
    return found


def _rank(ids: list[str], expected: set[str]) -> int | None:
    for index, identifier in enumerate(ids):
        if identifier in expected:
            return index + 1
    return None


def evaluate(mind: Mind, sources: dict[str, str], cases=CASES) -> Report:
    records = _records_by_source(mind)
    report = Report()
    for index, case in enumerate(cases):
        expected = records.get(sources.get(case.expect or ""), set())
        started = time.perf_counter()
        recalled = mind.engine.recall(RecallRequest(scope=mind.scope, query=case.query))
        engine_ids = [item["id"] for item in recalled["items"] if item["id"] not in NOISE]
        ms = (time.perf_counter() - started) * 1000
        # A probe is a different conversation: its own session, or an earlier probe's seen-window
        # would suppress the very record this one asks about.
        built = Contexts(mind).build(case.query, purpose="chat", session=f"recall-eval-{index}",
                                     allow_model=False, automatic=True, record=False, mode="light")
        context_ids = [item["id"] for item in built.get("index", []) if item["id"] not in NOISE]
        false_positive = case.expect is None and bool(context_ids)
        report.results.append(Result(
            query=case.query, kind=case.kind, expect=case.expect,
            engine_rank=_rank(engine_ids, expected), context_rank=_rank(context_ids, expected),
            false_positive=false_positive, ms=round(ms, 2),
        ))
    return report


def run() -> Report:
    with tempfile.TemporaryDirectory(prefix="kin-recall-eval-") as root:
        mind, sources = build_store(root)
        return evaluate(mind, sources)


def main() -> int:
    report = run()
    print(json.dumps({"summary": report.summary(),
                      "cases": [r.__dict__ for r in report.results]}, ensure_ascii=False, indent=2))
    failures = report.failures()
    for line in failures:
        print("FAIL " + line, file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
