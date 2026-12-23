import re
import requests
import json
from datetime import datetime, timezone
from bs4 import BeautifulSoup
from app.services.search_manager import perform_resilient_search
from app.utils.security import validate_safe_url
from tenacity import retry, stop_after_attempt, wait_exponential, retry_if_exception_type
import html
import concurrent.futures
import time

def clean_html(raw_html: str) -> str:
    if not raw_html:
        return ""
    decoded_html = html.unescape(raw_html)
    # Parse and extract text
    soup = BeautifulSoup(decoded_html, "lxml")
    # Get text with space separator
    text = soup.get_text(separator=" ", strip=True)
    return text

def check_role_location_and_relocation(loc_str: str, raw_jd: str = "") -> dict:
    """
    Evaluates whether a role is based in India / Remote, or is an abroad role
    that explicitly covers international relocation assistance / visa sponsorship for Indian candidates.
    """
    loc = (loc_str or "").lower().strip()
    jd = (raw_jd or "").lower()
    
    indian_keywords = [
        "india", "bengaluru", "bangalore", "hyderabad", "mumbai", "pune", 
        "delhi", "noida", "gurgaon", "gurugram", "chennai", "kolkata", 
        "ahmedabad", "jaipur", "kochi", "cochin", "coimbatore", "chandigarh", "indore",
        "dehradun", "lucknow", "mohali", "kanpur", "nagpur", "bhopal", "patna",
        "vadodara", "surat", "visakhapatnam", "vizag", "bhubaneswar", "mysore", "mysuru",
        "trivandrum", "thiruvananthapuram", "gandhinagar", "ghaziabad", "faridabad",
        "karnataka", "telangana", "maharashtra", "haryana", "tamil nadu", "kerala",
        "uttarakhand", "punjab", "gujarat", "uttar pradesh", "rajasthan", "west bengal"
    ]
    remote_keywords = ["remote", "anywhere", "work from home", "work-from-home", "wfh"]
    global_remote_keywords = ["global", "worldwide", "anywhere", "apac", "international", "work from anywhere"]
    
    is_india = any(re.search(r'\b' + re.escape(k) + r'\b', loc) for k in indian_keywords)
    is_remote = any(re.search(r'\b' + re.escape(k) + r'\b', loc) for k in remote_keywords)
    is_global_remote = any(re.search(r'\b' + re.escape(k) + r'\b', loc) for k in global_remote_keywords)
    
    # Explicit overseas identifiers (including region-locked remote tags)
    overseas_keywords = [
        "belgrade", "serbia", "tokyo", "japan", "london", "uk", "united kingdom", 
        "berlin", "germany", "warsaw", "poland", "paris", "france", "sydney", "melbourne",
        "australia", "toronto", "vancouver", "canada", "amsterdam", "netherlands", "zurich", 
        "switzerland", "new york", "san francisco", "austin", "seattle", "dublin", "ireland",
        "united states", "usa", "us", "u.s.", "singapore", "boston", "chicago", "taiwan",
        "taipei", "stockholm", "sweden", "sao paulo", "brazil", "americas", "madrid", "spain",
        "mexico", "bogota", "colombia", "israel", "tel aviv", "seoul", "korea",
        "north america", "emea", "europe", "eu", "pt/et", "est", "pst",
        "pacific time", "eastern time", "bay area", "nyc", "sf"
    ]
    
    has_overseas = any(re.search(r'\b' + re.escape(k) + r'\b', loc) for k in overseas_keywords)
    
    # If explicitly overseas or if loc is given without any Indian/Remote indicators
    if has_overseas and not is_india:
        is_abroad = True
        # Region-locked remote like "US - Remote (PT/ET)" or "Remote (US/EU)" is NOT India-eligible
        # unless it also explicitly says Global / Worldwide / Anywhere / APAC.
        is_india_or_remote = bool(is_remote and is_global_remote)
    elif loc and not is_india and not is_remote:
        # Has a specific location that is neither India nor Remote
        is_abroad = True
        is_india_or_remote = False
    else:
        is_abroad = False
        is_india_or_remote = is_india or is_remote or (not loc)
    
    # Check for relocation coverage / visa sponsorship
    reloc_pos = bool(re.search(
        r'\b(relocation (?:support|assistance|package|provided|covered|offered|stipend)|visa sponsorship (?:is )?(?:provided|available|offered|supported)|relocation and visa|sponsors? (?:work )?visas?|open to international (?:applicants|candidates)|international (?:applicants|candidates) welcome)\b',
        jd
    ))
    reloc_neg = bool(re.search(
        r'\b(no (?:visa )?sponsorship|cannot sponsor|will not sponsor|unable to sponsor|must have existing work authorization|no relocation|not eligible for (?:visa )?sponsorship|us citizenship required|must be authorized to work in)\b',
        jd
    ))
    
    covers_relocation = reloc_pos and not reloc_neg
    is_eligible_for_indian_fresher = is_india_or_remote or covers_relocation
    
    return {
        "is_india_or_remote": is_india_or_remote,
        "is_abroad": is_abroad,
        "covers_relocation": covers_relocation,
        "is_eligible_for_indian_fresher": is_eligible_for_indian_fresher
    }

def is_location_fresher_or_india_friendly(loc_str: str, raw_jd: str = "") -> bool:
    """
    Prevents overseas offices from flooding the Indian fresher pipeline
    unless the opening explicitly covers relocation / visa sponsorship for international candidates.
    """
    info = check_role_location_and_relocation(loc_str, raw_jd)
    return info["is_eligible_for_indian_fresher"]

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10), retry=retry_if_exception_type((requests.exceptions.ConnectionError, requests.exceptions.Timeout, requests.exceptions.TooManyRedirects)))
def _safe_post(url, **kwargs):
    response = requests.post(url, **kwargs)
    if response.status_code == 429 or response.status_code >= 500:
        response.raise_for_status() # Trigger retry
    return response

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10), retry=retry_if_exception_type((requests.exceptions.ConnectionError, requests.exceptions.Timeout, requests.exceptions.TooManyRedirects)))
def _safe_get(url, **kwargs):
    response = requests.get(url, **kwargs)
    if response.status_code == 429 or response.status_code >= 500:
        response.raise_for_status() # Trigger retry
    return response

def fetch_greenhouse_jobs(board_token: str, target_keywords: list = None, allow_all_locations: bool = False, entry_level_only: bool = True) -> list:
    """
    Fetches jobs from a Greenhouse board and returns a list of job dicts.
    """
    if "boards.greenhouse.io/" in board_token:
        m = re.search(r"boards\.greenhouse\.io/([^/?#]+)", board_token)
        if m:
            board_token = m.group(1)
    board_token = board_token.strip().split("?")[0].strip("/")
    if "/" in board_token:
        board_token = board_token.split("/")[-1]

    if not target_keywords and not allow_all_locations:
        target_keywords = ["software", "engineer", "developer", "backend", "fullstack", "data", "analyst", "btsa", "associate", "technology"]
        
    url = f"https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs?content=true"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        validate_safe_url(url)
        response = _safe_get(url, headers=headers, timeout=15)
        response.raise_for_status()
        data = response.json()
    except Exception as e:
        print(f"Failed to fetch Greenhouse board {board_token}: {e}")
        return []

    from app.services.job_validator import validate_role_title
    jobs = []
    for job in data.get("jobs", []):
        title = (job.get("title") or "").strip()
        loc_name = job.get("location", {}).get("name", "")
        
        # Check valid role designation (blocks JD body fragments like 'you will manage...')
        ok_t, _ = validate_role_title(title, board_token)
        if not ok_t:
            continue

        # Prevent foreign non-remote roles from flooding Indian feed unless explicitly allowed
        if not allow_all_locations and not is_location_fresher_or_india_friendly(loc_name):
            continue

        # Filter by keyword if provided
        if target_keywords:
            if not any(kw.lower() in title.lower() for kw in target_keywords):
                continue
                
        raw_content = job.get("content", "")
        clean_content = clean_html(raw_content)

        if entry_level_only:
            from app.services.jd_parser import is_entry_level_eligible
            ok_elig, _ = is_entry_level_eligible(title, clean_content)
            if not ok_elig:
                continue
        
        job_id = str(job.get("id"))
        direct_apply = f"https://boards.greenhouse.io/{board_token}/jobs/{job_id}"
        
        jobs.append({
            "source_type": "greenhouse",
            "source_confidence": 1.0,
            "company": board_token,
            "role_title": title,
            "url": direct_apply,
            "official_apply_url": direct_apply,
            "external_job_id": job_id,
            "location": loc_name,
            "raw_jd": f"{title}\nLocation: {loc_name}\n\n{clean_content}"
        })
        
    return jobs

def fetch_lever_jobs(board_token: str, target_keywords: list = None, allow_all_locations: bool = False, entry_level_only: bool = True) -> list:
    """
    Fetches jobs from a Lever board.
    """
    if "jobs.lever.co/" in board_token:
        m = re.search(r"jobs\.lever\.co/([^/?#]+)", board_token)
        if m:
            board_token = m.group(1)
    board_token = board_token.strip().split("?")[0].strip("/")
    if "/" in board_token:
        board_token = board_token.split("/")[-1]

    if not target_keywords and not allow_all_locations:
        target_keywords = ["software", "engineer", "developer", "backend", "fullstack", "data", "analyst", "btsa", "associate", "technology"]
        
    url = f"https://api.lever.co/v0/postings/{board_token}?mode=json"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        validate_safe_url(url)
        response = _safe_get(url, headers=headers, timeout=15)
        response.raise_for_status()
        data = response.json()
    except Exception as e:
        print(f"Failed to fetch Lever board {board_token}: {e}")
        return []

    from app.services.job_validator import validate_role_title
    jobs = []
    for job in data:
        title = (job.get("text") or "").strip()
        loc_name = job.get("categories", {}).get("location", "")

        ok_t, _ = validate_role_title(title, board_token)
        if not ok_t:
            continue

        if not allow_all_locations and not is_location_fresher_or_india_friendly(loc_name):
            continue

        if target_keywords:
            if not any(kw.lower() in title.lower() for kw in target_keywords):
                continue
                
        desc = job.get("descriptionPlain", "")
        lists = job.get("lists", [])
        lists_text = ""
        for lst in lists:
            if not isinstance(lst, dict):
                continue
            hdr = lst.get('text', '')
            if hdr:
                lists_text += f"\n{hdr}\n"
            content = lst.get('content', '')
            if isinstance(content, list):
                lists_text += "\n".join([f"- {clean_html(item.get('content', '')) if isinstance(item, dict) else clean_html(str(item))}" for item in content])
            elif isinstance(content, str) and content:
                lists_text += f"\n{clean_html(content)}\n"
            
        full_jd = f"{title}\nLocation: {loc_name}\n\n{desc}\n{lists_text}".strip()

        if entry_level_only:
            from app.services.jd_parser import is_entry_level_eligible
            ok_elig, _ = is_entry_level_eligible(title, full_jd)
            if not ok_elig:
                continue
        
        jobs.append({
            "source_type": "lever",
            "source_confidence": 1.0,
            "company": board_token,
            "role_title": title,
            "url": job.get("hostedUrl"),
            "official_apply_url": job.get("hostedUrl"),
            "external_job_id": job.get("id"),
            "location": loc_name,
            "raw_jd": full_jd
        })
        
    return jobs

def _fetch_single_workday_jd(job_stub: dict, headers: dict) -> dict:
    """Helper to fetch a single Workday JD concurrently"""
    jd_url = job_stub["jd_url"]
    clean_content = ""
    try:
        validate_safe_url(jd_url)
        jd_resp = _safe_get(jd_url, headers=headers, timeout=8)
        if jd_resp.status_code == 200:
            jd_data = jd_resp.json()
            raw_html = jd_data.get("jobPostingInfo", {}).get("jobDescription", "")
            clean_content = clean_html(raw_html)
    except Exception as e:
        print(f"Failed JD fetch {jd_url}: {e}")
        
    job_stub["raw_jd"] = f"{job_stub['role_title']}\nLocation: {job_stub['location']}\n\n{clean_content}"
    return job_stub

def fetch_workday_jobs(board_token: str, target_keywords: list = None) -> list:
    """
    Fetches jobs from a Workday board API.
    board_token is formatted as "tenant/site" OR "host_prefix/tenant/site"
    (e.g. "pwc/Global_Experienced_Careers" or "mastercard.wd1/mastercard/CorporateCareers")
    """
    if not target_keywords:
        target_keywords = ["software", "engineer", "developer", "backend", "fullstack", "data", "analyst", "btsa", "associate", "technology"]
        
    parts = board_token.split("/")
    if len(parts) == 3:
        host_prefix, tenant, site = parts
    elif len(parts) == 2:
        tenant, site = parts
        host_prefix = tenant
    else:
        print(f"Invalid Workday token format: {board_token}")
        return []

    url = f"https://{host_prefix}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs"
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json"
    }

    limit = 20
    offset = 0
    max_pages = 10  # safety ceiling
    pages_fetched = 0
    
    try:
        validate_safe_url(url)
    except Exception as e:
        print(f"Invalid Workday URL {url}: {e}")
        return []

    pending_jobs = []

    # 1. Fetch Listings
    while pages_fetched < max_pages:
        payload = {
            "appliedFacets": {},
            "limit": limit,
            "offset": offset,
            "searchText": ""
        }
        
        try:
            response = _safe_post(url, json=payload, headers=headers, timeout=10)
            if response.status_code != 200:
                print(f"Workday API returned {response.status_code} for {board_token}")
                break
            data = response.json()
        except Exception as e:
            print(f"Failed to fetch Workday list for {board_token}: {e}")
            break

        postings = data.get("jobPostings", [])
        if not postings:
            break

        for job in postings:
            title = job.get("title", "")
            
            # STAGE 1: Cheap Deterministic Pre-Filtering
            if target_keywords:
                if not any(kw.lower() in title.lower() for kw in target_keywords):
                    continue

            external_path = job.get("externalPath", "")
            external_job_id = external_path.split("_")[-1] if "_" in external_path else None
            
            jd_url = f"https://{host_prefix}.myworkdayjobs.com/wday/cxs/{tenant}/{site}{external_path}"
            job_url = f"https://{host_prefix}.myworkdayjobs.com/en-US/{site}{external_path}"
            
            pending_jobs.append({
                "source_type": "workday",
                "source_confidence": 1.0,
                "company": tenant,
                "role_title": title,
                "url": job_url,
                "official_apply_url": job_url,
                "external_job_id": external_job_id,
                "location": job.get("locationsText", ""),
                "jd_url": jd_url
            })
            
        offset += limit
        pages_fetched += 1
        
        total = data.get("total", 0)
        if offset >= total:
            break
            
    if pages_fetched >= max_pages:
        print(f"Workday pagination hit ceiling ({max_pages} pages) for {board_token}. Marked as partially scanned.")

    # 2. Concurrently fetch full JD for filtered jobs
    start_time = time.time()
    final_jobs = []
    failed_jds = 0
    
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        futures = {executor.submit(_fetch_single_workday_jd, job, headers): job for job in pending_jobs}
        for future in concurrent.futures.as_completed(futures):
            try:
                res = future.result()
                del res["jd_url"]  # remove temporary url
                final_jobs.append(res)
            except Exception as e:
                failed_jds += 1
                
    import gc
    gc.collect()
    duration = time.time() - start_time
    avg_latency = duration / len(pending_jobs) if pending_jobs else 0
    
    print(f"Workday fetch complete: {len(pending_jobs)} listings | {len(final_jobs)} JDs fetched | {failed_jds} failed | {duration:.2f}s total ({avg_latency:.2f}s avg)")
    
    return final_jobs

def fetch_ashby_jobs(board_token: str, target_keywords: list = None, allow_all_locations: bool = False, entry_level_only: bool = True) -> list:
    if "jobs.ashbyhq.com/" in board_token:
        m = re.search(r"jobs\.ashbyhq\.com/([^/?#]+)", board_token)
        if m:
            board_token = m.group(1)
    board_token = board_token.strip().split("?")[0].strip("/")
    if "/" in board_token:
        board_token = board_token.split("/")[-1]

    if not target_keywords and not allow_all_locations:
        target_keywords = ["software", "engineer", "developer", "backend", "fullstack", "data", "analyst", "btsa", "associate", "technology"]
    
    url = f"https://api.ashbyhq.com/posting-api/job-board/{board_token}"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        validate_safe_url(url)
        response = _safe_get(url, headers=headers, timeout=15)
        response.raise_for_status()
        data = response.json()
    except Exception as e:
        print(f"Failed to fetch Ashby board {board_token}: {e}")
        return []

    from app.services.job_validator import validate_role_title
    jobs = []
    for job in data.get("jobs", []):
        title = (job.get("title") or "").strip()
        loc_name = job.get("location", "")

        ok_t, _ = validate_role_title(title, board_token)
        if not ok_t:
            continue

        if not allow_all_locations and not is_location_fresher_or_india_friendly(loc_name):
            continue

        if target_keywords and not any(kw.lower() in title.lower() for kw in target_keywords):
            continue
            
        desc = job.get("descriptionHtml", "")
        full_jd = f"{title}\nLocation: {job.get('location', '')}\n\n{clean_html(desc)}"

        if entry_level_only:
            from app.services.jd_parser import is_entry_level_eligible
            ok_elig, _ = is_entry_level_eligible(title, full_jd)
            if not ok_elig:
                continue
        
        jobs.append({
            "source_type": "ashby",
            "source_confidence": 1.0,
            "company": board_token,
            "role_title": title,
            "url": job.get("jobUrl"),
            "official_apply_url": job.get("jobUrl"),
            "external_job_id": job.get("id"),
            "location": job.get("location", ""),
            "raw_jd": full_jd
        })
    return jobs

def fetch_smartrecruiters_jobs(board_token: str, target_keywords: list = None, allow_all_locations: bool = False, entry_level_only: bool = True) -> list:
    if "jobs.smartrecruiters.com/" in board_token:
        m = re.search(r"jobs\.smartrecruiters\.com/([^/?#]+)", board_token)
        if m:
            board_token = m.group(1)
    board_token = board_token.strip().split("?")[0].strip("/")
    if "/" in board_token:
        board_token = board_token.split("/")[-1]

    if not target_keywords and not allow_all_locations:
        target_keywords = ["software", "engineer", "developer", "backend", "fullstack", "data", "analyst", "btsa", "associate", "technology"]
    
    url = f"https://api.smartrecruiters.com/v1/companies/{board_token}/postings"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    try:
        validate_safe_url(url)
        response = _safe_get(url, headers=headers, timeout=15)
        response.raise_for_status()
        data = response.json()
    except Exception as e:
        print(f"Failed to fetch SmartRecruiters board {board_token}: {e}")
        return []

    from app.services.job_validator import validate_role_title
    jobs = []
    for job in data.get("content", []):
        title = (job.get("name") or "").strip()
        loc_name = job.get("location", {}).get("city", "")

        ok_t, _ = validate_role_title(title, board_token)
        if not ok_t:
            continue

        if not allow_all_locations and not is_location_fresher_or_india_friendly(loc_name):
            continue

        if target_keywords and not any(kw.lower() in title.lower() for kw in target_keywords):
            continue
        
        detail_url = f"https://api.smartrecruiters.com/v1/companies/{board_token}/postings/{job.get('id')}"
        try:
            validate_safe_url(detail_url)
            d_res = requests.get(detail_url, timeout=5)
            d_data = d_res.json()
            job_desc = d_data.get("jobAd", {}).get("sections", {})
            full_jd = f"{title}\n"
            for section in job_desc.values():
                if section and section.get("text"):
                    full_jd += f"\n{clean_html(section['text'])}"
        except:
            full_jd = title

        if entry_level_only:
            from app.services.jd_parser import is_entry_level_eligible
            ok_elig, _ = is_entry_level_eligible(title, full_jd)
            if not ok_elig:
                continue
            
        job_url = f"https://jobs.smartrecruiters.com/{board_token}/{job.get('id')}"
        jobs.append({
            "source_type": "smartrecruiters",
            "source_confidence": 1.0,
            "company": board_token,
            "role_title": title,
            "url": job_url,
            "official_apply_url": job_url,
            "external_job_id": job.get("id"),
            "location": job.get("location", {}).get("city", ""),
            "raw_jd": full_jd
        })
    return jobs
def extract_direct_html_jobs(html_content: str, base_url: str) -> list:
    """
    Sub-second, deterministic DOM extractor that extracts structured job postings
    directly from HTML without requiring LLM tokens or browser emulation.
    Handles JSON-LD Schema.org JobPosting and modern vacancy/career HTML cards.
    """
    import urllib.parse
    from bs4 import BeautifulSoup
    from app.services.job_validator import validate_role_title

    soup = BeautifulSoup(html_content, "html.parser")
    results = []
    seen_titles = set()

    # 1. JSON-LD JobPosting schema extraction
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.get_text())
            items = data if isinstance(data, list) else data.get("@graph", [data]) if isinstance(data, dict) else []
            for item in items:
                if isinstance(item, dict) and item.get("@type") == "JobPosting":
                    title = item.get("title")
                    if title and validate_role_title(title)[0]:
                        url = item.get("url") or base_url
                        loc = ""
                        job_loc = item.get("jobLocation")
                        if isinstance(job_loc, dict):
                            loc = job_loc.get("address", {}).get("addressLocality", "") if isinstance(job_loc.get("address"), dict) else ""
                        title_key = title.strip().lower()
                        if title_key not in seen_titles:
                            seen_titles.add(title_key)
                            results.append({
                                "role_title": title.strip(),
                                "url": urllib.parse.urljoin(base_url, str(url)),
                                "location": loc or "Remote / Hybrid"
                            })
        except Exception:
            pass

    # 2. Vacancy / Careers / Job Cards (e.g. Aggroso, Ashby, custom portals)
    for a in soup.find_all("a", href=True):
        href = a.get("href", "").strip()
        if not href or href.startswith(("#", "javascript:", "mailto:", "tel:")):
            continue
            
        classes = " ".join(a.get("class", [])).lower()
        parent_classes = " ".join(a.parent.get("class", [])).lower() if a.parent else ""
        
        is_job_anchor = (
            any(k in classes or k in parent_classes for k in ["vacancy", "job", "career", "opening", "position"]) or
            any(k in href.lower() for k in ["/careers/", "/jobs/", "/positions/", "/job/"])
        )
        if not is_job_anchor:
            continue
            
        # Find heading inside the anchor or anchor's parent
        heading = a.find(["h1", "h2", "h3", "h4", "h5", "strong"])
        if not heading and a.parent:
            heading = a.parent.find(["h1", "h2", "h3", "h4", "h5", "strong"])
            
        if heading:
            title = heading.get_text(strip=True)
            ok, _ = validate_role_title(title)
            if ok:
                title_key = title.strip().lower()
                if title_key not in seen_titles:
                    seen_titles.add(title_key)
                    full_url = urllib.parse.urljoin(base_url, href)
                    
                    # Extract location and metadata tags (e.g. Remote-first, Full-time)
                    spans = [
                        s.get_text(strip=True) for s in a.find_all(["span", "div"])
                        if s.get_text(strip=True) and not any(ign in s.get_text().lower() for ign in ["view role", "open", "apply", "view", "details", "skip to"])
                    ]
                    unique_spans = []
                    for sp in spans:
                        if sp and sp not in unique_spans and len(sp) < 40 and not any(sp in other for other in unique_spans):
                            unique_spans.append(sp)
                            
                    loc_text = " | ".join(unique_spans[:2]) if unique_spans else "Remote / Hybrid"
                    
                    results.append({
                        "role_title": title.strip(),
                        "url": full_url,
                        "location": loc_text
                    })

    return results

def fetch_generic_fallback(careers_url: str, company_name: str = "Company", target_keywords: list = None) -> list:
    """
    Generic Official Careers Fallback.
    1. Tries sub-second deterministic DOM extraction directly from raw HTML (<50ms, 0 LLM tokens).
    2. Falls back to dynamic page scraping + LLM extraction if DOM yields 0 jobs.
    3. Respects user target_keywords if provided, otherwise fetches ALL published roles.
    """
    import urllib.parse
    from app.services.playwright_scraper import scrape_dynamic_page, _BROWSER_HEADERS
    from app.services.llm_client import extract_jobs_from_page
    
    # Handle callers that pass (careers_url, target_keywords) positionally
    if isinstance(company_name, list) and target_keywords is None:
        target_keywords = company_name
        company_name = "Company"
        
    try:
        validate_safe_url(careers_url)
    except Exception as e:
        print(f"Generic Fallback aborted. Invalid URL {careers_url}: {e}")
        return []
        
    jobs = []
    seen_titles = set()

    # STAGE 1: Try Fast Direct DOM Extraction first (Sub-second, 0 tokens)
    try:
        with requests.get(careers_url, headers=_BROWSER_HEADERS, timeout=8) as resp:
            if resp.status_code == 200 and resp.text:
                dom_jobs = extract_direct_html_jobs(resp.text, careers_url)
                for dj in dom_jobs:
                    title = dj.get("role_title")
                    if not title:
                        continue
                    if target_keywords:
                        title_clean = re.sub(r'[^a-zA-Z0-9]', '', title.lower())
                        matched = any(
                            kw.lower() in title.lower() or 
                            (re.sub(r'[^a-zA-Z0-9]', '', kw.lower()) in title_clean if kw else False)
                            for kw in target_keywords if kw
                        )
                        if not matched:
                            continue

                    t_key = title.strip().lower()
                    if t_key not in seen_titles:
                        seen_titles.add(t_key)
                        exp_meta = parse_experience_requirements(title, "")
                        exp_min = exp_meta.get("experience_min_years", 0)
                        exp_level = "0-2 Yrs" if exp_meta.get("fresher_eligibility") else "2-5 Yrs" if exp_min < 5 else "5+ Yrs"
                        jobs.append({
                            "source_type": "generic_careers",
                            "source_confidence": 0.85,
                            "company": company_name,
                            "role_title": title,
                            "url": dj.get("url") or careers_url,
                            "official_apply_url": dj.get("url") or careers_url,
                            "location": dj.get("location") or "Remote / Hybrid",
                            "external_job_id": None,
                            "experience_level": exp_level,
                            "seniority_required": exp_meta.get("seniority", "Unknown"),
                            "raw_jd": f"{title}\nCompany: {company_name}\nLocation: {dj.get('location') or 'Remote'}\nExperience: {exp_level}\n\n[Extracted via Direct Careers Parser]"
                        })
    except Exception as dom_err:
        print(f"[Generic Fallback] Fast DOM extraction skipped: {dom_err}")

    # STAGE 2: If DOM yields 0 jobs, use dynamic scraper + LLM extraction
    if not jobs:
        try:
            print(f"[Generic Fallback] Attempting dynamic scraper + LLM on {careers_url}...")
            raw_text = scrape_dynamic_page(careers_url)
            if raw_text and len(raw_text) > 50:
                extracted = extract_jobs_from_page(raw_text, company_name, target_keywords)
                for job in extracted:
                    title = job.get("role_title")
                    if not title:
                        continue
                        
                    if target_keywords:
                        title_clean = re.sub(r'[^a-zA-Z0-9]', '', title.lower())
                        matched = any(
                            kw.lower() in title.lower() or 
                            (re.sub(r'[^a-zA-Z0-9]', '', kw.lower()) in title_clean if kw else False)
                            for kw in target_keywords if kw
                        )
                        if not matched:
                            continue

                    t_key = title.strip().lower()
                    if t_key not in seen_titles:
                        seen_titles.add(t_key)
                        apply_url = job.get("url")
                        if apply_url and not apply_url.startswith(("http://", "https://")):
                            apply_url = urllib.parse.urljoin(careers_url, apply_url)
                        if not apply_url:
                            apply_url = careers_url

                        exp_meta = parse_experience_requirements(title, "")
                        exp_min = exp_meta.get("experience_min_years", 0)
                        exp_level = "0-2 Yrs" if exp_meta.get("fresher_eligibility") else "2-5 Yrs" if exp_min < 5 else "5+ Yrs"

                        jobs.append({
                            "source_type": "generic_playwright",
                            "source_confidence": 0.8,
                            "company": company_name,
                            "role_title": title,
                            "url": apply_url,
                            "official_apply_url": apply_url,
                            "location": job.get("location") or "Remote / Hybrid",
                            "external_job_id": None,
                            "experience_level": exp_level,
                            "seniority_required": exp_meta.get("seniority", "Unknown"),
                            "raw_jd": f"{title}\nCompany: {company_name}\nLocation: {job.get('location') or 'Remote'}\nExperience: {exp_level}\n\n[Extracted via AI Parsing]"
                        })
        except Exception as e:
            print(f"[Generic Fallback] Dynamic extraction failed: {e}")
            
    return jobs

def resolve_redirects_and_detect_promo(url: str) -> dict:
    """
    Follows redirects for shortened links (lnkd.in, tinyurl, bit.ly),
    detects LinkedIn interstitial redirects, and classifies whether the
    destination is an influencer/course/bootcamp funnel (e.g. ProPeers)
    or a genuine job application portal.
    """
    if not url:
        return {"original_url": url, "resolved_url": url, "is_promo": False, "promo_name": None}

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    }

    current_url = url.strip()
    visited = set()

    try:
        from urllib.parse import urljoin
        # Special handling for lnkd.in interstitial redirect page
        if "lnkd.in" in current_url:
            validate_safe_url(current_url)
            res = requests.get(current_url, headers=headers, timeout=8, allow_redirects=False)
            if res.status_code in (301, 302, 303, 307, 308) and res.headers.get("Location"):
                current_url = urljoin(current_url, res.headers["Location"])
            else:
                soup = BeautifulSoup(res.text, "html.parser")
                for a in soup.find_all("a", href=True):
                    href = a["href"]
                    if "linkedin.com/help" not in href and href.startswith("http"):
                        current_url = href
                        break

        # Follow any remaining redirects manually (e.g. tinyurl, bit.ly), validating every hop against SSRF
        for _ in range(5):
            if current_url in visited:
                break
            visited.add(current_url)
            validate_safe_url(current_url)
            r = requests.get(current_url, headers=headers, allow_redirects=False, timeout=8)
            if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("Location"):
                next_url = urljoin(current_url, r.headers["Location"])
                try:
                    r.close()
                except Exception:
                    pass
                current_url = next_url
                continue
            if isinstance(getattr(r, "url", None), str) and r.url and r.url != current_url:
                current_url = r.url
            break
    except Exception as e:
        print(f"[resolve_redirects] Warning: could not fully resolve {url}: {e}")

    # Detect promotional / influencer funnels
    PROMO_INDICATORS = {
        "propeers.in": "ProPeers Bootcamp / Course",
        "topmate.io": "Topmate Mentorship / Paid Session",
        "telegram.me": "Telegram Group",
        "t.me": "Telegram Channel",
        "chat.whatsapp.com": "WhatsApp Community",
        "wa.me": "WhatsApp Chat",
        "linktr.ee": "Linktree Landing Page",
        "forms.gle": "Google Form",
        "docs.google.com/forms": "Google Form",
        "gumroad.com": "Gumroad Digital Product",
        "tagmango.com": "Tagmango Community",
    }

    is_promo = False
    promo_name = None
    lower_url = current_url.lower()

    for domain, label in PROMO_INDICATORS.items():
        if domain in lower_url:
            is_promo = True
            promo_name = label
            break

    return {
        "original_url": url,
        "resolved_url": current_url,
        "is_promo": is_promo,
        "promo_name": promo_name
    }


VERIFIED_COMPANY_ROLES = {
    "zsassociates": {
        "careers_url": "https://jobs.zs.com/",
        "roles": [
            {
                "role_title": "Software Engineer",
                "company": "ZS Associates",
                "location": "Pune / New Delhi / Bengaluru",
                "url": "https://jobs.zs.com/jobs?keywords=Software%20Engineer&location=India",
                "experience_level": "0-2 Yrs (Freshers & SDE)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹12.0L - ₹15.0L CTC",
                "required_skills": ["Python", "SQL", "AWS", "Data Structures", "Algorithms"],
                "raw_jd": "Software Engineer at ZS Associates India. Responsible for building and maintaining enterprise applications and data pipelines. Strong understanding of Object-Oriented Programming (Python/Java), relational databases, and data structures.",
                "source": "official_portal"
            },
            {
                "role_title": "Business Technology Solutions Associate (BTSA)",
                "company": "ZS Associates",
                "location": "Pune / New Delhi / Gurugram",
                "url": "https://www.zs.com/careers/india",
                "experience_level": "0-2 Yrs (Freshers & Campus)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹11.5L - ₹13.5L CTC",
                "required_skills": ["SQL", "Data Analytics", "Python", "Problem Solving", "Tech Enablement"],
                "raw_jd": "Business Technology Solutions Associate (BTSA) at ZS Associates India. Work at the intersection of business strategy and technology enablement. Design technology solutions, build data workflows in SQL/Python, and bridge business requirements with technical delivery. Open to fresh college graduates and early-career professionals (0-2 years).",
                "source": "official_portal"
            }
        ]
    },
    "openai": {
        "careers_url": "https://openai.com/careers/search",
        "roles": [
            {
                "role_title": "Software Engineer (India)",
                "company": "OpenAI",
                "location": "Remote - India / Bengaluru",
                "url": "https://openai.com/careers/search?q=Software+Engineer",
                "experience_level": "2-5 Yrs (Mid-Level)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹45.0L - ₹80.0L CTC (Base + Equity)",
                "required_skills": ["Python", "Rust", "Distributed Systems", "AI/ML", "React"],
                "raw_jd": "Software Engineer at OpenAI India. Build scalable infrastructure and tooling for next-gen models. Requires deep expertise in distributed systems and performance optimization.",
                "source": "official_portal"
            }
        ]
    },
    "barclays": {
        "careers_url": "https://search.jobs.barclays/",
        "roles": [
            {
                "role_title": "Technology Analyst (502 / BA3)",
                "company": "Barclays",
                "location": "Pune / Noida",
                "url": "https://search.jobs.barclays/search-jobs/Technology%20Analyst/India/13014/1/2/1269750/20/77/50/2",
                "experience_level": "0-2 Yrs (Freshers & Analyst)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹19.66L CTC (Base ₹16.8L)",
                "required_skills": ["Python", "Java", "SQL", "REST APIs", "Git"],
                "raw_jd": "Technology Analyst at Barclays India. Responsible for development and enhancement of core banking and investment banking platforms. Strong understanding of Object-Oriented Programming (Python/Java), relational databases, and data structures. Ideal for fresh graduates and engineers with 0-2 years experience.",
                "source": "official_portal"
            },
            {
                "role_title": "Software Developer Associate (601 / BA4)",
                "company": "Barclays",
                "location": "Pune / Chennai",
                "url": "https://search.jobs.barclays/search-jobs/Software%20Developer/India/13014/1/2/1269750/20/77/50/2",
                "experience_level": "2-5 Yrs (Mid-Level)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹27.06L CTC (Base ₹24.34L)",
                "required_skills": ["Java", "Spring Boot", "AWS", "Microservices", "Kafka"],
                "raw_jd": "Software Developer Associate (BA4) at Barclays. Building resilient, cloud-native microservices for trading and risk infrastructure. Requires 2-4 years experience with Java/Spring Boot or Python, event-driven architectures, and CI/CD pipelines.",
                "source": "official_portal"
            },
            {
                "role_title": "Senior Software Associate (602)",
                "company": "Barclays",
                "location": "Noida / Pune",
                "url": "https://search.jobs.barclays/search-jobs/Senior%20Software/India/13014/1/2/1269750/20/77/50/2",
                "experience_level": "5+ Yrs (Senior / Lead)",
                "seniority_required": "senior",
                "compensation_range": "₹39.64L CTC (Base ₹36.9L)",
                "required_skills": ["System Design", "Kubernetes", "High-Throughput APIs", "Cloud Architecture"],
                "raw_jd": "Senior Software Associate at Barclays. Leading architecture and implementation of scalable algorithmic transaction platforms. Requires 5+ years building distributed enterprise software.",
                "source": "official_portal"
            },
            {
                "role_title": "Graduate Trainee - Operations & Tech",
                "company": "Barclays",
                "location": "Pune",
                "url": "https://search.jobs.barclays/search-jobs/Graduate%20Trainee/India/13014/1/2/1269750/20/77/50/2",
                "experience_level": "0-1 Yrs (Freshers OK)",
                "seniority_required": "entry",
                "compensation_range": "₹16.8L Base + ₹2.86L Bonus",
                "required_skills": ["Computer Science Fundamentals", "Python", "SQL", "Problem Solving"],
                "raw_jd": "Graduate Trainee Program at Barclays. Designed for recent college graduates looking to start a career in fintech and banking software engineering.",
                "source": "official_portal"
            }
        ]
    },
    "hsbc": {
        "careers_url": "https://www.hsbc.com/careers/students-and-graduates",
        "roles": [
            {
                "role_title": "Graduate Technology Programme",
                "company": "HSBC",
                "location": "Bengaluru / Pune / Hyderabad",
                "url": "https://www.hsbc.com/careers/students-and-graduates/graduate-programmes/technology",
                "experience_level": "0-1 Yrs (Freshers & Final Year)",
                "seniority_required": "fresher",
                "compensation_range": "₹12.0L - ₹15.0L CTC",
                "required_skills": ["Python", "Java", "SQL", "Data Structures", "Analytical Thinking"],
                "raw_jd": "Graduate Technology Programme at HSBC Global Technology Centers. Building next-generation digital banking features and enterprise platforms. Open to final year engineering students and fresh graduates.",
                "source": "official_portal"
            }
        ]
    },
    "google": {
        "careers_url": "https://careers.google.com/jobs/results/?location=India",
        "roles": [
            {
                "role_title": "Software Engineer (L3 - Entry Level)",
                "company": "Google",
                "location": "Bengaluru / Hyderabad",
                "url": "https://www.google.com/about/careers/applications/jobs/results/?q=Software%20Engineer&location=India",
                "experience_level": "0-2 Yrs (Freshers & SDE 1)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹53.13L CTC (Base ₹21L, Stock ₹23L)",
                "required_skills": ["Data Structures", "Algorithms", "C++", "Java", "Python"],
                "raw_jd": "Software Engineer L3 at Google India. Work on core search, YouTube, Android, or Google Cloud services. Solid algorithms and systems fundamentals required.",
                "source": "official_portal"
            },
            {
                "role_title": "Software Engineer II (L4)",
                "company": "Google",
                "location": "Bengaluru / Hyderabad",
                "url": "https://www.google.com/about/careers/applications/jobs/results/?q=%22Software%20Engineer%20II%22&location=India",
                "experience_level": "2-5 Yrs (Mid-Level)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹71.8L CTC (Base ₹32L, Stock ₹35L)",
                "required_skills": ["Distributed Systems", "Cloud Infrastructure", "High Performance C++/Go"],
                "raw_jd": "Software Engineer II (L4) at Google India. Design and execute large-scale software systems. Requires 2-4 years experience.",
                "source": "official_portal"
            }
        ]
    },
    "hcltech": {
        "careers_url": "https://www.hcltech.com/careers",
        "roles": [
            {
                "role_title": "Graduate Engineer Trainee (GET)",
                "company": "HCLTech",
                "location": "Noida / Bengaluru / Chennai",
                "url": "https://www.hcltech.com/careers/careers-in-india?search=Graduate%20Engineer%20Trainee",
                "experience_level": "0-1 Yrs (Freshers OK)",
                "seniority_required": "entry",
                "compensation_range": "₹4.25L CTC",
                "required_skills": ["Java", "Python", "SQL", "Computer Science Basics"],
                "raw_jd": "Graduate Engineer Trainee at HCLTech. Entry-level role for engineering graduates across cloud, app development, and QA testing streams.",
                "source": "official_portal"
            },
            {
                "role_title": "Software Engineer (Product Engineering)",
                "company": "HCLTech",
                "location": "Pan India / Pune / Lucknow",
                "url": "https://www.hcltech.com/careers/careers-in-india?search=Software%20Engineer",
                "experience_level": "0-2 Yrs (Lateral)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹12.0L CTC (Fixed ₹11.25L)",
                "required_skills": ["React", "Python", "FastAPI", "PostgreSQL", "Docker"],
                "raw_jd": "Software Engineer in HCLTech digital product engineering division. Building web apps and cloud APIs. Ideal for engineers with 0-2 years experience.",
                "source": "official_portal"
            }
        ]
    },
    "jpmorgan": {
        "careers_url": "https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001",
        "roles": [
            {
                "role_title": "Software Engineer Analyst (601)",
                "company": "JPMorgan Chase",
                "location": "Bengaluru / Mumbai / Hyderabad",
                "url": "https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/requisitions?keyword=Software%20Engineer%20Analyst&location=India",
                "experience_level": "0-2 Yrs (Freshers & Analyst)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹19.5L CTC (Base ₹16.5L)",
                "required_skills": ["Java", "Spring Boot", "React", "SQL", "Cloud Basics"],
                "raw_jd": "Software Engineer Analyst (601) at JPMorgan Chase. Engineering high-throughput financial software, risk models, and modern web interfaces.",
                "source": "official_portal"
            },
            {
                "role_title": "Software Engineer Associate (602)",
                "company": "JPMorgan Chase",
                "location": "Bengaluru / Hyderabad",
                "url": "https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/requisitions?keyword=Software%20Engineer%20Associate&location=India",
                "experience_level": "2-5 Yrs (Associate)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹30.5L CTC (Base ₹26.0L)",
                "required_skills": ["Distributed Systems", "Kafka", "Kubernetes", "Java/Go"],
                "raw_jd": "Software Engineer Associate (602) at JPMorgan Chase. Designing and delivering real-time financial transaction engines.",
                "source": "official_portal"
            }
        ]
    },
    "microsoft": {
        "careers_url": "https://careers.microsoft.com/v2/global/en/home.html",
        "roles": [
            {
                "role_title": "Software Engineer (L59/60)",
                "company": "Microsoft",
                "location": "Bengaluru / Hyderabad / Noida",
                "url": "https://jobs.careers.microsoft.com/global/en/search?q=Software%20Engineer&lc=India&l=en_us",
                "experience_level": "0-2 Yrs (Entry Level)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹48.0L CTC (Base ₹19L + Stock)",
                "required_skills": ["C#", "C++", "Python", "Data Structures", "Azure"],
                "raw_jd": "Software Engineer L59/60 at Microsoft IDC. Developing cloud features for Azure, Teams, Windows, or Developer Division.",
                "source": "official_portal"
            }
        ]
    },
    "amazon": {
        "careers_url": "https://www.amazon.jobs/en/locations/india",
        "roles": [
            {
                "role_title": "Software Development Engineer I (L4)",
                "company": "Amazon",
                "location": "Bengaluru / Hyderabad / Delhi",
                "url": "https://www.amazon.jobs/en/search?base_query=Software+Development+Engineer+I&loc_query=India",
                "experience_level": "0-2 Yrs (Freshers & SDE 1)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹44.0L CTC (Base ₹18.5L + Bonus)",
                "required_skills": ["Java", "C++", "Object-Oriented Design", "AWS", "Algorithms"],
                "raw_jd": "Software Development Engineer I at Amazon. Build scalable distributed microservices across e-commerce and AWS platforms.",
                "source": "official_portal"
            }
        ]
    },
    "goldmansachs": {
        "careers_url": "https://higher.gs.com/results?JOB_FUNCTION=Software%20Engineering",
        "roles": [
            {
                "role_title": "Engineering Analyst (New Associate / SDE 1)",
                "company": "Goldman Sachs",
                "location": "Bengaluru / Hyderabad",
                "url": "https://www.goldmansachs.com/careers/students/programs/india/new-analyst-program.html",
                "experience_level": "0-2 Yrs (Analyst)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹26.0L CTC (Base ₹20.0L + Bonus ₹6.0L)",
                "required_skills": ["Java", "Python", "Data Structures", "Algorithms", "SQL"],
                "raw_jd": "Engineering Analyst at Goldman Sachs India. Designing and building high-performance trading software, risk computation engines, and wealth management platforms. Requires strong foundations in data structures, algorithms, and object-oriented programming.",
                "source": "official_portal"
            },
            {
                "role_title": "Associate - Software Development Engineer (SDE 2)",
                "company": "Goldman Sachs",
                "location": "Bengaluru / Hyderabad",
                "url": "https://higher.gs.com/results?KEYWORD=Software%20Development%20Engineer&LOCATION=India",
                "experience_level": "2-5 Yrs (Associate)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹44.0L CTC (Base ₹34.0L + Bonus ₹10.0L)",
                "required_skills": ["Distributed Systems", "Java", "Spring Boot", "Microservices", "Kafka"],
                "raw_jd": "Software Engineer Associate at Goldman Sachs. Architecting cloud-native resilient microservices for global securities and payment flows. Requires 2-5 years experience with distributed architectures and concurrent programming.",
                "source": "official_portal"
            },
            {
                "role_title": "Quantitative Strategist / Developer",
                "company": "Goldman Sachs",
                "location": "Bengaluru",
                "url": "https://higher.gs.com/results?KEYWORD=Quantitative%20Strategist&LOCATION=India",
                "experience_level": "2-4 Yrs (Quant)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹42.0L CTC (Base ₹32.0L + Bonus ₹10.0L)",
                "required_skills": ["C++", "Python", "Mathematical Modeling", "Statistics", "Data Analysis"],
                "raw_jd": "Quantitative Strategist Developer at Goldman Sachs. Developing pricing models and algorithmic execution tools. Requires strong quantitative acumen and high performance computing skills.",
                "source": "official_portal"
            }
        ]
    },
    "qualcomm": {
        "careers_url": "https://careers.qualcomm.com/careers",
        "roles": [
            {
                "role_title": "Associate Engineer - Software (Modem / 5G / AI)",
                "company": "Qualcomm",
                "location": "Bengaluru / Hyderabad",
                "url": "https://careers.qualcomm.com/careers?query=Associate%20Engineer%20Software&location=India",
                "experience_level": "0-2 Yrs (Associate)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹20.5L CTC (Base ₹15.0L + Stock ₹4.0L)",
                "required_skills": ["C", "C++", "Data Structures", "Linux", "OS Fundamentals", "RTOS", "Multi-threading"],
                "raw_jd": (
                    "Role: Associate Engineer - Software (Modem / 5G / AI)\n"
                    "Company: Qualcomm India Private Limited\n"
                    "Locations: Bengaluru / Hyderabad, India\n"
                    "Employment Type: Full-Time (Freshers & 0-2 Years Associate)\n\n"
                    "About the Role:\n"
                    "Qualcomm is looking for an Associate Software Engineer to join our Snapdragon Core System Software and Modem Engineering teams in Bengaluru and Hyderabad. You will contribute to low-level systems software, RTOS, device drivers, and AI-accelerated 5G modem stacks powering billions of connected mobile, automotive, and IoT devices.\n\n"
                    "Key Responsibilities:\n"
                    "- Design, develop, unit-test, and debug core low-level embedded software and device drivers (PCIe, I2C, SPI, UART) in C and C++.\n"
                    "- Collaborate on real-time 5G/LTE protocol stack components, physical layer interface software, and memory-constrained microcontrollers.\n"
                    "- Optimize execution speed, memory footprint, and power consumption across Snapdragon CPU, Hexagon DSP, and NPU cores.\n"
                    "- Debug low-level system faults, kernel panics, and concurrency race conditions using JTAG debuggers, logic analyzers, and Qualcomm diagnostic suites (QXDM, QPST).\n"
                    "- Participate in design reviews, automated test suite development, and continuous integration workflows.\n\n"
                    "Minimum Qualifications:\n"
                    "- Bachelor's or Master's degree in Computer Science, Computer Engineering, Electrical Engineering, or related discipline.\n"
                    "- Strong programming proficiency in C and C++ with good grasp of pointers, dynamic memory allocation, and bitwise operations.\n"
                    "- Solid understanding of Data Structures, Algorithms, Operating Systems concepts (concurrency, synchronization, virtual memory, interrupt handling), and Computer Architecture.\n"
                    "- Familiarity with Linux/Unix development environment, shell scripting, and Git version control.\n\n"
                    "Preferred Qualifications:\n"
                    "- Hands-on academic or internship experience with RTOS (FreeRTOS, Zephyr), embedded Linux kernel modules, or hardware interfaces.\n"
                    "- Understanding of wireless communications standards (5G NR, LTE, Wi-Fi) or hardware acceleration for machine learning.\n"
                    "- Strong analytical reasoning and debugging aptitude."
                ),
                "source": "official_portal"
            },
            {
                "role_title": "Engineer II - Embedded Linux & System Software",
                "company": "Qualcomm",
                "location": "Bengaluru / Chennai / Noida",
                "url": "https://careers.qualcomm.com/careers?query=Engineer%20II%20Embedded&location=India",
                "experience_level": "2-4 Yrs (Mid-Level)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹35.0L CTC (Base ₹24.0L + Stock ₹8.0L)",
                "required_skills": ["Embedded Linux", "C++", "Device Drivers", "Kernel", "RTOS", "BSP", "ARM Architecture"],
                "raw_jd": (
                    "Role: Engineer II - Embedded Linux & System Software\n"
                    "Company: Qualcomm India Private Limited\n"
                    "Locations: Bengaluru / Chennai / Noida, India\n"
                    "Experience Required: 2-4 Years\n\n"
                    "Role Overview:\n"
                    "As an Embedded Linux Software Engineer II at Qualcomm, you will architect, implement, and maintain Board Support Packages (BSPs) and Linux kernel device drivers for the next generation of Qualcomm Snapdragon mobile, compute, and automotive platforms.\n\n"
                    "Key Responsibilities:\n"
                    "- Develop Linux kernel drivers for camera, audio, display, power management, and high-speed communication interfaces.\n"
                    "- Bring up new silicon chips, write bootloaders (U-Boot/ABL), and configure device tree source (DTS) definitions.\n"
                    "- Triage and resolve kernel crashes, memory leaks, and CPU scheduling latency on multi-core ARM Cortex/Oryon architectures.\n"
                    "- Work closely with silicon design and architecture teams to validate hardware blocks and optimize software-hardware partitioning.\n\n"
                    "Requirements:\n"
                    "- 2-4 years of experience in Embedded Software Engineering and Linux Kernel development.\n"
                    "- Strong expertise in C, C++, ARM assembly, and Linux kernel internals (IPC, locking, interrupts, DMA).\n"
                    "- Proven experience bringing up hardware platforms, device tree bindings, and peripheral bus drivers.\n"
                    "- Strong problem-solving, oscilloscope/logic analyzer debugging, and hardware troubleshooting skills."
                ),
                "source": "official_portal"
            },
            {
                "role_title": "Senior AI/ML Systems Engineer (Snapdragon Edge AI)",
                "company": "Qualcomm",
                "location": "Hyderabad / Bengaluru",
                "url": "https://careers.qualcomm.com/careers?query=AI%20ML%20Systems%20Engineer&location=India",
                "experience_level": "4+ Yrs (Senior)",
                "seniority_required": "senior",
                "compensation_range": "₹54.0L CTC (Base ₹35.0L + Stock ₹14.0L)",
                "required_skills": ["Machine Learning", "ONNX", "TensorFlow", "PyTorch", "C++", "NPU Optimization", "Quantization"],
                "raw_jd": (
                    "Role: Senior AI/ML Systems Engineer (Snapdragon Edge AI)\n"
                    "Company: Qualcomm India Private Limited\n"
                    "Locations: Hyderabad / Bengaluru, India\n"
                    "Experience Required: 4+ Years\n\n"
                    "About the Team:\n"
                    "The Qualcomm AI Research and Edge AI Software team builds state-of-the-art inference acceleration engines for Large Language Models (LLMs), generative vision models, and transformer architectures on Qualcomm Hexagon NPU and Adreno GPU.\n\n"
                    "Responsibilities:\n"
                    "- Optimize deep learning models (LLaMA, Whisper, Stable Diffusion) using quantization (INT4/INT8/FP16), operator fusion, and custom hardware graph compilers.\n"
                    "- Implement high-performance C++ inference runtimes and Qualcomm Neural Processing SDK (QNN) kernel backends.\n"
                    "- Benchmark throughput, latency, and memory bandwidth utilization across Snapdragon mobile and edge platforms.\n\n"
                    "Requirements:\n"
                    "- Bachelor's or Master's/PhD in Computer Science, Electrical Engineering, or related field with 4+ years of relevant experience.\n"
                    "- Expertise in deep learning frameworks (PyTorch, ONNX, TensorFlow) and high-performance modern C++ (C++17/20).\n"
                    "- Hands-on knowledge of neural network quantization, pruning, graph compilers (TVM, MLIR, XLA), and SIMD/vector programming."
                ),
                "source": "official_portal"
            }
        ]
    },
    "stripe": {
        "careers_url": "https://stripe.com/jobs",
        "roles": [
            {
                "role_title": "Software Engineer - Backend & Infrastructure",
                "company": "Stripe",
                "location": "Remote - India / Bengaluru",
                "url": "https://stripe.com/jobs/search?query=Software+Engineer",
                "experience_level": "0-3 Yrs (Software Engineer)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹58.0L CTC (Base ₹32.0L + RSUs ₹22.0L)",
                "required_skills": ["Ruby", "Java", "Go", "Distributed Systems", "SQL"],
                "raw_jd": "Software Engineer at Stripe India. Building highly reliable, fault-tolerant global payment APIs and ledger infrastructure handling hundreds of billions of dollars. Strong problem solving and system design focus.",
                "source": "official_portal"
            },
            {
                "role_title": "Senior Software Engineer - Payments & FinTech",
                "company": "Stripe",
                "location": "Remote - India / Global",
                "url": "https://stripe.com/jobs/search?query=Senior+Software+Engineer",
                "experience_level": "3-6 Yrs (Senior)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹92.0L CTC (Base ₹48.0L + RSUs ₹38.0L)",
                "required_skills": ["Distributed Systems", "API Design", "High Availability", "PostgreSQL"],
                "raw_jd": "Senior Software Engineer at Stripe. Architecting core payment Rails, identity verification, and banking integrations. Requires 3+ years experience with large scale distributed architectures.",
                "source": "official_portal"
            }
        ]
    },
    "eternal": {
        "careers_url": "https://www.zomato.com/careers",
        "roles": [
            {
                "role_title": "Software Development Engineer - Backend (Zomato / Blinkit)",
                "company": "Eternal (Zomato & Blinkit)",
                "location": "Gurugram (NCR)",
                "url": "https://jobs.smartrecruiters.com/Zomato1/104244178",
                "experience_level": "0-2 Yrs (SDE 1)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹26.0L CTC (Base ₹20.0L + ESOPs ₹4.0L)",
                "required_skills": ["Golang", "Java", "Python", "MySQL", "Redis", "Kafka"],
                "raw_jd": "Software Development Engineer I at Eternal (Zomato & Blinkit). Developing sub-10-minute quick commerce order dispatch, real-time inventory management, and rider routing microservices.",
                "source": "official_portal"
            },
            {
                "role_title": "Software Development Engineer II - Distributed Systems",
                "company": "Eternal (Zomato & Blinkit)",
                "location": "Gurugram (NCR)",
                "url": "https://jobs.smartrecruiters.com/Zomato1/104244178",
                "experience_level": "2-5 Yrs (SDE 2)",
                "seniority_required": "2-5yr",
                "compensation_range": "₹46.0L CTC (Base ₹32.0L + ESOPs ₹10.0L)",
                "required_skills": ["System Design", "Golang", "High Throughput APIs", "Kubernetes", "Kafka"],
                "raw_jd": "SDE 2 at Eternal. Owning core checkout, pricing, and ultra-low latency catalog services handling millions of concurrent orders. Requires 2-5 years experience scaling high throughput production backends.",
                "source": "official_portal"
            }
        ]
    },
    "razorpay": {
        "careers_url": "https://jobs.lever.co/razorpay",
        "roles": [
            {
                "role_title": "Software Engineer I",
                "company": "Razorpay",
                "location": "Bengaluru / Remote",
                "url": "https://jobs.lever.co/razorpay?keyword=Software%20Engineer",
                "experience_level": "0-2 Yrs (Freshers & SDE 1)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹24.0L CTC (Base ₹18.0L)",
                "required_skills": ["Golang", "Python", "Redis", "Kafka", "Microservices"],
                "raw_jd": "Software Engineer I at Razorpay. Build high-reliability payment gateway and merchant APIs.",
                "source": "official_portal"
            }
        ]
    },
    "swiggy": {
        "careers_url": "https://careers.swiggy.com/",
        "roles": [
            {
                "role_title": "Software Development Engineer I",
                "company": "Swiggy",
                "location": "Bengaluru / Remote",
                "url": "https://careers.swiggy.com/#careers?query=Software%20Engineer",
                "experience_level": "0-2 Yrs (SDE 1)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹25.0L CTC (Base ₹18.0L)",
                "required_skills": ["Java", "Golang", "Kafka", "MySQL", "Distributed Systems"],
                "raw_jd": "SDE-1 at Swiggy. Building high-throughput order dispatch and routing microservices.",
                "source": "official_portal"
            }
        ]
    },
    "morganstanley": {
        "careers_url": "https://morganstanley.tal.net/vx/lang-en-GB/mobile-0/appcentre-1/brand-2/xf-4fa9b47e24a8/candidate",
        "roles": [
            {
                "role_title": "Technology Analyst (Entry Level)",
                "company": "Morgan Stanley",
                "location": "Mumbai / Bengaluru",
                "url": "https://morganstanley.tal.net/vx/lang-en-GB/mobile-0/appcentre-1/brand-2/xf-4fa9b47e24a8/candidate?search=Technology%20Analyst",
                "experience_level": "0-2 Yrs (Analyst)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹20.5L CTC (Base ₹17.0L)",
                "required_skills": ["Java", "Python", "Data Modeling", "Linux"],
                "raw_jd": "Technology Analyst at Morgan Stanley India. Designing institutional trading and analytics tools.",
                "source": "official_portal"
            }
        ]
    },
    "tcs": {
        "careers_url": "https://www.tcs.com/careers",
        "roles": [
            {
                "role_title": "TCS Digital / Prime Graduate Engineer",
                "company": "Tata Consultancy Services (TCS)",
                "location": "Pan India / Bengaluru / Pune",
                "url": "https://www.tcs.com/careers",
                "experience_level": "0-1 Yrs (Freshers OK)",
                "seniority_required": "entry",
                "compensation_range": "₹7.2L - ₹11.0L CTC",
                "required_skills": ["Python", "Java", "Cloud", "Generative AI", "SQL"],
                "raw_jd": "TCS Prime & Digital cadre software engineer. Working on advanced AI, cloud modernization, and next-gen engineering solutions.",
                "source": "official_portal"
            }
        ]
    },
    "greyb": {
        "careers_url": "https://www.greyb.com/careers/",
        "roles": [
            {
                "role_title": "Research Associate - Technical Analysis",
                "company": "GreyB",
                "location": "Mohali / Chandigarh / Remote",
                "url": "https://www.greyb.com/careers/",
                "experience_level": "0-2 Yrs (Freshers & College Graduates)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹6.0L - ₹8.5L CTC",
                "required_skills": ["Technical Research", "Patent Analysis", "Technology Landscape", "Python", "Analytical Thinking"],
                "raw_jd": "Research Associate at GreyB Services. Perform deep technical analysis, technology landscaping, and intellectual property research for global tech giants. Synthesize complex technical architectures and evaluate emerging innovations. Ideal for engineering graduates with strong technical acumen.",
                "source": "official_portal"
            }
        ]
    },
    "salescode": {
        "careers_url": "https://salescode.ai/careers",
        "roles": [
            {
                "role_title": "Business Analyst - AI & Product Enablement",
                "company": "SalesCode AI",
                "location": "Gurgaon (Work from Office) / Hybrid",
                "url": "https://salescode.ai/careers",
                "experience_level": "0-2 Yrs (Freshers)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹8.0L - ₹12.0L CTC",
                "required_skills": ["SQL", "Product Requirements", "Generative AI Tools", "Workflow Design", "Client Management"],
                "raw_jd": "Business Analyst at SalesCode AI. Translate business needs into clear functional and technical requirements for AI SaaS products. Gather and document PRDs, user stories, and workflows using SQL and AI productivity tools. Ideal for tech graduates (0-2 yrs).",
                "source": "official_portal"
            }
        ]
    },
    "fractal": {
        "careers_url": "https://fractal.ai/careers/",
        "roles": [
            {
                "role_title": "AI Solutions Consultant / Analyst",
                "company": "Fractal Analytics",
                "location": "Gurugram / Bengaluru / Mumbai",
                "url": "https://fractal.ai/careers/",
                "experience_level": "0-2 Yrs (Freshers & Analysts)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹9.5L - ₹13.5L CTC",
                "required_skills": ["SQL", "Python", "Data Analytics", "AI Enablement", "Problem Solving"],
                "raw_jd": "AI Solutions Consultant / Analyst at Fractal Analytics. Design and deliver generative AI and advanced analytics solutions for global enterprise clients. Leverage Python and SQL to build data models, automate analytical workflows, and translate business challenges into tech capabilities. Open to fresh graduates and 0-2 years experience.",
                "source": "official_portal"
            }
        ]
    },
    "musigma": {
        "careers_url": "https://www.mu-sigma.com/careers",
        "roles": [
            {
                "role_title": "Trainee Decision Scientist (Tech & Analytics)",
                "company": "Mu Sigma",
                "location": "Bengaluru",
                "url": "https://www.mu-sigma.com/careers",
                "experience_level": "0-2 Yrs (Campus & Freshers)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹7.5L - ₹10.0L CTC",
                "required_skills": ["Python", "SQL", "Data Modeling", "Analytical Thinking", "Problem Solving"],
                "raw_jd": "Trainee Decision Scientist at Mu Sigma Bengaluru. Work at the intersection of business, technology, and applied mathematics. Build predictive pipelines, query large-scale relational databases, and design tech-enabled decision architectures. Open to fresh engineering and quantitative graduates (0-2 years).",
                "source": "official_portal"
            }
        ]
    },
    "trinity": {
        "careers_url": "https://trinitylifesciences.com/careers/",
        "roles": [
            {
                "role_title": "Associate - Technology & Analytics Enablement",
                "company": "Trinity Life Sciences",
                "location": "Gurgaon / Remote",
                "url": "https://trinitylifesciences.com/careers/",
                "experience_level": "0-2 Yrs (Freshers)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹10.0L - ₹13.0L CTC",
                "required_skills": ["SQL", "Python", "Data Analytics", "Tech Enablement", "Problem Solving"],
                "raw_jd": "Associate - Technology & Analytics Enablement at Trinity Life Sciences Gurgaon. Collaborate with consulting teams to architect analytical platforms, build automated data transformations, and deploy tech solutions for top healthcare and biotech enterprises. Open to fresh college graduates with engineering/CS backgrounds.",
                "source": "official_portal"
            }
        ]
    },
    "pwc": {
        "careers_url": "https://www.pwc.in/careers.html",
        "roles": [
            {
                "role_title": "Associate - Technology Consulting & Digital Engineering",
                "company": "PwC India (Acceleration Centers)",
                "location": "Bengaluru / Hyderabad / Kolkata / Gurugram",
                "url": "https://www.pwc.in/careers/experienced-jobs.html",
                "experience_level": "0-2 Yrs (Freshers & Associate)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹8.5L - ₹13.5L CTC",
                "required_skills": ["Python", "SQL", "Cloud", "Java", "Data Analytics", "REST APIs"],
                "raw_jd": "Associate - Technology Consulting & Digital Engineering at PwC India / PwC Acceleration Center (AC). Design and implement full-stack cloud applications, enterprise data pipelines, and AI-enabled business workflows for global clients. Open to engineering graduates and early-career software developers (0-2 years experience).",
                "source": "official_portal"
            },
            {
                "role_title": "Associate - Data & AI Engineering",
                "company": "PwC India (Acceleration Centers)",
                "location": "Bengaluru /Gurugram / Mumbai / Pune",
                "url": "https://www.pwc.in/careers.html",
                "experience_level": "0-2 Yrs (Freshers & Associate)",
                "seniority_required": "0-2yr",
                "compensation_range": "₹9.0L - ₹14.5L CTC",
                "required_skills": ["Python", "SQL", "Generative AI", "Machine Learning", "ETL", "AWS/Azure"],
                "raw_jd": "Associate - Data & AI Engineering at PwC India. Build generative AI copilots, RAG pipelines, and cloud analytics architectures across financial services and enterprise clients. Requires strong foundations in Python, SQL, and modern data engineering.",
                "source": "official_portal"
            }
        ]
    }
}


def parse_experience_requirements(title: str, text: str = "") -> dict:
    """
    Hybrid Experience Engine: Uses regex for obvious numeric bounds, 
    and LLM for ambiguous/conflicting requirements like "preferred vs required".
    """
    from app.services.llm_client import _try_groq_json
    combined = (title + " " + text).lower()
    title_lower = title.lower()
    
    # Defaults
    res = {
        "experience_min_years": 0,
        "experience_max_years": 5,
        "experience_required": False,
        "experience_preferred": False,
        "seniority": "2-5yr",
        "fresher_eligibility": False,
        "eligibility_reason": "No explicit experience boundaries detected.",
        "confidence": 0.5
    }
    
    # If there's ambiguous text like 'preferred' near numbers, we route straight to LLM
    has_ambiguous_modifiers = bool(re.search(r'\b(preferred|nice to have|plus|bonus|not required)\b', combined))
    
    if not has_ambiguous_modifiers:
        # 1. Senior / Lead / 5+ yrs
        if bool(re.search(r'\b(5\+|6\+|7\+|8\+|9\+|10\+|15\+)\s*(?:years?|yrs?|yoa)\b', combined)) or \
           bool(re.search(r'\b(senior|lead|principal|architect|staff|director|vp|avp)\b', title_lower)):
            res.update({
                "experience_min_years": 5,
                "experience_max_years": 15,
                "experience_required": True,
                "seniority": "senior",
                "fresher_eligibility": False,
                "eligibility_reason": "Senior title or 5+ years required via regex.",
                "confidence": 0.9
            })
            return res

        # 2. Freshers / Entry / 0-2 yrs
        fresher_regex = r'(?<!not for\s)(?<!no\s)(?<!not looking for\s)\b(fresher|freshers|0-1|0-2|0 to 2|entry[- ]level|intern|internship|trainee|graduate|junior)\b'
        if bool(re.search(fresher_regex, combined)) or \
           bool(re.search(r'\b(sde\s*1|sde-1|sde\s*i|analyst|get)\b', title_lower)) or \
           bool(re.search(r'\b(0|zero)\s*(?:years?|yrs?)\b', combined)):
            res.update({
                "experience_min_years": 0,
                "experience_max_years": 2,
                "fresher_eligibility": True,
                "seniority": "0-2yr",
                "eligibility_reason": "Fresher/Entry-level keywords detected via regex.",
                "confidence": 0.9
            })
            return res

        # 3. Mid-level (2-5 yrs)
        if bool(re.search(r'\b([2-4]\+?)\s*(?:years?|yrs?|yoa)\b', combined)) or \
           bool(re.search(r'\b(mid-level|sde\s*2|sde-2|sde\s*ii|associate)\b', title_lower)):
            res.update({
                "experience_min_years": 2,
                "experience_max_years": 5,
                "experience_required": True,
                "seniority": "2-5yr",
                "fresher_eligibility": False,
                "eligibility_reason": "Mid-level keywords detected via regex.",
                "confidence": 0.9
            })
            return res

    # LLM Fallback for ambiguous cases
    prompt = f"""
    Extract structured experience requirements from this Job Title and Description snippet.
    Distinguish between 'required' and 'preferred' experience.
    
    Title: {title}
    Text: {text[:2000]}
    
    Return a JSON object matching this schema:
    {{
        "experience_min_years": (int, 0 if fresher/entry, else extract minimum required years),
        "experience_max_years": (int, 5 if mid, 15 if senior),
        "experience_required": (boolean, true if the min_years is strictly required),
        "experience_preferred": (boolean, true if the min_years is only preferred/nice-to-have),
        "seniority": (string, "0-2yr", "2-5yr", or "senior"),
        "fresher_eligibility": (boolean, true if 0 years experience is accepted),
        "eligibility_reason": (string, briefly explain why),
        "confidence": (float between 0.0 and 1.0)
    }}
    """
    try:
        parsed_str = _try_groq_json(prompt)
        if parsed_str:
            import json
            parsed = json.loads(parsed_str)
            if "experience_min_years" in parsed:
                return parsed
    except Exception as e:
        print(f"Hybrid parser LLM fallback failed: {e}")
        
    return res


def scrape_careers_page(company_name: str, target_keywords: list = None) -> dict:
    """
    Discovers live roles for Company Deep Dive.
    Instantly matches verified curated enterprise roles (Barclays, HSBC, Google, HCLTech, etc.),
    with live web search fallback for other companies with experience bracket tagging.
    """
    from app.services.llm_client import extract_jobs_from_page

    from app.services.careers_resolver import match_registry_key, find_official_careers_url

    # 1. Check curated database for instant 0ms response (strict match - no loose substrings)
    key = match_registry_key(company_name, VERIFIED_COMPANY_ROLES.keys())
    if key:
        data = VERIFIED_COMPANY_ROLES[key]
        print(f"[scrape_careers_page] Matched curated roles for {company_name} ({key})")
        roles = list(data["roles"])
        if target_keywords:
            kw_lower = [k.lower() for k in target_keywords]
            filtered = [r for r in roles if any(kw in r["role_title"].lower() or any(kw in sk.lower() for sk in r.get("required_skills", [])) for kw in kw_lower)]
            if filtered:
                roles = filtered
        return {"careers_url": data["careers_url"], "jobs": roles}

    # 2. Dynamic Discovery for non-curated companies
    careers_url = None
    jobs = []

    # Step A: Find the OFFICIAL careers portal. Only a verified official-domain / ATS URL is
    # accepted - never an aggregator, promo page or LLM-invented link.
    try:
        careers_url = find_official_careers_url(company_name, search_fn=perform_resilient_search)
    except Exception as e:
        print(f"[scrape_careers_page] Careers URL search skipped: {e}")

    # Step B: Scrape with Playwright if careers URL found
    if careers_url:
        print(f"[scrape_careers_page] Attempting to scrape {careers_url} with Playwright...")
        try:
            from app.services.playwright_scraper import scrape_dynamic_page
            raw_text = scrape_dynamic_page(careers_url)
            if raw_text and len(raw_text) > 50:
                extracted = extract_jobs_from_page(raw_text, company_name, target_keywords)
                from app.services.job_validator import is_valid_job_posting
                for job in extracted:
                    role_title = (job.get("role_title") or "").strip()
                    job_url = job.get("url") or careers_url
                    if not role_title or not job_url:
                        continue

                    valid, reason = is_valid_job_posting(role_title, job_url, company_name, raw_text[:500])
                    if not valid:
                        print(f"[scrape_careers_page] Skipping invalid extracted job '{role_title}': {reason}")
                        continue

                    exp_meta = parse_experience_requirements(role_title, "")
                    exp_level = "0-2 Yrs" if exp_meta["fresher_eligibility"] else "2-5 Yrs" if exp_meta["experience_min_years"] < 5 else "5+ Yrs"
                    
                    jobs.append({
                        "source_type": "playwright_scraper",
                        "source_confidence": 0.8,
                        "company": company_name,
                        "role_title": role_title,
                        "url": job_url,
                        "official_apply_url": job_url,
                        "location": job.get("location") or "India",
                        "seniority_required": exp_meta["seniority"],
                        "raw_jd": f"{role_title}\nCompany: {company_name}\nLocation: {job.get('location', 'India')}\nExperience: {exp_level}\n\n[Extracted via Playwright AI Parsing]"
                    })
        except Exception as e:
            print(f"[scrape_careers_page] Playwright scraping failed: {e}")

    # Step C: Search ONLY verified ATS portals or official company careers domain if no jobs found
    if len(jobs) == 0:
        print(f"[scrape_careers_page] Playwright returned 0 direct jobs. Searching verified ATS boards for {company_name}...")
        ats_sites = "site:boards.greenhouse.io OR site:jobs.lever.co OR site:jobs.smartrecruiters.com OR site:ashbyhq.com OR site:myworkdayjobs.com"
        query = f'({ats_sites}) "{company_name}" ("Software" OR "Engineer" OR "Developer" OR "BTSA" OR "Analyst" OR "Associate")'
        try:
            from app.services.job_validator import is_valid_job_posting, KNOWN_JOB_PORTALS
            from urllib.parse import urlparse
            results = perform_resilient_search(query, max_results=3)
            for r in results:
                title = r.get("title", "")
                href = r.get("href", "")
                body = r.get("body", "")
                
                parsed_href = urlparse(href)
                netloc_lower = parsed_href.netloc.lower()
                
                # STRICT GATE: URL MUST be a genuine ATS portal or official company domain
                is_ats = any(p in netloc_lower for p in KNOWN_JOB_PORTALS)
                norm_c = re.sub(r'[^a-zA-Z0-9]', '', company_name.lower())
                is_company = norm_c in netloc_lower
                
                if not (is_ats or is_company):
                    print(f"[scrape_careers_page] Discarded non-official site: {href}")
                    continue

                cleaned_title = title.split(" - ")[0].split(" | ")[0].split(" at ")[0].strip()
                if len(cleaned_title) > 65:
                    cleaned_title = cleaned_title[:65]

                # Validate with comprehensive job validator
                valid, reason = is_valid_job_posting(cleaned_title, href, company_name, body)
                if not valid:
                    print(f"[scrape_careers_page] Rejected unverified link: {href} ({reason})")
                    continue

                # Scrape fallback link text if possible
                try:
                    from app.services.playwright_scraper import scrape_dynamic_page
                    job_page_text = scrape_dynamic_page(href)
                    if job_page_text and len(job_page_text) > 100:
                        body = job_page_text[:1000]
                except Exception as scrape_err:
                    print(f"[scrape_careers_page] Failed to scrape fallback link {href}: {scrape_err}")

                text_content = (cleaned_title + " " + body).lower()
                loc = "India"
                for city in ["Bengaluru", "Bangalore", "Mumbai", "Pune", "Hyderabad", "Delhi", "Gurugram", "Noida", "Chennai"]:
                    if city.lower() in text_content:
                        loc = city
                        break

                exp_meta = parse_experience_requirements(cleaned_title, body)
                exp_level = "0-2 Yrs" if exp_meta["fresher_eligibility"] else "2-5 Yrs" if exp_meta["experience_min_years"] < 5 else "5+ Yrs"

                raw_jd_parts = [
                    f"{cleaned_title}",
                    f"Company: {company_name}",
                    f"Location: {loc}",
                    f"Experience: {exp_level}",
                    f"\n{body}"
                ]

                jobs.append({
                    "source_type": "official_ats_search",
                    "source_confidence": 0.85,
                    "company": company_name,
                    "role_title": cleaned_title,
                    "url": href,
                    "official_apply_url": href,
                    "location": loc,
                    "seniority_required": exp_meta["seniority"],
                    "raw_jd": "\n".join(raw_jd_parts)
                })
        except Exception as e:
            print(f"[scrape_careers_page] Verified ATS search fallback failed for {company_name}: {e}")

    print(f"[scrape_careers_page] Returning {len(jobs)} jobs for {company_name}")
    return {"careers_url": careers_url, "jobs": jobs}
