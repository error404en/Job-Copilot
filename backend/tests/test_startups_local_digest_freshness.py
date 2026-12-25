from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.api.explore import _PUBLIC_FEED_CACHE
from app.middleware.auth import get_current_user
from main import app


def _make_sb(jobs_rows, apps_rows=None):
    class _Q:
        def __init__(self, tbl):
            self.tbl = tbl

        def select(self, *a, **k):
            return self

        def eq(self, *a, **k):
            return self

        def gte(self, *a, **k):
            return self

        def order(self, *a, **k):
            return self

        def limit(self, *a, **k):
            return self

        def execute(self):
            if self.tbl == "jobs":
                return MagicMock(data=list(jobs_rows))
            if self.tbl == "applications":
                return MagicMock(data=list(apps_rows or []))
            return MagicMock(data=[])

    sb = MagicMock()
    sb.table.side_effect = lambda name: _Q(name)
    return sb


def test_local_jobs_hides_stale_and_sorts_fresh_first():
    now = datetime.now(timezone.utc)
    jobs = [
        {
            "id": "old-noida",
            "user_id": "u1",
            "company": "OldSmallTech",
            "role_title": "Software Engineer",
            "location": "Noida, India",
            "raw_jd": "Python FastAPI fresher 0-1 years",
            "posting_date": (now - timedelta(days=65)).isoformat(),
            "fetched_at": (now - timedelta(days=65)).isoformat(),
            "job_analyses": [{"match_score": 90, "verdict": "apply"}],
        },
        {
            "id": "fresh-gurgaon",
            "user_id": "u1",
            "company": "FreshSmallTech",
            "role_title": "Backend Engineer",
            "location": "Gurgaon, India",
            "raw_jd": "Python FastAPI 0-1 years",
            "posting_date": (now - timedelta(days=2)).isoformat(),
            "fetched_at": (now - timedelta(days=2)).isoformat(),
            "job_analyses": [{"match_score": 82, "verdict": "apply"}],
        },
    ]
    profile = {"base_location": "Noida, Gurgaon", "target_roles": ["Software Engineer"]}
    app.dependency_overrides[get_current_user] = lambda: "u1"
    try:
        with (
            patch("app.api.local_jobs.supabase", _make_sb(jobs)),
            patch("app.api.local_jobs.get_or_create_user_profile", return_value=profile),
        ):
            client = TestClient(app)
            resp_fresh = client.get("/api/local/jobs")
            assert resp_fresh.status_code == 200
            b1 = resp_fresh.json()
            assert [j["id"] for j in b1["jobs"]] == ["fresh-gurgaon"]
            assert b1["hidden_stale_count"] == 1

            resp_all = client.get("/api/local/jobs?include_stale=true")
            assert resp_all.status_code == 200
            b2 = resp_all.json()
            assert [j["id"] for j in b2["jobs"]] == ["fresh-gurgaon", "old-noida"]
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def test_startups_jobs_augments_when_db_has_one_role():
    now = datetime.now(timezone.utc)
    jobs = [
        {
            "id": "db-1",
            "user_id": "u1",
            "company": "OneStartup",
            "role_title": "Software Engineer Intern",
            "location": "Remote, India",
            "source": "funded_startup",
            "url": "https://onestartup.io/jobs/1",
            "raw_jd": "Python intern 0 years",
            "posting_date": (now - timedelta(days=2)).isoformat(),
            "job_analyses": [{"match_score": 86, "verdict": "apply"}],
        },
        {
            "id": "db-stale",
            "user_id": "u1",
            "company": "StaleStartup",
            "role_title": "Backend Engineer",
            "location": "Remote, India",
            "source": "funded_startup",
            "url": "https://stalestartup.io/jobs/2",
            "raw_jd": "Python 0-1 years",
            "posting_date": (now - timedelta(days=70)).isoformat(),
            "job_analyses": [{"match_score": 90, "verdict": "apply"}],
        },
    ]
    _PUBLIC_FEED_CACHE["ts"] = now.timestamp()
    _PUBLIC_FEED_CACHE["jobs"] = [
        {
            "company": "LiveYC",
            "role_title": "Junior AI Engineer",
            "location": "Worldwide (Remote)",
            "url": "https://liveyc.dev/apply/1",
            "external_job_id": "hn-1",
            "source": "hn_founders",
            "source_badge": "HN Founder",
            "posting_date": now.strftime("%Y-%m-%d"),
            "stack_tags": ["Python", "AI / LLM"],
        }
    ]
    app.dependency_overrides[get_current_user] = lambda: "u1"
    try:
        with (
            patch("app.api.startups.supabase", _make_sb(jobs)),
            patch("app.api.startups.get_or_create_user_profile", return_value={"base_location": "India", "target_roles": ["SWE"]}),
        ):
            client = TestClient(app)
            resp = client.get("/api/startups/jobs")
        assert resp.status_code == 200
        body = resp.json()
        assert body["hidden_stale_count"] == 1
        assert body["live_augmented_count"] == 1
        comps = [j["company"] for j in body["jobs"]]
        assert comps == ["OneStartup", "LiveYC"]
        assert body["jobs"][1]["live_preview"] is True
    finally:
        _PUBLIC_FEED_CACHE["ts"] = 0.0
        _PUBLIC_FEED_CACHE["jobs"] = []
        app.dependency_overrides.pop(get_current_user, None)


def test_digest_returns_real_closing_soon_and_pipeline_summary():
    now = datetime.now(timezone.utc)
    jobs = [
        {
            "id": "j-fresh",
            "user_id": "u1",
            "company": "FreshCo",
            "role_title": "Software Engineer New Grad",
            "location": "Bengaluru",
            "raw_jd": "Python FastAPI 0-1 years",
            "analysis_status": "complete",
            "posting_date": (now - timedelta(days=1)).isoformat(),
            "fetched_at": (now - timedelta(days=1)).isoformat(),
            "deadline": (now + timedelta(days=3)).isoformat(),
            "job_analyses": [{"match_score": 84, "verdict": "apply", "pay_floor_pass": True}],
        },
        {
            "id": "j-old",
            "user_id": "u1",
            "company": "OldCo",
            "role_title": "Backend Engineer",
            "location": "Noida",
            "raw_jd": "Python 0-1 years",
            "analysis_status": "complete",
            "posting_date": (now - timedelta(days=65)).isoformat(),
            "fetched_at": (now - timedelta(hours=5)).isoformat(),
            "deadline": None,
            "job_analyses": [{"match_score": 92, "verdict": "apply", "pay_floor_pass": True}],
        },
    ]
    apps = [
        {"status": "applied"},
        {"status": "applied"},
        {"status": "interviewing"},
    ]
    app.dependency_overrides[get_current_user] = lambda: "u1"
    try:
        with (
            patch("app.api.jobs.supabase", _make_sb(jobs, apps)),
            patch("app.api.jobs.get_or_create_user_profile", return_value={"dream_companies": []}),
        ):
            client = TestClient(app)
            resp = client.get("/api/jobs/digest")
        assert resp.status_code == 200
        body = resp.json()
        assert [j["id"] for j in body["matched"]] == ["j-fresh"]
        assert body["matched"][0]["release_info"]["short_label"]
        assert len(body["closing_soon"]) == 1
        assert body["closing_soon"][0]["company"] == "FreshCo"
        assert body["pipeline_summary"] == {
            "new_leads_scored": 2,
            "applications_sent": 2,
            "replies_received": 1,
            "total_tracked": 3,
        }
    finally:
        app.dependency_overrides.pop(get_current_user, None)
