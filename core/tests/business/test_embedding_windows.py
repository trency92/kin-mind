"""A record longer than the embedding model's window is not one refused input: it is cut into
overlapping windows, sent in conservative batches, and pooled into the one vector the vector
table keeps for the record. A window the endpoint still refuses is left out of the mean and
counted, so one bad piece does not lose the whole record (the 20k-character HTTP 400)."""
import json

import pytest

from eventmem.core import Engine, providers
from eventmem.core.providers import ProviderError, ProviderRejected


@pytest.fixture
def engine(tmp_path):
    engine = Engine(tmp_path / "db")
    engine.settings(
        "models",
        {
            "embedding": {
                "endpoint": "http://127.0.0.1:1/v1",
                "model": "synthetic-embedding",
                "dimensions": 4,
            }
        },
    )
    return engine


def test_windows_overlap_and_rebuild_the_record(monkeypatch):
    monkeypatch.setattr(providers, "EMBED_CHUNK_CHARS", 100)
    monkeypatch.setattr(providers, "EMBED_OVERLAP_CHARS", 20)
    text = "字" * 300
    pieces, cut = providers.chunk_text(text)
    assert not cut and len(pieces) == 4
    assert all(len(piece) <= 100 for piece in pieces)
    assert pieces[0][-20:] == pieces[1][:20], "a sentence on the cut is whole in both windows"
    assert pieces[0] + "".join(piece[20:] for piece in pieces[1:]) == text


def test_a_window_cut_prefers_a_sentence_end(monkeypatch):
    monkeypatch.setattr(providers, "EMBED_CHUNK_CHARS", 100)
    pieces, _ = providers.chunk_text("a" * 90 + "。" + "b" * 50)
    assert pieces[0] == "a" * 90 + "。"


def test_a_record_past_the_window_cap_is_cut_short(monkeypatch):
    monkeypatch.setattr(providers, "EMBED_CHUNK_CHARS", 100)
    monkeypatch.setattr(providers, "EMBED_OVERLAP_CHARS", 20)
    monkeypatch.setattr(providers, "EMBED_MAX_CHUNKS", 4)
    pieces, cut = providers.chunk_text("字" * 5000)
    assert cut and len(pieces) == 4


def test_a_long_record_is_pooled_into_one_vector_in_small_batches(engine, monkeypatch):
    monkeypatch.setattr(providers, "EMBED_CHUNK_CHARS", 100)
    monkeypatch.setattr(providers, "EMBED_OVERLAP_CHARS", 0)
    monkeypatch.setattr(providers, "EMBED_BATCH", 8)
    monkeypatch.setattr(providers, "EMBED_BATCH_CHARS", 10000)
    seen = []

    def request(self, role, config, texts, input_type):
        seen.append(len(texts))
        return [[float(len(text)), 1.0] for text in texts]

    monkeypatch.setattr(providers.Providers, "_embed_request", request)
    text = "x" * 950  # ten windows
    vectors, _ = providers.Providers(engine).embed([text])
    assert len(vectors) == 1 and len(vectors[0]) == 2
    assert max(seen) <= 8, "batches stay conservative"
    assert sum(seen) == 10 and len(seen) == 2


def test_one_refused_window_does_not_lose_the_other_windows(engine, monkeypatch):
    monkeypatch.setattr(providers, "EMBED_CHUNK_CHARS", 100)
    monkeypatch.setattr(providers, "EMBED_OVERLAP_CHARS", 0)

    def request(self, role, config, texts, input_type):
        if any("Z" in text for text in texts):
            raise ProviderRejected("Model role embedding returned HTTP 400: bad input", 400)
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(providers.Providers, "_embed_request", request)
    vectors, _ = providers.Providers(engine).embed(["A" * 100 + "Z" * 100 + "B" * 100])
    assert vectors == [[1.0, 0.0]], "the two good windows still make the record's vector"
    with engine.db.connect() as conn:
        metrics = [row[0] for row in conn.execute("SELECT name FROM metrics")]
    assert "embedding_chunk_failed" in metrics and "embedding_batch_split" in metrics


def test_when_every_window_is_refused_the_job_still_fails(engine, monkeypatch):
    monkeypatch.setattr(providers, "EMBED_CHUNK_CHARS", 100)
    monkeypatch.setattr(providers, "EMBED_OVERLAP_CHARS", 0)

    def request(self, role, config, texts, input_type):
        raise ProviderRejected("Model role embedding returned HTTP 400: bad input", 400)

    monkeypatch.setattr(providers.Providers, "_embed_request", request)
    with pytest.raises(ProviderError):
        providers.Providers(engine).embed(["Z" * 300])


def test_one_over_long_input_is_cut_until_it_fits(engine, monkeypatch):
    monkeypatch.setattr(providers, "EMBED_CHUNK_CHARS", 4800)
    monkeypatch.setattr(providers, "EMBED_BATCH", 8)

    def request(self, role, config, texts, input_type):
        if any(len(text) > 300 for text in texts):
            raise ProviderRejected("Model role embedding returned HTTP 400: too long", 400)
        return [[2.0, 0.0] for _ in texts]

    monkeypatch.setattr(providers.Providers, "_embed_request", request)
    vectors, _ = providers.Providers(engine).embed(["x" * 1000])
    assert vectors == [[2.0, 0.0]]
    with engine.db.connect() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM metrics WHERE name='embedding_truncated'"
        ).fetchone()[0] == 1


def test_a_query_is_cut_not_pooled(engine, monkeypatch):
    seen = []

    def request(self, role, config, texts, input_type):
        seen.append([len(text) for text in texts])
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(providers.Providers, "_embed_request", request)
    text = "问" * 5000
    vectors, _ = providers.Providers(engine).embed([text], input_type="query")
    assert seen == [[providers.EMBED_QUERY_CHARS]]
    assert vectors == [[1.0, 0.0]]
    with engine.db.connect() as conn:
        data = json.loads(conn.execute(
            "SELECT data FROM metrics WHERE name='embedding_inputs_cut'"
        ).fetchone()[0])
    assert data["role"] == "embedding"
