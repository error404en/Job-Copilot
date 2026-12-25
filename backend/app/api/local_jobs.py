"""
local_jobs.py

Dynamic area-focused & small/mid-size company job discovery API (`/api/local`).
Reads the user's saved `base_location` (or explicit areas query param), automatically
expands adjacent commuter cities (e.g. Gurgaon / Noida / Delhi / Faridabad / Ghaziabad),
hides global mega-MNCs by default, and discovers live entry-level listings from
LinkedIn, Indeed, and Glassdoor.
"""

import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from app.api.profile import get_or_create_user_profile
from app.db.supabase_client import supabase
from app.middleware.auth import get_current_user
from app.services.jd_parser import is_entry_level_eligible, parse_job_description_deterministic
from app.services.job_pipeline import (
    ParseRequest,
    process_and_store_job,
    run_instant_deterministic_analysis,
)
from app.services.local_discovery import (
    build_local_portal_links,
    classify_company_tier,
    detect_source_platform,
    fetch_all_local_sources,
    match_job_to_areas,
    parse_user_areas,
)

router = APIRouter()
logger = logging.getLogger(__name__)


class LocalSyncRequest(BaseModel):
    areas: Optional[List[str]] = None
    roles: Optional[List[str]] = None
    hide_mega_mncs: bool = True
    save_areas_to_profile: bool = False


@router.get("/jobs")
def get_local_jobs(
    areas: Optional[str] = Query(None),
    include_adjacent: bool = Query(True),
    include_remote: bool = Query(False),
    hide_mega_mncs: bool = Query(True),
    eligible_only: bool = Query(True),
    include_stale: bool = Query(False),
    max_age_days: int = Query(30),
    source: Optional[str] = Query(None),
    user_id: str = Depends(get_current_user),
):
    from app.api.jobs import _apply_analysis_and_eligibility_gate
    from app.services.direct_apply_resolver import enrich_job_vital_factors

    profile = get_or_create_user_profile(user_id)
    explicit_list = [a.strip() for a in areas.split(",") if a.strip()] if areas else None
    area_info = parse_user_areas(profile.get("base_location") or "", explicit_list)

    tokens = area_info["match_tokens"] if include_adjacent else area_info["primary_tokens"]
    active_areas = (
        area_info["primary_areas"] + area_info["adjacent_areas"]
        if include_adjacent
        else area_info["primary_areas"]
    )
    target_roles = profile.get("target_roles") or ["Software Engineer"]
    primary_role = target_roles[0] if target_roles else "Software Engineer"

    res = (
        supabase.table("jobs")
        .select("*, job_analyses(*)")
        .eq("user_id", user_id)
        .order("fetched_at", desc=True)
        .execute()
    )
    all_jobs = res.data or []

    hidden_mnc_count = 0
    hidden_ineligible_count = 0
    hidden_stale_count = 0
    results: List[Dict[str, Any]] = []
    source_filter = (source or "").strip().lower()

    for j in all_jobs:
        _apply_analysis_and_eligibility_gate(j)
        enrich_job_vital_factors(j)
        matched_area = match_job_to_areas(
            j.get("location") or "",
            j.get("raw_jd") or "",
            tokens,
            include_remote=include_remote,
        )
        if not matched_area:
            continue

        company_tier = classify_company_tier(j.get("company") or "")
        source_platform = detect_source_platform(j)

        if hide_mega_mncs and company_tier == "mega_mnc":
            hidden_mnc_count += 1
            continue

        if eligible_only and (
            j.get("entry_level_eligible") is not True or j.get("verdict") == "skip"
        ):
            hidden_ineligible_count += 1
            continue

        if not include_stale and (j.get("age_days") or 0) > max_age_days:
            hidden_stale_count += 1
            continue

        if source_filter and source_filter != "all":
            if source_filter == "direct_ats":
                if source_platform not in ("Direct ATS", "Startup ATS"):
                    continue
            elif source_platform.lower() != source_filter:
                continue

        results.append(
            {
                **j,
                "matched_area": matched_area,
                "company_tier": company_tier,
                "source_platform": source_platform,
            }
        )

    tier_rank = {"small_mid": 0, "funded_startup": 1, "mega_mnc": 2}
    results.sort(
        key=lambda x: (
            tier_rank.get(x.get("company_tier", "small_mid"), 2),
            -(
                x.get("freshness_rank_score")
                if isinstance(x.get("freshness_rank_score"), (int, float))
                else (x.get("match_score") if isinstance(x.get("match_score"), (int, float)) else -1)
            ),
            x.get("age_days") if isinstance(x.get("age_days"), (int, float)) else 999,
        )
    )

    return {
        "jobs": results,
        "total": len(results),
        "primary_areas": area_info["primary_areas"],
        "adjacent_areas": area_info["adjacent_areas"],
        "active_areas": active_areas,
        "used_default_suggestion": area_info["used_default_suggestion"],
        "hidden_mnc_count": hidden_mnc_count,
        "hidden_ineligible_count": hidden_ineligible_count,
        "hidden_stale_count": hidden_stale_count,
        "portal_links": build_local_portal_links(active_areas, primary_role),
    }


@router.post("/sync")
def sync_local_jobs(
    req: LocalSyncRequest,
    user_id: str = Depends(get_current_user),
):
    profile = get_or_create_user_profile(user_id)
    area_info = parse_user_areas(profile.get("base_location") or "", req.areas)
    active_areas = area_info["primary_areas"]

    if req.save_areas_to_profile and active_areas:
        joined = ", ".join(active_areas)
        try:
            if profile.get("id"):
                supabase.table("user_profile").update({"base_location": joined}).eq("id", profile["id"]).eq("user_id", user_id).execute()
        except Exception as e:
            logger.warning("[LocalJobs] Could not save base_location: %s", e)

    role_keywords = req.roles or (profile.get("target_roles") or ["Software Engineer", "Python Developer"])
    raw_candidates = fetch_all_local_sources(active_areas, role_keywords)

    existing_urls = set()
    existing_keys = set()
    try:
        ex_res = supabase.table("jobs").select("url, company, role_title").eq("user_id", user_id).execute()
        for r in ex_res.data or []:
            if r.get("url"):
                existing_urls.add(r["url"])
            c = (r.get("company") or "").strip().lower()
            t = (r.get("role_title") or "").strip().lower()
            if c and t:
                existing_keys.add((c, t))
    except Exception:
        pass

    resumes = []
    try:
        r_res = supabase.table("resume_versions").select("*").eq("user_id", user_id).execute()
        resumes = r_res.data or []
    except Exception:
        pass

    synced_count = 0
    skipped_duplicates = 0
    filtered_senior_or_mnc = 0
    sources_breakdown = {"linkedin": 0, "indeed": 0, "glassdoor": 0}

    for cand in raw_candidates:
        comp = (cand.get("company") or "").strip()
        role_t = (cand.get("role_title") or "").strip()
        raw_jd = (cand.get("raw_jd") or "").strip()
        j_url = (cand.get("url") or "").strip()
        src_type = (cand.get("source_type") or "linkedin").lower()

        if req.hide_mega_mncs and classify_company_tier(comp) == "mega_mnc":
            filtered_senior_or_mnc += 1
            continue

        ok_elig, _ = is_entry_level_eligible(role_t, raw_jd)
        if not ok_elig:
            filtered_senior_or_mnc += 1
            continue

        dedup_key = (comp.lower(), role_t.lower())
        if (j_url and j_url in existing_urls) or dedup_key in existing_keys:
            skipped_duplicates += 1
            continue

        parsed_obj = parse_job_description_deterministic(raw_jd)
        parsed_obj.company = comp or parsed_obj.company
        parsed_obj.role_title = role_t or parsed_obj.role_title
        if cand.get("location"):
            parsed_obj.location = cand["location"]

        try:
            p_req = ParseRequest(
                raw_jd=raw_jd,
                source=cand.get("source") or f"local_{src_type}",
                source_type=src_type,
                source_confidence=cand.get("source_confidence", 0.85),
                url=j_url,
                official_apply_url=cand.get("official_apply_url") or j_url,
                external_job_id=cand.get("external_job_id"),
                company_name=comp,
                role_title=role_t,
                use_groq=False,
            )
            out = process_and_store_job(p_req, user_id=user_id, background_tasks=None, skip_analysis=True)
            if j_url:
                existing_urls.add(j_url)
            existing_keys.add(dedup_key)

            if out.get("is_duplicate"):
                skipped_duplicates += 1
                continue
            if out.get("is_rejected"):
                filtered_senior_or_mnc += 1
                continue

            job_id = out.get("job_id")
            if job_id:
                analysis_row = None
                try:
                    analysis_row = run_instant_deterministic_analysis(
                        job_id, user_id, parsed_obj, raw_jd, profile, resumes
                    )
                except Exception as score_err:
                    logger.warning("[LocalJobs] Instant score failed for %s: %s", job_id, score_err)

                if analysis_row and analysis_row.get("verdict") == "skip":
                    try:
                        supabase.table("jobs").delete().eq("id", job_id).eq("user_id", user_id).execute()
                    except Exception:
                        pass
                    filtered_senior_or_mnc += 1
                    continue

                synced_count += 1
                if src_type in sources_breakdown:
                    sources_breakdown[src_type] += 1
        except Exception as store_err:
            logger.warning("[LocalJobs] Store failed for %s - %s: %s", comp, role_t, store_err)

    return {
        "status": "ok",
        "areas_scanned": active_areas,
        "synced_count": synced_count,
        "skipped_duplicates": skipped_duplicates,
        "filtered_senior_or_mnc": filtered_senior_or_mnc,
        "sources_breakdown": sources_breakdown,
    }
