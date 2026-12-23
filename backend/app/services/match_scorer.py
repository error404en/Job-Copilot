import re
from app.services.llm_client import generate_structured
from app.models.job import ParsedJob, FitReport

def score_match_deterministic(parsed_job: ParsedJob, user_profile: dict, resume_summary: str) -> FitReport:
    """
    High-precision deterministic rule-based match scorer.
    Enforces strict hard-disqualification gates (Seniority, Degree, Domain, Pay Floor)
    to guarantee zero false positives (e.g. Senior/Staff/Tax roles never get High Odds).
    """
    pay_floor = user_profile.get("pay_floor_ncr_remote", 600000)
    base_location = user_profile.get("base_location", "Delhi NCR")
    target_roles = [r.lower() for r in user_profile.get("target_roles", [])]
    resume_lower = (resume_summary or "").lower()
    role_title_lower = (parsed_job.role_title or "").lower()

    # -------------------------------------------------------------------------
    # HARD GATE 1: Seniority & Years of Experience Filter (Unified Source of Truth)
    # -------------------------------------------------------------------------
    from app.services.jd_parser import is_entry_level_eligible, extract_min_years_required
    sen = (parsed_job.seniority_required or "0-2yr").lower()
    raw_jd_text = parsed_job.raw_jd or parsed_job.description or ""
    min_yoe = parsed_job.min_years_experience if (parsed_job.min_years_experience or 0) > 0 else extract_min_years_required(raw_jd_text)

    eligible_sen, elig_reason = is_entry_level_eligible(
        role_title=parsed_job.role_title or "",
        raw_jd=raw_jd_text,
        seniority_required=sen,
        min_years_experience=min_yoe,
    )

    if not eligible_sen:
        yoe_str = f"{min_yoe}+ years" if min_yoe >= 3 else elig_reason
        return FitReport(
            match_score=25,
            matched_keywords=[],
            missing_keywords=parsed_job.required_skills[:4] if parsed_job.required_skills else ["Senior Engineering Experience"],
            pay_floor_pass=True,
            relocation_required=False,
            seniority_fit="underqualified",
            goal_alignment_note="Position requires experience beyond entry-level / 0 YoE target.",
            verdict="skip",
            disqualification_reason="seniority_mismatch",
            reasoning=(
                f"Seniority Mismatch: Position requires experienced/senior background ({yoe_str}) "
                f"which exceeds an entry-level (0 YoE) candidate profile. Prioritizing fresher, intern, associate, and 0–2 yr openings."
            ),
            culture_assessment=f"Established engineering organization at {parsed_job.company}."
        )

    # -------------------------------------------------------------------------
    # HARD GATE 2: Academic Degree Requirement Filter
    # -------------------------------------------------------------------------
    if parsed_job.degree_required == "phd":
        return FitReport(
            match_score=30,
            matched_keywords=[],
            missing_keywords=["Ph.D. Enrollment / Doctoral Research"],
            pay_floor_pass=True,
            relocation_required=False,
            seniority_fit="underqualified",
            goal_alignment_note="Requires active Ph.D. academic candidacy.",
            verdict="skip",
            disqualification_reason="degree_mismatch",
            reasoning=(
                "Degree Requirement Mismatch: This opening explicitly mandates active enrollment in or completion of a Ph.D. program "
                "with published academic research. Undergraduate/Bachelor profiles do not fulfill the required degree threshold."
            ),
            culture_assessment=f"Specialized research and development division at {parsed_job.company}."
        )

    # -------------------------------------------------------------------------
    # HARD GATE 3: Domain Compatibility Filter
    # -------------------------------------------------------------------------
    domain = parsed_job.domain_category or "software_engineering"
    
    if domain == "tax_finance_accounting":
        return FitReport(
            match_score=20,
            matched_keywords=[],
            missing_keywords=["Tax Automation", "Corporate Tax Accounting", "Tax Provision"],
            pay_floor_pass=True,
            relocation_required=False,
            seniority_fit="underqualified",
            goal_alignment_note="Specialized corporate taxation field outside technical software target.",
            verdict="skip",
            disqualification_reason="domain_mismatch",
            reasoning=(
                "Domain Mismatch: Position requires specialized corporate Tax and Accounting domain expertise "
                "(tax automation, tax provision, intercompany accounting, NetSuite/SAP). General programming proficiency (SQL/Python) "
                "does not substitute for statutory finance domain responsibility."
            ),
            culture_assessment=f"Finance and tax technology division at {parsed_job.company}."
        )

    if domain == "security_governance":
        return FitReport(
            match_score=25,
            matched_keywords=[],
            missing_keywords=["Enterprise Security Architecture", "SSO/SCIM Governance", "SSPM Controls"],
            pay_floor_pass=True,
            relocation_required=False,
            seniority_fit="underqualified",
            goal_alignment_note="Enterprise security governance field outside general backend/AI target.",
            verdict="skip",
            disqualification_reason="domain_mismatch",
            reasoning=(
                "Domain Mismatch: Position requires deep enterprise security architecture, identity federation (SSO/SCIM/IAM), "
                "and trust boundary governance beyond the candidate's core Software Development / Applied AI focus."
            ),
            culture_assessment=f"Information Security and Governance division at {parsed_job.company}."
        )

    if domain in ("hardware_embedded", "management_leadership"):
        return FitReport(
            match_score=20,
            matched_keywords=[],
            missing_keywords=[f"{domain.replace('_', ' ').title()} Specialization"],
            pay_floor_pass=True,
            relocation_required=False,
            seniority_fit="underqualified",
            goal_alignment_note="Role family outside candidate's software focus.",
            verdict="skip",
            disqualification_reason="domain_mismatch",
            reasoning=f"Domain Mismatch: Position requires specialized {domain.replace('_', ' ')} expertise outside candidate target profile.",
            culture_assessment=f"Engineering group at {parsed_job.company}."
        )

    # Check non-tech HR / Recruiting / Marketing / Non-Tech Service Desk roles
    non_tech_title_patterns = (
        "talent acquisition", "recruiter", "human resources", "hr intern",
        "resource management", "marketing intern", "social media intern",
        "service desk", "voice process", "telecaller", "copywriter"
    )
    wants_non_tech = any(any(nt in tr for nt in ("hr", "recruiter", "marketing")) for tr in target_roles)
    if not wants_non_tech and any(nt in role_title_lower for nt in non_tech_title_patterns):
        return FitReport(
            match_score=22,
            matched_keywords=[],
            missing_keywords=["Non-Technical Domain (HR / Marketing / Support)"],
            pay_floor_pass=True,
            relocation_required=False,
            seniority_fit="good_fit",
            goal_alignment_note="Non-technical HR, Recruiting, Marketing, or Service Desk role outside Software/AI/Data/Consulting target.",
            verdict="skip",
            disqualification_reason="domain_mismatch",
            reasoning=(
                f"Off-Target Role Family: '{parsed_job.role_title}' is a non-technical HR, Recruiting, Marketing, or Support role "
                "outside your Software Engineering, Applied AI, Data Science, and Technology Consulting career targets."
            ),
            culture_assessment=f"Business operations team at {parsed_job.company}."
        )

    # -------------------------------------------------------------------------
    # HARD GATE 4: Pay Floor Check (Treated strictly as a lower threshold floor)
    # -------------------------------------------------------------------------
    pay_floor_pass = True
    if parsed_job.pay_max and parsed_job.pay_currency == "INR" and parsed_job.pay_max < pay_floor:
        pay_floor_pass = False
        return FitReport(
            match_score=35,
            matched_keywords=[],
            missing_keywords=[],
            pay_floor_pass=False,
            relocation_required=False,
            seniority_fit="good_fit",
            goal_alignment_note="Below specified compensation baseline.",
            verdict="skip",
            disqualification_reason="pay_floor_failed",
            reasoning=f"Pay Floor Violation: Maximum compensation (₹{parsed_job.pay_max:,}) is below candidate's base lower threshold (₹{pay_floor:,}).",
            culture_assessment=f"Corporate environment at {parsed_job.company}."
        )

    # -------------------------------------------------------------------------
    # Scoring for Eligible Roles (0-2yr, Fresher, Intern in Software/AI)
    # -------------------------------------------------------------------------
    req_skills = parsed_job.required_skills or []
    if req_skills:
        matched = []
        missing = []
        for s in req_skills:
            s_low = s.lower()
            if s_low in resume_lower:
                matched.append(s)
            elif s_low in ["problem solving", "analytical thinking"] and any(w in resume_lower for w in ["dsa", "data structures", "algorithms", "problem solving", "analytics"]):
                matched.append(s)
            elif s_low in ["software engineering fundamentals", "computer science fundamentals"] and any(w in resume_lower for w in ["fundamentals", "software engineering", "cs fundamentals", "oop", "dbms", "system design"]):
                matched.append(s)
            elif s_low in ["technical research", "technical analysis", "technology landscape"] and any(w in resume_lower for w in ["technical", "research", "engineering", "applied ai", "architecture"]):
                matched.append(s)
            elif s_low in ["data analytics", "data analysis", "data modeling"] and any(w in resume_lower for w in ["sql", "data", "analytics", "pipeline", "dbms"]):
                matched.append(s)
            elif s_low in ["tech enablement", "generative ai tools", "ai enablement"] and any(w in resume_lower for w in ["generative ai", "ai", "llm", "rag", "prompt engineering"]):
                matched.append(s)
            elif s_low in ["workflow design", "product requirements", "business analysis"] and any(w in resume_lower for w in ["apis", "system design", "architecture", "workflows", "microservices"]):
                matched.append(s)
            else:
                missing.append(s)
        skill_ratio = len(matched) / len(req_skills)
    else:
        matched = ["Software Engineering Fundamentals", "Problem Solving"]
        missing = []
        skill_ratio = 0.70

    # Base score
    score = int(40 + (skill_ratio * 40))

    # Target role bonus (up to +15 pts)
    btsa_tokens = ["business technology", "btsa", "solutions associate", "technical business analyst", "technical analyst", "business analyst", "solutions analyst", "technology analyst", "product analyst", "decision scientist", "research associate"]
    has_target_match = False
    for tr in target_roles:
        clean_tr = re.sub(r'[\(\)]', '', tr).strip()
        if tr in role_title_lower or clean_tr in role_title_lower:
            has_target_match = True
            break
        if ("btsa" in tr or "business technology" in tr or "business analyst" in tr) and any(tok in role_title_lower for tok in btsa_tokens):
            has_target_match = True
            break

    if has_target_match:
        score += 12
    elif any(kw in role_title_lower for kw in ["software", "developer", "engineer", "full stack", "backend", "ai", "machine learning", "btsa", "business technology", "technical analyst", "solutions associate", "product analyst", "data"]):
        score += 8

    # Seniority calibration
    seniority_fit = "good_fit"
    if sen in ["fresher", "intern"] or "intern" in role_title_lower:
        seniority_fit = "good_fit"
        score += 5
    elif sen in ["0-2yr", "entry", "associate"]:
        seniority_fit = "good_fit"
        score += 3
    elif sen == "2-5yr":
        seniority_fit = "stretch"
        score -= 15
    elif any(s in sen for s in ["senior", "lead", "staff", "principal", "5+"]):
        seniority_fit = "underqualified"
        score -= 25

    # Startup & Freshness Preferences
    # Prefer < 200 people
    c_size = (parsed_job.company_size or "").lower()
    if c_size:
        # Penalize large companies/enterprises if inferred, UNLESS it is a verified benchmark or dream company
        if any(x in c_size for x in ["500", "1000", "10,000", "5000"]):
            is_dream_or_verified = any(dc.lower() in (parsed_job.company or "").lower() for dc in user_profile.get("dream_companies", [])) or (parsed_job.company or "").lower() in ["zs associates", "barclays", "qualcomm", "goldman sachs", "stripe", "openai", "fractal analytics", "mu sigma", "trinity life sciences"]
            if not is_dream_or_verified:
                score -= 10
        elif any(x in c_size for x in ["1-10", "11-50", "51-200"]):
            score += 10
            
    # Prefer < 48 hours (fresh releases receive a prime timing bonus)
    h_posted = parsed_job.hours_since_posted
    if h_posted is not None:
        if h_posted <= 48:
            score += 10
        elif h_posted > 168: # older than a week
            score -= 10

    # -------------------------------------------------------------------------
    # Compensation Calibration: Treat ₹600k as a LOWER THRESHOLD baseline (not a ceiling/norm)
    # Higher compensation >= 12L or >= 18L is actively rewarded with score bonuses.
    # -------------------------------------------------------------------------
    if parsed_job.pay_min and parsed_job.pay_currency == "INR":
        if parsed_job.pay_min >= 1800000:
            score += 8  # Premium tier compensation (18L+ CTC)
        elif parsed_job.pay_min >= 1200000:
            score += 5  # Strong tier compensation (12L–18L CTC)
        elif parsed_job.pay_min >= pay_floor:
            score += 3  # Clears base lower threshold floor (>= 6L CTC)
    elif parsed_job.pay_max and parsed_job.pay_currency == "INR" and parsed_job.pay_max >= 1200000:
        score += 4

    # -------------------------------------------------------------------------
    # Location Calibration: Delhi NCR is the base anchor, not an exclusive boundary.
    # Premier Indian tech hubs (Bengaluru, Hyderabad, Pune, Mumbai, Gurgaon, Noida)
    # and Remote/Hybrid roles are treated as prime career destinations.
    # -------------------------------------------------------------------------
    from app.services.job_fetcher import check_role_location_and_relocation
    loc_lower = (parsed_job.location or "").lower()
    jd_lower = (parsed_job.raw_jd or parsed_job.description or "").lower()
    is_remote = parsed_job.remote_type == "remote" or any(w in loc_lower for w in ["remote", "anywhere", "work from home", "wfh"])
    is_ncr = any(city in loc_lower for city in ["delhi", "ncr", "noida", "gurgaon", "gurugram", "faridabad"])
    is_tier1_tech_hub = any(city in loc_lower for city in ["bengaluru", "bangalore", "hyderabad", "pune", "mumbai", "chennai", "kolkata", "chandigarh", "mohali", "ahmedabad", "india"])
    
    loc_eval = check_role_location_and_relocation(parsed_job.location or "", jd_lower)
    
    # HARD GATE: Overseas role without relocation or visa sponsorship
    if loc_eval["is_abroad"] and not loc_eval["covers_relocation"]:
        return FitReport(
            match_score=20,
            matched_keywords=[],
            missing_keywords=["Work Authorization / Visa Sponsorship"],
            pay_floor_pass=True,
            relocation_required=True,
            seniority_fit="underqualified",
            goal_alignment_note="Overseas role without relocation or visa sponsorship for Indian candidates.",
            verdict="skip",
            disqualification_reason="abroad_no_relocation",
            reasoning=(
                f"Location Disqualification: Position is based abroad ({parsed_job.location or 'Overseas'}) "
                "without verified international relocation assistance or visa sponsorship. "
                "Fresher pipeline prioritizes opportunities in India, Remote, or overseas roles covering full relocation."
            ),
            culture_assessment=f"Corporate environment at {parsed_job.company}."
        )

    # Award location bonus: NCR base anchor, Remote flexibility, and Tier-1 Tech Hubs are all high fit
    if is_remote:
        score += 5  # Remote flexibility
    elif is_ncr:
        score += 5  # Local base anchor
    elif is_tier1_tech_hub:
        score += 4  # Top Indian tech ecosystem
    elif not is_remote and not is_ncr and not is_tier1_tech_hub and not (loc_eval["is_abroad"] and loc_eval["covers_relocation"]):
        score -= 5

    relocation_required = not (is_remote or is_ncr)

    # Final verdict calculation (cap 2+ YoE roles at 'stretch' / <= 58 for a 0 YoE candidate)
    is_two_year_stretch = (sen == "2-5yr" or min_yoe == 2)
    if is_two_year_stretch:
        seniority_fit = "stretch"
        final_score = max(20, min(score, 58))
        verdict = "stretch" if final_score >= 45 else "skip"
    else:
        if score >= 75:
            verdict = "apply"
        elif score >= 50:
            verdict = "stretch"
        else:
            verdict = "skip"
        final_score = max(20, min(score, 95))

    # Formulate compensation reasoning acknowledging ₹600k as lower threshold baseline
    if parsed_job.pay_min and parsed_job.pay_min >= pay_floor:
        pay_note = f"Exceeds ₹{pay_floor//100000}L base floor (₹{parsed_job.pay_min/100000:.1f}L–₹{(parsed_job.pay_max or parsed_job.pay_min)/100000:.1f}L CTC)."
    elif parsed_job.pay_max and parsed_job.pay_max >= pay_floor:
        pay_note = f"Meets ₹{pay_floor//100000}L base floor (up to ₹{parsed_job.pay_max/100000:.1f}L CTC)."
    elif not pay_floor_pass:
        pay_note = f"Below ₹{pay_floor//100000}L minimum floor."
    else:
        pay_note = f"Satisfies base ₹{pay_floor//100000}L compensation threshold."

    loc_note = (
        "Delhi NCR Base Anchor" if is_ncr else
        ("Remote Flexibility" if is_remote else
        (f"{parsed_job.location or 'India Tech Hub'}" if is_tier1_tech_hub else (parsed_job.location or "Location Unspecified")))
    )

    reasoning = (
        f"Executive Evaluation: Core technical skill match at {int(skill_ratio * 100)}% "
        f"({len(matched)} verified proficiencies: {', '.join(matched[:4]) if matched else 'core CS foundations'}). "
        f"Seniority alignment is {seniority_fit.replace('_', ' ')}. "
        f"{pay_note} Location: {loc_note}."
    )

    culture = f"Established engineering culture and structured development teams at {parsed_job.company}."

    return FitReport(
        match_score=final_score,
        matched_keywords=matched,
        missing_keywords=missing,
        pay_floor_pass=pay_floor_pass,
        relocation_required=relocation_required,
        seniority_fit=seniority_fit,
        goal_alignment_note=f"Position aligns with your technical direction in {parsed_job.role_title}.",
        verdict=verdict,
        reasoning=reasoning,
        culture_assessment=culture
    )


def score_match(parsed_job: ParsedJob, user_profile: dict, resume_summary: str, use_groq: bool = False) -> FitReport:
    """
    Evaluates the parsed job against the user's profile and resume summary.
    Includes strict, unconditional hard-disqualification overrides to guarantee
    zero false-positives regardless of cloud LLM behavior.
    """
    # 1. First run deterministic gates to catch obvious disqualifications early
    gate_report = score_match_deterministic(parsed_job, user_profile, resume_summary)
    if gate_report.verdict == "skip" and gate_report.disqualification_reason:
        return gate_report

    pay_floor = user_profile.get("pay_floor_ncr_remote", 600000)
    base_location = user_profile.get("base_location", "Delhi NCR")
    target_roles = user_profile.get("target_roles", [])
    
    prompt = f"""
    You are an expert technical recruiter acting as a personal career copilot for an entry-level candidate (graduating soon / 0-2 yrs).
    Evaluate the match between the Job Posting and the Candidate's Profile/Resume.

    CANDIDATE PROFILE:
    - Base Location: {base_location} (Delhi NCR is candidate's base reference location; Pan-India tech hubs such as Bengaluru, Hyderabad, Pune, Mumbai, Gurgaon, Noida, and Remote/Hybrid roles are prime career destinations and must NOT be penalized or skipped).
    - Remote OK: {user_profile.get("remote_ok", True)}
    - Pay Floor: ₹{pay_floor:,} INR (Strict lower threshold/floor only, NOT an expected norm or ceiling. Openings with higher compensation e.g. 10L-40L+ fully satisfy and exceed this condition and should receive high alignment ratings).
    - Target Roles: {target_roles}
    - Resume Summary: {resume_summary[:1500]}

    JOB POSTING:
    - Role: {parsed_job.role_title} ({parsed_job.company})
    - Location: {parsed_job.location} | Remote Type: {parsed_job.remote_type}
    - Seniority: {parsed_job.seniority_required} (Min YoE: {parsed_job.min_years_experience})
    - Required Degree: {parsed_job.degree_required}
    - Domain: {parsed_job.domain_category}
    - Pay: {parsed_job.pay_min} to {parsed_job.pay_max} {parsed_job.pay_currency} ({parsed_job.pay_confidence})
    - Required Skills: {parsed_job.required_skills[:12]}

    STRICT DISQUALIFICATION RULES:
    1. If the job requires 3+ years experience, Senior, Staff, Principal, or Manager, verdict MUST be 'skip' and match_score <= 35.
    2. If the job requires a Ph.D. and candidate does not have one, verdict MUST be 'skip' and match_score <= 30.
    3. If the job domain is corporate Tax, Accounting, or Enterprise Security Governance, verdict MUST be 'skip' and match_score <= 25.
    4. Only grant 'apply' with score >= 75 for genuine entry-level/fresher roles in Software, Backend, or AI engineering that match candidate skills.

    Return the evaluation as a JSON object matching the provided schema.
    """
    
    try:
        fit_report = generate_structured(prompt, FitReport, use_groq=use_groq)
    except Exception as e:
        print(f"[MatchScorer] Cloud LLM rate-limited or unavailable ({e}). Falling back to deterministic scorer.")
        return gate_report
    
    # Hard safety overrides against LLM hallucination
    role_title_lower = (parsed_job.role_title or "").lower()
    is_senior = (
        parsed_job.seniority_required == "senior" or
        (parsed_job.min_years_experience and parsed_job.min_years_experience >= 3) or
        any(kw in role_title_lower for kw in ["senior", "staff", "principal", "lead", "manager", "director", "head of"])
    )
    if is_senior:
        fit_report.verdict = "skip"
        fit_report.seniority_fit = "underqualified"
        fit_report.match_score = min(fit_report.match_score, 30)

    if parsed_job.degree_required == "phd":
        fit_report.verdict = "skip"
        fit_report.match_score = min(fit_report.match_score, 30)

    if parsed_job.domain_category in ("tax_finance_accounting", "security_governance"):
        fit_report.verdict = "skip"
        fit_report.match_score = min(fit_report.match_score, 25)

    if parsed_job.pay_max and parsed_job.pay_currency == 'INR' and parsed_job.pay_max < pay_floor:
        fit_report.pay_floor_pass = False
        fit_report.verdict = "skip"
        fit_report.match_score = min(fit_report.match_score, 35)

    return fit_report
