"""
local_discovery.py

Dynamic metro/adjacent-area matcher, company-size tier classifier (separating
small/mid-size companies like Ayuta Technologies & Info Edge from global mega-MNCs),
and live multi-source local job fetchers for LinkedIn, Indeed, and Glassdoor.
"""

import concurrent.futures
import logging
import re
import time
from typing import Any, Dict, List, Optional
from urllib.parse import quote_plus

import requests
from bs4 import BeautifulSoup

from app.services.jd_parser import is_entry_level_eligible
from app.services.job_fetcher import check_role_location_and_relocation
from app.services.job_validator import is_valid_job_posting
from app.services.search_manager import perform_resilient_search

logger = logging.getLogger(__name__)

# Extensible metro adjacency graph (city synonyms + adjacent commuter cities).
# Works for any city a user saves in their profile — not hardcoded to one region.
METRO_CLUSTERS: Dict[str, List[str]] = {
    "ncr": [
        "Gurgaon",
        "Gurugram",
        "Noida",
        "Delhi",
        "New Delhi",
        "Delhi NCR",
        "NCR",
        "Greater Noida",
        "Faridabad",
        "Ghaziabad",
        "Manesar",
    ],
    "bengaluru": [
        "Bengaluru",
        "Bangalore",
        "Whitefield",
        "Electronic City",
        "Sarjapur",
    ],
    "mumbai": [
        "Mumbai",
        "Navi Mumbai",
        "Thane",
        "Bandra",
        "Andheri",
    ],
    "hyderabad": [
        "Hyderabad",
        "Secunderabad",
        "Hitech City",
        "Gachibowli",
        "Madhapur",
    ],
    "pune": [
        "Pune",
        "Hinjewadi",
        "Wakad",
        "Kharadi",
        "Baner",
    ],
    "chennai": [
        "Chennai",
        "OMR",
        "Guindy",
        "Thoraipakkam",
    ],
}

# Synonyms mapped to canonical display labels
_CITY_SYNONYMS: Dict[str, str] = {
    "gurugram": "Gurgaon",
    "gurgaon": "Gurgaon",
    "noida": "Noida",
    "greater noida": "Greater Noida",
    "new delhi": "Delhi",
    "delhi": "Delhi",
    "delhi ncr": "Delhi NCR",
    "delhi / ncr": "Delhi NCR",
    "ncr": "Delhi NCR",
    "faridabad": "Faridabad",
    "ghaziabad": "Ghaziabad",
    "manesar": "Manesar",
    "bangalore": "Bengaluru",
    "bengaluru": "Bengaluru",
}

_INDIAN_CITY_STATE_MAP: Dict[str, str] = {
    "gurgaon": "Gurugram, Haryana, India",
    "gurugram": "Gurugram, Haryana, India",
    "noida": "Noida, Uttar Pradesh, India",
    "greater noida": "Greater Noida, Uttar Pradesh, India",
    "delhi": "New Delhi, Delhi, India",
    "new delhi": "New Delhi, Delhi, India",
    "delhi ncr": "Delhi NCR, India",
    "ncr": "Delhi NCR, India",
    "faridabad": "Faridabad, Haryana, India",
    "ghaziabad": "Ghaziabad, Uttar Pradesh, India",
    "manesar": "Gurugram, Haryana, India",
    "bengaluru": "Bengaluru, Karnataka, India",
    "bangalore": "Bengaluru, Karnataka, India",
    "mumbai": "Mumbai, Maharashtra, India",
    "navi mumbai": "Navi Mumbai, Maharashtra, India",
    "thane": "Thane, Maharashtra, India",
    "hyderabad": "Hyderabad, Telangana, India",
    "pune": "Pune, Maharashtra, India",
    "chennai": "Chennai, Tamil Nadu, India",
    "chandigarh": "Chandigarh, India",
    "jaipur": "Jaipur, Rajasthan, India",
    "indore": "Indore, Madhya Pradesh, India",
    "kolkata": "Kolkata, West Bengal, India",
    "ahmedabad": "Ahmedabad, Gujarat, India",
    "lucknow": "Lucknow, Uttar Pradesh, India",
    "kochi": "Kochi, Kerala, India",
}

_GENERIC_LOCATION_WORDS = {
    "remote",
    "hybrid",
    "on-site",
    "onsite",
    "work from home",
    "wfh",
    "anywhere",
    "global",
    "worldwide",
    "india",
}

# Global mega-MNCs, Big 4, mass IT outsourcers, and mega-banks excluded when
# the user toggles "Small & Mid-Size Only".
MEGA_MNC_NAMES = {
    "google",
    "alphabet",
    "amazon",
    "aws",
    "microsoft",
    "meta",
    "facebook",
    "apple",
    "netflix",
    "tcs",
    "tata consultancy services",
    "infosys",
    "wipro",
    "accenture",
    "accenture in india",
    "cognizant",
    "deloitte",
    "ey",
    "ernst & young",
    "pwc",
    "kpmg",
    "ibm",
    "oracle",
    "sap",
    "capgemini",
    "hcl",
    "hcltech",
    "tech mahindra",
    "goldman sachs",
    "jpmorgan",
    "jp morgan",
    "j.p. morgan",
    "morgan stanley",
    "barclays",
    "bank of america",
    "citi",
    "citibank",
    "hsbc",
    "wells fargo",
    "uber",
    "salesforce",
    "adobe",
    "walmart",
    "cisco",
    "intel",
    "qualcomm",
    "nvidia",
    "samsung",
    "paypal",
    "american express",
    "amex",
    "mastercard",
    "visa",
    "flipkart",
    "intuit",
    "atlassian",
    "servicenow",
    "vmware",
    "dell",
    "hp",
    "hewlett packard",
    "siemens",
    "bosch",
    "honeywell",
    "airtel",
    "jio",
    "reliance",
    "genpact",
    "dxc",
    "ltimindtree",
    "mphasis",
    "persistent",
    "coforge",
    "birlasoft",
    "ust",
    "united airlines",
    "ford",
    "bain & company",
    "mckinsey",
    "bcg",
    "societe generale",
    "deutsche bank",
    "ubs",
    "credit suisse",
    "nomura",
    "databricks",
    "rubrik",
    "stripe",
    "affirm",
}

_STARTUP_NAME_SET: Optional[set] = None


def _get_startup_name_set() -> set:
    global _STARTUP_NAME_SET
    if _STARTUP_NAME_SET is None:
        try:
            from app.api.startups import FUNDED_STARTUPS_DIRECTORY

            _STARTUP_NAME_SET = {s["name"].strip().lower() for s in FUNDED_STARTUPS_DIRECTORY}
        except Exception:
            _STARTUP_NAME_SET = set()
    return _STARTUP_NAME_SET


def _canonical_area_name(area: str) -> str:
    low = re.sub(r"\s+", " ", (area or "").strip()).lower()
    if low in _CITY_SYNONYMS:
        return _CITY_SYNONYMS[low]
    return area.strip().title()


def _find_matching_clusters(areas: List[str]) -> List[str]:
    matched_clusters = []
    for a in areas:
        low = a.lower().strip()
        for cluster_key, members in METRO_CLUSTERS.items():
            if any(m.lower() == low or low in m.lower() or m.lower() in low for m in members):
                if cluster_key not in matched_clusters:
                    matched_clusters.append(cluster_key)
    return matched_clusters


def parse_user_areas(
    base_location: str = "",
    explicit_areas: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    Dynamically derives primary areas, adjacent commuter areas, and matching tokens
    from the user's explicit selection or saved profile `base_location`.
    """
    raw_items: List[str] = []
    if explicit_areas:
        for item in explicit_areas:
            for part in re.split(r"[,;/|]+", str(item or "")):
                p = part.strip()
                if p:
                    raw_items.append(p)
    elif base_location:
        for part in re.split(r"[,;/|]+", str(base_location)):
            p = part.strip()
            if p:
                raw_items.append(p)

    # Filter out generic non-city modifiers
    cleaned: List[str] = []
    for item in raw_items:
        low = item.lower().strip()
        if low in _GENERIC_LOCATION_WORDS:
            continue
        if len(low) < 2:
            continue
        canon = _canonical_area_name(item)
        if canon.lower() not in {c.lower() for c in cleaned}:
            cleaned.append(canon)

    # Editable starter suggestion only when user has no city saved yet
    used_default = False
    if not cleaned:
        cleaned = ["Gurgaon", "Noida", "Delhi"]
        used_default = True

    clusters = _find_matching_clusters(cleaned)
    primary_lower = {c.lower() for c in cleaned}

    # Include direct synonym equivalents for primary areas (e.g. Gurgaon <-> Gurugram)
    adjacent: List[str] = []
    seen_adj = set()
    for c_key in clusters:
        for member in METRO_CLUSTERS[c_key]:
            m_low = member.lower()
            canon = _canonical_area_name(member)
            if m_low in primary_lower or canon.lower() in primary_lower:
                continue
            if m_low in ("ncr", "delhi ncr", "new delhi", "gurugram", "bangalore"):
                continue
            if canon.lower() not in seen_adj:
                seen_adj.add(canon.lower())
                adjacent.append(canon)

    # Build match token list for primary + adjacent
    primary_tokens = set()
    for p in cleaned:
        p_low = p.lower()
        primary_tokens.add(p_low)
        if p_low in ("gurgaon", "gurugram"):
            primary_tokens.update({"gurgaon", "gurugram"})
        elif p_low in ("delhi", "new delhi"):
            primary_tokens.update({"delhi", "new delhi"})
        elif p_low in ("bengaluru", "bangalore"):
            primary_tokens.update({"bengaluru", "bangalore"})
        elif p_low in ("delhi ncr", "ncr"):
            primary_tokens.update({"delhi ncr", "ncr", "delhi", "new delhi", "noida", "gurgaon", "gurugram", "faridabad", "ghaziabad", "greater noida"})

    adjacent_tokens = set()
    for a in adjacent:
        a_low = a.lower()
        adjacent_tokens.add(a_low)
        if a_low in ("gurgaon", "gurugram"):
            adjacent_tokens.update({"gurgaon", "gurugram"})
        elif a_low in ("delhi", "new delhi"):
            adjacent_tokens.update({"delhi", "new delhi"})
        elif a_low in ("bengaluru", "bangalore"):
            adjacent_tokens.update({"bengaluru", "bangalore"})

    all_tokens = sorted(primary_tokens | adjacent_tokens, key=len, reverse=True)
    primary_tokens_sorted = sorted(primary_tokens, key=len, reverse=True)

    return {
        "primary_areas": cleaned,
        "adjacent_areas": adjacent,
        "clusters": clusters,
        "primary_tokens": primary_tokens_sorted,
        "match_tokens": all_tokens,
        "used_default_suggestion": used_default,
    }


def match_job_to_areas(
    location: str,
    raw_jd: str,
    match_tokens: List[str],
    include_remote: bool = False,
) -> Optional[str]:
    """
    Matches a job to one of the active area tokens using word boundaries.
    Checks explicit location first, then falls back to the opening of the JD
    only when location is blank or generic ("India").
    """
    loc = (location or "").strip()
    loc_low = loc.lower()

    for tok in sorted(match_tokens or [], key=len, reverse=True):
        if not tok:
            continue
        if re.search(r"\b" + re.escape(tok) + r"\b", loc_low):
            return _canonical_area_name(tok)

    if (not loc_low or loc_low in ("india", "remote", "hybrid", "unclear", "multiple locations")) and raw_jd:
        head = raw_jd[:600].lower()
        for tok in sorted(match_tokens or [], key=len, reverse=True):
            if not tok or tok in ("ncr", "omr"):
                continue
            if re.search(r"\b" + re.escape(tok) + r"\b", head):
                return _canonical_area_name(tok)

    if include_remote and "remote" in loc_low:
        loc_info = check_role_location_and_relocation(loc, raw_jd)
        if loc_info["is_india_or_remote"]:
            return "Remote (India)"

    return None


def classify_company_tier(company: str) -> str:
    """
    Classifies a company into:
      - 'mega_mnc'        : global mega-MNCs, Big 4, mass IT outsourcers, mega-banks
      - 'funded_startup'  : curated YC / VC-backed startups in our Startups directory
      - 'small_mid'       : local, small, and mid-size companies (e.g. Ayuta Technologies, Info Edge)
    """
    comp_clean = re.sub(r"\s+", " ", (company or "").strip()).lower()
    if not comp_clean or comp_clean in ("company", "unknown company", "confidential"):
        return "small_mid"

    # Strip common corporate suffixes for exact matching
    comp_base = re.sub(
        r"\b(pvt\.?|private|ltd\.?|limited|inc\.?|llc|corp\.?|corporation|india|technologies|solutions|services)\b",
        "",
        comp_clean,
    )
    comp_base = re.sub(r"\s+", " ", comp_base).strip(" ,.-")

    if comp_clean in MEGA_MNC_NAMES or comp_base in MEGA_MNC_NAMES:
        return "mega_mnc"

    for mnc in MEGA_MNC_NAMES:
        if len(mnc) >= 4 and re.search(r"\b" + re.escape(mnc) + r"\b", comp_clean):
            # Avoid false positive if a small company merely contains e.g. 'intel' inside 'intelligent'
            # (word boundary \b handles that cleanly)
            return "mega_mnc"

    startup_names = _get_startup_name_set()
    if comp_clean in startup_names or comp_base in startup_names:
        return "funded_startup"
    for sn in startup_names:
        if len(sn) >= 4 and re.search(r"\b" + re.escape(sn) + r"\b", comp_clean):
            return "funded_startup"

    return "small_mid"


def detect_source_platform(job: dict) -> str:
    """Infers human-friendly source platform label for badges and filters."""
    src = (job.get("source") or "").lower()
    src_type = (job.get("source_type") or "").lower()
    url = (job.get("official_apply_url") or job.get("url") or "").lower()

    if "himalayas" in src or "himalayas" in src_type or "himalayas.app" in url:
        return "Himalayas"
    if "wellfound" in src or "wellfound" in src_type or "wellfound.com" in url:
        return "Wellfound"
    if "hiring_cafe" in src or "hiring_cafe" in src_type or "hiring.cafe" in url:
        return "Hiring.cafe"
    if "remote_co" in src or "remote_co" in src_type or "remote.co" in url:
        return "Remote.co"
    if "linkedin" in src or "linkedin" in src_type or "linkedin.com" in url:
        return "LinkedIn"
    if "indeed" in src or "indeed" in src_type or "indeed." in url:
        return "Indeed"
    if "glassdoor" in src or "glassdoor" in src_type or "glassdoor." in url:
        return "Glassdoor"
    if "naukri" in src or "naukri" in src_type or "naukri.com" in url:
        return "Naukri"
    if "funded_startup" in src or src_type == "ashby":
        return "Startup ATS"
    if src_type in ("greenhouse", "lever", "smartrecruiters", "workday"):
        return "Direct ATS"
    if "inbox" in src or "whatsapp" in src:
        return "Inbox"
    return "Direct ATS"


def _linkedin_location_query(area: str) -> str:
    low = area.lower().strip()
    if low in _INDIAN_CITY_STATE_MAP:
        return _INDIAN_CITY_STATE_MAP[low]
    return f"{area}, India"


def fetch_linkedin_guest_local_jobs(
    areas: List[str],
    role_keywords: List[str],
    max_per_area: int = 8,
    max_detail_fetches: int = 6,
) -> List[dict]:
    """
    Fetches live entry-level postings from LinkedIn's public guest jobs API
    across up to 3 active user areas (f_E=1,2 = Internship & Entry Level).
    Polite delays + graceful fallback if rate-limited (HTTP 429).
    """
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        )
    }
    kw = (role_keywords[0] if role_keywords else "Software Engineer")
    target_areas = []
    seen_q = set()
    for a in areas:
        if a.lower() in ("delhi ncr", "ncr"):
            continue
        q_loc = _linkedin_location_query(a)
        if q_loc not in seen_q:
            seen_q.add(q_loc)
            target_areas.append((a, q_loc))
        if len(target_areas) >= 3:
            break
    if not target_areas:
        target_areas = [("Gurugram", "Gurugram, Haryana, India")]

    results: List[dict] = []
    seen_urls = set()

    for idx, (area_label, loc_query) in enumerate(target_areas):
        if idx > 0:
            time.sleep(0.9)
        try:
            r = requests.get(
                "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search",
                params={
                    "keywords": kw,
                    "location": loc_query,
                    "f_E": "1,2",
                    "f_TPR": "r1209600",
                    "start": 0,
                },
                headers=headers,
                timeout=(4, 8),
            )
            if r.status_code != 200:
                logger.warning("[LocalDiscovery] LinkedIn returned HTTP %s for %s", r.status_code, loc_query)
                continue
            soup = BeautifulSoup(r.text, "lxml")
            cards = soup.select("li")
            taken = 0
            for c in cards:
                if taken >= max_per_area:
                    break
                title_el = c.select_one("h3.base-search-card__title")
                comp_el = c.select_one("h4.base-search-card__subtitle")
                loc_el = c.select_one("span.job-search-card__location")
                link_el = c.select_one("a.base-card__full-link")
                if not title_el or not comp_el or not link_el or not link_el.has_attr("href"):
                    continue

                title = title_el.get_text(strip=True)
                company = comp_el.get_text(strip=True)
                location = loc_el.get_text(strip=True) if loc_el else area_label
                clean_url = link_el["href"].split("?")[0].strip()
                if not clean_url or clean_url in seen_urls:
                    continue

                ok_title, _ = is_entry_level_eligible(title, "")
                if not ok_title:
                    continue

                seen_urls.add(clean_url)
                id_match = re.search(r"-(\d{6,})(?:/)?$", clean_url)
                job_ext_id = id_match.group(1) if id_match else None

                results.append(
                    {
                        "company": company,
                        "role_title": title,
                        "location": location,
                        "url": clean_url,
                        "official_apply_url": clean_url,
                        "external_job_id": job_ext_id,
                        "raw_jd": f"{title} at {company}\nLocation: {location}\nSource: LinkedIn Jobs (Entry-Level / Early-Career)",
                        "source": "local_linkedin",
                        "source_type": "linkedin",
                        "source_confidence": 0.9,
                    }
                )
                taken += 1
        except Exception as e:
            logger.warning("[LocalDiscovery] LinkedIn search failed for %s: %s", loc_query, e)

    # Enrich up to max_detail_fetches non-MNC candidates with real JD text
    enriched_count = 0
    filtered_results: List[dict] = []
    for item in results:
        if (
            enriched_count < max_detail_fetches
            and item.get("external_job_id")
            and classify_company_tier(item["company"]) != "mega_mnc"
        ):
            enriched_count += 1
            time.sleep(0.5)
            try:
                dr = requests.get(
                    f"https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{item['external_job_id']}",
                    headers=headers,
                    timeout=(3, 5),
                )
                if dr.status_code == 200:
                    dsoup = BeautifulSoup(dr.text, "lxml")
                    desc_el = dsoup.select_one("div.show-more-less-html__markup, div.description__text")
                    if desc_el:
                        jd_text = desc_el.get_text(separator="\n", strip=True)
                        if len(jd_text) > 100:
                            ok_jd, _ = is_entry_level_eligible(item["role_title"], jd_text)
                            if not ok_jd:
                                continue
                            item["raw_jd"] = jd_text[:5000]
            except Exception:
                pass
        filtered_results.append(item)

    return filtered_results


def _parse_portal_result(item: dict, areas: List[str]) -> Optional[dict]:
    url = (item.get("href") or item.get("url") or "").strip()
    raw_title = (item.get("title") or "").strip()
    snippet = (item.get("body") or item.get("snippet") or "").strip()
    if not url or not raw_title:
        return None

    url_low = url.lower()
    if "indeed." in url_low:
        src_type = "indeed"
        src = "local_indeed"
    elif "glassdoor." in url_low:
        src_type = "glassdoor"
        src = "local_glassdoor"
    elif "linkedin.com" in url_low:
        src_type = "linkedin"
        src = "local_linkedin"
    else:
        return None

    # Strip trailing site branding
    cleaned = re.sub(r"\s*[|\-–—]\s*(?:Indeed\.co\.in|Indeed\.com|Indeed|Glassdoor\.co\.in|Glassdoor|LinkedIn).*$", "", raw_title, flags=re.I).strip()
    parts = [p.strip() for p in re.split(r"\s+[|\-–—]\s+", cleaned) if p.strip()]
    role_title = parts[0] if parts else cleaned
    company = "Company"
    location = areas[0] if areas else "India"

    if len(parts) >= 2:
        # Pattern: "Role - Company - City" or "Company hiring Role in City"
        if " hiring " in parts[0].lower():
            h_split = re.split(r"\s+hiring\s+", parts[0], maxsplit=1, flags=re.I)
            company = h_split[0].strip()
            rest = h_split[1].strip()
            in_split = re.split(r"\s+in\s+", rest, maxsplit=1, flags=re.I)
            role_title = in_split[0].strip()
            if len(in_split) > 1:
                location = in_split[1].strip()
        else:
            company = parts[1]
            if len(parts) >= 3:
                location = parts[2]

    # Clean role titles like "Software Engineer Jobs in Noida"
    if re.search(r"\bjobs?\s+in\b", role_title, re.I):
        return None
    if not company or company.lower() == "company":
        return None

    is_valid, _ = is_valid_job_posting(role_title, url, company)
    if not is_valid:
        return None

    ok_elig, _ = is_entry_level_eligible(role_title, snippet)
    if not ok_elig:
        return None

    return {
        "company": company,
        "role_title": role_title,
        "location": location,
        "url": url,
        "official_apply_url": url,
        "raw_jd": f"{role_title} at {company}\nLocation: {location}\n\n{snippet}".strip(),
        "source": src,
        "source_type": src_type,
        "source_confidence": 0.78,
    }


def fetch_portal_web_local_jobs(
    areas: List[str],
    role_keywords: List[str],
    max_results: int = 12,
) -> List[dict]:
    """
    Discovers small/mid-size company listings on Indeed, Glassdoor, and LinkedIn
    via resilient web search for the user's exact active areas.
    """
    area_clause = " OR ".join(f'"{a}"' for a in areas[:3] if a.lower() not in ("delhi ncr", "ncr")) or '"Gurgaon" OR "Noida" OR "Delhi"'
    role_clause = " OR ".join(f'"{r}"' for r in (role_keywords[:2] if role_keywords else ["Software Engineer", "Python Developer"]))

    queries = [
        f'({role_clause}) ({area_clause}) ("0-2 years" OR "fresher" OR "entry level" OR "intern") site:in.indeed.com/viewjob',
        f'({role_clause}) ({area_clause}) ("0-2" OR "fresher" OR "junior" OR "associate") site:glassdoor.co.in/job-listing',
        f'({role_clause}) ({area_clause}) ("fresher" OR "0-1" OR "0-2") site:linkedin.com/jobs/view',
    ]

    discovered: List[dict] = []
    seen_urls = set()
    for q in queries:
        try:
            hits = perform_resilient_search(q, max_results=max(4, max_results // 2)) or []
            for h in hits:
                parsed = _parse_portal_result(h, areas)
                if not parsed:
                    continue
                if parsed["url"] in seen_urls:
                    continue
                seen_urls.add(parsed["url"])
                discovered.append(parsed)
                if len(discovered) >= max_results:
                    return discovered
        except Exception as e:
            logger.warning("[LocalDiscovery] Portal search failed for query '%s': %s", q, e)

    return discovered


def build_local_portal_links(areas: List[str], primary_role: str = "Software Engineer") -> List[dict]:
    """Generates dynamic, URL-encoded search links for high-response boards & local portals."""
    from app.services.high_response_boards import build_high_response_board_links

    clean_areas = [a for a in areas if a.lower() not in ("delhi ncr", "ncr")][:3]
    primary_area = clean_areas[0] if clean_areas else "Gurugram"
    joined_areas = " ".join(clean_areas) if clean_areas else "Gurgaon Noida Delhi"
    role = (primary_role or "Software Engineer").strip()

    slug_role = re.sub(r"[^a-z0-9]+", "-", role.lower()).strip("-") or "software-engineer"
    slug_city = re.sub(r"[^a-z0-9]+", "-", primary_area.lower()).strip("-") or "gurgaon"

    high_response = [
        {"platform": b["platform"], "label": b["label"], "url": b["url"]}
        for b in build_high_response_board_links([role], clean_areas or [primary_area])
    ]

    local_portals = [
        {
            "platform": "Indeed",
            "label": f"Indeed · {primary_area} (Entry-Level)",
            "url": f"https://in.indeed.com/jobs?q={quote_plus(role + ' fresher OR 0-2 years')}&l={quote_plus(joined_areas)}&fromage=14",
        },
        {
            "platform": "LinkedIn",
            "label": f"LinkedIn · {primary_area} (0–2 yrs)",
            "url": f"https://www.linkedin.com/jobs/search/?keywords={quote_plus(role)}&location={quote_plus(_linkedin_location_query(primary_area))}&f_E=1%2C2&f_TPR=r604800",
        },
        {
            "platform": "Glassdoor",
            "label": f"Glassdoor · {primary_area} (Fresher)",
            "url": f"https://www.glassdoor.co.in/Job/jobs.htm?sc.keyword={quote_plus(role + ' ' + primary_area)}&fromAge=14",
        },
        {
            "platform": "Naukri",
            "label": f"Naukri · {joined_areas} (0–2 yrs)",
            "url": f"https://www.naukri.com/{slug_role}-jobs-in-{slug_city}?experience=0",
        },
    ]

    return high_response + local_portals


def fetch_all_local_sources(areas: List[str], role_keywords: List[str]) -> List[dict]:
    """Runs LinkedIn guest search and Indeed/Glassdoor/LinkedIn web search in parallel."""
    combined: List[dict] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        fut_li = executor.submit(fetch_linkedin_guest_local_jobs, areas, role_keywords)
        fut_web = executor.submit(fetch_portal_web_local_jobs, areas, role_keywords)
        for fut in (fut_li, fut_web):
            try:
                combined.extend(fut.result() or [])
            except Exception as e:
                logger.warning("[LocalDiscovery] Source worker error: %s", e)
    return combined
