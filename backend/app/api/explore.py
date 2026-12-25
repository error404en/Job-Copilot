"""
explore.py

Hiring.cafe-style direct ATS & founder-posted discovery API:
  - GET  /api/explore/feed
  - POST /api/explore/watch-company
  - POST /api/explore/sync-live
  - POST /api/explore/hide
  - POST /api/explore/save-to-feed
"""

import logging
import time
from datetime import datetime, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.api.profile import get_or_create_user_profile
from app.db.supabase_client import supabase
from app.middleware.auth import get_current_user
from app.middleware.rate_limit import limiter
from app.services.direct_ats_engine import (
    detect_company_ats,
    diff_and_prune_closed_ats_jobs,
    extract_stack_tags,
    fetch_hn_who_is_hiring,
    fetch_keka_jobs,
    fetch_recruitee_jobs,
    fetch_remotive_jobs,
    fetch_workable_jobs,
)
from app.services.high_response_boards import fetch_himalayas_jobs
from app.services.jd_parser import parse_job_description
from app.services.job_fetcher import (
    fetch_ashby_jobs,
    fetch_greenhouse_jobs,
    fetch_lever_jobs,
    fetch_smartrecruiters_jobs,
)
from app.services.job_pipeline import (
    ParseRequest,
    process_and_store_job,
    run_instant_deterministic_analysis,
)

router = APIRouter()
logger = logging.getLogger(__name__)

_CACHE_TTL_SECONDS = 900  # 15 min
_PUBLIC_FEED_CACHE: Dict[str, object] = {"ts": 0.0, "jobs": []}


class WatchCompanyRequest(BaseModel):
    company_input: str
    keywords: Optional[str] = None


class HideRequest(BaseModel):
    job_id: Optional[str] = None
    company: Optional[str] = None
    unhide: bool = False


class SaveExploreJobRequest(BaseModel):
    company: str
    role_title: str
    url: str
    location: Optional[str] = "Remote"
    raw_jd: Optional[str] = ""
    source: Optional[str] = "explore_ats"
    source_type: Optional[str] = "direct_ats"
    external_job_id: Optional[str] = None
    remote_type: Optional[str] = "remote"


def _get_hidden_preferences(user_id: str) -> dict:
    try:
        profile = get_or_create_user_profile(user_id)
        extra = profile.get("pay_floor_other_cities") or {}
        if isinstance(extra, dict):
            return {
                "hidden_job_ids": [str(x) for x in (extra.get("hidden_job_ids") or []) if x],
                "hidden_companies": [str(x).lower() for x in (extra.get("hidden_companies") or []) if x],
            }
    except Exception:
        pass
    return {"hidden_job_ids": [], "hidden_companies": []}


def _update_hidden_preferences(
    user_id: str,
    job_id: Optional[str] = None,
    company: Optional[str] = None,
    unhide: bool = False,
) -> dict:
    resp = supabase.table("user_profile").select("id, pay_floor_other_cities").eq("user_id", user_id).limit(1).execute()
    extra = {}
    row_id = None
    if resp.data:
        row_id = resp.data[0]["id"]
        if isinstance(resp.data[0].get("pay_floor_other_cities"), dict):
            extra = dict(resp.data[0]["pay_floor_other_cities"])

    hidden_jobs = set(str(x) for x in (extra.get("hidden_job_ids") or []) if x)
    hidden_cos = set(str(x).lower() for x in (extra.get("hidden_companies") or []) if x)

    if job_id:
        if unhide:
            hidden_jobs.discard(str(job_id))
        else:
            hidden_jobs.add(str(job_id))
    if company:
        c_low = company.strip().lower()
        if c_low:
            if unhide:
                hidden_cos.discard(c_low)
            else:
                hidden_cos.add(c_low)

    extra["hidden_job_ids"] = sorted(hidden_jobs)
    extra["hidden_companies"] = sorted(hidden_cos)

    if row_id:
        supabase.table("user_profile").update({"pay_floor_other_cities": extra}).eq("id", row_id).eq("user_id", user_id).execute()
    else:
        supabase.table("user_profile").insert({"user_id": user_id, "pay_floor_other_cities": extra}).execute()

    return {"hidden_job_ids": extra["hidden_job_ids"], "hidden_companies": extra["hidden_companies"]}


def _compute_age_days(date_str: Optional[str]) -> int:
    if not date_str:
        return 0
    try:
        s = str(date_str).strip()
        dt = datetime.fromisoformat(s.replace("Z", "+00:00")) if "T" in s else datetime.strptime(s[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0, int((datetime.now(timezone.utc) - dt).total_seconds() // 86400))
    except Exception:
        return 0


def _get_public_feeds(force_refresh: bool = False) -> List[dict]:
    now = time.time()
    cached = _PUBLIC_FEED_CACHE.get("jobs") or []
    ts = float(_PUBLIC_FEED_CACHE.get("ts") or 0.0)
    if not force_refresh and cached and (now - ts) < _CACHE_TTL_SECONDS:
        return list(cached)  # type: ignore[arg-type]

    aggregated: List[dict] = []
    try:
        aggregated.extend(fetch_hn_who_is_hiring(max_jobs=20, india_or_worldwide=True))
    except Exception as exc:
        logger.warning("Explore HN fetch error: %s", exc)
    try:
        aggregated.extend(fetch_remotive_jobs(max_jobs=20, india_or_worldwide=True))
    except Exception as exc:
        logger.warning("Explore Remotive fetch error: %s", exc)
    try:
        him = fetch_himalayas_jobs(india_or_worldwide=True, max_jobs=15)
        for h in him:
            h.setdefault("source", "himalayas")
            h.setdefault("source_badge", "Himalayas")
            h.setdefault("founder_email", "")
            h.setdefault("stack_tags", extract_stack_tags(f"{h.get('role_title', '')} {h.get('raw_jd', '')}"))
            aggregated.append(h)
    except Exception as exc:
        logger.warning("Explore Himalayas fetch error: %s", exc)

    _PUBLIC_FEED_CACHE["ts"] = now
    _PUBLIC_FEED_CACHE["jobs"] = aggregated
    return aggregated


def _fetch_by_ats(ats_system: str, token: str, keywords: Optional[List[str]] = None) -> List[dict]:
    sys_low = (ats_system or "").lower()
    if sys_low == "greenhouse":
        return fetch_greenhouse_jobs(token, keywords)
    if sys_low == "lever":
        return fetch_lever_jobs(token, keywords)
    if sys_low == "ashby":
        return fetch_ashby_jobs(token, keywords)
    if sys_low == "smartrecruiters":
        return fetch_smartrecruiters_jobs(token, keywords)
    if sys_low == "workable":
        return fetch_workable_jobs(token, keywords)
    if sys_low == "recruitee":
        return fetch_recruitee_jobs(token, keywords)
    if sys_low == "keka":
        return fetch_keka_jobs(token, keywords)
    return []


@router.get("/feed")
def get_explore_feed(user_id: str = Depends(get_current_user)):
    prefs = _get_hidden_preferences(user_id)
    hidden_job_ids = set(prefs["hidden_job_ids"])
    hidden_companies = set(prefs["hidden_companies"])

    watched_res = supabase.table("ats_subscriptions").select("*").eq("user_id", user_id).execute()
    watched = watched_res.data or []

    # Recent direct-ATS jobs already in user's DB
    db_res = (
        supabase.table("jobs")
        .select("id, company, role_title, location, remote_type, url, official_apply_url, external_job_id, source, source_type, posting_date, fetched_at, raw_jd")
        .eq("user_id", user_id)
        .order("fetched_at", desc=True)
        .limit(60)
        .execute()
    )
    items: List[dict] = []
    seen_urls = set()

    for r in (db_res.data or []):
        src = (r.get("source") or "").lower()
        if src not in ("ats_sync", "ats_subscription", "funded_startup", "explore_ats", "himalayas"):
            continue
        url = (r.get("official_apply_url") or r.get("url") or "").strip()
        if not url or url in seen_urls:
            continue
        seen_urls.add(url)
        age = _compute_age_days(r.get("posting_date") or r.get("fetched_at"))
        if age > 30:
            continue
        items.append({
            "id": str(r.get("id")),
            "company": r.get("company") or "",
            "role_title": r.get("role_title") or "",
            "location": r.get("location") or "Remote",
            "remote_type": r.get("remote_type") or "unclear",
            "url": url,
            "external_job_id": r.get("external_job_id") or "",
            "source": "direct_ats",
            "source_type": r.get("source_type") or "direct_ats",
            "source_badge": "Direct ATS",
            "founder_email": "",
            "posting_date": (r.get("posting_date") or r.get("fetched_at") or "")[:10],
            "age_days": age,
            "stack_tags": extract_stack_tags(f"{r.get('role_title', '')} {r.get('raw_jd', '')}"),
            "saved_in_feed": True,
            "raw_jd": (r.get("raw_jd") or "")[:1200],
        })

    # Public founder & remote feeds (15-min TTL cache)
    for p in _get_public_feeds(force_refresh=False):
        url = (p.get("official_apply_url") or p.get("url") or "").strip()
        if not url or url in seen_urls:
            continue
        seen_urls.add(url)
        item_id = f"{p.get('source', 'pub')}_{p.get('external_job_id') or abs(hash(url))}"
        items.append({
            "id": item_id,
            "company": p.get("company") or "",
            "role_title": p.get("role_title") or "",
            "location": p.get("location") or "Remote",
            "remote_type": p.get("remote_type") or "remote",
            "url": url,
            "external_job_id": p.get("external_job_id") or "",
            "source": p.get("source") or "remotive",
            "source_type": p.get("source_type") or "api",
            "source_badge": p.get("source_badge") or "Remote",
            "founder_email": p.get("founder_email") or "",
            "posting_date": p.get("posting_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
            "age_days": _compute_age_days(p.get("posting_date")),
            "stack_tags": p.get("stack_tags") or extract_stack_tags(f"{p.get('role_title', '')} {p.get('raw_jd', '')}"),
            "saved_in_feed": False,
            "raw_jd": (p.get("raw_jd") or "")[:1200],
        })

    # Apply persistent user Hide Job / Block Company filters
    filtered = [
        it for it in items
        if it["id"] not in hidden_job_ids
        and (it.get("company") or "").strip().lower() not in hidden_companies
    ]
    filtered.sort(key=lambda x: x.get("age_days", 99))

    stats = {
        "total": len(filtered),
        "direct_ats": sum(1 for x in filtered if x["source"] == "direct_ats"),
        "hn_founders": sum(1 for x in filtered if x["source"] == "hn_founders"),
        "remotive": sum(1 for x in filtered if x["source"] == "remotive"),
        "himalayas": sum(1 for x in filtered if x["source"] == "himalayas"),
        "watched_companies": len(watched),
    }

    return {
        "jobs": filtered,
        "watched_companies": watched,
        "hidden_companies": sorted(hidden_companies),
        "stats": stats,
    }


@router.post("/watch-company")
@limiter.limit("20/minute")
def watch_company_ats(request: Request, req: WatchCompanyRequest, user_id: str = Depends(get_current_user)):
    company_input = (req.company_input or "").strip()
    if not company_input:
        raise HTTPException(status_code=400, detail="Company name or website is required")

    detected = detect_company_ats(company_input)
    if not detected.get("detected"):
        return {
            **detected,
            "added_count": 0,
            "closed_removed": 0,
            "message": f"No public ATS board detected for '{company_input}'. Try its career slug or capture postings with the Chrome Extension.",
        }

    ats_sys = detected["ats_system"]
    token = detected["company_token"]

    # Upsert into ats_subscriptions if not already present
    existing = (
        supabase.table("ats_subscriptions")
        .select("id")
        .eq("user_id", user_id)
        .eq("company_token", token)
        .eq("ats_system", ats_sys)
        .execute()
        .data
        or []
    )
    if not existing:
        try:
            supabase.table("ats_subscriptions").insert({
                "user_id": user_id,
                "company_token": token,
                "ats_system": ats_sys,
                "target_keywords": (req.keywords or "").strip(),
            }).execute()
        except Exception as exc:
            logger.warning("Could not save ats_subscription for %s: %s", token, exc)

    kw_list = [k.strip() for k in (req.keywords or "").split(",") if k.strip()] or None
    live_jobs = _fetch_by_ats(ats_sys, token, kw_list)
    live_urls = {(j.get("official_apply_url") or j.get("url") or "") for j in live_jobs if (j.get("official_apply_url") or j.get("url"))}
    live_ext_ids = {str(j.get("external_job_id")) for j in live_jobs if j.get("external_job_id")}

    added_count = 0
    for jd in live_jobs[:15]:
        try:
            p_req = ParseRequest(
                raw_jd=jd.get("raw_jd") or f"{jd.get('role_title')} at {token}",
                source="explore_ats",
                source_type=jd.get("source_type") or ats_sys,
                source_confidence=0.95,
                url=jd.get("url"),
                official_apply_url=jd.get("official_apply_url") or jd.get("url"),
                external_job_id=jd.get("external_job_id"),
                company_name=jd.get("company") or token.title(),
                role_title=jd.get("role_title"),
                use_groq=False,
            )
            res = process_and_store_job(p_req, user_id=user_id, skip_analysis=True)
            jid = res.get("job_id")
            if jid and not res.get("is_duplicate"):
                added_count += 1
                try:
                    p_job = parse_job_description(p_req.raw_jd, use_groq=False, deterministic_only=True)
                    p_job.company = p_req.company_name or p_job.company
                    p_job.role_title = p_req.role_title or p_job.role_title
                    run_instant_deterministic_analysis(jid, user_id, p_job, p_req.raw_jd)
                except Exception:
                    pass
        except Exception as exc:
            logger.warning("Failed storing watched ATS job: %s", exc)

    diff_res = diff_and_prune_closed_ats_jobs(user_id, token, live_urls, live_ext_ids)
    return {
        **detected,
        "added_count": added_count,
        "closed_removed": diff_res["closed_removed"],
        "protected_kept": diff_res["protected_kept"],
        "message": f"Detected {ats_sys.title()} board for '{token}': added {added_count} new roles, cleared {diff_res['closed_removed']} closed roles.",
    }


@router.post("/sync-live")
@limiter.limit("10/minute")
def sync_live_explore(request: Request, user_id: str = Depends(get_current_user)):
    refreshed = _get_public_feeds(force_refresh=True)
    subs = (supabase.table("ats_subscriptions").select("*").eq("user_id", user_id).limit(5).execute().data or [])
    closed_total = 0
    for sub in subs:
        ats_sys = sub.get("ats_system") or ""
        token = sub.get("company_token") or ""
        kw_list = [k.strip() for k in (sub.get("target_keywords") or "").split(",") if k.strip()] or None
        live_jobs = _fetch_by_ats(ats_sys, token, kw_list)
        live_urls = {(j.get("official_apply_url") or j.get("url") or "") for j in live_jobs if (j.get("official_apply_url") or j.get("url"))}
        live_ext_ids = {str(j.get("external_job_id")) for j in live_jobs if j.get("external_job_id")}
        diff = diff_and_prune_closed_ats_jobs(user_id, token, live_urls, live_ext_ids)
        closed_total += diff["closed_removed"]
    return {
        "status": "ok",
        "public_roles_refreshed": len(refreshed),
        "watched_synced": len(subs),
        "closed_removed": closed_total,
    }


@router.post("/hide")
def hide_explore_item(req: HideRequest, user_id: str = Depends(get_current_user)):
    if not req.job_id and not req.company:
        raise HTTPException(status_code=400, detail="Provide job_id or company to hide/unhide")
    updated = _update_hidden_preferences(user_id, job_id=req.job_id, company=req.company, unhide=req.unhide)
    return {"status": "ok", **updated}


@router.post("/save-to-feed")
@limiter.limit("30/minute")
def save_explore_job_to_feed(request: Request, req: SaveExploreJobRequest, user_id: str = Depends(get_current_user)):
    p_req = ParseRequest(
        raw_jd=req.raw_jd or f"{req.role_title} at {req.company}",
        source=req.source or "explore_ats",
        source_type=req.source_type or "direct_ats",
        source_confidence=0.9,
        url=req.url,
        official_apply_url=req.url,
        external_job_id=req.external_job_id,
        company_name=req.company,
        role_title=req.role_title,
        use_groq=False,
    )
    res = process_and_store_job(p_req, user_id=user_id, skip_analysis=True)
    jid = res.get("job_id")
    if jid:
        try:
            p_job = parse_job_description(p_req.raw_jd, use_groq=False, deterministic_only=True)
            p_job.company = req.company
            p_job.role_title = req.role_title
            run_instant_deterministic_analysis(jid, user_id, p_job, p_req.raw_jd)
        except Exception:
            pass
    return {"status": "ok", "job_id": jid, "is_duplicate": bool(res.get("is_duplicate"))}
