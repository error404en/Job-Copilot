import io
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from main import app
from app.middleware.auth import get_current_user


def _client_as(user_id: str = "test-user") -> TestClient:
    app.dependency_overrides[get_current_user] = lambda: user_id
    return TestClient(app)


def test_fetch_ats_generic_passes_company_name_string_and_keywords():
    from app.api.jobs import FetchAtsRequest, fetch_and_analyze_ats

    background_tasks = MagicMock()
    req = FetchAtsRequest(
        company_tokens=["https://www.acme.com/careers"],
        system="generic",
        target_keywords=["backend", "python"],
    )

    with patch("app.api.jobs.fetch_generic_fallback", return_value=[]) as mock_generic:
        resp = fetch_and_analyze_ats(req, background_tasks, user_id="user-1")
        task = background_tasks.add_task.call_args.args[0]
        task(*background_tasks.add_task.call_args.args[1:], **background_tasks.add_task.call_args.kwargs)

    assert "Started processing" in resp["message"]
    mock_generic.assert_called_once()
    call_args, call_kwargs = mock_generic.call_args
    assert call_args[0] == "https://www.acme.com/careers"
    assert call_kwargs["company_name"] == "Acme"
    assert isinstance(call_kwargs["company_name"], str)
    assert call_kwargs["target_keywords"] == ["backend", "python"]


def test_fetch_ats_workday_calls_fetch_workday_jobs():
    from app.api.jobs import FetchAtsRequest, fetch_and_analyze_ats

    background_tasks = MagicMock()
    req = FetchAtsRequest(
        company_tokens=["wd5.myworkdayjobs.com/acme/careers"],
        system="workday",
        target_keywords=["intern", "engineer"],
    )

    with patch("app.api.jobs.fetch_workday_jobs", return_value=[]) as mock_wd:
        fetch_and_analyze_ats(req, background_tasks, user_id="user-1")
        task = background_tasks.add_task.call_args.args[0]
        task(*background_tasks.add_task.call_args.args[1:], **background_tasks.add_task.call_args.kwargs)

    mock_wd.assert_called_once_with("wd5.myworkdayjobs.com/acme/careers", ["intern", "engineer"])


def test_parse_image_returns_422_on_empty_ocr_text():
    client = _client_as("user-1")
    try:
        with patch("app.api.jobs.validate_image_content", return_value=None), patch(
            "app.api.jobs.extract_text_from_image", return_value="   \n\t  "
        ):
            res = client.post(
                "/api/jobs/parse-image",
                files={"file": ("shot.png", io.BytesIO(b"\x89PNG\r\n\x1a\nfake"), "image/png")},
            )
        assert res.status_code == 422
        assert "Could not extract readable job text" in res.json()["detail"]
    finally:
        app.dependency_overrides.clear()


def test_research_company_returns_expected_payload():
    client = _client_as("user-1")
    sample_info = {
        "company_name": "Google",
        "work_culture": "Engineering-first.",
        "interview_process": {
            "rounds": "5 Rounds (OA + 3 DSA + Googleyness)",
            "difficulty": "Hard",
            "topics": ["Algorithms & Data Structures"],
            "tips": "Communicate clearly.",
        },
    }
    try:
        with patch("app.api.research._discover_company_jobs_and_ats", return_value=([], "https://careers.google.com", None)), patch(
            "app.api.research.research_company", return_value=sample_info
        ), patch(
            "app.services.company_cooldown_policy.check_user_cooldown_status", return_value={"has_policy": False}
        ):
            res = client.post("/api/research/company", json={"company_name": "Google"})
        assert res.status_code == 200
        body = res.json()
        assert body["company_info"]["company_name"] == "Google"
        assert "interview_process" in body["company_info"]
        assert body["company_info"]["interview_process"]["rounds"] == "5 Rounds (OA + 3 DSA + Googleyness)"
        assert body["careers_url_verified"] is True
        assert body["jobs"] == []
    finally:
        app.dependency_overrides.clear()
