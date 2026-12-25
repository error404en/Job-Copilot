from pathlib import Path
from unittest.mock import MagicMock, patch

from app.api.auto_apply import (
    _normalize_apply_url,
    build_autofill_packet,
    extract_candidate_extended_meta,
)


def test_normalize_apply_url_valid_https():
    assert _normalize_apply_url("https://boards.greenhouse.io/stripe/jobs/12345") == (
        "https://boards.greenhouse.io/stripe/jobs/12345"
    )
    assert _normalize_apply_url("  http://example.com/apply  ") == "http://example.com/apply"


def test_normalize_apply_url_bare_domain():
    assert _normalize_apply_url("stripe.com/jobs") == "https://stripe.com/jobs"
    assert _normalize_apply_url("careers.example.co.in/roles/1") == "https://careers.example.co.in/roles/1"


def test_normalize_apply_url_rejects_placeholders_and_invalid_schemes():
    assert _normalize_apply_url("Screenshot Upload") == ""
    assert _normalize_apply_url("Pasted JD") == ""
    assert _normalize_apply_url("manual") == ""
    assert _normalize_apply_url("N/A") == ""
    assert _normalize_apply_url("none") == ""
    assert _normalize_apply_url("unknown") == ""
    assert _normalize_apply_url("javascript:alert(1)") == ""
    assert _normalize_apply_url("data:text/html,<script>alert(1)</script>") == ""
    assert _normalize_apply_url("file:///etc/passwd") == ""
    assert _normalize_apply_url("mailto:jobs@example.com") == ""
    assert _normalize_apply_url("blob:https://example.com/abc") == ""
    assert _normalize_apply_url("") == ""
    assert _normalize_apply_url(None) == ""


def test_extract_candidate_extended_meta_rejects_prose_and_roll_numbers():
    raw_resume = """
    Roll No: 221045 | Email: test@example.com
    B.Tech candidate (Electronics & Communication Engineering with Computer Science specialization) with hands-on experience in APIs
    Won Smart India Hackathon College Challenge 2025
    Jaypee Institute of Information Technology, Noida
    B.Tech in Electronics & Communication, 2022 - 2026
    CGPA: 8.6/10
    Software Engineer at building scalable systems
    """
    meta = extract_candidate_extended_meta(raw_resume, {})
    assert meta["current_title"] == ""
    assert meta["current_company"] == ""
    assert meta.get("postal_code", "") == ""
    assert meta["school"] == "Jaypee Institute of Information Technology, Noida"
    assert meta["degree"] == "B.Tech"
    assert meta["grad_year"] == "2026"
    assert meta["gpa"] == "8.6"


def test_extract_candidate_extended_meta_accepts_valid_company_title_and_pin():
    raw_resume = """
    Priya Sharma
    Backend Developer | Noida, India - 201301
    Indian Institute of Technology Delhi
    B.Tech Computer Science, 2023 - 2027
    CGPA: 8.9
    Software Engineering Intern at Acme Labs
    """
    meta = extract_candidate_extended_meta(raw_resume, {})
    assert meta["current_title"] == "Backend Developer"
    assert meta["current_company"] == "Acme Labs"
    assert meta["postal_code"] == "201301"
    assert meta["school"] == "Indian Institute of Technology Delhi"
    assert meta["grad_year"] == "2027"
    assert meta["gpa"] == "8.9"


class _EmptyTableQuery:
    def select(self, *args, **kwargs):
        return self

    def eq(self, *args, **kwargs):
        return self

    def ilike(self, *args, **kwargs):
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, *args, **kwargs):
        return self

    def execute(self):
        resp = MagicMock()
        resp.data = []
        return resp


def test_build_autofill_packet_no_fabricated_company_pitch_or_skills():
    fake_sb = MagicMock()
    fake_sb.table.return_value = _EmptyTableQuery()
    fake_profile = {
        "first_name": "Test",
        "last_name": "User",
        "email": "test@example.com",
        "phone": "+919999999999",
        "base_location": "Remote / Hybrid",
    }
    with (
        patch("app.api.auto_apply.supabase", fake_sb),
        patch("app.api.auto_apply.get_or_create_user_profile", return_value=fake_profile),
    ):
        pkt = build_autofill_packet(user_id="u1", url="https://boards.greenhouse.io/unknown/jobs/12345")

    assert pkt["company"] == ""
    assert pkt["role_title"] == ""
    assert pkt["cover_letter"] == ""
    assert pkt["why_company_pitch"] == ""
    assert "the organization" not in pkt["cover_letter"].lower()
    assert "the organization" not in pkt["why_company_pitch"].lower()
    assert pkt["matched_skills"] == []


def test_extension_auto_apply_static_safety_invariants():
    js_path = Path(__file__).resolve().parent.parent.parent / "extension" / "content-scripts" / "auto_apply.js"
    js = js_path.read_text(encoding="utf-8")

    # Must NOT auto-check consent/terms checkboxes
    assert "cb.checked = true" not in js
    # Must NOT map arbitrary end dates to graduation year
    assert "end.*date" not in js
    # Must NOT silently run executeAutoFill / runFullCycle on page load without user click
    assert "await runFullCycle(cachedData, false)" not in js
    # Must NOT fall back portfolio URL to github_url
    assert "data.portfolio_url || data.github_url" not in js
    # Must expose undoLastFill & Undo HUD button
    assert "undoLastFill" in js
    assert "↩ Undo" in js
