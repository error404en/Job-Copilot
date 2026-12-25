from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.api.resumes import (
    _compute_near_duplicates,
    _normalized_text_hash,
    normalize_track,
)
from app.middleware.auth import get_current_user
from app.services.job_pipeline import _filter_active_scoring_resumes, _pick_best_resume
from main import app


def test_normalized_text_hash_ignores_whitespace_and_case():
    a = "John Doe\nBackend Engineer   Python, FastAPI\tPostgreSQL"
    b = "john doe backend engineer python, fastapi postgresql"
    assert _normalized_text_hash(a) == _normalized_text_hash(b)
    assert _normalized_text_hash("   ") == ""


def test_normalize_track_classification():
    assert normalize_track("other", "Jane - Quantitative Developer", "Trading systems, Python, C++") == "fintech"
    assert normalize_track("fintech", "Jane - Payments Engineer", "") == "fintech"
    assert normalize_track("genai", "Jane - AI Engineer", "RAG, LangChain") == "genai"
    assert normalize_track("backend", "Jane - Backend Engineer", "FastAPI, Redis") == "backend"
    assert normalize_track("fullstack", "Jane - Full-Stack Developer", "Next.js, FastAPI") == "fullstack"
    assert normalize_track("other", "Jane - Technical Sales Engineer", "POCs, demos") == "sales"
    assert normalize_track("data", "Jane - Data Engineer", "Spark, ETL") == "data"
    assert normalize_track("other", "Jane - Software Engineer", "Java, DSA") == "software_engineer"


def test_compute_near_duplicates_flags_copies_not_distinct_tracks():
    base_text = (
        "Experienced software engineer skilled in Python FastAPI PostgreSQL Docker Kubernetes "
        "REST microservices distributed systems Redis Kafka caching observability CI CD GitHub "
        "Actions AWS Linux SQL testing debugging architecture scaling"
    )
    resumes = [
        {
            "id": "r-old",
            "title": "SWE Resume v1",
            "raw_content": base_text,
            "created_at": "2026-10-01T00:00:00Z",
        },
        {
            "id": "r-dup",
            "title": "SWE Resume v2 Copy",
            "raw_content": base_text + " updated",
            "created_at": "2026-10-10T00:00:00Z",
        },
        {
            "id": "r-fintech",
            "title": "FinTech Quant Resume",
            "raw_content": (
                "Quantitative financial analyst focused on algorithmic trading derivatives pricing "
                "orderbook simulation market microstructure risk modeling VaR Sharpe ratio stochastic "
                "calculus equity bonds fx credit portfolio optimization backtesting pandas numpy"
            ),
            "created_at": "2026-10-15T00:00:00Z",
        },
    ]
    flags = _compute_near_duplicates(resumes)
    assert "r-dup" in flags
    assert flags["r-dup"]["duplicate_of_id"] == "r-old"
    assert flags["r-dup"]["similarity_pct"] >= 85
    assert "r-old" not in flags
    assert "r-fintech" not in flags


def test_multi_primary_pool_and_best_resume_selection():
    resumes = [
        {
            "id": "p-swe",
            "title": "Priya - Software Engineer",
            "target_type": "software_engineer",
            "skills_summary": "Java, Data Structures, Algorithms, System Design, Git",
            "raw_content": "Software Engineer experienced with Java, DSA, System Design.",
        },
        {
            "id": "p-ai",
            "title": "Priya - AI Engineer",
            "target_type": "genai",
            "skills_summary": "Python, PyTorch, LangChain, RAG, Qdrant, LLMs",
            "raw_content": "AI Engineer building RAG pipelines with LangChain and Qdrant.",
        },
        {
            "id": "p-fin",
            "title": "Priya - FinTech Engineer",
            "target_type": "fintech",
            "skills_summary": "Payments, Ledgers, Risk, SQL, Python, Stripe",
            "raw_content": "Built double-entry ledger and payment reconciliation services.",
        },
        {
            "id": "inactive-dup",
            "title": "Old AI Duplicate",
            "target_type": "genai",
            "skills_summary": "Python, PyTorch, LangChain, RAG, Qdrant, LLMs, Agents",
            "raw_content": "Duplicate AI resume that should NOT be selected when primary pool is set.",
        },
    ]
    profile = {"pay_floor_other_cities": {"primary_resume_ids": ["p-swe", "p-ai", "p-fin"]}}
    active = _filter_active_scoring_resumes(resumes, profile)
    assert [r["id"] for r in active] == ["p-swe", "p-ai", "p-fin"]

    fin_id, _ = _pick_best_resume(active, "Payments Backend Engineer - FinTech", ["Payments", "SQL", "Ledgers"])
    assert fin_id == "p-fin"

    ai_id, _ = _pick_best_resume(active, "Generative AI Engineer", ["RAG", "LangChain", "PyTorch"])
    assert ai_id == "p-ai"

    swe_id, _ = _pick_best_resume(active, "Software Engineer New Grad", ["Java", "Algorithms"])
    assert swe_id == "p-swe"


def test_primary_and_patch_resume_endpoints():
    valid_id = "11111111-1111-1111-1111-111111111111"
    app.dependency_overrides[get_current_user] = lambda: "user-1"
    try:
        fake_sb = MagicMock()
        verify_q = MagicMock()
        verify_q.select.return_value = verify_q
        verify_q.eq.return_value = verify_q
        verify_q.update.return_value = verify_q
        verify_q.execute.return_value = MagicMock(
            data=[{"id": valid_id, "title": "FinTech Resume", "target_type": "fintech"}]
        )
        fake_sb.table.return_value = verify_q

        with (
            patch("app.api.resumes.supabase", fake_sb),
            patch("app.api.resumes.get_primary_resume_ids", return_value=[]),
            patch("app.api.resumes.set_primary_resume_ids", return_value=[valid_id]),
        ):
            client = TestClient(app)
            resp_prim = client.post(f"/api/resumes/{valid_id}/primary", json={"is_primary": True})
            assert resp_prim.status_code == 200
            assert resp_prim.json()["is_primary"] is True
            assert resp_prim.json()["primary_resume_ids"] == [valid_id]

            resp_patch = client.patch(f"/api/resumes/{valid_id}", json={"target_type": "fintech"})
            assert resp_patch.status_code == 200
            assert resp_patch.json()["track_label"] == "FinTech"

            resp_bad = client.patch(f"/api/resumes/{valid_id}", json={"target_type": "invalid_track"})
            assert resp_bad.status_code == 400
    finally:
        app.dependency_overrides.pop(get_current_user, None)
