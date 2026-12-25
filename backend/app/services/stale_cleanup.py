"""
Stale & Expired Job Cleanup Engine.

Safely prunes aged job postings (> max_age_days), past-deadline roles, and
malformed/stale generic portal placeholders while strictly protecting any
job that is tracked in `applications` or bookmarked by the user.
"""

from datetime import datetime, timedelta, timezone
import logging
from typing import Dict, Optional

from app.db.supabase_client import supabase
from app.services.direct_apply_resolver import is_generic_careers_url

logger = logging.getLogger(__name__)

_PLACEHOLDER_SOURCES = {"verified_curated", "official_portal", "deep_dive_role"}


def _parse_dt(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    try:
        s = str(raw).strip()
        if not s:
            return None
        if "T" in s:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        else:
            dt = datetime.strptime(s[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def compute_job_age_days(job: dict, now: Optional[datetime] = None) -> Optional[int]:
    """Compute job age in days using posting_date or fetched_at (UTC)."""
    ref_now = now or datetime.now(timezone.utc)
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=timezone.utc)
    dt = _parse_dt(job.get("posting_date")) or _parse_dt(job.get("fetched_at"))
    if not dt:
        return None
    return max(0, int((ref_now - dt).total_seconds() // 86400))


def is_deadline_expired(job: dict, now: Optional[datetime] = None, grace_days: int = 3) -> bool:
    """Return True if the job's explicit deadline is more than grace_days in the past."""
    deadline_dt = _parse_dt(job.get("deadline"))
    if not deadline_dt:
        return False
    ref_now = now or datetime.now(timezone.utc)
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=timezone.utc)
    return ref_now > (deadline_dt + timedelta(days=grace_days))


def is_stale_generic_placeholder(job: dict, age_days: Optional[int]) -> bool:
    """Return True for malformed URL-in-title placeholders or aged generic portal cards."""
    title_low = (job.get("role_title") or "").strip().lower()
    if title_low.startswith("job posting at http"):
        return True
    src = (job.get("source") or "").strip().lower()
    apply_url = job.get("official_apply_url") or job.get("url") or ""
    if src in _PLACEHOLDER_SOURCES and is_generic_careers_url(apply_url):
        return age_days is None or age_days > 14
    return False


def prune_stale_jobs(
    user_id: Optional[str] = None,
    max_age_days: int = 30,
    include_generic_placeholders: bool = True,
    dry_run: bool = False,
) -> dict:
    """
    Prune stale/expired/placeholder jobs safely.
    - Never deletes jobs tracked in `applications` or marked `is_bookmarked=True`.
    - When `user_id` is None, runs across all users (used by the daily scheduler).
    """
    clamped_days = max(7, min(365, int(max_age_days)))
    now = datetime.now(timezone.utc)

    jobs_q = supabase.table("jobs").select(
        "id, user_id, company, role_title, url, official_apply_url, "
        "posting_date, fetched_at, deadline, is_bookmarked, source"
    )
    if user_id:
        jobs_q = jobs_q.eq("user_id", user_id)
    jobs = jobs_q.execute().data or []

    apps_q = supabase.table("applications").select("job_id")
    if user_id:
        apps_q = apps_q.eq("user_id", user_id)
    apps = apps_q.execute().data or []
    tracked_job_ids = {a.get("job_id") for a in apps if a.get("job_id")}

    breakdown: Dict[str, int] = {
        "expired_age": 0,
        "past_deadline": 0,
        "generic_placeholder": 0,
    }
    protected_kept = 0
    to_prune = []

    for job in jobs:
        jid = job.get("id")
        if not jid:
            continue
        is_protected = (jid in tracked_job_ids) or bool(job.get("is_bookmarked"))
        age_days = compute_job_age_days(job, now=now)

        reason = None
        if age_days is not None and age_days > clamped_days:
            reason = "expired_age"
        elif is_deadline_expired(job, now=now, grace_days=3):
            reason = "past_deadline"
        elif include_generic_placeholders and is_stale_generic_placeholder(job, age_days):
            reason = "generic_placeholder"

        if not reason:
            continue

        if is_protected:
            protected_kept += 1
            continue

        breakdown[reason] += 1
        to_prune.append(job)

    pruned_count = 0
    if not dry_run:
        for job in to_prune:
            jid = job.get("id")
            row_uid = job.get("user_id") or user_id
            if not jid or not row_uid:
                continue
            try:
                supabase.table("inbox_opportunities").update({"job_id": None}).eq("job_id", jid).eq("user_id", row_uid).execute()
            except Exception:
                pass
            try:
                supabase.table("job_analyses").delete().eq("job_id", jid).eq("user_id", row_uid).execute()
            except Exception:
                pass
            try:
                supabase.table("jobs").delete().eq("id", jid).eq("user_id", row_uid).execute()
                pruned_count += 1
            except Exception as exc:
                logger.warning("Failed to prune stale job %s: %s", jid, exc)

    return {
        "pruned_count": 0 if dry_run else pruned_count,
        "would_prune_count": len(to_prune),
        "protected_kept": protected_kept,
        "max_age_days": clamped_days,
        "dry_run": dry_run,
        "breakdown": breakdown,
    }
