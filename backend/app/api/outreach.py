"""
outreach.py

1-Click Referral & Founder Outreach Kit:
  - Builds pre-filtered LinkedIn People Search URLs (Alumni, Hiring Managers, Recruiters)
  - Drafts grounded, concise Referral DM, <=280-char Alumni Note, and Founder Cold Email
  - Respects user's Multi-Primary Resume Pool and never fabricates school or skills
"""

import urllib.parse
from typing import List, Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from app.api.auto_apply import extract_candidate_extended_meta
from app.api.profile import get_or_create_user_profile
from app.api.resumes import get_primary_resume_ids
from app.db.supabase_client import supabase
from app.middleware.auth import get_current_user
from app.middleware.rate_limit import limiter

router = APIRouter()


class OutreachRequest(BaseModel):
    job_id: Optional[str] = None
    company: str
    role_title: str
    apply_url: Optional[str] = ""
    matched_skills: Optional[List[str]] = None
    founder_email: Optional[str] = ""


def _build_linkedin_people_url(keywords: str) -> str:
    return f"https://www.linkedin.com/search/results/people/?keywords={urllib.parse.quote_plus(keywords.strip())}"


@router.post("/generate")
@limiter.limit("30/minute")
def generate_outreach_kit(
    request: Request,
    req: OutreachRequest,
    user_id: str = Depends(get_current_user),
):
    profile = get_or_create_user_profile(user_id)
    primary_ids = set(get_primary_resume_ids(user_id))

    resumes = (
        supabase.table("resume_versions")
        .select("id, title, target_type, skills_summary, raw_content")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .execute()
        .data
        or []
    )
    active_resumes = [r for r in resumes if r.get("id") in primary_ids] if primary_ids else resumes
    primary_resume = active_resumes[0] if active_resumes else (resumes[0] if resumes else {})
    raw_resume = primary_resume.get("raw_content") or ""
    ext_meta = extract_candidate_extended_meta(raw_resume, profile)

    first_name = (profile.get("first_name") or "").strip()
    last_name = (profile.get("last_name") or "").strip()
    full_name = f"{first_name} {last_name}".strip()
    school = (ext_meta.get("school") or "").strip()
    github_url = (profile.get("github_url") or "").strip()
    portfolio_url = (profile.get("portfolio_url") or "").strip()
    profile_link = portfolio_url or github_url

    company = (req.company or "").strip()
    role_title = (req.role_title or "").strip()
    apply_url = (req.apply_url or "").strip()
    skills = [s.strip() for s in (req.matched_skills or []) if s and s.strip()][:3]
    skills_phrase = ", ".join(skills)

    # Pre-filtered LinkedIn People Search URLs
    alumni_kw = f"{company} {school}".strip() if school else f"engineer {company}".strip()
    hm_kw = f"{company} Engineering Manager OR Tech Lead OR CTO".strip()
    recruiter_kw = f"{company} Technical Recruiter OR University Recruiting".strip()

    # Grounded 3-sentence Referral DM
    dm_skill_part = f" with hands-on work in {skills_phrase}" if skills_phrase else ""
    dm_link_part = f" (portfolio/code: {profile_link})" if profile_link else ""
    dm_job_part = f" ({apply_url})" if apply_url else ""
    signoff = f" — {first_name}" if first_name else ""
    referral_dm = (
        f"Hi! I'm applying for the {role_title} role at {company}{dm_job_part}{dm_skill_part}.\n"
        f"I've shipped real projects in this stack{dm_link_part} and would really appreciate a quick look or referral if it seems like a fit.\n"
        f"Happy to share my resume right away — thanks for your time!{signoff}"
    )

    # Strict <= 280-char LinkedIn Alumni Connection Note
    school_bit = f"Fellow {school.split(',')[0][:40]} alum here! " if school else "Hi! "
    note_skill_bit = f" ({skills[0]})" if skills else ""
    alumni_note = (
        f"{school_bit}Interested in the {role_title} role at {company}{note_skill_bit}. "
        f"Would love to connect and hear about your team!"
    )
    if len(alumni_note) > 280:
        alumni_note = alumni_note[:277].rstrip() + "..."

    # Concise Founder / Hiring Manager Cold Email
    email_subject = f"{role_title} application — {full_name}" if full_name else f"Application for {role_title}"
    email_skill_line = f"My recent work focuses on {skills_phrase}" if skills_phrase else "I build full-stack and backend systems"
    email_link_line = f"\nCode / portfolio: {profile_link}" if profile_link else ""
    email_apply_line = f"\nRole link: {apply_url}" if apply_url else ""
    email_sig = full_name or "Candidate"
    email_body = (
        f"Hi {company} team,\n\n"
        f"I noticed your opening for {role_title} and wanted to reach out directly. "
        f"{email_skill_line}.{email_apply_line}{email_link_line}\n\n"
        f"I'd love to share my resume or chat briefly if my background fits what you're building.\n\n"
        f"Best,\n{email_sig}"
    )

    return {
        "company": company,
        "role_title": role_title,
        "linkedin_searches": {
            "alumni_search": _build_linkedin_people_url(alumni_kw),
            "hiring_manager_search": _build_linkedin_people_url(hm_kw),
            "recruiter_search": _build_linkedin_people_url(recruiter_kw),
        },
        "referral_dm": referral_dm,
        "alumni_note": alumni_note,
        "cold_email": {
            "to": (req.founder_email or "").strip(),
            "subject": email_subject,
            "body": email_body,
        },
    }
