"""
high_response_boards.py

High-response remote & startup job board integrations:
  - Himalayas  : Official public JSON API (https://himalayas.app/jobs/api/search) — live sync!
  - Hiring.cafe: Cloudflare-protected -> compliant search + pre-filtered entry-level launcher + Extension capture.
  - Wellfound  : Bot-protected -> compliant search + pre-filtered entry-level launcher + Extension capture.
  - Remote.co  : Slow/WAF-protected -> compliant search + pre-filtered entry-level launcher + Extension capture.

Strictly filters out senior/mid-only roles, non-software/AI-trainer gig noise,
and US/EU-only roles when `india_or_worldwide=True`.
"""

import json
import logging
import re
from typing import Any, Dict, List, Optional
from urllib.parse import quote, quote_plus, urlparse

import requests

from app.services.jd_parser import is_entry_level_eligible
from app.services.job_fetcher import clean_html
from app.services.job_validator import is_valid_job_posting
from app.services.search_manager import perform_resilient_search

logger = logging.getLogger(__name__)

_EXCLUDE_TITLE_PATTERNS = re.compile(
    r"\b("
    r"audio\s+evaluat\w*|video\s+evaluat\w*|conversation\s+evaluat\w*|ai\s+evaluat\w*|"
    r"content\s+reviewer|data\s+quality\s+analyst|dialect|bilingual|ai\s+trainer|voice\s+actor|"
    r"content\s+writer|curriculum|sales\s+engineer|mechanical|civil\s+engineer|"
    r"electrical\s+engineer|luxury\s+retail|digital\s+growth|marketing|recruiter|"
    r"talent\s+acquisition|account\s+executive|account\s+director|customer\s+support|"
    r"customer\s+success|data\s+annotation|annotator|freelance|wordpress\s+developer|"
    r"entrepreneur\s+in\s+residence|ops\s+focus|human\s+resources|hr\b|payroll|finance|"
    r"accounting|sales\s+development|sdr\b|bdr\b|tutor|teacher|legal|nurse|medical|"
    r"field\s+engineer|desktop\s+support|it\s+support|help\s*desk|zoho\s+developer|meteorology"
    r")\b",
    re.IGNORECASE,
)

_TECH_TITLE_PATTERNS = re.compile(
    r"\b("
    r"software|engineer|developer|backend|back-end|frontend|front-end|full[\s-]?stack|"
    r"sde|swe|python|node\.?js|typescript|javascript|react|next\.?js|golang|rust|java|"
    r"ai|ml|machine\s+learning|deep\s+learning|llm|genai|gen\s*ai|nlp|agentic|"
    r"data\s+scientist|data\s+engineer|data\s+analyst|devops|sre|cloud|platform|"
    r"systems?|mobile|android|ios|flutter|qa\b|test\s+automation|sdet|security\s+engineer|"
    r"analytics\s+engineer|research\s+engineer|api\b|ubuntu|linux"
    r")\b",
    re.IGNORECASE,
)


def is_relevant_software_or_ai_role(role_title: str, raw_jd: str = "") -> bool:
    """Filters out non-software gig/trainer/sales/mechanical noise common on remote boards."""
    t = (role_title or "").strip()
    if not t:
        return False
    if _EXCLUDE_TITLE_PATTERNS.search(t):
        return False
    return bool(_TECH_TITLE_PATTERNS.search(t))


def _is_himalayas_location_eligible(locs: Optional[List[str]]) -> bool:
    if not locs:
        # Himalayas uses an empty locationRestrictions list for true Worldwide roles
        return True
    lows = [str(l).lower() for l in locs if l]
    return any(
        k in low for low in lows for k in ("india", "worldwide", "global", "anywhere", "apac")
    )


def _format_himalayas_location(locs: Optional[List[str]]) -> str:
    if not locs:
        return "Worldwide (Remote)"
    if len(locs) == 1:
        return f"{locs[0]} (Remote)"
    if any(str(l).lower() == "india" for l in locs):
        if len(locs) > 4:
            return "APAC / India (Remote)"
        return ", ".join(str(l) for l in locs[:3]) + " (Remote)"
    return ", ".join(str(l) for l in locs[:3]) + " (Remote)"


def _is_himalayas_seniority_ok(seniority_list: Optional[List[str]], title: str) -> bool:
    if not seniority_list:
        return True
    lows = [str(s).lower() for s in seniority_list if s]
    has_entry = any(k in low for low in lows for k in ("entry", "junior", "intern", "graduate", "fresher"))
    has_senior = any(k in low for low in lows for k in ("senior", "executive", "director", "principal", "staff", "lead"))
    if has_senior and not has_entry:
        return False
    if has_senior and re.search(r"\b(senior|sr\.?|staff|principal|lead|manager|director)\b", title or "", re.I):
        return False
    return True


def fetch_himalayas_jobs(
    target_roles: Optional[List[str]] = None,
    india_or_worldwide: bool = True,
    max_jobs: int = 20,
) -> List[dict]:
    """
    Fetches live entry-level software/AI roles from Himalayas' official public JSON API.
    Runs both India (`country=IN`) and Worldwide (`worldwide=true`) searches.
    """
    headers = {"User-Agent": "JobCopilot/1.0 (+https://jobcopilot.app)"}
    search_terms = ["software", "engineer", "developer", "ai", "python"]
    for r in (target_roles or [])[:2]:
        clean = re.sub(r"\(.*?\)", "", str(r)).strip()
        if clean and len(clean) <= 30 and clean.lower() not in search_terms:
            search_terms.append(clean.lower())

    urls: List[str] = [
        "https://himalayas.app/jobs/api/search?q=software+engineer&seniority=Entry-level&worldwide=true",
        "https://himalayas.app/jobs/api/search?q=python&seniority=Entry-level&worldwide=true",
        "https://himalayas.app/jobs/api/search?q=developer&seniority=Entry-level&worldwide=true",
        "https://himalayas.app/jobs/api/search?q=ai&seniority=Entry-level&worldwide=true",
        "https://himalayas.app/jobs/api/search?q=software&country=IN&seniority=Entry-level",
        "https://himalayas.app/jobs/api/search?q=engineer&country=IN&seniority=Entry-level",
        "https://himalayas.app/jobs/api/search?q=developer&country=IN&seniority=Entry-level",
        "https://himalayas.app/jobs/api/search?q=ai&country=IN&seniority=Entry-level",
    ]

    seen_keys = set()
    results: List[dict] = []

    for url in urls:
        if len(results) >= max_jobs:
            break
        try:
            r = requests.get(url, headers=headers, timeout=(4, 8))
            if r.status_code != 200:
                logger.warning("[HighResponseBoards] Himalayas HTTP %s for %s", r.status_code, url)
                continue
            data = r.json()
            jobs = data.get("jobs", []) if isinstance(data, dict) else []
        except Exception as e:
            logger.warning("[HighResponseBoards] Himalayas request failed for %s: %s", url, e)
            continue

        for j in jobs:
            if len(results) >= max_jobs:
                break
            title = (j.get("title") or "").strip()
            company = (j.get("companyName") or "").strip()
            link = (j.get("applicationLink") or j.get("guid") or "").strip()
            guid = (j.get("guid") or link).strip()
            if not title or not company or not link:
                continue

            dedup_key = guid.lower()
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)

            locs = j.get("locationRestrictions") or []
            if india_or_worldwide and not _is_himalayas_location_eligible(locs):
                continue

            if not _is_himalayas_seniority_ok(j.get("seniority"), title):
                continue

            raw_desc = j.get("description") or ""
            clean_desc = clean_html(raw_desc) if raw_desc else (j.get("excerpt") or "")
            if not is_relevant_software_or_ai_role(title, clean_desc):
                continue

            ok_elig, _ = is_entry_level_eligible(title, clean_desc)
            if not ok_elig:
                continue

            loc_display = _format_himalayas_location(locs)
            min_sal = j.get("minSalary")
            max_sal = j.get("maxSalary")
            sal_cur = j.get("currency") or ""
            sal_line = ""
            if min_sal or max_sal:
                sal_line = f"\nCompensation: {sal_cur} {min_sal or ''} - {max_sal or ''}".strip()

            raw_jd = (
                f"{title} at {company}\n"
                f"Location: {loc_display}\n"
                f"Source: Himalayas (Entry-Level Remote){sal_line}\n\n"
                f"{clean_desc[:4500]}"
            ).strip()

            results.append(
                {
                    "company": company,
                    "role_title": title,
                    "location": loc_display,
                    "url": link,
                    "official_apply_url": link,
                    "external_job_id": guid,
                    "raw_jd": raw_jd,
                    "source": "himalayas",
                    "source_type": "himalayas",
                    "source_confidence": 0.95,
                }
            )

    return results


def _allowed_domain_for_board(url: str) -> Optional[str]:
    try:
        host = urlparse(url).netloc.lower()
    except Exception:
        return None
    if host.endswith("wellfound.com"):
        return "wellfound"
    if host.endswith("hiring.cafe"):
        return "hiring_cafe"
    if host.endswith("remote.co"):
        return "remote_co"
    return None


def fetch_high_response_web_boards(
    target_roles: Optional[List[str]] = None,
    areas: Optional[List[str]] = None,
    max_results: int = 8,
) -> List[dict]:
    """
    Best-effort compliant web search for Wellfound, Hiring.cafe, and Remote.co.
    Strictly validates the returned URL hostname matches the target board so
    unrelated search fallback pages (e.g. Wikipedia/Microsoft) are always discarded.
    """
    role = (target_roles[0] if target_roles else "Software Engineer").strip()
    city = (areas[0] if areas else "India").strip()

    queries = [
        f"site:wellfound.com/jobs {role} {city}",
        f"site:hiring.cafe {role} entry level remote",
        f"site:remote.co/job {role}",
    ]

    discovered: List[dict] = []
    seen_urls = set()

    for q in queries:
        if len(discovered) >= max_results:
            break
        try:
            hits = perform_resilient_search(q, max_results=5) or []
        except Exception as e:
            logger.warning("[HighResponseBoards] Web search failed for '%s': %s", q, e)
            continue

        for h in hits:
            if len(discovered) >= max_results:
                break
            url = (h.get("href") or h.get("url") or "").strip()
            board_key = _allowed_domain_for_board(url)
            if not board_key or url in seen_urls:
                continue

            raw_title = (h.get("title") or "").strip()
            snippet = (h.get("body") or h.get("snippet") or "").strip()
            if not raw_title:
                continue

            cleaned = re.sub(
                r"\s*[|\-–—]\s*(?:Wellfound|AngelList|Hiring\.cafe|HiringCafe|Remote\.co).*$",
                "",
                raw_title,
                flags=re.I,
            ).strip()
            parts = [p.strip() for p in re.split(r"\s+(?:at|[|\-–—])\s+", cleaned) if p.strip()]
            role_title = parts[0] if parts else cleaned
            company = parts[1] if len(parts) >= 2 else board_key.replace("_", " ").title()

            if not is_relevant_software_or_ai_role(role_title, snippet):
                continue
            ok_valid, _ = is_valid_job_posting(role_title, url, company)
            if not ok_valid:
                continue
            ok_elig, _ = is_entry_level_eligible(role_title, snippet)
            if not ok_elig:
                continue

            seen_urls.add(url)
            discovered.append(
                {
                    "company": company,
                    "role_title": role_title,
                    "location": "Remote / India" if board_key != "wellfound" else f"{city} / Remote",
                    "url": url,
                    "official_apply_url": url,
                    "raw_jd": f"{role_title} at {company}\nSource: {board_key}\n\n{snippet}".strip(),
                    "source": board_key,
                    "source_type": board_key,
                    "source_confidence": 0.82,
                }
            )

    return discovered


def build_high_response_board_links(
    target_roles: Optional[List[str]] = None,
    areas: Optional[List[str]] = None,
) -> List[Dict[str, str]]:
    """
    Generates dynamic, pre-filtered entry-level launch URLs for:
      - Himalayas  (live_api)
      - Hiring.cafe (pre_filtered_extension)
      - Wellfound   (pre_filtered_extension)
      - Remote.co   (pre_filtered_extension)
    """
    primary_role = (target_roles[0] if target_roles else "Software Engineer").strip()
    role_clean = re.sub(r"\(.*?\)", "", primary_role).strip() or "Software Engineer"
    role_slug = re.sub(r"[^a-z0-9]+", "-", role_clean.lower()).strip("-") or "software-engineer"

    hiring_cafe_state = json.dumps(
        {
            "searchQuery": role_clean,
            "seniorityLevel": ["No Prior Experience Required", "Entry Level"],
            "workplaceTypes": ["Remote", "Hybrid", "Onsite"],
        },
        separators=(",", ":"),
    )

    area_label = areas[0] if areas else "India"

    return [
        {
            "platform": "Himalayas",
            "label": f"Himalayas · {role_clean} (Entry-Level Remote)",
            "url": f"https://himalayas.app/jobs/worldwide/{role_slug}?experience=entry-level",
            "sync_mode": "live_api",
        },
        {
            "platform": "Hiring.cafe",
            "label": f"Hiring.cafe · {role_clean} (0–2 yrs)",
            "url": f"https://hiring.cafe/?searchState={quote(hiring_cafe_state)}",
            "sync_mode": "pre_filtered_extension",
        },
        {
            "platform": "Wellfound",
            "label": f"Wellfound · {role_clean} ({area_label} / Remote)",
            "url": f"https://wellfound.com/jobs?role={quote_plus(role_slug)}&locations=India",
            "sync_mode": "pre_filtered_extension",
        },
        {
            "platform": "Remote.co",
            "label": f"Remote.co · {role_clean} (Remote)",
            "url": f"https://remote.co/remote-jobs/developer/?search_keywords={quote_plus(role_clean)}",
            "sync_mode": "pre_filtered_extension",
        },
    ]
