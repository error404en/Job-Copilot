import imaplib
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from main import app
from app.middleware.auth import get_current_user
from app.services.email_sync import (
    classify_and_extract_email,
    fetch_recent_emails_readonly,
    resolve_and_validate_imap_host,
    should_update_status,
)


def test_resolve_and_validate_imap_host_presets_and_ssrf():
    assert resolve_and_validate_imap_host("gmail") == "imap.gmail.com"
    assert resolve_and_validate_imap_host("outlook") == "outlook.office365.com"
    assert resolve_and_validate_imap_host("yahoo") == "imap.mail.yahoo.com"

    for bad in ("localhost", "127.0.0.1", "0.0.0.0", "169.254.169.254", "10.0.0.1", "http://127.0.0.1:993/x"):
        with pytest.raises(ValueError):
            resolve_and_validate_imap_host("custom", bad)


def test_fetch_recent_emails_readonly_and_no_password_leak():
    mock_conn = MagicMock()
    mock_conn.select.return_value = ("OK", [b"0"])
    mock_conn.search.return_value = ("OK", [b""])

    with patch("app.services.email_sync.imaplib.IMAP4_SSL", return_value=mock_conn):
        out = fetch_recent_emails_readonly("imap.gmail.com", "user@example.com", "secret-app-pw-123")
        assert out == []
        mock_conn.select.assert_called_once_with("INBOX", readonly=True)
        mock_conn.logout.assert_called_once()

    secret = "SUPER_SECRET_PW_999"
    mock_fail = MagicMock()
    mock_fail.login.side_effect = imaplib.IMAP4.error(f"BAD auth failed {secret}")
    with patch("app.services.email_sync.imaplib.IMAP4_SSL", return_value=mock_fail):
        with pytest.raises(ValueError) as exc:
            fetch_recent_emails_readonly("imap.gmail.com", "user@example.com", secret)
        assert secret not in str(exc.value)


def test_custom_folder_and_header_first_skips_banking_otp():
    mock_conn = MagicMock()
    mock_conn.select.return_value = ("OK", [b"2"])
    mock_conn.search.return_value = ("OK", [b"1 2"])

    fetched_calls = []

    def fake_fetch(mid, spec):
        fetched_calls.append((mid, spec))
        if "HEADER" in spec:
            if mid == b"2":
                return ("OK", [(b"2 (BODY[HEADER]", b"Subject: Your HDFC Bank OTP is 482910\r\nFrom: alerts@hdfcbank.net\r\n\r\n")])
            return ("OK", [(b"1 (BODY[HEADER]", b"Subject: Interview Invitation with Sarvam AI\r\nFrom: hiring@sarvam.ai\r\n\r\n")])
        return ("OK", [(b"1 (RFC822)", b"Subject: Interview Invitation with Sarvam AI\r\nFrom: hiring@sarvam.ai\r\n\r\nPlease join our interview.")])

    mock_conn.fetch.side_effect = fake_fetch

    with patch("app.services.email_sync.imaplib.IMAP4_SSL", return_value=mock_conn):
        out = fetch_recent_emails_readonly(
            "imap.gmail.com",
            "user@example.com",
            "secret-pw",
            folder="JobCopilot",
            skip_sensitive_headers=True,
        )
        mock_conn.select.assert_called_once_with("JobCopilot", readonly=True)
        # Banking OTP message b"2" must NEVER have its RFC822 body fetched!
        assert (b"2", "(RFC822)") not in fetched_calls
        assert (b"1", "(RFC822)") in fetched_calls
        assert len(out) == 1
        assert "Sarvam AI" in out[0]["subject"]


def test_classify_campus_placement_resolves_off_campus():
    em = {
        "subject": "Campus Placement Drive: ZS Associates - Business Technology Solutions Associate",
        "sender": "TPO Cell <tpo@university.edu>",
        "date": "Wed, 23 Dec 2026 10:00:00 +0530",
        "body_text": "Eligible batch 2027. Register for the on-campus placement drive by Friday.",
        "body_html": "",
        "links": [],
    }
    with patch(
        "app.services.email_sync.find_official_careers_url",
        return_value="https://jobs.zs.com/all/jobs",
    ):
        res = classify_and_extract_email(em, resolve_careers=True)
        assert res["category"] == "campus_placement"
        assert "ZS Associates" in res["company"]
        assert "Business Technology Solutions Associate" in res["role_title"]
        assert res["off_campus_url"] == "https://jobs.zs.com/all/jobs"


def test_classify_job_alert_filters_senior_and_unsubscribe():
    em = {
        "subject": "New job alert: Software Engineer in Noida",
        "sender": "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
        "date": "Wed, 23 Dec 2026 09:00:00 +0530",
        "body_text": "New jobs matching your alert",
        "body_html": "",
        "links": [
            {
                "url": "https://www.linkedin.com/jobs/view/111111",
                "text": "Junior Backend Engineer - Ayuta Technologies - Noida",
            },
            {
                "url": "https://www.linkedin.com/jobs/view/222222",
                "text": "Senior Staff Engineer - Big Corp - Gurgaon",
            },
            {
                "url": "https://www.linkedin.com/unsubscribe?token=abc",
                "text": "Unsubscribe from job alerts",
            },
        ],
    }
    res = classify_and_extract_email(em, resolve_careers=False)
    assert res["category"] == "job_alert"
    assert res["platform"] == "linkedin"
    assert len(res["items"]) == 1
    assert res["items"][0]["company"] == "Ayuta Technologies"
    assert res["filtered_senior"] == 1


@pytest.mark.parametrize(
    "subject,body,expected",
    [
        ("Thank you for applying to Acme Corp", "We have received your application.", "applied"),
        ("Coding Challenge from Razorpay", "Please complete your online assessment on HackerRank.", "assessment"),
        ("Interview Invitation with Sarvam AI", "We would like to invite you to an interview for the AI Engineer role.", "interview"),
        ("Offer Letter from Resend", "We are pleased to offer you the Software Engineer position!", "offer"),
        ("Application Update - Stripe", "Unfortunately, we will not be moving forward with your application.", "rejected"),
    ],
)
def test_classify_tracker_updates(subject, body, expected):
    em = {"subject": subject, "sender": "talent@company.io", "date": "", "body_text": body, "body_html": "", "links": []}
    res = classify_and_extract_email(em, resolve_careers=False)
    assert res["category"] == "tracker_update"
    assert res["new_status"] == expected


def test_classify_ignores_unrelated_otp_email():
    em = {
        "subject": "Your bank OTP is 482910",
        "sender": "alerts@mybank.com",
        "date": "",
        "body_text": "Use 482910 to verify your transaction. Do not share.",
        "body_html": "",
        "links": [],
    }
    assert classify_and_extract_email(em, resolve_careers=False)["category"] == "ignore"


def test_should_update_status_monotonic():
    assert should_update_status("saved", "applied") is True
    assert should_update_status("applied", "assessment") is True
    assert should_update_status("assessment", "interview") is True
    assert should_update_status("interview", "offer") is True
    assert should_update_status("interview", "applied") is False
    assert should_update_status("offer", "rejected") is False
    assert should_update_status("applied", "rejected") is True
    assert should_update_status("rejected", "interview") is True
    assert should_update_status("applied", "applied") is False


def test_email_sync_and_parse_raw_endpoints():
    fake_summary = {
        "emails_scanned": 2,
        "dry_run": True,
        "campus_offcampus_added": 1,
        "job_alerts_added": 0,
        "tracker_updated": 1,
        "tracker_created": 0,
        "skipped_duplicates": 0,
        "filtered_senior": 0,
        "ignored_emails": 0,
        "campus_items": [],
        "alert_items": [],
        "tracker_items": [],
    }
    app.dependency_overrides[get_current_user] = lambda: "u_test"
    try:
        client = TestClient(app)
        with patch("app.api.inbox.fetch_recent_emails_readonly", return_value=[{"subject": "Your OTP 1234", "sender": "x@y.com", "date": "", "body_text": "otp", "body_html": "", "links": []}]), patch(
            "app.api.inbox.apply_email_sync_results", return_value=fake_summary
        ):
            r = client.post(
                "/api/inbox/email/sync",
                json={
                    "provider": "gmail",
                    "email_address": "test@gmail.com",
                    "app_password": "secret-password-never-echoed",
                    "dry_run": True,
                },
            )
            assert r.status_code == 200
            assert "secret-password-never-echoed" not in r.text
            assert r.json()["emails_scanned"] == 2

            r_bad = client.post(
                "/api/inbox/email/sync",
                json={
                    "provider": "custom",
                    "imap_host": "127.0.0.1",
                    "email_address": "test@gmail.com",
                    "app_password": "pw",
                },
            )
            assert r_bad.status_code == 400

            r_raw = client.post(
                "/api/inbox/email/parse-raw",
                json={
                    "subject": "Interview Invitation with Sarvam AI",
                    "sender": "hiring@sarvam.ai",
                    "body": "We would like to invite you to an interview.",
                    "dry_run": True,
                },
            )
            assert r_raw.status_code == 200
            assert r_raw.json()["tracker_updated"] == 1
    finally:
        app.dependency_overrides.clear()
