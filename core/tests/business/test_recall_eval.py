"""The synthetic recall benchmark holds at its recorded floor: the one promise KIN cannot verify
from unit tests alone is that she brings back the right memory."""
from kin_mind import recall_eval


def test_synthetic_recall_benchmark_holds():
    report = recall_eval.run()
    summary = report.summary()
    assert summary["cases"] == len(recall_eval.CASES)
    assert summary["false_positives"] == 0
    assert summary["by_kind"]["lexical"]["hit@5"] >= 0.8
    assert summary["by_kind"]["speaker"]["hit@5"] >= 0.8
    assert summary["by_kind"]["temporal"]["hit@5"] >= 0.8
    # Paraphrase is reported but not gated: without the local embedding model it is expected to
    # miss, and a model swap should show up here as a number, not as a vague feeling.
    assert summary["by_kind"]["paraphrase"]["cases"] == 3
    assert report.failures() == []
