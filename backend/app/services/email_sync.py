"""
email_sync.py

Strictly Read-Only IMAP Email Sync & 3-Pipeline Extractor:
  1. Campus Placement -> Off-Campus Resolver (detects TPO/campus drive emails, extracts
     company & role, resolves official off-campus careers/ATS URL live).
  2. Job Alert Email Ingestion (LinkedIn, Indeed, Glassdoor, Naukri, Wellfound, Himalayas,
     Instahyre, Unstop, Internshala — filters out senior/3+ YoE roles & unsubscribe links).
  3. Tracker Status Auto-Updates (applied -> assessment -> interview -> offer / rejected,
     monotonic updates only so higher stages are never downgraded).

Security guarantees:
  - Always connects over TLS (`IMAP4_SSL`, port 993) and selects `INBOX` with `readonly=True`.
  - App passwords are used only for the duration of a single sync request and NEVER logged,
    returned, or persisted to disk or database.
  - Custom IMAP hosts are validated with SSRF protection (`validate_safe_url`).
"""

import email
import imaplib
import logging
import re
from datetime import datetime, timedelta, timezone
from email.header import decode_header
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from bs4 import BeautifulSoup

from app.api.profile import get_or_create_user_profile
from app.db.supabase_client import supabase
from app.services.careers_resolver import find_official_careers_url
from app.services.jd_parser import is_entry_level_eligible, parse_job_description_deterministic
from app.services.job_pipeline import (
    ParseRequest,
    process_and_store_job,
    run_instant_deterministic_analysis,
)
from app.services.search_manager import perform_resilient_search
from app.utils.security import validate_safe_url

logger = logging.getLogger(__name__)

IMAP_PROVIDER_HOSTS: Dict[str, str] = {
    "gmail": "imap.gmail.com",
    "outlook": "outlook.office365.com",
    "yahoo": "imap.mail.yahoo.com",
}

_STATUS_ORDER: Dict[str, int] = {
    "saved": 0,
    "applied": 1,
    "assessment": 2,
    "interview": 3,
    "offer": 4,
}

_ALERT_DOMAINS: Dict[str, str] = {
    "linkedin.com": "linkedin",
    "indeed.com": "indeed",
    "indeed.co.in": "indeed",
    "glassdoor.com": "glassdoor",
    "glassdoor.co.in": "glassdoor",
    "naukri.com": "naukri",
    "wellfound.com": "wellfound",
    "himalayas.app": "himalayas",
    "instahyre.com": "instahyre",
    "unstop.com": "unstop",
    "foundit.in": "foundit",
    "internshala.com": "internshala",
}

_GENERIC_SENDER_DOMAINS = {
    "gmail.com",
    "googlemail.com",
    "outlook.com",
    "hotmail.com",
    "yahoo.com",
    "icloud.com",
    "greenhouse.io",
    "lever.co",
    "ashbyhq.com",
    "myworkdayjobs.com",
    "workday.com",
    "smartrecruiters.com",
    "icims.com",
    "jobvite.com",
    "taleo.net",
    "bamboohr.com",
    "linkedin.com",
    "indeed.com",
    "glassdoor.com",
    "naukri.com",
    "wellfound.com",
    "joinsuperset.com",
    "hackerrank.com",
    "codility.com",
    "codesignal.com",
    "hirevue.com",
    "calendly.com",
    "google.com",
    "microsoft.com",
}

_CAMPUS_RE = re.compile(
    r"\b("
    r"tpo|training\s+and\s+placement|placement\s+cell|campus\s+drive|campus\s+hiring|"
    r"campus\s+recruitment|pre[\s-]placement|ppt\b|cdc\b|superset|pod\.ai|"
    r"eligible\s+batch|placement\s+notice|on[\s-]campus|placement\s+opportunity|"
    r"registration\s+link\s+for\s+placement|shortlisted\s+for\s+placement"
    r")\b",
    re.IGNORECASE,
)

_ALERT_SUBJECT_RE = re.compile(
    r"\b("
    r"job\s+alerts?|new\s+jobs?\s+for|jobs?\s+matching|recommended\s+jobs?|"
    r"top\s+jobs?\s+for\s+you|new\s+roles?\s+for\s+you|jobs?\s+you\s+may\s+like|"
    r"daily\s+job\s+digest|weekly\s+job\s+digest|hiring\s+near\s+you"
    r")\b",
    re.IGNORECASE,
)

_SKIP_LINK_RE = re.compile(
    r"(unsubscribe|opt[\s-]?out|preferences|settings|privacy|help|support|terms|"
    r"manage[\s-]?alert|notification|feedback|footer|mailto:|logo|avatar|tracking|"
    r"linkedin\.com/comm/feed|linkedin\.com/in/|facebook\.com|twitter\.com|instagram\.com|"
    r"youtube\.com|play\.google\.com|apps\.apple\.com)",
    re.IGNORECASE,
)

_JOB_LINK_RE = re.compile(
    r"(linkedin\.com/(?:comm/)?jobs/view|"
    r"indeed\.(?:com|co\.in)/(?:viewjob|rc/clk|pagead/clk|job/)|"
    r"glassdoor\.(?:com|co\.in)/(?:job-listing|Job/)|"
    r"naukri\.com/job-listings|"
    r"wellfound\.com/jobs|"
    r"himalayas\.app/jobs|"
    r"instahyre\.com/job-|"
    r"internshala\.com/internship/detail|"
    r"unstop\.com/(?:jobs|internships)/|"
    r"greenhouse\.io/|lever\.co/|ashbyhq\.com/|myworkdayjobs\.com/|smartrecruiters\.com/)",
    re.IGNORECASE,
)

_OFFER_RE = re.compile(
    r"\b(offer\s+letter|pleased\s+to\s+offer|extending\s+an\s+offer|congratulations.{0,40}offer|job\s+offer)\b",
    re.IGNORECASE,
)
_INTERVIEW_RE = re.compile(
    r"\b(interview\s+invitation|invite\s+you\s+to\s+(?:an?\s+)?interview|schedule\s+(?:your|an)\s+interview|"
    r"technical\s+interview|video\s+interview|hiring\s+manager\s+call|phone\s+screen|"
    r"interview\s+confirmation|next\s+round\s+interview|zoom\s+interview)\b",
    re.IGNORECASE,
)
_ASSESSMENT_RE = re.compile(
    r"\b(online\s+assessment|coding\s+test|coding\s+challenge|technical\s+assessment|"
    r"hackerrank|codesignal|codility|take[\s-]?home\s+assignment|aptitude\s+test|"
    r"complete\s+your\s+assessment)\b",
    re.IGNORECASE,
)
_REJECTED_RE = re.compile(
    r"\b(unfortunately.{0,80}(?:move\s+forward|proceed|other\s+candidates|selected|regret)|"
    r"not\s+(?:be\s+)?moving\s+forward|decided\s+not\s+to\s+proceed|"
    r"regret\s+to\s+inform|we\s+will\s+not\s+be\s+able\s+to\s+offer|"
    r"application\s+was\s+not\s+selected|position\s+has\s+been\s+filled)\b",
    re.IGNORECASE,
)
_APPLIED_RE = re.compile(
    r"\b(thank\s+you\s+for\s+applying|application\s+received|received\s+your\s+application|"
    r"successfully\s+submitted\s+your\s+application|thanks\s+for\s+your\s+interest\s+in|"
    r"we\s+have\s+received\s+your\s+application|application\s+confirmation)\b",
    re.IGNORECASE,
)


def resolve_and_validate_imap_host(provider: str, custom_host: Optional[str] = None) -> str:
    """Resolves a preset IMAP host or validates a custom host with SSRF guard."""
    prov = (provider or "gmail").strip().lower()
    if prov in IMAP_PROVIDER_HOSTS:
        return IMAP_PROVIDER_HOSTS[prov]
    if prov != "custom":
        raise ValueError(f"Unsupported email provider: {prov}")

    host = (custom_host or "").strip()
    host = re.sub(r"^https?://", "", host, flags=re.I)
    host = re.sub(r"^imaps?://", "", host, flags=re.I)
    host = host.strip("/")
    if not host or any(ch in host for ch in (":", "/", "\\", " ", "@", "?", "#")):
        raise ValueError("Invalid IMAP hostname.")
    if host.lower() in ("localhost", "127.0.0.1", "0.0.0.0"):
        raise ValueError("IMAP host cannot be a local/private address.")

    # Reuse SSRF protection to reject RFC1918, link-local, metadata, and IPv6 loopback hosts
    try:
        validate_safe_url(f"https://{host}")
    except Exception as exc:
        detail = getattr(exc, "detail", str(exc))
        raise ValueError(f"Unsafe IMAP host rejected: {detail}")
    return host


def _decode_mime_header(value: Optional[str]) -> str:
    if not value:
        return ""
    parts = []
    for raw_part, enc in decode_header(value):
        if isinstance(raw_part, bytes):
            try:
                parts.append(raw_part.decode(enc or "utf-8", errors="replace"))
            except LookupError:
                parts.append(raw_part.decode("utf-8", errors="replace"))
        else:
            parts.append(str(raw_part))
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def _extract_links_from_html(body_html: str) -> List[Dict[str, str]]:
    if not body_html:
        return []
    soup = BeautifulSoup(body_html, "html.parser")
    links: List[Dict[str, str]] = []
    seen = set()
    for a in soup.find_all("a", href=True):
        href = str(a["href"]).strip()
        if not href.startswith(("http://", "https://")) or href in seen:
            continue
        text = re.sub(r"\s+", " ", a.get_text(" ", strip=True)).strip()
        seen.add(href)
        links.append({"url": href, "text": text[:200]})
    return links


def _parse_email_message(raw_bytes: bytes) -> Dict[str, Any]:
    msg = email.message_from_bytes(raw_bytes)
    subject = _decode_mime_header(msg.get("Subject"))
    sender = _decode_mime_header(msg.get("From"))
    date_str = _decode_mime_header(msg.get("Date"))

    body_text_parts: List[str] = []
    body_html_parts: List[str] = []

    if msg.is_multipart():
        for part in msg.walk():
            ctype = (part.get_content_type() or "").lower()
            disp = str(part.get("Content-Disposition") or "").lower()
            if "attachment" in disp:
                continue
            payload = part.get_payload(decode=True)
            if not payload:
                continue
            charset = part.get_content_charset() or "utf-8"
            try:
                decoded = payload.decode(charset, errors="replace")
            except LookupError:
                decoded = payload.decode("utf-8", errors="replace")
            if ctype == "text/plain":
                body_text_parts.append(decoded)
            elif ctype == "text/html":
                body_html_parts.append(decoded)
    else:
        payload = msg.get_payload(decode=True)
        if payload:
            charset = msg.get_content_charset() or "utf-8"
            try:
                decoded = payload.decode(charset, errors="replace")
            except LookupError:
                decoded = payload.decode("utf-8", errors="replace")
            if (msg.get_content_type() or "").lower() == "text/html":
                body_html_parts.append(decoded)
            else:
                body_text_parts.append(decoded)

    body_html = "\n".join(body_html_parts)
    body_text = "\n".join(body_text_parts).strip()
    if not body_text and body_html:
        body_text = BeautifulSoup(body_html, "html.parser").get_text("\n", strip=True)

    return {
        "subject": subject,
        "sender": sender,
        "date": date_str,
        "body_text": body_text[:12000],
        "body_html": body_html[:40000],
        "links": _extract_links_from_html(body_html),
    }


_SENSITIVE_HEADER_RE = re.compile(
    r"\b("
    r"hdfc|icici|sbi|state\s+bank|axis\s*bank|kotak|yes\s*bank|indusind|bob|pnb|"
    r"paytm|phonepe|gpay|google\s+pay|upi|razorpayx|credit\s+card|debit\s+card|"
    r"bank\s+statement|account\s+statement|transaction\s+alert|netbanking|neft|imps|rtgs|"
    r"one[\s-]?time\s+password|otp|verification\s+code|password\s+reset|2fa|security\s+alert|"
    r"income\s+tax|pan\s+card|aadhaar|itr\b|gst\b|mutual\s+fund|demat|zerodha|groww|"
    r"invoice|receipt\s+for\s+your\s+order|order\s+confirmed|delivered"
    r")\b",
    re.IGNORECASE,
)


def _is_sensitive_header(subject: str, sender: str) -> bool:
    """
    Checks ONLY email headers (`Subject` & `From`) before fetching any body.
    Returns True for banking, OTP, password-reset, and payment emails so their
    bodies are NEVER downloaded from the mail server.
    """
    combined = f"{subject} {sender}"
    if _CAMPUS_RE.search(combined) or _ALERT_SUBJECT_RE.search(combined):
        return False
    if _OFFER_RE.search(subject) or _INTERVIEW_RE.search(subject) or _APPLIED_RE.search(subject):
        return False
    return bool(_SENSITIVE_HEADER_RE.search(combined))


def _sanitize_folder_name(folder: str) -> str:
    clean = re.sub(r'["\r\n\\]', "", (folder or "INBOX").strip())
    return clean or "INBOX"


def fetch_recent_emails_readonly(
    host: str,
    email_address: str,
    app_password: str,
    days_back: int = 14,
    max_emails: int = 40,
    folder: str = "INBOX",
    skip_sensitive_headers: bool = True,
) -> List[Dict[str, Any]]:
    """
    Connects over TLS and reads recent emails from the selected folder/label strictly
    in read-only mode using two-phase header-first screening:
      1. Fetch ONLY `Subject` / `From` / `Date` headers via `BODY.PEEK[HEADER.FIELDS ...]`.
      2. Skip banking, OTP, password-reset, and payment emails immediately WITHOUT
         ever downloading their bodies.
      3. Fetch `(RFC822)` only for safe/relevant messages.
    """
    days_clamped = max(1, min(int(days_back or 14), 60))
    limit_clamped = max(1, min(int(max_emails or 40), 60))
    target_folder = _sanitize_folder_name(folder)
    since_date = (datetime.now(timezone.utc) - timedelta(days=days_clamped)).strftime("%d-%b-%Y")

    conn: Optional[imaplib.IMAP4_SSL] = None
    try:
        conn = imaplib.IMAP4_SSL(host, 993, timeout=15)
        conn.login(email_address.strip(), app_password)
        status, _ = conn.select(target_folder, readonly=True)
        if status != "OK":
            raise ValueError(f"Could not open folder '{target_folder}' in read-only mode. Check that this Gmail label/folder exists.")

        s_status, data = conn.search(None, f'(SINCE "{since_date}")')
        if s_status != "OK" or not data or not data[0]:
            return []

        msg_ids = data[0].split()
        recent_ids = msg_ids[-limit_clamped:]
        emails: List[Dict[str, Any]] = []

        for mid in reversed(recent_ids):
            if skip_sensitive_headers:
                h_status, h_data = conn.fetch(mid, "(BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE)])")
                if h_status == "OK" and h_data:
                    raw_hdr = b""
                    for part in h_data:
                        if isinstance(part, tuple) and len(part) >= 2 and isinstance(part[1], (bytes, bytearray)):
                            raw_hdr = bytes(part[1])
                            break
                    if raw_hdr:
                        hmsg = email.message_from_bytes(raw_hdr)
                        h_subj = _decode_mime_header(hmsg.get("Subject"))
                        h_from = _decode_mime_header(hmsg.get("From"))
                        if _is_sensitive_header(h_subj, h_from):
                            continue

            f_status, msg_data = conn.fetch(mid, "(RFC822)")
            if f_status != "OK" or not msg_data:
                continue
            for part in msg_data:
                if isinstance(part, tuple) and len(part) >= 2 and isinstance(part[1], (bytes, bytearray)):
                    emails.append(_parse_email_message(bytes(part[1])))
                    break

        return emails
    except imaplib.IMAP4.error:
        raise ValueError(
            "IMAP authentication failed. Use an App Password for Gmail/Outlook and ensure IMAP access is enabled."
        )
    except ValueError:
        raise
    except Exception:
        raise ValueError("Could not connect to the mail server. Check the provider/host and try again.")
    finally:
        if conn is not None:
            try:
                conn.logout()
            except Exception:
                pass


def _extract_sender_domain(sender: str) -> str:
    m = re.search(r"@([a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})", sender or "")
    return m.group(1).lower() if m else ""


def _detect_alert_platform(sender: str, subject: str) -> Optional[str]:
    dom = _extract_sender_domain(sender)
    for key, label in _ALERT_DOMAINS.items():
        if dom == key or dom.endswith("." + key):
            return label
    if _ALERT_SUBJECT_RE.search(subject or ""):
        low = (sender + " " + subject).lower()
        for key, label in _ALERT_DOMAINS.items():
            brand = key.split(".")[0]
            if brand in low:
                return label
        return "job_alert"
    return None


def _clean_company_token(raw: str) -> str:
    c = re.sub(r"\s+", " ", (raw or "").strip(" :-–—|,.;()[]"))
    c = re.sub(r"\b(careers?|recruiting|recruitment|talent|hr|team|no[\s-]?reply|noreply|jobs?)\b", "", c, flags=re.I)
    c = re.sub(r"\s+", " ", c).strip(" :-–—|,.;()[]")
    return c


def _extract_campus_company_and_role(subject: str, body_text: str) -> tuple[str, str]:
    company = ""
    role_title = ""

    # Explicit label patterns inside email body
    m_comp = re.search(r"(?:company(?:\s+name)?|organization|employer)\s*[:\-]\s*([^\n\r|]{2,60})", body_text, re.I)
    if m_comp:
        company = _clean_company_token(m_comp.group(1))
    m_role = re.search(r"(?:role|position|profile|job\s+title|designation)\s*[:\-]\s*([^\n\r|]{2,80})", body_text, re.I)
    if m_role:
        role_title = m_role.group(1).strip(" :-–—|,.")

    # Subject patterns like "Campus Placement Drive: ZS Associates - BTSA"
    if not company:
        subj_clean = re.sub(
            r"^(?:re|fwd?)\s*:\s*|"
            r"\b(?:campus\s+placement\s+drive|placement\s+drive|campus\s+drive|campus\s+hiring|"
            r"on[\s-]campus\s+drive|placement\s+notice|tpo\s+notice|cdc\s+notice)\s*[:\-–—]?\s*",
            "",
            subject or "",
            flags=re.I,
        ).strip()
        parts = [p.strip() for p in re.split(r"\s*[\-–—|:]\s*", subj_clean) if p.strip()]
        if parts:
            company = _clean_company_token(parts[0])
            if not role_title and len(parts) >= 2:
                role_title = parts[1].strip(" :-–—|,.")

    if not company:
        h_match = re.search(r"\b([A-Z][A-Za-z0-9&.\- ]{1,35})\s+(?:is\s+)?hiring\s+([^\n.]{3,60})", f"{subject}\n{body_text}")
        if h_match:
            company = _clean_company_token(h_match.group(1))
            if not role_title:
                role_title = h_match.group(2).strip()

    if not role_title:
        role_title = "Software Engineer"
    return company, role_title


def _extract_tracker_status(subject: str, body_text: str) -> Optional[str]:
    text = f"{subject}\n{body_text[:2500]}"
    if _OFFER_RE.search(text):
        return "offer"
    if _INTERVIEW_RE.search(text):
        return "interview"
    if _ASSESSMENT_RE.search(text):
        return "assessment"
    if _REJECTED_RE.search(text):
        return "rejected"
    if _APPLIED_RE.search(text):
        return "applied"
    return None


def _extract_tracker_company_and_role(subject: str, sender: str, body_text: str) -> tuple[str, str]:
    company = ""
    role_title = ""

    patterns = [
        r"(?:application\s+(?:to|at|for|with))\s+([A-Z][A-Za-z0-9&.\- ]{1,45}?)(?:\s*[\-–—|.,\n]|$|\s+for\b|\s+has\b|\s+was\b)",
        r"(?:interview\s+(?:with|at))\s+([A-Z][A-Za-z0-9&.\- ]{1,45}?)(?:\s*[\-–—|.,\n]|$|\s+for\b)",
        r"(?:interest\s+in)\s+([A-Z][A-Za-z0-9&.\- ]{1,45}?)(?:\s*[\-–—|.,\n]|$|\s+for\b)",
        r"(?:offer\s+(?:from|at))\s+([A-Z][A-Za-z0-9&.\- ]{1,45}?)(?:\s*[\-–—|.,\n]|$|\s+for\b)",
    ]
    for pat in patterns:
        m = re.search(pat, f"{subject}\n{body_text[:800]}")
        if m:
            cand = _clean_company_token(m.group(1))
            if len(cand) >= 2:
                company = cand
                break

    if not company and subject:
        subj_parts = [p.strip() for p in re.split(r"\s*[\-–—|:]\s*", subject) if p.strip()]
        if len(subj_parts) >= 2:
            cand = _clean_company_token(subj_parts[0])
            if len(cand) >= 2 and not re.search(r"\b(update|thank|application|interview|assessment|your|status)\b", cand, re.I):
                company = cand

    if not company:
        dom = _extract_sender_domain(sender)
        if dom and dom not in _GENERIC_SENDER_DOMAINS and not any(dom.endswith("." + g) for g in _GENERIC_SENDER_DOMAINS):
            company = dom.split(".")[0].replace("-", " ").title()
        elif "<" in (sender or ""):
            disp = _clean_company_token(sender.split("<")[0].strip(' "\''))
            if len(disp) >= 2:
                company = disp

    rm = re.search(
        r"(?:for\s+the|position\s*[:\-]|role\s*[:\-])\s+([A-Za-z0-9/+\-., ()]{3,65}?)(?:\s+(?:position|role|opening|at)\b|[\n.,]|$)",
        f"{subject}\n{body_text[:1000]}",
        re.I,
    )
    if rm:
        role_title = rm.group(1).strip(" :-–—|,.")

    return company, (role_title or "Software Engineer")


def _extract_alert_items(email_obj: Dict[str, Any], platform: str) -> tuple[List[Dict[str, Any]], int]:
    links = email_obj.get("links") or []
    body_text = email_obj.get("body_text") or ""
    items: List[Dict[str, Any]] = []
    seen_urls = set()
    filtered_senior = 0

    for lnk in links:
        url = (lnk.get("url") or "").strip()
        text = (lnk.get("text") or "").strip()
        if not url or url in seen_urls or _SKIP_LINK_RE.search(url) or _SKIP_LINK_RE.search(text):
            continue
        if not _JOB_LINK_RE.search(url):
            continue
        if not text or len(text) < 4:
            continue
        # Skip CTA buttons like "View job" / "Apply now"
        if re.fullmatch(r"(?:view\s+job|apply\s+now|see\s+all\s+jobs?|learn\s+more|apply|view\s+all)", text, re.I):
            continue

        parts = [p.strip() for p in re.split(r"\s+(?:at|[\-–—|·])\s+", text) if p.strip()]
        role_title = parts[0] if parts else text
        company = parts[1] if len(parts) >= 2 else ""
        location = parts[2] if len(parts) >= 3 else ""

        if not company:
            try:
                host = urlparse(url).netloc.lower().replace("www.", "")
                company = host.split(".")[0].title()
            except Exception:
                company = platform.title()

        raw_jd = f"{role_title} at {company}\nLocation: {location or 'India / Remote'}\nSource: {platform.title()} Job Alert Email"
        ok_elig, _ = is_entry_level_eligible(role_title, raw_jd)
        if not ok_elig:
            filtered_senior += 1
            continue

        seen_urls.add(url)
        items.append(
            {
                "role_title": role_title[:120],
                "company": company[:80],
                "location": location[:80],
                "url": url,
                "platform": platform,
                "raw_jd": raw_jd,
            }
        )

    # Fallback: extract plain-text lines from pasted alert emails without HTML anchors
    if not items and body_text:
        url_in_text = re.findall(r"https?://[^\s<>\"')\]]+", body_text)
        job_urls = [u for u in url_in_text if _JOB_LINK_RE.search(u) and not _SKIP_LINK_RE.search(u)]
        lines = [ln.strip() for ln in body_text.splitlines() if ln.strip()]
        u_idx = 0
        for ln in lines:
            if _SKIP_LINK_RE.search(ln) or ln.startswith("http"):
                continue
            m = re.match(r"^([A-Za-z0-9/+\-., ()]{4,75})\s+(?:at|[-–—|])\s+([A-Za-z0-9&.\- ]{2,50})(?:\s*[-–—|,]\s*([A-Za-z ,]{2,40}))?$", ln)
            if not m:
                continue
            role_title = m.group(1).strip()
            company = m.group(2).strip()
            location = (m.group(3) or "").strip()
            if not re.search(r"\b(engineer|developer|intern|analyst|scientist|sde|swe|associate|trainee)\b", role_title, re.I):
                continue
            raw_jd = f"{role_title} at {company}\nLocation: {location or 'India / Remote'}\nSource: {platform.title()} Job Alert Email"
            ok_elig, _ = is_entry_level_eligible(role_title, raw_jd)
            if not ok_elig:
                filtered_senior += 1
                continue
            link_url = job_urls[u_idx] if u_idx < len(job_urls) else ""
            u_idx += 1
            items.append(
                {
                    "role_title": role_title[:120],
                    "company": company[:80],
                    "location": location[:80],
                    "url": link_url,
                    "platform": platform,
                    "raw_jd": raw_jd,
                }
            )
            if len(items) >= 12:
                break

    return items, filtered_senior


def classify_and_extract_email(
    email_obj: Dict[str, Any],
    resolve_careers: bool = True,
) -> Dict[str, Any]:
    """Classifies one email into `campus_placement`, `job_alert`, `tracker_update`, or `ignore`."""
    subject = (email_obj.get("subject") or "").strip()
    sender = (email_obj.get("sender") or "").strip()
    date_str = (email_obj.get("date") or "").strip()
    body_text = (email_obj.get("body_text") or "").strip()
    combined = f"{subject}\n{sender}\n{body_text[:2000]}"

    # 1. Campus placement email -> extract company & resolve off-campus careers portal
    if _CAMPUS_RE.search(combined):
        company, role_title = _extract_campus_company_and_role(subject, body_text)
        if company:
            off_campus_url = None
            if resolve_careers:
                try:
                    off_campus_url = find_official_careers_url(
                        company, search_fn=perform_resilient_search, max_results=6
                    )
                except Exception as e:
                    logger.warning("[EmailSync] Careers resolve failed for %s: %s", company, e)
            return {
                "category": "campus_placement",
                "company": company,
                "role_title": role_title,
                "off_campus_url": off_campus_url,
                "subject": subject,
                "sender": sender,
                "date": date_str,
                "raw_snippet": body_text[:800],
            }

    # 2. Job alert email (LinkedIn / Indeed / Glassdoor / Naukri / Wellfound / Himalayas)
    platform = _detect_alert_platform(sender, subject)
    if platform and (_ALERT_SUBJECT_RE.search(subject) or any(_JOB_LINK_RE.search((l.get("url") or "")) for l in (email_obj.get("links") or [])) or "job alert" in body_text.lower() or "new jobs" in body_text.lower()):
        items, filtered_senior = _extract_alert_items(email_obj, platform)
        if items or filtered_senior:
            return {
                "category": "job_alert",
                "platform": platform,
                "items": items,
                "filtered_senior": filtered_senior,
                "subject": subject,
                "sender": sender,
                "date": date_str,
            }

    # 3. Application tracker update (applied / assessment / interview / offer / rejected)
    status = _extract_tracker_status(subject, body_text)
    if status:
        company, role_title = _extract_tracker_company_and_role(subject, sender, body_text)
        if company:
            return {
                "category": "tracker_update",
                "company": company,
                "role_title": role_title,
                "new_status": status,
                "subject": subject,
                "sender": sender,
                "date": date_str,
            }

    return {
        "category": "ignore",
        "subject": subject,
        "sender": sender,
        "date": date_str,
    }


def should_update_status(current: str, incoming: str) -> bool:
    """Monotonic tracker status transition check (never downgrades higher stages or offers)."""
    cur = (current or "saved").strip().lower()
    inc = (incoming or "").strip().lower()
    if not inc or cur == inc:
        return False
    if cur == "offer":
        return False
    if inc == "rejected":
        return cur != "rejected"
    if cur == "rejected":
        return inc in ("assessment", "interview", "offer")
    return _STATUS_ORDER.get(inc, -1) > _STATUS_ORDER.get(cur, -1)


def apply_email_sync_results(
    user_id: str,
    classified_emails: List[Dict[str, Any]],
    dry_run: bool = False,
    enable_campus: bool = True,
    enable_alerts: bool = True,
    enable_tracker: bool = True,
) -> Dict[str, Any]:
    """Persists (or previews in dry_run mode) classified email actions into Supabase."""
    profile = get_or_create_user_profile(user_id)
    resumes = []
    existing_urls = set()
    existing_keys = set()
    apps_by_company: Dict[str, Dict[str, Any]] = {}

    if not dry_run:
        try:
            r_res = supabase.table("resume_versions").select("*").eq("user_id", user_id).execute()
            resumes = r_res.data or []
        except Exception:
            pass

    try:
        j_res = supabase.table("jobs").select("url, company, role_title").eq("user_id", user_id).execute()
        for row in j_res.data or []:
            if row.get("url"):
                existing_urls.add(row["url"])
            c = (row.get("company") or "").strip().lower()
            t = (row.get("role_title") or "").strip().lower()
            if c and t:
                existing_keys.add((c, t))
    except Exception:
        pass

    try:
        a_res = supabase.table("applications").select("id, status, notes, job_id, jobs(company, role_title)").eq("user_id", user_id).execute()
        for row in a_res.data or []:
            jinfo = row.get("jobs") or {}
            comp_low = (jinfo.get("company") or "").strip().lower()
            if comp_low and comp_low not in apps_by_company:
                apps_by_company[comp_low] = row
    except Exception:
        pass

    summary: Dict[str, Any] = {
        "emails_scanned": len(classified_emails),
        "dry_run": dry_run,
        "campus_offcampus_added": 0,
        "job_alerts_added": 0,
        "tracker_updated": 0,
        "tracker_created": 0,
        "skipped_duplicates": 0,
        "filtered_senior": 0,
        "ignored_emails": 0,
        "campus_items": [],
        "alert_items": [],
        "tracker_items": [],
    }

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    for ev in classified_emails:
        cat = ev.get("category")
        if cat == "ignore":
            summary["ignored_emails"] += 1
            continue

        if cat == "campus_placement" and enable_campus:
            comp = ev["company"]
            role_t = ev["role_title"]
            off_url = ev.get("off_campus_url")
            dedup_key = (comp.lower(), role_t.lower())
            raw_jd = (
                f"{role_t} at {comp}\n"
                f"Discovered via Campus Placement Email — apply off-campus via official careers portal.\n"
                f"Subject: {ev.get('subject', '')}\n\n{ev.get('raw_snippet', '')}"
            ).strip()
            ok_elig, _ = is_entry_level_eligible(role_t, raw_jd)
            if not ok_elig:
                summary["filtered_senior"] += 1
                continue
            if (off_url and off_url in existing_urls) or dedup_key in existing_keys:
                summary["skipped_duplicates"] += 1
                continue

            item_record = {
                "company": comp,
                "role_title": role_t,
                "off_campus_url": off_url,
                "subject": ev.get("subject", ""),
                "match_score": None,
                "action": "preview" if dry_run else "added",
            }
            if not dry_run:
                try:
                    p_req = ParseRequest(
                        raw_jd=raw_jd,
                        source="email_campus_offcampus",
                        source_type="email_campus",
                        source_confidence=0.9 if off_url else 0.7,
                        url=off_url,
                        official_apply_url=off_url,
                        company_name=comp,
                        role_title=role_t,
                        use_groq=False,
                    )
                    out = process_and_store_job(p_req, user_id=user_id, background_tasks=None, skip_analysis=True)
                    if off_url:
                        existing_urls.add(off_url)
                    existing_keys.add(dedup_key)
                    jid = out.get("job_id")
                    if jid and not out.get("is_duplicate"):
                        parsed_obj = parse_job_description_deterministic(raw_jd)
                        parsed_obj.company = comp
                        parsed_obj.role_title = role_t
                        an = run_instant_deterministic_analysis(jid, user_id, parsed_obj, raw_jd, profile, resumes)
                        if an:
                            item_record["match_score"] = an.get("match_score")
                        item_record["job_id"] = jid
                        summary["campus_offcampus_added"] += 1
                    else:
                        summary["skipped_duplicates"] += 1
                        continue
                except Exception as e:
                    logger.warning("[EmailSync] Campus lead save failed for %s: %s", comp, e)
                    continue
            else:
                summary["campus_offcampus_added"] += 1
            summary["campus_items"].append(item_record)

        elif cat == "job_alert" and enable_alerts:
            summary["filtered_senior"] += int(ev.get("filtered_senior") or 0)
            for it in ev.get("items") or []:
                comp = it["company"]
                role_t = it["role_title"]
                j_url = it.get("url") or ""
                plat = it.get("platform") or "job_alert"
                dedup_key = (comp.lower(), role_t.lower())
                if (j_url and j_url in existing_urls) or dedup_key in existing_keys:
                    summary["skipped_duplicates"] += 1
                    continue

                item_record = {
                    "company": comp,
                    "role_title": role_t,
                    "location": it.get("location") or "",
                    "url": j_url,
                    "platform": plat,
                    "match_score": None,
                    "action": "preview" if dry_run else "added",
                }
                if not dry_run:
                    try:
                        p_req = ParseRequest(
                            raw_jd=it["raw_jd"],
                            source=f"email_{plat}",
                            source_type=plat,
                            source_confidence=0.85,
                            url=j_url or None,
                            official_apply_url=j_url or None,
                            company_name=comp,
                            role_title=role_t,
                            use_groq=False,
                        )
                        out = process_and_store_job(p_req, user_id=user_id, background_tasks=None, skip_analysis=True)
                        if j_url:
                            existing_urls.add(j_url)
                        existing_keys.add(dedup_key)
                        jid = out.get("job_id")
                        if jid and not out.get("is_duplicate"):
                            parsed_obj = parse_job_description_deterministic(it["raw_jd"])
                            parsed_obj.company = comp
                            parsed_obj.role_title = role_t
                            if it.get("location"):
                                parsed_obj.location = it["location"]
                            an = run_instant_deterministic_analysis(jid, user_id, parsed_obj, it["raw_jd"], profile, resumes)
                            if an and an.get("verdict") == "skip":
                                try:
                                    supabase.table("jobs").delete().eq("id", jid).eq("user_id", user_id).execute()
                                except Exception:
                                    pass
                                summary["filtered_senior"] += 1
                                continue
                            if an:
                                item_record["match_score"] = an.get("match_score")
                            item_record["job_id"] = jid
                            summary["job_alerts_added"] += 1
                        else:
                            summary["skipped_duplicates"] += 1
                            continue
                    except Exception as e:
                        logger.warning("[EmailSync] Alert save failed for %s: %s", comp, e)
                        continue
                else:
                    summary["job_alerts_added"] += 1
                summary["alert_items"].append(item_record)

        elif cat == "tracker_update" and enable_tracker:
            comp = ev["company"]
            role_t = ev["role_title"]
            new_status = ev["new_status"]
            comp_low = comp.lower()
            existing_app = apps_by_company.get(comp_low)
            if not existing_app:
                for k, app_row in apps_by_company.items():
                    if len(comp_low) >= 4 and (comp_low in k or k in comp_low):
                        existing_app = app_row
                        break

            note_line = f"[{now_iso} Email Sync] {ev.get('subject', '')[:120]}"

            if existing_app:
                old_status = (existing_app.get("status") or "saved").lower()
                if not should_update_status(old_status, new_status):
                    continue
                if not dry_run:
                    try:
                        prev_notes = (existing_app.get("notes") or "").strip()
                        updated_notes = f"{prev_notes}\n{note_line}".strip() if prev_notes else note_line
                        supabase.table("applications").update(
                            {"status": new_status, "notes": updated_notes}
                        ).eq("id", existing_app["id"]).eq("user_id", user_id).execute()
                        existing_app["status"] = new_status
                    except Exception as e:
                        logger.warning("[EmailSync] Tracker update failed for %s: %s", comp, e)
                        continue
                summary["tracker_updated"] += 1
                summary["tracker_items"].append(
                    {
                        "company": comp,
                        "role_title": role_t,
                        "old_status": old_status,
                        "new_status": new_status,
                        "subject": ev.get("subject", ""),
                        "action": "preview_update" if dry_run else "updated",
                    }
                )
            elif new_status in ("applied", "assessment", "interview", "offer"):
                if not dry_run:
                    try:
                        job_res = supabase.table("jobs").insert(
                            {
                                "source": "email_tracker",
                                "company": comp,
                                "role_title": role_t,
                                "location": "Unspecified",
                                "raw_jd": f"Tracked via email: {ev.get('subject', '')}",
                                "remote_type": "unclear",
                                "user_id": user_id,
                            }
                        ).execute()
                        if job_res.data:
                            new_jid = job_res.data[0]["id"]
                            ins_app = supabase.table("applications").insert(
                                {
                                    "job_id": new_jid,
                                    "status": new_status,
                                    "notes": note_line,
                                    "applied_at": datetime.now(timezone.utc).isoformat(),
                                    "user_id": user_id,
                                }
                            ).execute()
                            if ins_app.data:
                                apps_by_company[comp_low] = ins_app.data[0]
                    except Exception as e:
                        logger.warning("[EmailSync] Tracker create failed for %s: %s", comp, e)
                        continue
                summary["tracker_created"] += 1
                summary["tracker_items"].append(
                    {
                        "company": comp,
                        "role_title": role_t,
                        "old_status": None,
                        "new_status": new_status,
                        "subject": ev.get("subject", ""),
                        "action": "preview_create" if dry_run else "created",
                    }
                )

    return summary
