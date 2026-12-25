"""
direct_ats_engine.py

Hiring.cafe-style direct public ATS & founder-posted discovery engine:
  - Direct ATS fetchers: Workable, Recruitee, Keka (+ reuses Greenhouse, Lever, Ashby, SmartRecruiters)
  - Free official JSON feeds: HN "Ask HN: Who is hiring?" (Algolia API) & Remotive API
  - Auto-detect any company's ATS endpoint (SSRF-guarded)
  - Zero-Ghost-Job Live ATS Diffing: removes vanished postings while protecting tracked/bookmarked jobs
"""

import html as html_lib
import logging
import re
from datetime import datetime, timezone
from typing import Dict, List, Optional, Set
from urllib.parse import urlparse

import requests
from bs4 import BeautifulSoup

from app.db.supabase_client import supabase
from app.services.high_response_boards import is_relevant_software_or_ai_role
from app.services.jd_parser import is_entry_level_eligible
from app.services.job_fetcher import clean_html
from app.utils.security import validate_safe_url

logger = logging.getLogger(__name__)

_HEADERS = {"User-Agent": "JobCopilot/1.0 (+https://jobcopilot.app)"}
_EMAIL_RE = re.compile(r"\b[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}\b")
_URL_RE = re.compile(r"https?://[^\s<>\"')]+")

_STACK_KEYWORDS = [
    ("Python", re.compile(r"\bpython\b", re.I)),
    ("FastAPI", re.compile(r"\bfastapi\b", re.I)),
    ("Django", re.compile(r"\bdjango\b", re.I)),
    ("Node.js", re.compile(r"\bnode(?:\.js|js)?\b", re.I)),
    ("TypeScript", re.compile(r"\btypescript\b", re.I)),
    ("React", re.compile(r"\breact(?:\.js)?\b", re.I)),
    ("Next.js", re.compile(r"\bnext(?:\.js|js)?\b", re.I)),
    ("Go", re.compile(r"\b(?:golang|go\s+engineer)\b", re.I)),
    ("Rust", re.compile(r"\brust\b", re.I)),
    ("Java", re.compile(r"\bjava\b", re.I)),
    ("C++", re.compile(r"\bc\+\+\b", re.I)),
    ("SQL", re.compile(r"\b(?:sql|postgres(?:ql)?|mysql)\b", re.I)),
    ("Docker", re.compile(r"\bdocker\b", re.I)),
    ("AI / LLM", re.compile(r"\b(?:llm|genai|gen\s*ai|rag|langchain|pytorch|machine\s+learning|agentic)\b", re.I)),
    ("FinTech", re.compile(r"\b(?:fintech|payments|stripe|ledger|trading|quant|banking)\b", re.I)),
]


def extract_stack_tags(text: str, limit: int = 5) -> List[str]:
    if not text:
        return []
    found = []
    for label, rx in _STACK_KEYWORDS:
        if rx.search(text):
            found.append(label)
            if len(found) >= limit:
                break
    return found


def _matches_keywords(title: str, keywords: Optional[List[str]]) -> bool:
    if not keywords:
        return True
    t_low = (title or "").lower()
    return any(k.strip().lower() in t_low for k in keywords if k and k.strip())


def _is_india_or_worldwide_text(loc_text: str) -> bool:
    low = (loc_text or "").lower().strip()
    if not low:
        return True
    if any(k in low for k in ("india", "worldwide", "global", "anywhere", "apac", "bengaluru", "bangalore", "noida", "gurgaon", "gurugram", "delhi", "hyderabad", "pune", "mumbai", "chennai")):
        return True
    # Reject explicit non-India-only remote constraints
    if any(k in low for k in ("us only", "usa only", "united states only", "uk only", "eu only", "europe only", "canada only", "north america only", "latam only")):
        return False
    if "remote" in low:
        return True
    return False


# ---------------------------------------------------------------------------
# New Direct ATS Fetchers: Workable, Recruitee, Keka
# ---------------------------------------------------------------------------

def fetch_workable_jobs(company_slug: str, keywords: Optional[List[str]] = None) -> List[dict]:
    slug = (company_slug or "").strip().lower()
    if not slug:
        return []
    url = f"https://apply.workable.com/api/v1/widget/accounts/{slug}"
    jobs: List[dict] = []
    try:
        resp = requests.get(url, headers=_HEADERS, timeout=8)
        if resp.status_code != 200:
            return []
        data = resp.json() or {}
        for item in (data.get("jobs") or []):
            title = (item.get("title") or "").strip()
            if not title or not _matches_keywords(title, keywords):
                continue
            if not is_relevant_software_or_ai_role(title):
                continue
            ok, _ = is_entry_level_eligible(title, item.get("description") or "")
            if not ok:
                continue
            loc = ", ".join(filter(None, [item.get("city"), item.get("state"), item.get("country")]))
            if item.get("telecommuting"):
                loc = f"{loc} (Remote)".strip() if loc else "Remote"
            apply_url = item.get("url") or f"https://apply.workable.com/{slug}/j/{item.get('shortcode', '')}/"
            raw_jd = clean_html(item.get("description") or f"{title} at {slug}")
            jobs.append({
                "company": slug.replace("-", " ").title(),
                "role_title": title,
                "location": loc or "Unspecified",
                "remote_type": "remote" if item.get("telecommuting") else "unclear",
                "url": apply_url,
                "official_apply_url": apply_url,
                "external_job_id": str(item.get("shortcode") or ""),
                "source": "explore_ats",
                "source_type": "workable",
                "source_confidence": 0.95,
                "posting_date": (item.get("published_on") or "")[:10] or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                "raw_jd": raw_jd,
                "stack_tags": extract_stack_tags(f"{title} {raw_jd}"),
            })
    except Exception as exc:
        logger.warning("Workable fetch failed for %s: %s", slug, exc)
    return jobs


def fetch_recruitee_jobs(company_slug: str, keywords: Optional[List[str]] = None) -> List[dict]:
    slug = (company_slug or "").strip().lower()
    if not slug:
        return []
    url = f"https://{slug}.recruitee.com/api/offers/"
    jobs: List[dict] = []
    try:
        resp = requests.get(url, headers=_HEADERS, timeout=8)
        if resp.status_code != 200:
            return []
        data = resp.json() or {}
        for item in (data.get("offers") or []):
            title = (item.get("title") or "").strip()
            if not title or not _matches_keywords(title, keywords):
                continue
            desc = clean_html(f"{item.get('description') or ''}\n{item.get('requirements') or ''}")
            if not is_relevant_software_or_ai_role(title, desc):
                continue
            ok, _ = is_entry_level_eligible(title, desc)
            if not ok:
                continue
            is_remote = bool(item.get("remote"))
            loc = item.get("location") or ", ".join(filter(None, [item.get("city"), item.get("country")]))
            if is_remote and "remote" not in (loc or "").lower():
                loc = f"{loc} (Remote)".strip() if loc else "Remote"
            apply_url = item.get("careers_url") or f"https://{slug}.recruitee.com/o/{item.get('slug', '')}"
            jobs.append({
                "company": slug.replace("-", " ").title(),
                "role_title": title,
                "location": loc or "Unspecified",
                "remote_type": "remote" if is_remote else "unclear",
                "url": apply_url,
                "official_apply_url": apply_url,
                "external_job_id": str(item.get("id") or ""),
                "source": "explore_ats",
                "source_type": "recruitee",
                "source_confidence": 0.95,
                "posting_date": (item.get("published_at") or "")[:10] or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                "raw_jd": desc or f"{title} at {slug}",
                "stack_tags": extract_stack_tags(f"{title} {desc}"),
            })
    except Exception as exc:
        logger.warning("Recruitee fetch failed for %s: %s", slug, exc)
    return jobs


def fetch_keka_jobs(company_slug: str, keywords: Optional[List[str]] = None) -> List[dict]:
    slug = (company_slug or "").strip().lower()
    if not slug:
        return []
    jobs: List[dict] = []
    api_url = f"https://{slug}.keka.com/careers/api/embedjobs/active/{slug}"
    try:
        resp = requests.get(api_url, headers=_HEADERS, timeout=8)
        if resp.status_code == 200 and resp.headers.get("content-type", "").startswith("application/json"):
            data = resp.json()
            items = data if isinstance(data, list) else (data.get("jobs") or [])
            for item in items:
                title = (item.get("title") or "").strip()
                if not title or not _matches_keywords(title, keywords):
                    continue
                desc = clean_html(item.get("description") or "")
                if not is_relevant_software_or_ai_role(title, desc):
                    continue
                ok, _ = is_entry_level_eligible(title, desc)
                if not ok:
                    continue
                job_id = str(item.get("id") or "")
                apply_url = f"https://{slug}.keka.com/careers/jobdetails/{job_id}" if job_id else f"https://{slug}.keka.com/careers/"
                locs = item.get("jobLocations") or []
                loc_str = locs[0].get("city", "") if locs and isinstance(locs[0], dict) else (item.get("location") or "India")
                jobs.append({
                    "company": slug.replace("-", " ").title(),
                    "role_title": title,
                    "location": loc_str or "India",
                    "remote_type": "remote" if "remote" in str(loc_str).lower() else "unclear",
                    "url": apply_url,
                    "official_apply_url": apply_url,
                    "external_job_id": job_id,
                    "source": "explore_ats",
                    "source_type": "keka",
                    "source_confidence": 0.9,
                    "posting_date": (item.get("publishedOn") or "")[:10] or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                    "raw_jd": desc or f"{title} at {slug}",
                    "stack_tags": extract_stack_tags(f"{title} {desc}"),
                })
            if jobs:
                return jobs
    except Exception as exc:
        logger.debug("Keka JSON API miss for %s: %s", slug, exc)

    # Clean HTML fallback on {slug}.keka.com/careers/
    try:
        html_url = f"https://{slug}.keka.com/careers/"
        resp = requests.get(html_url, headers=_HEADERS, timeout=8)
        if resp.status_code != 200:
            return []
        soup = BeautifulSoup(resp.text, "html.parser")
        seen = set()
        for a in soup.find_all("a", href=True):
            href = a["href"]
            if "/careers/jobdetails/" not in href.lower():
                continue
            title = a.get_text(" ", strip=True)
            if not title or len(title) < 4 or not _matches_keywords(title, keywords):
                continue
            if not is_relevant_software_or_ai_role(title):
                continue
            ok, _ = is_entry_level_eligible(title, "")
            if not ok:
                continue
            full_url = href if href.startswith("http") else f"https://{slug}.keka.com{href}"
            if full_url in seen:
                continue
            seen.add(full_url)
            m_id = re.search(r"/jobdetails/(\d+)", full_url, re.I)
            jobs.append({
                "company": slug.replace("-", " ").title(),
                "role_title": title,
                "location": "India",
                "remote_type": "unclear",
                "url": full_url,
                "official_apply_url": full_url,
                "external_job_id": m_id.group(1) if m_id else "",
                "source": "explore_ats",
                "source_type": "keka",
                "source_confidence": 0.85,
                "posting_date": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                "raw_jd": f"{title} at {slug}",
                "stack_tags": extract_stack_tags(title),
            })
    except Exception as exc:
        logger.warning("Keka HTML fallback failed for %s: %s", slug, exc)
    return jobs


# ---------------------------------------------------------------------------
# Free Official Public JSON APIs: HN "Who is Hiring" & Remotive
# ---------------------------------------------------------------------------

def fetch_hn_who_is_hiring(max_jobs: int = 25, india_or_worldwide: bool = True) -> List[dict]:
    """
    Pulls founder-posted engineering/AI jobs directly from the official Hacker News
    Algolia API (`Ask HN: Who is hiring?`). These roles frequently include a direct
    founder/CTO email and rarely appear on LinkedIn.
    """
    jobs: List[dict] = []
    try:
        story_resp = requests.get(
            "https://hn.algolia.com/api/v1/search_by_date",
            params={
                "query": '"Ask HN: Who is hiring"',
                "tags": "story,author_whoishiring",
                "hitsPerPage": 2,
            },
            headers=_HEADERS,
            timeout=8,
        )
        if story_resp.status_code != 200:
            return []
        hits = (story_resp.json() or {}).get("hits") or []
        if not hits:
            return []
        story_id = hits[0].get("objectID")
        if not story_id:
            return []

        comm_resp = requests.get(
            "https://hn.algolia.com/api/v1/search_by_date",
            params={
                "tags": f"comment,story_{story_id}",
                "hitsPerPage": 60,
            },
            headers=_HEADERS,
            timeout=8,
        )
        if comm_resp.status_code != 200:
            return []

        comments = (comm_resp.json() or {}).get("hits") or []
        for c in comments:
            raw_html = c.get("comment_text") or ""
            if not raw_html:
                continue
            plain = html_lib.unescape(re.sub(r"<p>", "\n", raw_html))
            plain = re.sub(r"<[^>]+>", " ", plain)
            lines = [ln.strip() for ln in plain.splitlines() if ln.strip()]
            if not lines:
                continue

            header = lines[0]
            if "|" not in header:
                continue
            parts = [p.strip() for p in header.split("|") if p.strip()]
            if len(parts) < 2:
                continue

            company = parts[0][:80]
            role_title = parts[1][:120]
            loc_text = " · ".join(parts[2:4]) if len(parts) >= 3 else header

            if not is_relevant_software_or_ai_role(role_title, plain):
                continue
            ok, _ = is_entry_level_eligible(role_title, plain)
            if not ok:
                continue
            if india_or_worldwide and not _is_india_or_worldwide_text(loc_text):
                continue

            emails = _EMAIL_RE.findall(plain)
            founder_email = emails[0] if emails else ""
            urls = [u.rstrip(".,;:)") for u in _URL_RE.findall(plain)]
            apply_url = next(
                (u for u in urls if not any(skip in u.lower() for skip in ("news.ycombinator.com", "github.com"))),
                urls[0] if urls else f"https://news.ycombinator.com/item?id={c.get('objectID')}",
            )
            posting_date = (c.get("created_at") or "")[:10] or datetime.now(timezone.utc).strftime("%Y-%m-%d")
            is_remote = "remote" in loc_text.lower() or "remote" in header.lower()

            jobs.append({
                "company": company,
                "role_title": role_title,
                "location": loc_text[:80] or "Remote",
                "remote_type": "remote" if is_remote else "unclear",
                "url": apply_url,
                "official_apply_url": apply_url,
                "external_job_id": str(c.get("objectID") or ""),
                "source": "hn_founders",
                "source_type": "hn_algolia",
                "source_confidence": 0.9,
                "source_badge": "HN Founder",
                "founder_email": founder_email,
                "posting_date": posting_date,
                "raw_jd": plain[:3500],
                "stack_tags": extract_stack_tags(f"{role_title} {plain}"),
            })
            if len(jobs) >= max_jobs:
                break
    except Exception as exc:
        logger.warning("HN Who is Hiring fetch failed: %s", exc)
    return jobs


def fetch_remotive_jobs(max_jobs: int = 25, india_or_worldwide: bool = True) -> List[dict]:
    """Pulls live remote software engineering roles from Remotive's official free JSON API."""
    jobs: List[dict] = []
    try:
        resp = requests.get(
            "https://remotive.com/api/remote-jobs",
            params={"category": "software-dev", "limit": 50},
            headers=_HEADERS,
            timeout=8,
        )
        if resp.status_code != 200:
            return []
        for item in ((resp.json() or {}).get("jobs") or []):
            title = (item.get("title") or "").strip()
            company = (item.get("company_name") or "").strip()
            desc = clean_html(item.get("description") or "")
            loc = (item.get("candidate_required_location") or "Worldwide").strip()
            if not title or not company:
                continue
            if not is_relevant_software_or_ai_role(title, desc):
                continue
            ok, _ = is_entry_level_eligible(title, desc)
            if not ok:
                continue
            if india_or_worldwide and not _is_india_or_worldwide_text(loc):
                continue
            apply_url = item.get("url") or ""
            if not apply_url:
                continue
            jobs.append({
                "company": company,
                "role_title": title,
                "location": f"{loc} (Remote)" if "remote" not in loc.lower() else loc,
                "remote_type": "remote",
                "url": apply_url,
                "official_apply_url": apply_url,
                "external_job_id": str(item.get("id") or ""),
                "source": "remotive",
                "source_type": "remotive_api",
                "source_confidence": 0.9,
                "source_badge": "Remotive",
                "founder_email": "",
                "posting_date": (item.get("publication_date") or "")[:10] or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                "raw_jd": desc[:3500],
                "stack_tags": extract_stack_tags(f"{title} {desc} {' '.join(item.get('tags') or [])}"),
            })
            if len(jobs) >= max_jobs:
                break
    except Exception as exc:
        logger.warning("Remotive API fetch failed: %s", exc)
    return jobs


# ---------------------------------------------------------------------------
# Auto-Detect Any Company's ATS (SSRF-Guarded)
# ---------------------------------------------------------------------------

def _derive_slugs(company_input: str) -> List[str]:
    raw = (company_input or "").strip()
    if not raw:
        return []
    candidates: List[str] = []
    if raw.startswith(("http://", "https://")) or "." in raw:
        try:
            url_str = raw if raw.startswith("http") else f"https://{raw}"
            host = (urlparse(url_str).hostname or "").lower().lstrip("www.")
            base = host.split(".")[0] if host else ""
            if base:
                candidates.append(re.sub(r"[^a-z0-9\-]", "", base))
        except Exception:
            pass
    cleaned = re.sub(r"[^a-z0-9]+", "-", raw.lower()).strip("-")
    compact = re.sub(r"[^a-z0-9]", "", raw.lower())
    for c in (compact, cleaned):
        if c and c not in candidates:
            candidates.append(c)
    return [c for c in candidates if len(c) >= 2][:3]


def detect_company_ats(company_input: str) -> dict:
    """
    Probes public ATS endpoints in order (greenhouse, lever, ashby, workable,
    recruitee, smartrecruiters, keka) with SSRF guard and short 4s timeout.
    """
    slugs = _derive_slugs(company_input)
    if not slugs:
        return {"detected": False, "ats_system": None, "company_token": None, "board_url": None, "sample_jobs_count": 0}

    probes = [
        ("greenhouse", lambda s: f"https://boards-api.greenhouse.io/v1/boards/{s}/jobs", lambda s: f"https://boards.greenhouse.io/{s}", lambda d: len(d.get("jobs") or [])),
        ("lever", lambda s: f"https://api.lever.co/v0/postings/{s}?mode=json", lambda s: f"https://jobs.lever.co/{s}", lambda d: len(d) if isinstance(d, list) else 0),
        ("ashby", lambda s: f"https://api.ashbyhq.com/posting-api/job-board/{s}", lambda s: f"https://jobs.ashbyhq.com/{s}", lambda d: len(d.get("jobs") or [])),
        ("workable", lambda s: f"https://apply.workable.com/api/v1/widget/accounts/{s}", lambda s: f"https://apply.workable.com/{s}/", lambda d: len(d.get("jobs") or [])),
        ("recruitee", lambda s: f"https://{s}.recruitee.com/api/offers/", lambda s: f"https://{s}.recruitee.com/", lambda d: len(d.get("offers") or [])),
        ("smartrecruiters", lambda s: f"https://api.smartrecruiters.com/v1/companies/{s}/postings?limit=5", lambda s: f"https://careers.smartrecruiters.com/{s}", lambda d: len(d.get("content") or [])),
        ("keka", lambda s: f"https://{s}.keka.com/careers/api/embedjobs/active/{s}", lambda s: f"https://{s}.keka.com/careers/", lambda d: len(d) if isinstance(d, list) else len(d.get("jobs") or [])),
    ]

    for slug in slugs:
        for system, api_fn, board_fn, count_fn in probes:
            api_url = api_fn(slug)
            try:
                validate_safe_url(api_url)
            except Exception:
                continue
            try:
                resp = requests.get(api_url, headers=_HEADERS, timeout=4)
                if resp.status_code != 200:
                    continue
                if "json" not in (resp.headers.get("content-type") or "").lower():
                    continue
                data = resp.json()
                cnt = count_fn(data)
                if cnt > 0:
                    return {
                        "detected": True,
                        "ats_system": system,
                        "company_token": slug,
                        "board_url": board_fn(slug),
                        "sample_jobs_count": cnt,
                    }
            except Exception:
                continue

    return {
        "detected": False,
        "ats_system": None,
        "company_token": slugs[0],
        "board_url": None,
        "sample_jobs_count": 0,
    }


# ---------------------------------------------------------------------------
# Zero-Ghost-Job Live ATS Diffing
# ---------------------------------------------------------------------------

_DIFF_SOURCES = {"ats_sync", "ats_subscription", "funded_startup", "explore_ats"}


def diff_and_prune_closed_ats_jobs(
    user_id: str,
    company_token: str,
    live_urls: Set[str],
    live_external_ids: Set[str],
) -> dict:
    """
    Removes stored ATS jobs for `company_token` that have vanished from the
    company's live ATS JSON feed. Strictly protects tracked & bookmarked jobs,
    and aborts cleanly when `live_urls` is empty (so transient API failures never wipe jobs).
    """
    norm_live_urls = {u.split("?")[0].rstrip("/").lower() for u in (live_urls or set()) if u}
    norm_live_ids = {str(x).strip() for x in (live_external_ids or set()) if x}

    if not norm_live_urls:
        return {"closed_removed": 0, "protected_kept": 0}

    tok_low = (company_token or "").strip().lower()
    if not tok_low:
        return {"closed_removed": 0, "protected_kept": 0}

    rows = (
        supabase.table("jobs")
        .select("id, company, url, official_apply_url, external_job_id, source, is_bookmarked")
        .eq("user_id", user_id)
        .execute()
        .data
        or []
    )
    apps = (
        supabase.table("applications")
        .select("job_id")
        .eq("user_id", user_id)
        .execute()
        .data
        or []
    )
    tracked_ids = {a.get("job_id") for a in apps if a.get("job_id")}

    closed_removed = 0
    protected_kept = 0

    for row in rows:
        src = (row.get("source") or "").lower()
        if src not in _DIFF_SOURCES:
            continue
        comp_low = (row.get("company") or "").lower()
        if tok_low not in comp_low and tok_low.replace("-", " ") not in comp_low:
            continue

        row_url = (row.get("official_apply_url") or row.get("url") or "").split("?")[0].rstrip("/").lower()
        row_ext_id = str(row.get("external_job_id") or "").strip()

        still_live = (row_ext_id and row_ext_id in norm_live_ids) or (row_url and row_url in norm_live_urls)
        if still_live:
            continue

        jid = row.get("id")
        if jid in tracked_ids or bool(row.get("is_bookmarked")):
            protected_kept += 1
            continue

        try:
            supabase.table("inbox_opportunities").update({"job_id": None}).eq("job_id", jid).eq("user_id", user_id).execute()
        except Exception:
            pass
        try:
            supabase.table("job_analyses").delete().eq("job_id", jid).eq("user_id", user_id).execute()
        except Exception:
            pass
        try:
            supabase.table("jobs").delete().eq("id", jid).eq("user_id", user_id).execute()
            closed_removed += 1
        except Exception as exc:
            logger.warning("Failed to delete closed ATS job %s: %s", jid, exc)

    return {"closed_removed": closed_removed, "protected_kept": protected_kept}
