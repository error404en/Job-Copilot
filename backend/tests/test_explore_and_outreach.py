from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.api.explore import _PUBLIC_FEED_CACHE
from app.middleware.auth import get_current_user
from app.services.direct_ats_engine import (
    detect_company_ats,
    diff_and_prune_closed_ats_jobs,
    fetch_hn_who_is_hiring,
    fetch_keka_jobs,
    fetch_recruitee_jobs,
    fetch_remotive_jobs,
    fetch_workable_jobs,
)
from main import app


def _mock_resp(status_code=200, json_data=None, text="", content_type="application/json"):
    r = MagicMock()
    r.status_code = status_code
    r.json.return_value = json_data if json_data is not None else {}
    r.text = text
    r.headers = {"content-type": content_type}
    return r


def test_workable_recruitee_keka_parsers_filter_senior():
    workable_data = {
        "jobs": [
            {"title": "Junior Backend Engineer", "city": "Bengaluru", "country": "India", "telecommuting": True, "shortcode": "W1", "url": "https://apply.workable.com/acme/j/W1/"},
            {"title": "Senior Staff Engineer", "city": "Bengaluru", "country": "India", "shortcode": "W2"},
        ]
    }
    recruitee_data = {
        "offers": [
            {"id": 10, "title": "Software Engineer Intern", "remote": True, "city": "Remote", "description": "Python FastAPI", "careers_url": "https://acme.recruitee.com/o/intern"},
            {"id": 11, "title": "Engineering Manager", "remote": True, "description": "Manage 10 engineers"},
        ]
    }
    keka_data = [
        {"id": 99, "title": "SDE 1 Python Developer", "description": "0-1 years experience", "jobLocations": [{"city": "Noida"}]},
        {"id": 100, "title": "Principal Architect", "description": "10+ years experience"},
    ]

    with patch("app.services.direct_ats_engine.requests.get") as mget:
        mget.return_value = _mock_resp(200, workable_data)
        wj = fetch_workable_jobs("acme")
        assert len(wj) == 1 and wj[0]["role_title"] == "Junior Backend Engineer"

        mget.return_value = _mock_resp(200, recruitee_data)
        rj = fetch_recruitee_jobs("acme")
        assert len(rj) == 1 and rj[0]["role_title"] == "Software Engineer Intern"

        mget.return_value = _mock_resp(200, keka_data)
        kj = fetch_keka_jobs("acme")
        assert len(kj) == 1 and kj[0]["role_title"] == "SDE 1 Python Developer"


def test_hn_who_is_hiring_and_remotive_parsers():
    story_resp = _mock_resp(200, {"hits": [{"objectID": "44000001"}]})
    comments_resp = _mock_resp(200, {
        "hits": [
            {
                "objectID": "44000100",
                "created_at": "2026-12-24T10:00:00Z",
                "comment_text": "TinyAI | Junior AI Engineer | Remote (Worldwide)<p>Build Python & LLM agents. Apply: https://tinyai.dev/jobs/1 or email founder@tinyai.dev</p>",
            },
            {
                "objectID": "44000101",
                "created_at": "2026-12-24T10:00:00Z",
                "comment_text": "BigCo | Senior Staff Engineer | Remote (US only)<p>10+ years exp</p>",
            },
        ]
    })
    with patch("app.services.direct_ats_engine.requests.get", side_effect=[story_resp, comments_resp]):
        hn_jobs = fetch_hn_who_is_hiring(max_jobs=10, india_or_worldwide=True)
    assert len(hn_jobs) == 1
    assert hn_jobs[0]["company"] == "TinyAI"
    assert hn_jobs[0]["founder_email"] == "founder@tinyai.dev"
    assert hn_jobs[0]["source"] == "hn_founders"

    remotive_resp = _mock_resp(200, {
        "jobs": [
            {"id": 1, "title": "Associate Python Developer", "company_name": "RemoteCo", "candidate_required_location": "Worldwide", "url": "https://remotive.com/job/1", "description": "FastAPI SQL"},
            {"id": 2, "title": "Senior Backend Engineer", "company_name": "OtherCo", "candidate_required_location": "US Only", "url": "https://remotive.com/job/2", "description": "5+ years"},
        ]
    })
    with patch("app.services.direct_ats_engine.requests.get", return_value=remotive_resp):
        rem_jobs = fetch_remotive_jobs(max_jobs=10, india_or_worldwide=True)
    assert len(rem_jobs) == 1
    assert rem_jobs[0]["company"] == "RemoteCo"


def test_detect_company_ats_greenhouse_hit():
    with (
        patch("app.services.direct_ats_engine.validate_safe_url", return_value=True),
        patch("app.services.direct_ats_engine.requests.get", return_value=_mock_resp(200, {"jobs": [{"id": 1}, {"id": 2}]})),
    ):
        res = detect_company_ats("https://stripe.com")
    assert res["detected"] is True
    assert res["ats_system"] == "greenhouse"
    assert res["company_token"] == "stripe"
    assert res["sample_jobs_count"] == 2


def test_diff_and_prune_closed_ats_jobs_protects_tracked_and_empty_live():
    deleted = []

    class _Q:
        def __init__(self, tbl):
            self.tbl = tbl
            self._op = "select"
            self._id = None

        def select(self, *a, **k):
            self._op = "select"
            return self

        def update(self, *a, **k):
            self._op = "update"
            return self

        def delete(self):
            self._op = "delete"
            return self

        def eq(self, col, val):
            if col == "id":
                self._id = val
            return self

        def execute(self):
            if self._op == "select":
                if self.tbl == "jobs":
                    return MagicMock(data=[
                        {"id": "j-live", "company": "Acme", "url": "https://boards.greenhouse.io/acme/jobs/1", "external_job_id": "1", "source": "ats_sync", "is_bookmarked": False},
                        {"id": "j-closed", "company": "Acme", "url": "https://boards.greenhouse.io/acme/jobs/2", "external_job_id": "2", "source": "ats_sync", "is_bookmarked": False},
                        {"id": "j-tracked", "company": "Acme", "url": "https://boards.greenhouse.io/acme/jobs/3", "external_job_id": "3", "source": "ats_sync", "is_bookmarked": False},
                        {"id": "j-saved", "company": "Acme", "url": "https://boards.greenhouse.io/acme/jobs/4", "external_job_id": "4", "source": "ats_sync", "is_bookmarked": True},
                    ])
                if self.tbl == "applications":
                    return MagicMock(data=[{"job_id": "j-tracked"}])
                return MagicMock(data=[])
            if self._op == "delete" and self.tbl == "jobs":
                deleted.append(self._id)
            return MagicMock(data=[])

    fake_sb = MagicMock()
    fake_sb.table.side_effect = lambda name: _Q(name)

    with patch("app.services.direct_ats_engine.supabase", fake_sb):
        # Empty live set must abort safely (0 deletes)
        r_empty = diff_and_prune_closed_ats_jobs("u1", "acme", set(), set())
        assert r_empty == {"closed_removed": 0, "protected_kept": 0}
        assert deleted == []

        r_real = diff_and_prune_closed_ats_jobs(
            "u1",
            "acme",
            {"https://boards.greenhouse.io/acme/jobs/1"},
            {"1"},
        )
    assert r_real["closed_removed"] == 1
    assert r_real["protected_kept"] == 2
    assert deleted == ["j-closed"]


def test_outreach_generate_endpoint():
    app.dependency_overrides[get_current_user] = lambda: "u-out"
    try:
        fake_sb = MagicMock()
        q = MagicMock()
        q.select.return_value = q
        q.eq.return_value = q
        q.order.return_value = q
        q.execute.return_value = MagicMock(data=[{
            "id": "r1",
            "title": "AI Engineer",
            "target_type": "genai",
            "skills_summary": "Python, FastAPI, RAG",
            "raw_content": "Indian Institute of Technology Delhi\nB.Tech CS 2022 - 2026",
        }])
        fake_sb.table.return_value = q
        fake_profile = {
            "first_name": "Priya",
            "last_name": "Sharma",
            "github_url": "https://github.com/priya",
            "portfolio_url": "",
        }
        with (
            patch("app.api.outreach.supabase", fake_sb),
            patch("app.api.outreach.get_or_create_user_profile", return_value=fake_profile),
            patch("app.api.outreach.get_primary_resume_ids", return_value=["r1"]),
        ):
            client = TestClient(app)
            resp = client.post("/api/outreach/generate", json={
                "company": "Stripe",
                "role_title": "Software Engineer New Grad",
                "apply_url": "https://stripe.com/jobs/123",
                "matched_skills": ["Python", "FastAPI"],
                "founder_email": "hiring@stripe.com",
            })
        assert resp.status_code == 200
        body = resp.json()
        assert len(body["alumni_note"]) <= 280
        assert "linkedin.com/search/results/people/" in body["linkedin_searches"]["alumni_search"]
        assert "Python, FastAPI" in body["referral_dm"]
        assert body["cold_email"]["to"] == "hiring@stripe.com"
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def test_explore_feed_filters_hidden_jobs_and_blocked_companies():
    app.dependency_overrides[get_current_user] = lambda: "u-exp"
    try:
        fake_sb = MagicMock()

        def _table(name):
            q = MagicMock()
            q.select.return_value = q
            q.eq.return_value = q
            q.order.return_value = q
            q.limit.return_value = q
            q.execute.return_value = MagicMock(data=[])
            return q

        fake_sb.table.side_effect = _table
        _PUBLIC_FEED_CACHE["ts"] = datetime.now(timezone.utc).timestamp()
        _PUBLIC_FEED_CACHE["jobs"] = [
            {"id": "1", "company": "KeepCo", "role_title": "SWE", "url": "https://keep.co/1", "external_job_id": "k1", "source": "hn_founders", "source_badge": "HN Founder", "posting_date": datetime.now(timezone.utc).strftime("%Y-%m-%d")},
            {"id": "2", "company": "BlockedCo", "role_title": "SWE", "url": "https://blocked.co/2", "external_job_id": "b1", "source": "hn_founders", "source_badge": "HN Founder", "posting_date": datetime.now(timezone.utc).strftime("%Y-%m-%d")},
        ]
        with (
            patch("app.api.explore.supabase", fake_sb),
            patch("app.api.explore._get_hidden_preferences", return_value={"hidden_job_ids": [], "hidden_companies": ["blockedco"]}),
        ):
            client = TestClient(app)
            resp = client.get("/api/explore/feed")
        assert resp.status_code == 200
        names = [j["company"] for j in resp.json()["jobs"]]
        assert names == ["KeepCo"]
    finally:
        _PUBLIC_FEED_CACHE["ts"] = 0.0
        _PUBLIC_FEED_CACHE["jobs"] = []
        app.dependency_overrides.pop(get_current_user, None)
