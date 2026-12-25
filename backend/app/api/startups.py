"""
startups.py

Curated directory and live ATS fetcher for recently funded YC & high-growth startups
(verified live Ashby and Greenhouse boards). Designed to surface high-odds engineering
roles where startup teams hire faster than traditional MNCs.
"""

import concurrent.futures
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from app.api.profile import get_or_create_user_profile
from app.db.supabase_client import supabase
from app.middleware.auth import get_current_user
from app.models.job import ParsedJob
from app.services.jd_parser import parse_job_description_deterministic, is_entry_level_eligible
from app.services.job_fetcher import (
    fetch_ashby_jobs,
    fetch_greenhouse_jobs,
    fetch_lever_jobs,
    check_role_location_and_relocation,
)
from app.services.job_pipeline import ParseRequest, process_and_store_job, run_instant_deterministic_analysis
from app.services.high_response_boards import (
    fetch_himalayas_jobs,
    fetch_high_response_web_boards,
    build_high_response_board_links,
)

router = APIRouter()
logger = logging.getLogger(__name__)

# All 22 boards verified live via Ashby / Greenhouse posting APIs
FUNDED_STARTUPS_DIRECTORY: List[Dict[str, Any]] = [
    {
        "id": "resend",
        "name": "Resend",
        "ats": "ashby",
        "token": "resend",
        "yc_batch": "YC W23",
        "stage": "seed_series_a",
        "funding_label": "YC W23 · Series A ($21M)",
        "sector": "Developer Email",
        "locations": ["Remote", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/resend",
        "description": "Modern developer-first email API platform backed by Y Combinator.",
    },
    {
        "id": "mintlify",
        "name": "Mintlify",
        "ats": "ashby",
        "token": "mintlify",
        "yc_batch": "YC W22",
        "stage": "seed_series_a",
        "funding_label": "YC W22 · Series A ($21M)",
        "sector": "AI Docs / DevTools",
        "locations": ["San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/mintlify",
        "description": "AI-native documentation infrastructure used by leading devtool startups.",
    },
    {
        "id": "vapi",
        "name": "Vapi",
        "ats": "ashby",
        "token": "vapi",
        "yc_batch": "YC W21",
        "stage": "seed_series_a",
        "funding_label": "YC W21 · Series A ($20M)",
        "sector": "Voice AI",
        "locations": ["San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/vapi",
        "description": "Developer platform for building and deploying low-latency voice AI agents.",
    },
    {
        "id": "composio",
        "name": "Composio",
        "ats": "ashby",
        "token": "composio",
        "yc_batch": None,
        "stage": "seed_series_a",
        "funding_label": "Series A ($29M · India/US)",
        "sector": "AI Agent Tooling",
        "locations": ["Bengaluru", "San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/composio",
        "description": "Tooling and integration platform connecting AI agents to 250+ SaaS apps.",
    },
    {
        "id": "sarvam",
        "name": "Sarvam AI",
        "ats": "ashby",
        "token": "sarvam",
        "yc_batch": None,
        "stage": "seed_series_a",
        "funding_label": "Series A ($41M · India)",
        "sector": "Indic Frontier AI",
        "locations": ["Bengaluru", "India"],
        "remote_friendly": False,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/sarvam",
        "description": "India's flagship full-stack GenAI startup building Indic LLMs and voice systems.",
    },
    {
        "id": "supabase",
        "name": "Supabase",
        "ats": "ashby",
        "token": "supabase",
        "yc_batch": "YC S20",
        "stage": "series_b",
        "funding_label": "YC S20 · Series C ($116M)",
        "sector": "Postgres / Backend Cloud",
        "locations": ["Remote (Global)", "India"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/supabase",
        "description": "Open-source Postgres developer platform hiring globally remote engineers.",
    },
    {
        "id": "posthog",
        "name": "PostHog",
        "ats": "ashby",
        "token": "posthog",
        "yc_batch": "YC W20",
        "stage": "series_b",
        "funding_label": "YC W20 · Series D ($107M)",
        "sector": "Product Analytics",
        "locations": ["Remote (Global)"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/posthog",
        "description": "All-in-one open-source product OS with transparent salaries and remote culture.",
    },
    {
        "id": "replit",
        "name": "Replit",
        "ats": "ashby",
        "token": "replit",
        "yc_batch": "YC W18",
        "stage": "series_b",
        "funding_label": "YC W18 · Series B ($222M)",
        "sector": "AI Coding Platform",
        "locations": ["San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/replit",
        "description": "AI-powered software creation platform building autonomous coding agents.",
    },
    {
        "id": "deepgram",
        "name": "Deepgram",
        "ats": "ashby",
        "token": "deepgram",
        "yc_batch": "YC W16",
        "stage": "series_b",
        "funding_label": "YC W16 · Series B ($85M)",
        "sector": "Speech AI",
        "locations": ["Remote", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/deepgram",
        "description": "Real-time speech-to-text, text-to-speech, and audio intelligence APIs.",
    },
    {
        "id": "linear",
        "name": "Linear",
        "ats": "ashby",
        "token": "linear",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($52M)",
        "sector": "DevTools / Product",
        "locations": ["Remote (US/EU)"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/linear",
        "description": "High-craft issue tracking and product planning platform for software teams.",
    },
    {
        "id": "modal",
        "name": "Modal",
        "ats": "ashby",
        "token": "modal",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($87M)",
        "sector": "AI Cloud Infra",
        "locations": ["New York", "Stockholm", "Remote"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/modal",
        "description": "Serverless GPU cloud infrastructure for deploying AI/ML workloads in seconds.",
    },
    {
        "id": "livekit",
        "name": "LiveKit",
        "ats": "ashby",
        "token": "livekit",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($67M)",
        "sector": "Realtime Voice/Video AI",
        "locations": ["Remote", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/livekit",
        "description": "Open-source real-time voice and video infrastructure powering AI agents.",
    },
    {
        "id": "clerk",
        "name": "Clerk",
        "ats": "ashby",
        "token": "clerk",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($55M)",
        "sector": "Auth / DevTools",
        "locations": ["Remote", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/clerk",
        "description": "Complete authentication and user management platform for modern web apps.",
    },
    {
        "id": "pinecone",
        "name": "Pinecone",
        "ats": "ashby",
        "token": "pinecone",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($138M)",
        "sector": "Vector Database / AI",
        "locations": ["New York", "San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/pinecone",
        "description": "Managed vector database built for production RAG and semantic search.",
    },
    {
        "id": "clay",
        "name": "Clay",
        "ats": "ashby",
        "token": "claylabs",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($62M)",
        "sector": "AI GTM / Data",
        "locations": ["New York", "San Francisco"],
        "remote_friendly": False,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/claylabs",
        "description": "AI research and workflow automation engine for go-to-market teams.",
    },
    {
        "id": "mercor",
        "name": "Mercor",
        "ats": "ashby",
        "token": "mercor",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($132M · US/India)",
        "sector": "AI Talent / Eval",
        "locations": ["San Francisco", "Bengaluru", "Remote"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/mercor",
        "description": "AI-powered talent platform connecting engineers globally with top labs.",
    },
    {
        "id": "elevenlabs",
        "name": "ElevenLabs",
        "ats": "ashby",
        "token": "elevenlabs",
        "yc_batch": None,
        "stage": "growth",
        "funding_label": "Series C ($281M)",
        "sector": "Voice & Audio AI",
        "locations": ["London", "New York", "Remote (Global)"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/elevenlabs",
        "description": "Leading generative audio and voice AI research company hiring remotely.",
    },
    {
        "id": "perplexity",
        "name": "Perplexity",
        "ats": "ashby",
        "token": "perplexity",
        "yc_batch": None,
        "stage": "growth",
        "funding_label": "Series D ($500M+)",
        "sector": "AI Answer Engine",
        "locations": ["San Francisco", "London", "Remote"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/perplexity",
        "description": "Conversational AI answer engine scaling real-time search and inference.",
    },
    {
        "id": "harvey",
        "name": "Harvey",
        "ats": "ashby",
        "token": "harvey",
        "yc_batch": None,
        "stage": "growth",
        "funding_label": "Series D ($300M+)",
        "sector": "Enterprise Legal AI",
        "locations": ["San Francisco", "New York", "London", "Bengaluru"],
        "remote_friendly": False,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/harvey",
        "description": "Domain-specific generative AI platform for legal and professional services.",
    },
    {
        "id": "ramp",
        "name": "Ramp",
        "ats": "ashby",
        "token": "ramp",
        "yc_batch": None,
        "stage": "growth",
        "funding_label": "Series D ($1.2B)",
        "sector": "Fintech Automation",
        "locations": ["New York", "San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/ramp",
        "description": "Fast-growing finance automation platform built by high-velocity engineering teams.",
    },
    {
        "id": "vercel",
        "name": "Vercel",
        "ats": "greenhouse",
        "token": "vercel",
        "yc_batch": None,
        "stage": "growth",
        "funding_label": "Series E ($563M)",
        "sector": "Frontend & AI Cloud",
        "locations": ["San Francisco", "Remote (Global)"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://boards.greenhouse.io/vercel",
        "description": "Cloud platform behind Next.js and the AI SDK with global remote roles.",
    },
    {
        "id": "together",
        "name": "Together AI",
        "ats": "greenhouse",
        "token": "togetherai",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($228M)",
        "sector": "AI Inference Cloud",
        "locations": ["San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://boards.greenhouse.io/togetherai",
        "description": "Fast inference and fine-tuning cloud for open-source foundation models.",
    },
    {
        "id": "atlys",
        "name": "Atlys",
        "ats": "ashby",
        "token": "atlys",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($32M · Delhi/NCR)",
        "sector": "Travel Tech",
        "locations": ["Delhi", "Gurugram", "Bengaluru"],
        "remote_friendly": False,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/atlys",
        "description": "High-growth visa and travel automation startup with major engineering hub in Delhi/NCR.",
    },
    {
        "id": "firecrawl",
        "name": "Firecrawl",
        "ats": "ashby",
        "token": "firecrawl",
        "yc_batch": "YC S22",
        "stage": "seed_series_a",
        "funding_label": "YC S22 · Seed/Series A",
        "sector": "AI Web Data Infra",
        "locations": ["Remote (Global)", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/firecrawl",
        "description": "Open-source web data API for AI agents and LLM pipelines, hiring globally remote.",
    },
    {
        "id": "greptile",
        "name": "Greptile",
        "ats": "ashby",
        "token": "greptile",
        "yc_batch": "YC W24",
        "stage": "seed_series_a",
        "funding_label": "YC W24 · Series A",
        "sector": "AI Code Intelligence",
        "locations": ["San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/greptile",
        "description": "AI code review and codebase understanding engine backed by Y Combinator.",
    },
    {
        "id": "gumloop",
        "name": "Gumloop",
        "ats": "ashby",
        "token": "gumloop",
        "yc_batch": "YC W24",
        "stage": "seed_series_a",
        "funding_label": "YC W24 · Series A ($17M)",
        "sector": "AI Workflow Automation",
        "locations": ["San Francisco", "Remote"],
        "remote_friendly": True,
        "india_friendly": False,
        "careers_url": "https://jobs.ashbyhq.com/gumloop",
        "description": "No-code AI automation platform helping teams chain LLM workflows together.",
    },
    {
        "id": "infisical",
        "name": "Infisical",
        "ats": "ashby",
        "token": "infisical",
        "yc_batch": "YC W23",
        "stage": "seed_series_a",
        "funding_label": "YC W23 · Series A",
        "sector": "Open-Source Security / DevTools",
        "locations": ["Remote (Global)", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/infisical",
        "description": "Open-source secret management and security platform hiring globally remote engineers.",
    },
    {
        "id": "e2b",
        "name": "E2B",
        "ats": "ashby",
        "token": "e2b",
        "yc_batch": None,
        "stage": "seed_series_a",
        "funding_label": "Seed/Series A ($21M)",
        "sector": "AI Agent Sandboxes",
        "locations": ["Remote (Global)", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/e2b",
        "description": "Cloud sandbox infrastructure built for running code generated by AI agents.",
    },
    {
        "id": "coderabbit",
        "name": "CodeRabbit",
        "ats": "ashby",
        "token": "coderabbit",
        "yc_batch": None,
        "stage": "seed_series_a",
        "funding_label": "Series A ($16M · India/Remote)",
        "sector": "AI Code Review",
        "locations": ["Bengaluru", "Remote (Global)", "San Francisco"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/coderabbit",
        "description": "AI-powered pull request review platform hiring in India and globally remote.",
    },
    {
        "id": "n8n",
        "name": "n8n",
        "ats": "ashby",
        "token": "n8n",
        "yc_batch": None,
        "stage": "series_b",
        "funding_label": "Series B ($60M · Global Remote)",
        "sector": "AI Workflow Automation",
        "locations": ["Remote (Global)", "Berlin"],
        "remote_friendly": True,
        "india_friendly": True,
        "careers_url": "https://jobs.ashbyhq.com/n8n",
        "description": "Fair-code workflow automation and AI agent platform with global remote engineering.",
    },
    {
        "id": "fampay",
        "name": "FamPay",
        "ats": "lever",
        "token": "fampay",
        "yc_batch": "YC S19",
        "stage": "series_b",
        "funding_label": "YC S19 · Series A/B ($42M · India)",
        "sector": "Consumer Fintech (India)",
        "locations": ["Bengaluru", "India"],
        "remote_friendly": False,
        "india_friendly": True,
        "careers_url": "https://jobs.lever.co/fampay",
        "description": "YC-backed Indian fintech building payments and banking products for Gen Z.",
    },
    {
        "id": "cred",
        "name": "CRED",
        "ats": "lever",
        "token": "cred",
        "yc_batch": None,
        "stage": "growth",
        "funding_label": "India Product Tech",
        "sector": "Fintech (India)",
        "locations": ["Bengaluru", "India"],
        "remote_friendly": False,
        "india_friendly": True,
        "careers_url": "https://jobs.lever.co/cred",
        "description": "High-craft Indian fintech product company hiring engineering talent in Bengaluru.",
    },
    {
        "id": "zeta",
        "name": "Zeta",
        "ats": "lever",
        "token": "zeta",
        "yc_batch": None,
        "stage": "growth",
        "funding_label": "Banking Tech (India)",
        "sector": "Fintech Infra (India)",
        "locations": ["Bengaluru", "Hyderabad", "India"],
        "remote_friendly": False,
        "india_friendly": True,
        "careers_url": "https://jobs.lever.co/zeta",
        "description": "Next-gen banking tech infrastructure platform with major Indian engineering teams.",
    },
]

_STARTUP_BY_ID = {s["id"]: s for s in FUNDED_STARTUPS_DIRECTORY}
_STARTUP_BY_NAME_LOWER = {s["name"].lower(): s for s in FUNDED_STARTUPS_DIRECTORY}


class StartupSyncRequest(BaseModel):
    startup_ids: Optional[List[str]] = None
    yc_only: bool = False
    stage: Optional[str] = None
    max_per_startup: int = 3
    eligible_only: bool = True
    india_or_remote_only: bool = True
    include_himalayas: bool = True


def _derive_keywords(profile: dict) -> List[str]:
    base = ["software", "engineer", "backend", "fullstack", "full stack", "ai", "ml", "developer", "intern", "data"]
    for role in (profile.get("target_roles") or []):
        r_low = str(role).lower().strip()
        if r_low and r_low not in base:
            base.append(r_low)
    return base


def _fetch_for_startup(startup: Dict[str, Any], keywords: List[str]) -> List[Dict[str, Any]]:
    ats = startup["ats"]
    token = startup["token"]
    try:
        if ats == "ashby":
            return fetch_ashby_jobs(token, keywords) or []
        if ats == "greenhouse":
            return fetch_greenhouse_jobs(token, keywords) or []
        if ats == "lever":
            return fetch_lever_jobs(token, keywords) or []
    except Exception as e:
        logger.warning("[Startups] Fetch failed for %s (%s): %s", startup["name"], ats, e)
    return []


_BOARD_SOURCE_LABELS = {
    "himalayas": "Himalayas",
    "wellfound": "Wellfound",
    "hiring_cafe": "Hiring.cafe",
    "remote_co": "Remote.co",
}


def _infer_startup_source_platform(job: dict) -> str:
    src = (job.get("source") or "").lower()
    src_type = (job.get("source_type") or "").lower()
    for key, label in _BOARD_SOURCE_LABELS.items():
        if key in src or key in src_type:
            return label
    url = (job.get("official_apply_url") or job.get("url") or "").lower()
    if "himalayas.app" in url:
        return "Himalayas"
    if "wellfound.com" in url:
        return "Wellfound"
    if "hiring.cafe" in url:
        return "Hiring.cafe"
    if "remote.co" in url:
        return "Remote.co"
    return "Startup ATS"


def _enrich_startup_job(job: dict) -> dict:
    from app.api.jobs import _apply_analysis_and_eligibility_gate

    _apply_analysis_and_eligibility_gate(job)
    loc_info = check_role_location_and_relocation(job.get("location") or "", job.get("raw_jd") or "")
    job["location_eligible"] = loc_info["is_eligible_for_indian_fresher"]

    comp_low = (job.get("company") or "").strip().lower()
    meta = _STARTUP_BY_NAME_LOWER.get(comp_low)
    if not meta:
        for k, v in _STARTUP_BY_NAME_LOWER.items():
            if k in comp_low or comp_low in k:
                meta = v
                break

    analyses = job.get("job_analyses") or []
    analysis = analyses[0] if analyses else {}
    return {
        **job,
        "source_platform": _infer_startup_source_platform(job),
        "match_score": job.get("match_score") if job.get("match_score") is not None else analysis.get("match_score"),
        "verdict": job.get("verdict") or analysis.get("verdict"),
        "matched_skills": job.get("matched_skills") or analysis.get("matched_keywords") or [],
        "missing_skills": job.get("missing_skills") or analysis.get("missing_keywords") or [],
        "fit_reason": job.get("fit_reason") or (job.get("reasoning") or "")[:220].strip(),
        "startup_meta": {
            "id": meta["id"],
            "yc_batch": meta["yc_batch"],
            "stage": meta["stage"],
            "funding_label": meta["funding_label"],
            "sector": meta["sector"],
            "remote_friendly": meta["remote_friendly"],
            "india_friendly": meta["india_friendly"],
            "careers_url": meta["careers_url"],
        } if meta else None,
    }


@router.get("/directory")
def get_startups_directory(
    yc_only: Optional[bool] = Query(None),
    stage: Optional[str] = Query(None),
    sector: Optional[str] = Query(None),
    remote_only: Optional[bool] = Query(None),
    india_only: Optional[bool] = Query(None),
    eligible_only: Optional[bool] = Query(None),
    user_id: str = Depends(get_current_user),
):
    results = list(FUNDED_STARTUPS_DIRECTORY)
    if eligible_only is True:
        results = [s for s in results if s.get("india_friendly")]
    if yc_only is True:
        results = [s for s in results if s.get("yc_batch")]
    if stage and stage.lower() != "all":
        results = [s for s in results if s.get("stage") == stage.lower()]
    if sector and sector.lower() != "all":
        sec_low = sector.lower()
        results = [s for s in results if sec_low in (s.get("sector") or "").lower()]
    if remote_only is True:
        results = [s for s in results if s.get("remote_friendly")]
    if india_only is True:
        results = [s for s in results if s.get("india_friendly")]

    return {"startups": results, "total": len(results)}


@router.post("/sync")
def sync_funded_startup_jobs(
    req: StartupSyncRequest,
    user_id: str = Depends(get_current_user),
):
    profile = get_or_create_user_profile(user_id)
    keywords = _derive_keywords(profile)
    cap = max(1, min(req.max_per_startup, 8))

    if req.startup_ids:
        selected = [_STARTUP_BY_ID[sid] for sid in req.startup_ids if sid in _STARTUP_BY_ID]
    else:
        pool = list(FUNDED_STARTUPS_DIRECTORY)
        if req.india_or_remote_only:
            pool = [s for s in pool if s.get("india_friendly")]
        if req.yc_only:
            pool = [s for s in pool if s.get("yc_batch")]
        if req.stage and req.stage.lower() != "all":
            pool = [s for s in pool if s.get("stage") == req.stage.lower()]
        # Prioritize Seed/Series A + YC + India-friendly startups first (max 14 per click)
        pool.sort(key=lambda s: (
            0 if s.get("stage") == "seed_series_a" else (1 if s.get("stage") == "series_b" else 2),
            0 if s.get("yc_batch") else 1,
            0 if s.get("india_friendly") else 1,
        ))
        selected = pool[:20]

    if not selected:
        return {
            "status": "ok",
            "startups_scanned": 0,
            "synced_count": 0,
            "skipped_duplicates": 0,
            "filtered_out_ineligible": 0,
        }

    # Pre-fetch existing URLs & user resumes once
    existing_urls = set()
    try:
        ex_res = supabase.table("jobs").select("url").eq("user_id", user_id).execute()
        existing_urls = {r["url"] for r in (ex_res.data or []) if r.get("url")}
    except Exception:
        pass

    resumes = []
    try:
        r_res = supabase.table("resume_versions").select("*").eq("user_id", user_id).execute()
        resumes = r_res.data or []
    except Exception:
        pass

    fetched_batches: Dict[str, List[Dict[str, Any]]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
        future_map = {executor.submit(_fetch_for_startup, s, keywords): s for s in selected}
        for fut in concurrent.futures.as_completed(future_map):
            s = future_map[fut]
            try:
                fetched_batches[s["id"]] = fut.result() or []
            except Exception as e:
                logger.warning("[Startups] Worker failed for %s: %s", s["name"], e)
                fetched_batches[s["id"]] = []

    synced_count = 0
    skipped_duplicates = 0
    filtered_out_ineligible = 0

    for s in selected:
        postings = fetched_batches.get(s["id"], [])
        taken = 0
        for jd in postings:
            if taken >= cap:
                break
            j_url = jd.get("url")
            if j_url and j_url in existing_urls:
                skipped_duplicates += 1
                continue
            raw_jd_text = jd.get("raw_jd") or f"{jd.get('role_title', 'Engineer')} at {s['name']}. {s['description']}"
            role_title_text = jd.get("role_title") or "Software Engineer"
            loc_text = jd.get("location") or ""
            parsed_obj = parse_job_description_deterministic(raw_jd_text)
            parsed_obj.company = s["name"]
            parsed_obj.role_title = role_title_text
            if loc_text:
                parsed_obj.location = loc_text
            ok_elig, _ = is_entry_level_eligible(
                role_title_text,
                raw_jd_text,
                parsed_obj.seniority_required or "",
                parsed_obj.min_years_experience,
            )
            if not ok_elig:
                filtered_out_ineligible += 1
                continue
            if req.india_or_remote_only:
                loc_info = check_role_location_and_relocation(loc_text, raw_jd_text)
                if not loc_info["is_eligible_for_indian_fresher"]:
                    filtered_out_ineligible += 1
                    continue
            try:
                p_req = ParseRequest(
                    raw_jd=raw_jd_text,
                    source="funded_startup",
                    source_type=s["ats"],
                    source_confidence=1.0,
                    url=j_url,
                    official_apply_url=jd.get("official_apply_url") or j_url,
                    external_job_id=jd.get("external_job_id"),
                    company_name=s["name"],
                    role_title=role_title_text,
                    use_groq=False,
                )
                out = process_and_store_job(p_req, user_id=user_id, background_tasks=None, skip_analysis=True)
                if j_url:
                    existing_urls.add(j_url)
                if out.get("is_duplicate"):
                    skipped_duplicates += 1
                    continue
                if out.get("is_rejected"):
                    filtered_out_ineligible += 1
                    continue
                job_id = out.get("job_id")
                if job_id:
                    analysis_row = None
                    try:
                        analysis_row = run_instant_deterministic_analysis(job_id, user_id, parsed_obj, p_req.raw_jd, profile, resumes)
                    except Exception as score_err:
                        logger.warning("[Startups] Instant score failed for %s: %s", job_id, score_err)

                    if req.eligible_only and analysis_row and analysis_row.get("verdict") == "skip":
                        # Remove freshly ingested low-odds/skip row so only actionable eligible startup jobs appear
                        try:
                            supabase.table("jobs").delete().eq("id", job_id).eq("user_id", user_id).execute()
                        except Exception:
                            pass
                        filtered_out_ineligible += 1
                        continue

                    synced_count += 1
                    taken += 1
            except Exception as store_err:
                logger.warning("[Startups] Store failed for %s role: %s", s["name"], store_err)

    himalayas_synced = 0
    if req.include_himalayas and not req.startup_ids:
        try:
            h_jobs = fetch_himalayas_jobs(
                target_roles=profile.get("target_roles") or [],
                india_or_worldwide=req.india_or_remote_only,
                max_jobs=12,
            )
            for hj in h_jobs:
                j_url = hj.get("url")
                if j_url and j_url in existing_urls:
                    skipped_duplicates += 1
                    continue
                parsed_obj = parse_job_description_deterministic(hj.get("raw_jd") or "")
                parsed_obj.company = hj["company"]
                parsed_obj.role_title = hj["role_title"]
                parsed_obj.location = hj.get("location") or "Worldwide (Remote)"
                p_req = ParseRequest(
                    raw_jd=hj["raw_jd"],
                    source="himalayas",
                    source_type="himalayas",
                    source_confidence=0.95,
                    url=j_url,
                    official_apply_url=j_url,
                    external_job_id=hj.get("external_job_id"),
                    company_name=hj["company"],
                    role_title=hj["role_title"],
                    use_groq=False,
                )
                out = process_and_store_job(p_req, user_id=user_id, background_tasks=None, skip_analysis=True)
                if j_url:
                    existing_urls.add(j_url)
                if out.get("is_duplicate"):
                    skipped_duplicates += 1
                    continue
                if out.get("is_rejected"):
                    filtered_out_ineligible += 1
                    continue
                job_id = out.get("job_id")
                if job_id:
                    analysis_row = None
                    try:
                        analysis_row = run_instant_deterministic_analysis(job_id, user_id, parsed_obj, hj["raw_jd"], profile, resumes)
                    except Exception:
                        pass
                    if req.eligible_only and analysis_row and analysis_row.get("verdict") == "skip":
                        try:
                            supabase.table("jobs").delete().eq("id", job_id).eq("user_id", user_id).execute()
                        except Exception:
                            pass
                        filtered_out_ineligible += 1
                        continue
                    synced_count += 1
                    himalayas_synced += 1
        except Exception as h_err:
            logger.warning("[Startups] Himalayas sync failed: %s", h_err)

        # Also pull founder-posted HN "Who is Hiring" and Remotive remote startup roles
        try:
            from app.services.direct_ats_engine import fetch_hn_who_is_hiring, fetch_remotive_jobs
            extra_roles = []
            try:
                extra_roles.extend(fetch_hn_who_is_hiring(max_jobs=10, india_or_worldwide=req.india_or_remote_only))
            except Exception as hn_err:
                logger.warning("[Startups] HN sync failed: %s", hn_err)
            try:
                extra_roles.extend(fetch_remotive_jobs(max_jobs=10, india_or_worldwide=req.india_or_remote_only))
            except Exception as rm_err:
                logger.warning("[Startups] Remotive sync failed: %s", rm_err)

            for er in extra_roles:
                er_url = er.get("url")
                if not er_url or er_url in existing_urls:
                    skipped_duplicates += 1
                    continue
                ok_e, _ = is_entry_level_eligible(er.get("role_title") or "", er.get("raw_jd") or "")
                if not ok_e:
                    filtered_out_ineligible += 1
                    continue
                parsed_obj = parse_job_description_deterministic(er.get("raw_jd") or "")
                parsed_obj.company = er.get("company") or parsed_obj.company
                parsed_obj.role_title = er.get("role_title") or parsed_obj.role_title
                if er.get("location"):
                    parsed_obj.location = er["location"]
                p_req = ParseRequest(
                    raw_jd=er.get("raw_jd") or "",
                    source=er.get("source") or "hn_founders",
                    source_type=er.get("source_type") or "api",
                    source_confidence=0.9,
                    url=er_url,
                    official_apply_url=er.get("official_apply_url") or er_url,
                    external_job_id=er.get("external_job_id"),
                    company_name=er.get("company"),
                    role_title=er.get("role_title"),
                    use_groq=False,
                )
                out = process_and_store_job(p_req, user_id=user_id, background_tasks=None, skip_analysis=True)
                existing_urls.add(er_url)
                if out.get("is_duplicate"):
                    skipped_duplicates += 1
                    continue
                if out.get("is_rejected"):
                    filtered_out_ineligible += 1
                    continue
                jid = out.get("job_id")
                if jid:
                    try:
                        run_instant_deterministic_analysis(jid, user_id, parsed_obj, er.get("raw_jd") or "", profile, resumes)
                    except Exception:
                        pass
                    synced_count += 1
        except Exception as extra_err:
            logger.warning("[Startups] Extra startup feed sync failed: %s", extra_err)

    return {
        "status": "ok",
        "startups_scanned": len(selected),
        "synced_count": synced_count,
        "himalayas_synced": himalayas_synced,
        "skipped_duplicates": skipped_duplicates,
        "filtered_out_ineligible": filtered_out_ineligible,
    }


@router.post("/sync-boards")
def sync_high_response_boards(
    user_id: str = Depends(get_current_user),
):
    """
    Syncs entry-level software & AI roles directly from Himalayas' official public API
    plus best-effort compliant web search for Wellfound, Hiring.cafe, and Remote.co.
    """
    profile = get_or_create_user_profile(user_id)
    target_roles = profile.get("target_roles") or ["Software Engineer", "Backend Engineer", "AI Engineer"]
    areas = [a.strip() for a in (profile.get("base_location") or "India").split(",") if a.strip()]

    existing_urls = set()
    try:
        ex_res = supabase.table("jobs").select("url").eq("user_id", user_id).execute()
        existing_urls = {r["url"] for r in (ex_res.data or []) if r.get("url")}
    except Exception:
        pass

    resumes = []
    try:
        r_res = supabase.table("resume_versions").select("*").eq("user_id", user_id).execute()
        resumes = r_res.data or []
    except Exception:
        pass

    candidates: List[Dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        f_him = executor.submit(fetch_himalayas_jobs, target_roles, True, 20)
        f_web = executor.submit(fetch_high_response_web_boards, target_roles, areas, 8)
        for fut in (f_him, f_web):
            try:
                candidates.extend(fut.result() or [])
            except Exception as e:
                logger.warning("[HighResponseBoards] Worker failed: %s", e)

    synced_count = 0
    skipped_duplicates = 0
    filtered_out_ineligible = 0
    breakdown = {"himalayas": 0, "wellfound": 0, "hiring_cafe": 0, "remote_co": 0}

    for cand in candidates:
        j_url = cand.get("url")
        if j_url and j_url in existing_urls:
            skipped_duplicates += 1
            continue
        raw_jd_text = cand.get("raw_jd") or ""
        role_t = cand.get("role_title") or ""
        comp = cand.get("company") or ""
        src = cand.get("source") or "himalayas"

        ok_elig, _ = is_entry_level_eligible(role_t, raw_jd_text)
        if not ok_elig:
            filtered_out_ineligible += 1
            continue

        parsed_obj = parse_job_description_deterministic(raw_jd_text)
        parsed_obj.company = comp or parsed_obj.company
        parsed_obj.role_title = role_t or parsed_obj.role_title
        if cand.get("location"):
            parsed_obj.location = cand["location"]

        try:
            p_req = ParseRequest(
                raw_jd=raw_jd_text,
                source=src,
                source_type=cand.get("source_type") or src,
                source_confidence=cand.get("source_confidence", 0.9),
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
            if out.get("is_duplicate"):
                skipped_duplicates += 1
                continue
            if out.get("is_rejected"):
                filtered_out_ineligible += 1
                continue
            job_id = out.get("job_id")
            if job_id:
                analysis_row = None
                try:
                    analysis_row = run_instant_deterministic_analysis(job_id, user_id, parsed_obj, raw_jd_text, profile, resumes)
                except Exception:
                    pass
                if analysis_row and analysis_row.get("verdict") == "skip":
                    try:
                        supabase.table("jobs").delete().eq("id", job_id).eq("user_id", user_id).execute()
                    except Exception:
                        pass
                    filtered_out_ineligible += 1
                    continue
                synced_count += 1
                if src in breakdown:
                    breakdown[src] += 1
        except Exception as store_err:
            logger.warning("[HighResponseBoards] Store failed for %s: %s", comp, store_err)

    return {
        "status": "ok",
        "synced_count": synced_count,
        "skipped_duplicates": skipped_duplicates,
        "filtered_out_ineligible": filtered_out_ineligible,
        "breakdown": breakdown,
    }


@router.get("/jobs")
def get_funded_startup_jobs(
    eligible_only: bool = Query(True),
    include_stale: bool = Query(False),
    max_age_days: int = Query(30),
    user_id: str = Depends(get_current_user),
):
    from app.services.direct_apply_resolver import enrich_job_vital_factors
    from app.api.explore import _get_public_feeds, _compute_age_days

    profile = get_or_create_user_profile(user_id)
    res = (
        supabase.table("jobs")
        .select("*, job_analyses(*)")
        .eq("user_id", user_id)
        .order("fetched_at", desc=True)
        .execute()
    )
    all_jobs = res.data or []
    startup_names = set(_STARTUP_BY_NAME_LOWER.keys())
    board_sources = {
        "funded_startup", "himalayas", "wellfound", "hiring_cafe",
        "remote_co", "hn_founders", "remotive", "explore_ats",
    }

    raw_matched = []
    hidden_stale_count = 0
    for j in all_jobs:
        if (
            j.get("source") in board_sources
            or (j.get("company") or "").strip().lower() in startup_names
        ):
            enriched = _enrich_startup_job(j)
            enrich_job_vital_factors(enriched)
            if not include_stale and (enriched.get("age_days") or 0) > max_age_days:
                hidden_stale_count += 1
                continue
            raw_matched.append(enriched)

    hidden_ineligible_count = 0
    if eligible_only:
        matched = []
        for j in raw_matched:
            if (
                j.get("entry_level_eligible") is True
                and j.get("location_eligible") is True
                and j.get("verdict") != "skip"
            ):
                matched.append(j)
            else:
                hidden_ineligible_count += 1
    else:
        matched = raw_matched

    matched.sort(
        key=lambda j: (
            j.get("freshness_rank_score")
            if isinstance(j.get("freshness_rank_score"), (int, float))
            else (j.get("match_score") if isinstance(j.get("match_score"), (int, float)) else -1)
        ),
        reverse=True,
    )

    # Live startup augmentation when fewer than 8 fresh eligible startup jobs exist in DB
    live_augmented_count = 0
    if len(matched) < 8:
        seen_urls = {(j.get("official_apply_url") or j.get("url") or "").strip() for j in matched}
        try:
            public_items = _get_public_feeds(force_refresh=False)
        except Exception as pub_err:
            logger.warning("[Startups] Live augmentation failed: %s", pub_err)
            public_items = []
        for item in public_items:
            p_url = (item.get("official_apply_url") or item.get("url") or "").strip()
            if not p_url or p_url in seen_urls:
                continue
            seen_urls.add(p_url)
            age_d = _compute_age_days(item.get("posting_date"))
            if not include_stale and age_d > max_age_days:
                continue
            matched.append({
                "id": f"live_{item.get('source', 'pub')}_{item.get('external_job_id') or abs(hash(p_url))}",
                "company": item.get("company") or "",
                "role_title": item.get("role_title") or "",
                "location": item.get("location") or "Remote",
                "remote_type": item.get("remote_type") or "remote",
                "url": p_url,
                "official_apply_url": p_url,
                "external_job_id": item.get("external_job_id") or "",
                "source": item.get("source") or "hn_founders",
                "source_type": item.get("source_type") or "api",
                "source_platform": item.get("source_badge") or "Startup Feed",
                "posting_date": item.get("posting_date"),
                "age_days": age_d,
                "is_stale": age_d > 30,
                "raw_jd": (item.get("raw_jd") or "")[:1500],
                "matched_skills": item.get("stack_tags") or [],
                "missing_skills": [],
                "match_score": None,
                "verdict": "apply",
                "entry_level_eligible": True,
                "location_eligible": True,
                "live_preview": True,
                "startup_meta": None,
            })
            live_augmented_count += 1
            if len(matched) >= 18:
                break

    areas = [a.strip() for a in (profile.get("base_location") or "India").split(",") if a.strip()]
    return {
        "jobs": matched,
        "total": len(matched),
        "hidden_ineligible_count": hidden_ineligible_count,
        "hidden_stale_count": hidden_stale_count,
        "live_augmented_count": live_augmented_count,
        "board_links": build_high_response_board_links(profile.get("target_roles") or [], areas),
    }
