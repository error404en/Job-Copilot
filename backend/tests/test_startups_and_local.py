from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from main import app
from app.middleware.auth import get_current_user
from app.services.job_fetcher import check_role_location_and_relocation
from app.services.local_discovery import (
    classify_company_tier,
    match_job_to_areas,
    parse_user_areas,
)


def test_region_locked_remote_rejected_for_india():
    assert check_role_location_and_relocation("US - Remote (PT/ET)")["is_eligible_for_indian_fresher"] is False
    assert check_role_location_and_relocation("Remote (US/EU)")["is_eligible_for_indian_fresher"] is False
    assert check_role_location_and_relocation("Remote in US, Remote in Canada")["is_eligible_for_indian_fresher"] is False
    assert check_role_location_and_relocation("San Francisco, CA")["is_eligible_for_indian_fresher"] is False


def test_global_remote_and_india_locations_allowed():
    assert check_role_location_and_relocation("Remote")["is_eligible_for_indian_fresher"] is True
    assert check_role_location_and_relocation("Remote (Global)")["is_eligible_for_indian_fresher"] is True
    assert check_role_location_and_relocation("Remote, Worldwide")["is_eligible_for_indian_fresher"] is True
    assert check_role_location_and_relocation("Gurugram, Haryana, India")["is_eligible_for_indian_fresher"] is True
    assert check_role_location_and_relocation("Noida")["is_eligible_for_indian_fresher"] is True
    assert check_role_location_and_relocation("Delhi NCR")["is_eligible_for_indian_fresher"] is True


def test_parse_user_areas_dynamic_expansion():
    ncr = parse_user_areas("Noida, Delhi NCR")
    assert "Noida" in ncr["primary_areas"]
    assert "gurgaon" in ncr["match_tokens"]
    assert "gurugram" in ncr["match_tokens"]
    assert "delhi" in ncr["match_tokens"]
    assert "faridabad" in ncr["match_tokens"]
    assert "ghaziabad" in ncr["match_tokens"]

    pune = parse_user_areas("Pune")
    assert pune["primary_areas"] == ["Pune"]
    assert "hinjewadi" in pune["match_tokens"]
    assert "noida" not in pune["match_tokens"]

    chandigarh = parse_user_areas("Chandigarh")
    assert chandigarh["primary_areas"] == ["Chandigarh"]
    assert "chandigarh" in chandigarh["match_tokens"]
    assert chandigarh["used_default_suggestion"] is False


def test_match_job_to_areas():
    ncr = parse_user_areas("Gurgaon, Noida, Delhi")
    assert match_job_to_areas("Gurugram, Haryana, India", "", ncr["match_tokens"]) == "Gurgaon"
    assert match_job_to_areas("Noida Sector 62", "", ncr["match_tokens"]) == "Noida"
    assert match_job_to_areas("New Delhi, India", "", ncr["match_tokens"]) == "Delhi"
    assert match_job_to_areas("Bengaluru, India", "", ncr["match_tokens"]) is None
    assert match_job_to_areas("Remote", "", ncr["match_tokens"], include_remote=False) is None
    assert match_job_to_areas("Remote", "", ncr["match_tokens"], include_remote=True) == "Remote (India)"


def test_classify_company_tier():
    assert classify_company_tier("Ayuta Technologies") == "small_mid"
    assert classify_company_tier("Info Edge") == "small_mid"
    assert classify_company_tier("Energasia") == "small_mid"
    assert classify_company_tier("Sarvam AI") == "funded_startup"
    assert classify_company_tier("Google") == "mega_mnc"
    assert classify_company_tier("TCS") == "mega_mnc"
    assert classify_company_tier("Infosys") == "mega_mnc"
    assert classify_company_tier("Amazon") == "mega_mnc"


def _mock_supabase_jobs(rows):
    mock_sb = MagicMock()
    exec_res = MagicMock()
    exec_res.data = rows
    chain = mock_sb.table.return_value.select.return_value.eq.return_value.order.return_value
    chain.execute.return_value = exec_res
    return mock_sb


def test_startups_jobs_eligible_only_filters_strictly():
    fake_rows = [
        {
            "id": "11111111-1111-1111-1111-111111111111",
            "source": "funded_startup",
            "company": "Sarvam AI",
            "role_title": "AI Engineer",
            "location": "Bengaluru, India",
            "raw_jd": "Build Indic LLM pipelines. 0-1 years experience.",
            "job_analyses": [{"match_score": 88, "verdict": "apply", "reasoning": "Strong Python/LLM fit"}],
        },
        {
            "id": "22222222-2222-2222-2222-222222222222",
            "source": "funded_startup",
            "company": "Composio",
            "role_title": "Technical Support Engineer",
            "location": "US - Remote (PT/ET)",
            "raw_jd": "Support US customers during PT/ET hours.",
            "job_analyses": [{"match_score": 82, "verdict": "apply"}],
        },
        {
            "id": "33333333-3333-3333-3333-333333333333",
            "source": "funded_startup",
            "company": "Supabase",
            "role_title": "Senior Platform Engineer",
            "location": "Remote (Global)",
            "raw_jd": "Requires 5+ years of distributed systems experience.",
            "job_analyses": [{"match_score": 90, "verdict": "apply"}],
        },
        {
            "id": "44444444-4444-4444-4444-444444444444",
            "source": "funded_startup",
            "company": "Resend",
            "role_title": "Software Engineer",
            "location": "Remote (Global)",
            "raw_jd": "Requires 2+ years of TypeScript experience.",
            "job_analyses": [{"match_score": 86, "verdict": "apply"}],
        },
        {
            "id": "55555555-5555-5555-5555-555555555555",
            "source": "funded_startup",
            "company": "Firecrawl",
            "role_title": "Backend Engineer",
            "location": "Remote (Global)",
            "raw_jd": "Entry level backend engineer.",
            "job_analyses": [{"match_score": 30, "verdict": "skip"}],
        },
    ]

    app.dependency_overrides[get_current_user] = lambda: "u_test"
    try:
        with patch("app.api.startups.supabase", _mock_supabase_jobs(fake_rows)):
            client = TestClient(app)
            r = client.get("/api/startups/jobs?eligible_only=true")
            assert r.status_code == 200
            data = r.json()
            assert data["total"] == 2
            assert data["hidden_ineligible_count"] == 3
            names = [j["company"] for j in data["jobs"]]
            assert names == ["Sarvam AI", "Resend"]
            resend_job = data["jobs"][1]
            assert resend_job["match_score"] <= 58
            assert resend_job["verdict"] == "stretch"

            r_all = client.get("/api/startups/jobs?eligible_only=false")
            assert r_all.status_code == 200
            assert r_all.json()["total"] == 5
    finally:
        app.dependency_overrides.clear()


def test_local_jobs_hides_mncs_and_senior_and_matches_ncr():
    fake_rows = [
        {
            "id": "aaaa1111-1111-1111-1111-111111111111",
            "source": "local_linkedin",
            "source_type": "linkedin",
            "company": "Ayuta Technologies",
            "role_title": "Junior Python Developer",
            "location": "Gurugram, Haryana, India",
            "url": "https://www.linkedin.com/jobs/view/111111",
            "raw_jd": "Entry level Python developer. 0-1 years.",
            "job_analyses": [{"match_score": 84, "verdict": "apply", "reasoning": "Matches Python"}],
        },
        {
            "id": "bbbb2222-2222-2222-2222-222222222222",
            "source": "local_indeed",
            "source_type": "indeed",
            "company": "Info Edge",
            "role_title": "Software Engineer",
            "location": "Noida, India",
            "url": "https://in.indeed.com/viewjob?jk=222",
            "raw_jd": "Freshers welcome. Build backend APIs.",
            "job_analyses": [{"match_score": 81, "verdict": "apply"}],
        },
        {
            "id": "cccc3333-3333-3333-3333-333333333333",
            "source": "local_linkedin",
            "source_type": "linkedin",
            "company": "Amazon",
            "role_title": "SDE I",
            "location": "Gurugram, Haryana, India",
            "raw_jd": "0-2 years experience.",
            "job_analyses": [{"match_score": 90, "verdict": "apply"}],
        },
        {
            "id": "dddd4444-4444-4444-4444-444444444444",
            "source": "local_linkedin",
            "source_type": "linkedin",
            "company": "Small NCR Labs",
            "role_title": "Senior Backend Engineer",
            "location": "New Delhi, India",
            "raw_jd": "Requires 5+ years experience.",
            "job_analyses": [{"match_score": 88, "verdict": "apply"}],
        },
        {
            "id": "eeee5555-5555-5555-5555-555555555555",
            "source": "local_indeed",
            "source_type": "indeed",
            "company": "Chennai Soft",
            "role_title": "Python Developer",
            "location": "Chennai, India",
            "raw_jd": "0-1 years.",
            "job_analyses": [{"match_score": 85, "verdict": "apply"}],
        },
    ]

    app.dependency_overrides[get_current_user] = lambda: "u_test"
    try:
        with patch("app.api.local_jobs.supabase", _mock_supabase_jobs(fake_rows)), patch(
            "app.api.local_jobs.get_or_create_user_profile",
            return_value={"base_location": "Noida, Delhi NCR", "target_roles": ["Backend Engineer"]},
        ):
            client = TestClient(app)
            r = client.get("/api/local/jobs?hide_mega_mncs=true&eligible_only=true")
            assert r.status_code == 200
            data = r.json()
            assert data["total"] == 2
            assert data["hidden_mnc_count"] == 1
            assert data["hidden_ineligible_count"] == 1
            comps = [j["company"] for j in data["jobs"]]
            assert comps == ["Ayuta Technologies", "Info Edge"]
            assert len(data["portal_links"]) == 4
    finally:
        app.dependency_overrides.clear()
