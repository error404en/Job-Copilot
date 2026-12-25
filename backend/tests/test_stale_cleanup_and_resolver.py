from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from app.middleware.auth import get_current_user
from app.services.direct_apply_resolver import (
    _clean_role_tokens,
    build_targeted_portal_search_url,
    enrich_job_vital_factors,
    generate_careers_portal_filters,
)
from app.services.stale_cleanup import prune_stale_jobs
from main import app


def test_clean_role_tokens_and_portal_urls():
    # Embedded URL with keyword param should extract keyword cleanly
    toks_url = _clean_role_tokens("Job posting at https://jobs.lever.co/razorpay?keyword=Software%20Engineer")
    assert toks_url == ["Software", "Engineer"]

    # Internal level codes & parenthetical tags should be stripped
    toks_msft = _clean_role_tokens("Software Engineer L59/60")
    assert toks_msft == ["Software", "Engineer"]

    toks_barclays = _clean_role_tokens("Analyst (502 / BA3)")
    assert toks_barclays == ["Analyst"]

    # Preserve standard role names
    assert _clean_role_tokens("Patent Research Analyst") == ["Patent", "Research", "Analyst"]

    # Fixed portal search URL formats
    hsbc_url = build_targeted_portal_search_url("HSBC", "Graduate Technology Analyst")
    assert "mycareer.hsbc.com/en_GB/external/SearchJobs/?keyword=" in hsbc_url

    barclays_url = build_targeted_portal_search_url("Barclays", "Analyst (502 / BA3)")
    assert barclays_url == "https://search.jobs.barclays/search-jobs?k=Analyst&l=India"

    gs_url = build_targeted_portal_search_url("Goldman Sachs", "Associate Software Engineer")
    assert gs_url.startswith("https://higher.gs.com/results?LOCATION=India&page=1&sort=RELEVANCE&search=")

    filters = generate_careers_portal_filters("Razorpay", "Job posting at https://jobs.lever.co/razorpay?keyword=Software%20Engineer")
    assert "linkedin_search" in filters
    assert "f_TPR=r2592000" in filters["linkedin_search"]
    assert "http" not in filters["google_direct"].replace("https://www.google.com/search?q=", "")


def test_enrich_job_vital_factors_freshness_rank_score():
    now = datetime.now(timezone.utc)
    fresh_job = {
        "role_title": "Software Engineer",
        "company": "Acme",
        "location": "Bengaluru",
        "match_score": 85,
        "posting_date": (now - timedelta(days=1)).isoformat(),
    }
    old_job = {
        "role_title": "Software Engineer",
        "company": "Acme",
        "location": "Bengaluru",
        "match_score": 85,
        "posting_date": (now - timedelta(days=65)).isoformat(),
    }
    enrich_job_vital_factors(fresh_job)
    enrich_job_vital_factors(old_job)

    assert fresh_job["age_days"] <= 2
    assert fresh_job["is_stale"] is False
    assert old_job["age_days"] >= 64
    assert old_job["is_stale"] is True
    assert fresh_job["freshness_rank_score"] == 90
    assert old_job["freshness_rank_score"] == 50
    assert fresh_job["freshness_rank_score"] > old_job["freshness_rank_score"]


class _FakeQuery:
    def __init__(self, table_name, store, deleted_log):
        self.table_name = table_name
        self.store = store
        self.deleted_log = deleted_log
        self._op = "select"
        self._filters = {}

    def select(self, *args, **kwargs):
        self._op = "select"
        return self

    def update(self, payload):
        self._op = "update"
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, col, val):
        self._filters[col] = val
        return self

    def execute(self):
        resp = MagicMock()
        if self._op == "select":
            rows = list(self.store.get(self.table_name, []))
            for col, val in self._filters.items():
                rows = [r for r in rows if r.get(col) == val]
            resp.data = rows
        elif self._op == "delete":
            if self.table_name == "jobs":
                self.deleted_log.append(self._filters.get("id"))
            resp.data = []
        else:
            resp.data = []
        return resp


class _FakeSupabase:
    def __init__(self, jobs, apps):
        self.store = {"jobs": jobs, "applications": apps, "inbox_opportunities": [], "job_analyses": []}
        self.deleted_ids = []

    def table(self, name):
        return _FakeQuery(name, self.store, self.deleted_ids)


def test_prune_stale_jobs_protects_tracked_and_bookmarked():
    now = datetime.now(timezone.utc)
    jobs = [
        {
            "id": "old-53",
            "user_id": "u1",
            "company": "OldCo",
            "role_title": "Backend Engineer",
            "url": "https://boards.greenhouse.io/oldco/jobs/1",
            "posting_date": (now - timedelta(days=53)).isoformat(),
            "is_bookmarked": False,
            "source": "ats_sync",
        },
        {
            "id": "old-98",
            "user_id": "u1",
            "company": "AncientCo",
            "role_title": "SWE Intern",
            "url": "https://jobs.lever.co/ancientco/a1b2c3d4-0000-0000-0000-000000000001",
            "posting_date": (now - timedelta(days=98)).isoformat(),
            "is_bookmarked": False,
            "source": "inbox",
        },
        {
            "id": "old-tracked",
            "user_id": "u1",
            "company": "TrackedCo",
            "role_title": "Software Engineer",
            "url": "https://boards.greenhouse.io/tracked/jobs/2",
            "posting_date": (now - timedelta(days=100)).isoformat(),
            "is_bookmarked": False,
            "source": "ats_sync",
        },
        {
            "id": "old-bookmarked",
            "user_id": "u1",
            "company": "SavedCo",
            "role_title": "ML Engineer",
            "url": "https://boards.greenhouse.io/saved/jobs/3",
            "posting_date": (now - timedelta(days=80)).isoformat(),
            "is_bookmarked": True,
            "source": "ats_sync",
        },
        {
            "id": "fresh-ok",
            "user_id": "u1",
            "company": "FreshCo",
            "role_title": "Software Engineer New Grad",
            "url": "https://boards.greenhouse.io/fresh/jobs/4",
            "posting_date": (now - timedelta(days=5)).isoformat(),
            "is_bookmarked": False,
            "source": "ats_sync",
        },
        {
            "id": "expired-deadline",
            "user_id": "u1",
            "company": "DeadCo",
            "role_title": "Data Intern",
            "url": "https://boards.greenhouse.io/dead/jobs/5",
            "posting_date": (now - timedelta(days=10)).isoformat(),
            "deadline": (now - timedelta(days=5)).isoformat(),
            "is_bookmarked": False,
            "source": "inbox",
        },
        {
            "id": "generic-placeholder",
            "user_id": "u1",
            "company": "CuratedCo",
            "role_title": "Software Engineer",
            "url": "https://curatedco.com/careers",
            "posting_date": (now - timedelta(days=20)).isoformat(),
            "is_bookmarked": False,
            "source": "verified_curated",
        },
    ]
    apps = [{"job_id": "old-tracked", "user_id": "u1"}]

    # Dry run deletes nothing
    fake_dry = _FakeSupabase(jobs, apps)
    with patch("app.services.stale_cleanup.supabase", fake_dry):
        res_dry = prune_stale_jobs(user_id="u1", max_age_days=30, include_generic_placeholders=True, dry_run=True)
    assert res_dry["dry_run"] is True
    assert res_dry["pruned_count"] == 0
    assert res_dry["would_prune_count"] == 4
    assert res_dry["protected_kept"] == 2
    assert res_dry["breakdown"] == {"expired_age": 2, "past_deadline": 1, "generic_placeholder": 1}
    assert fake_dry.deleted_ids == []

    # Real run deletes only the 4 unprotected stale/expired/placeholder jobs
    fake_real = _FakeSupabase(jobs, apps)
    with patch("app.services.stale_cleanup.supabase", fake_real):
        res_real = prune_stale_jobs(user_id="u1", max_age_days=30, include_generic_placeholders=True, dry_run=False)
    assert res_real["pruned_count"] == 4
    assert res_real["protected_kept"] == 2
    assert set(fake_real.deleted_ids) == {"old-53", "old-98", "expired-deadline", "generic-placeholder"}


def test_prune_stale_endpoint():
    mock_result = {
        "pruned_count": 3,
        "would_prune_count": 3,
        "protected_kept": 2,
        "max_age_days": 30,
        "dry_run": False,
        "breakdown": {"expired_age": 2, "past_deadline": 1, "generic_placeholder": 0},
    }
    app.dependency_overrides[get_current_user] = lambda: "test-user-1"
    try:
        with patch("app.services.stale_cleanup.prune_stale_jobs", return_value=mock_result) as mocked:
            client = TestClient(app)
            resp = client.post("/api/jobs/prune-stale", json={"max_age_days": 30, "dry_run": False})
        assert resp.status_code == 200
        body = resp.json()
        assert body["pruned_count"] == 3
        assert body["protected_kept"] == 2
        assert "Pruned 3 stale/expired jobs" in body["message"]
        mocked.assert_called_once_with(
            user_id="test-user-1",
            max_age_days=30,
            include_generic_placeholders=True,
            dry_run=False,
        )
    finally:
        app.dependency_overrides.pop(get_current_user, None)
