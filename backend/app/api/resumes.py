from fastapi import APIRouter, HTTPException, UploadFile, File, Depends, Request
import io
import hashlib
import PyPDF2
from typing import List, Optional, Dict
from pydantic import BaseModel
from datetime import datetime

from app.db.supabase_client import supabase
from app.services.llm_client import parse_resume_with_llm
from app.middleware.auth import get_current_user
from app.api.profile import get_or_create_user_profile
import os
import re
from app.utils.security import safe_read_file, validate_pdf_content, sanitize_filename, validate_uuid
from app.middleware.rate_limit import limiter

router = APIRouter()

import logging
logger = logging.getLogger(__name__)

TRACK_LABELS: Dict[str, str] = {
    "software_engineer": "Software Engineer",
    "backend": "Backend",
    "fullstack": "Full-Stack",
    "genai": "AI / GenAI",
    "fintech": "FinTech",
    "data": "Data / Analytics",
    "frontend": "Frontend",
    "sales": "Tech Sales",
    "other": "General",
}


class ResumeVersionResponse(BaseModel):
    id: str
    file_path: str
    target_type: str
    title: str
    skills_summary: str
    created_at: str
    track_label: Optional[str] = "Software Engineer"
    is_primary: Optional[bool] = False
    duplicate_of_id: Optional[str] = None
    duplicate_of_title: Optional[str] = None
    similarity_pct: Optional[int] = None
    specialization: Optional[str] = "General Technical Track"
    key_skills: Optional[List[str]] = []
    jobs_matched_count: Optional[int] = 0
    unique_differentiators: Optional[List[str]] = []
    raw_content: Optional[str] = ""
    parsed_projects: Optional[List[dict]] = []


class SetPrimaryRequest(BaseModel):
    is_primary: bool


class UpdateResumeRequest(BaseModel):
    title: Optional[str] = None
    target_type: Optional[str] = None


def normalize_track(target_type: str, title: str = "", summary: str = "") -> str:
    """Classify a resume into a clean canonical track (including FinTech & Software Engineer)."""
    t_type = (target_type or "").strip().lower()
    text = f"{title or ''} {summary or ''}".lower()

    if t_type == "fintech" or any(
        k in text for k in ("fintech", "quant", "trading", "payments", "banking", "financial", "capital markets", "risk")
    ):
        return "fintech"
    if t_type == "sales" or any(
        k in text for k in ("sales", "solutions engineer", "pre-sales", "presales")
    ):
        return "sales"
    if t_type in ("genai", "ai", "ml") or any(
        k in text for k in ("generative ai", "genai", "ai engineer", "agentic", "llm", "machine learning")
    ):
        return "genai"
    if t_type in ("fullstack", "full-stack", "full stack") or any(
        k in text for k in ("full stack", "full-stack", "fullstack")
    ):
        return "fullstack"
    if t_type == "backend" or "backend" in text:
        return "backend"
    if t_type == "frontend" or "frontend" in text or "front-end" in text:
        return "frontend"
    if t_type == "data" or any(
        k in text for k in ("data engineer", "data analyst", "data science", "analytics", "etl")
    ):
        return "data"
    if t_type in ("software_engineer", "software", "sde", "swe") or any(
        k in text for k in ("software engineer", "software developer", "sde", "swe")
    ):
        return "software_engineer"
    if t_type in TRACK_LABELS:
        return t_type
    return "software_engineer"


def get_primary_resume_ids(user_id: str) -> List[str]:
    """Read user's Multi-Primary Resume Pool IDs from user_profile.pay_floor_other_cities JSONB."""
    try:
        profile = get_or_create_user_profile(user_id)
        extra = profile.get("pay_floor_other_cities") or {}
        if isinstance(extra, dict):
            ids = extra.get("primary_resume_ids") or []
            if isinstance(ids, list):
                return [str(x) for x in ids if x]
    except Exception as exc:
        logger.warning("Could not read primary_resume_ids for user %s: %s", user_id, exc)
    return []


def set_primary_resume_ids(user_id: str, ids: List[str]) -> List[str]:
    """Persist deduplicated Multi-Primary Resume Pool IDs inside user_profile.pay_floor_other_cities."""
    deduped: List[str] = []
    seen = set()
    for x in ids:
        sx = str(x)
        if sx and sx not in seen:
            seen.add(sx)
            deduped.append(sx)

    resp = supabase.table("user_profile").select("id, pay_floor_other_cities").eq("user_id", user_id).limit(1).execute()
    if resp.data:
        row = resp.data[0]
        extra = dict(row.get("pay_floor_other_cities") or {}) if isinstance(row.get("pay_floor_other_cities"), dict) else {}
        extra["primary_resume_ids"] = deduped
        supabase.table("user_profile").update({"pay_floor_other_cities": extra}).eq("id", row["id"]).eq("user_id", user_id).execute()
    else:
        supabase.table("user_profile").insert({
            "user_id": user_id,
            "pay_floor_other_cities": {"primary_resume_ids": deduped},
        }).execute()
    return deduped


def _normalized_text_hash(raw_text: str) -> str:
    """Whitespace- and case-insensitive SHA-256 fingerprint for duplicate resume text detection."""
    norm = re.sub(r"\s+", " ", (raw_text or "").strip().lower())
    if not norm:
        return ""
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()


def _word_set(raw_text: str, limit: int = 600) -> set:
    tokens = re.findall(r"[a-z0-9+#.]{3,}", (raw_text or "").lower())
    out = set()
    for tok in tokens:
        out.add(tok)
        if len(out) >= limit:
            break
    return out


def _compute_near_duplicates(resumes: list) -> dict:
    """
    Order resumes oldest-first and flag newer copies with >= 85% word-set Jaccard
    similarity against an earlier resume. Returns {resume_id: {duplicate_of_id, duplicate_of_title, similarity_pct}}.
    """
    ordered = sorted(resumes, key=lambda r: r.get("created_at") or "")
    seen_sets = []
    flags = {}

    for r in ordered:
        rid = r.get("id")
        if not rid:
            continue
        text = r.get("raw_content") or r.get("skills_summary") or ""
        wset = _word_set(text)
        if len(wset) < 10:
            seen_sets.append((rid, r.get("title") or "Untitled Resume", wset))
            continue

        best_sim = 0.0
        best_match = None
        for prev_id, prev_title, prev_set in seen_sets:
            if not prev_set or prev_id == rid:
                continue
            union_len = len(wset | prev_set)
            if union_len == 0:
                continue
            sim = len(wset & prev_set) / union_len
            if sim > best_sim:
                best_sim = sim
                best_match = (prev_id, prev_title)

        if best_match and best_sim >= 0.85:
            flags[rid] = {
                "duplicate_of_id": best_match[0],
                "duplicate_of_title": best_match[1],
                "similarity_pct": int(round(best_sim * 100)),
            }

        seen_sets.append((rid, r.get("title") or "Untitled Resume", wset))

    return flags


def extract_resume_intelligence(resume: dict, all_resumes: list, match_counts: dict) -> dict:
    track_key = normalize_track(
        resume.get("target_type") or "",
        resume.get("title") or "",
        resume.get("skills_summary") or "",
    )
    title = (resume.get("title") or "").lower()
    summary = (resume.get("skills_summary") or "").lower()
    raw = (resume.get("raw_content") or "").lower()
    combined = f"{title} {summary} {raw}"

    # 1. Deduce deep specialization
    specialization = "Core Software Engineering & Systems"
    if track_key == "fintech":
        specialization = "FinTech, Payments & Quantitative Systems"
    elif track_key == "sales":
        specialization = "Technical Sales & Solutions Architecture"
    elif track_key == "fullstack":
        specialization = "End-to-End Product & Full-Stack Systems"
    elif track_key == "genai":
        if any(k in combined for k in ["agent", "mcp", "crewai", "autogen", "langgraph", "tool"]):
            specialization = "Agentic Systems & MCP Orchestration"
        elif any(k in combined for k in ["lora", "qlora", "fine-tun", "vllm", "triton", "cuda", "deepspeed"]):
            specialization = "LLM Infra & Model Fine-Tuning"
        elif any(k in combined for k in ["rag", "vector", "qdrant", "pinecone", "chroma", "semantic"]):
            specialization = "RAG & Semantic Knowledge Retrieval"
        else:
            specialization = "Foundation Models & Applied AI"
    elif track_key == "backend":
        if any(k in combined for k in ["distributed", "kafka", "redis", "microservice", "scale"]):
            specialization = "Distributed Systems & Cloud Scale"
        else:
            specialization = "Python Backend & API Architecture"
    elif track_key == "frontend":
        specialization = "Modern Reactive UI & Design Systems"
    elif track_key == "data":
        specialization = "Data Pipelines & ETL Architecture"
    elif track_key == "other":
        specialization = "General Technical Track"

    # 2. Extract resume-specific key skills strictly from this resume's own summary/content first
    detected_skills: List[str] = []
    raw_summary = (resume.get("skills_summary") or "").strip()
    if raw_summary:
        for tok in re.split(r"[,|•;\n]", raw_summary):
            clean = tok.strip(" .:-")
            if 2 <= len(clean) <= 32 and clean.lower() not in {s.lower() for s in detected_skills}:
                detected_skills.append(clean)

    known_skills = [
        "Python", "FastAPI", "Django", "Flask", "Node.js", "TypeScript", "JavaScript",
        "React", "Next.js", "Tailwind CSS", "PostgreSQL", "MySQL", "MongoDB", "Redis",
        "Kafka", "Docker", "Kubernetes", "AWS", "GCP", "Microservices", "REST APIs",
        "GraphQL", "LangChain", "LangGraph", "RAG", "Qdrant", "Pinecone", "PyTorch",
        "Transformers", "C++", "Java", "Go", "Rust", "SQL", "Git", "Supabase", "Stripe",
        "Payments", "Quant", "FinTech", "Risk Modeling", "ETL", "Spark", "Airflow",
    ]
    for skill in known_skills:
        if len(detected_skills) >= 8:
            break
        if skill.lower() in combined and skill.lower() not in {s.lower() for s in detected_skills}:
            detected_skills.append(skill)

    # 3. Dynamic Projects extracted strictly from this user's resume text (no hardcoded repos)
    parsed_projects = []
    raw_content_full = resume.get("raw_content") or ""
    seen_urls = set()
    for line in raw_content_full.splitlines():
        gh_matches = re.findall(r'https?://github\.com/[\w.\-]+/[\w.\-]+', line)
        for gh_url in gh_matches:
            clean_url = gh_url.rstrip(".,;:)")
            if clean_url in seen_urls:
                continue
            seen_urls.add(clean_url)
            repo_name = clean_url.rstrip("/").split("/")[-1].replace("-", " ").replace("_", " ").strip()
            desc_line = line.replace(gh_url, "").strip(" |-•:–—")[:180]
            parsed_projects.append({
                "name": repo_name or "Project",
                "line": desc_line or f"Referenced repository in {resume.get('title') or 'resume'}.",
                "url": clean_url,
            })
            if len(parsed_projects) >= 5:
                break
        if len(parsed_projects) >= 5:
            break

    # 4. Compute unique differentiators relative to other resumes in the same track
    same_track_resumes = [
        r for r in all_resumes
        if r.get("id") != resume.get("id")
        and normalize_track(r.get("target_type") or "", r.get("title") or "", r.get("skills_summary") or "") == track_key
    ]
    differentiators = []
    if same_track_resumes:
        other_combined = " ".join([f"{r.get('title','')} {r.get('skills_summary','')}".lower() for r in same_track_resumes])
        for s in detected_skills:
            if s.lower() not in other_combined:
                differentiators.append(f"Exclusive focus on {s}")
    if not differentiators:
        differentiators.append(f"Targeted for {specialization}")

    return {
        "track_label": TRACK_LABELS.get(track_key, "Software Engineer"),
        "specialization": specialization,
        "key_skills": detected_skills[:6],
        "jobs_matched_count": match_counts.get(resume.get("id"), 0),
        "unique_differentiators": differentiators[:3],
        "parsed_projects": parsed_projects,
    }


@router.get("", response_model=List[ResumeVersionResponse])
def list_resumes(user_id: str = Depends(get_current_user)):
    res = supabase.table("resume_versions").select("*").eq("user_id", user_id).order("created_at", desc=True).execute()
    data = res.data or []

    primary_ids = set(get_primary_resume_ids(user_id))
    # Default the newest resume to primary only if user hasn't configured any primary pool yet
    if not primary_ids and data and data[0].get("id"):
        primary_ids.add(data[0]["id"])

    # Count how many jobs have recommended this resume
    match_counts = {}
    try:
        analyses_res = supabase.table("job_analyses").select("recommended_resume_version_id").eq("user_id", user_id).execute()
        if analyses_res.data:
            for row in analyses_res.data:
                rec_id = row.get("recommended_resume_version_id")
                if rec_id:
                    match_counts[rec_id] = match_counts.get(rec_id, 0) + 1
    except Exception as e:
        logger.warning("Could not count job analysis matches for resumes: %s", e)

    dup_flags = _compute_near_duplicates(data)

    enriched = []
    for r in data:
        rid = r.get("id")
        intel = extract_resume_intelligence(r, data, match_counts)
        dup_info = dup_flags.get(rid) or {}
        enriched.append({
            **r,
            **intel,
            "is_primary": rid in primary_ids,
            "duplicate_of_id": dup_info.get("duplicate_of_id"),
            "duplicate_of_title": dup_info.get("duplicate_of_title"),
            "similarity_pct": dup_info.get("similarity_pct"),
        })
    return enriched


@router.post("")
@router.post("/upload")
@limiter.limit("10/minute")
def upload_resume(request: Request, file: UploadFile = File(...), user_id: str = Depends(get_current_user)):
    filename = (file.filename or "").strip()
    ext = os.path.splitext(filename)[1].lower()
    if ext not in ('.pdf', '.docx'):
        raise HTTPException(status_code=400, detail="Only PDF and DOCX files are supported")

    # Read file content safely (max 5MB)
    content = safe_read_file(file, 5 * 1024 * 1024)

    # Validate magic bytes by file type
    if ext == '.pdf':
        validate_pdf_content(content)
    elif ext == '.docx':
        if not content.startswith(b'PK'):
            raise HTTPException(status_code=400, detail="Invalid DOCX file format.")

    # Sanitize filename
    safe_filename = sanitize_filename(filename)

    # Calculate SHA-256 hash of the content
    file_hash = hashlib.sha256(content).hexdigest()

    # 1. Check exact SHA-256 hash match
    existing_by_hash = supabase.table("resume_versions").select("id, title").eq("user_id", user_id).eq("file_hash", file_hash).execute()
    if existing_by_hash.data and len(existing_by_hash.data) > 0:
        existing_id = existing_by_hash.data[0].get("id", "")
        existing_title = existing_by_hash.data[0].get("title", "Unknown")
        raise HTTPException(
            status_code=409,
            detail=f"Duplicate resume detected. This exact file was already uploaded as '{existing_title}'.",
            headers={"X-Duplicate-Resume-Id": str(existing_id)},
        )

    # 2. Check identical filename upload
    file_path_placeholder = f"local_upload_{safe_filename}"
    existing_by_filename = supabase.table("resume_versions").select("id, title, file_hash").eq("user_id", user_id).eq("file_path", file_path_placeholder).execute()
    if existing_by_filename.data and len(existing_by_filename.data) > 0:
        existing_id = existing_by_filename.data[0].get("id", "")
        existing_title = existing_by_filename.data[0].get("title", "Unknown")
        if not existing_by_filename.data[0].get("file_hash"):
            try:
                supabase.table("resume_versions").update({"file_hash": file_hash}).eq("id", existing_id).execute()
            except Exception:
                pass
        raise HTTPException(
            status_code=409,
            detail=f"Duplicate resume detected. A file named '{safe_filename}' was already uploaded as '{existing_title}'.",
            headers={"X-Duplicate-Resume-Id": str(existing_id)},
        )

    # Extract text from PDF or DOCX
    raw_text = ""
    MAX_PAGES = 15
    if ext == '.docx':
        try:
            from docx import Document as DocxDocument
            doc = DocxDocument(io.BytesIO(content))
            parts = [p.text for p in doc.paragraphs if p.text and p.text.strip()]
            for table in doc.tables:
                for row in table.rows:
                    row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text and cell.text.strip())
                    if row_text:
                        parts.append(row_text)
            raw_text = "\n".join(parts)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to parse DOCX: {str(e)}")
    else:
        try:
            try:
                import pypdf
                pdf_reader = pypdf.PdfReader(io.BytesIO(content))
            except ImportError:
                import PyPDF2
                pdf_reader = PyPDF2.PdfReader(io.BytesIO(content))
            for i, page in enumerate(pdf_reader.pages):
                if i >= MAX_PAGES:
                    break
                raw_text += (page.extract_text() or "") + "\n"
        except Exception:
            pass

        if not raw_text.strip():
            # Fallback: PyMuPDF handles scanned/complex PDFs better
            try:
                try:
                    import pymupdf
                except ImportError:
                    import fitz as pymupdf
                with pymupdf.open(stream=content, filetype="pdf") as doc:
                    for i, page in enumerate(doc):
                        if i >= MAX_PAGES:
                            break
                        raw_text += page.get_text() + "\n"
            except Exception as e:
                raise HTTPException(status_code=400, detail=f"Failed to parse PDF: {str(e)}")

    import gc
    gc.collect()

    if not raw_text.strip():
        raise HTTPException(status_code=400, detail="Resume appears to be empty or image-based (no extractable text found).")

    # 3. Check normalized text hash BEFORE calling LLM (catches re-exported/renamed identical resumes & saves LLM quota)
    new_text_hash = _normalized_text_hash(raw_text)
    if new_text_hash:
        existing_texts = supabase.table("resume_versions").select("id, title, raw_content").eq("user_id", user_id).execute()
        for row in (existing_texts.data or []):
            if _normalized_text_hash(row.get("raw_content") or "") == new_text_hash:
                existing_id = row.get("id", "")
                existing_title = row.get("title", "Unknown")
                raise HTTPException(
                    status_code=409,
                    detail=f"Duplicate resume content detected. Identical text was already uploaded as '{existing_title}'.",
                    headers={"X-Duplicate-Resume-Id": str(existing_id)},
                )

    # Send to LLM to extract structured data
    try:
        extraction = parse_resume_with_llm(raw_text)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Failed to analyze resume with AI: {str(e)}")

    # 4. Check extracted title match (catches legacy resumes uploaded before file_hash was added)
    cleaned_title = extraction.title.strip()
    existing_by_title = supabase.table("resume_versions").select("id, title, file_hash").eq("user_id", user_id).ilike("title", cleaned_title).execute()
    if existing_by_title.data and len(existing_by_title.data) > 0:
        existing_id = existing_by_title.data[0].get("id", "")
        if not existing_by_title.data[0].get("file_hash"):
            try:
                supabase.table("resume_versions").update({"file_hash": file_hash}).eq("id", existing_id).execute()
            except Exception:
                pass
        raise HTTPException(
            status_code=409,
            detail=f"Duplicate resume detected. A resume with title '{cleaned_title}' already exists in your account.",
            headers={"X-Duplicate-Resume-Id": str(existing_id)},
        )

    canonical_track = normalize_track(extraction.target_type, extraction.title, extraction.skills_summary)
    insert_data = {
        "file_path": file_path_placeholder,
        "title": extraction.title,
        "target_type": canonical_track,
        "skills_summary": extraction.skills_summary,
        "raw_content": raw_text.strip(),
        "user_id": user_id,
        "file_hash": file_hash,
    }

    res = supabase.table("resume_versions").insert(insert_data).execute()

    if not res.data:
        raise HTTPException(status_code=500, detail="Failed to save to database")

    return res.data[0]


@router.post("/{resume_id}/primary")
def toggle_primary_resume(resume_id: str, req: SetPrimaryRequest, user_id: str = Depends(get_current_user)):
    validate_uuid(resume_id, "resume_id")
    verify = supabase.table("resume_versions").select("id").eq("id", resume_id).eq("user_id", user_id).execute()
    if not verify.data:
        raise HTTPException(status_code=404, detail="Resume not found")

    current = get_primary_resume_ids(user_id)
    if req.is_primary:
        if resume_id not in current:
            current.append(resume_id)
    else:
        current = [x for x in current if x != resume_id]

    updated = set_primary_resume_ids(user_id, current)
    return {
        "status": "ok",
        "resume_id": resume_id,
        "is_primary": resume_id in updated,
        "primary_resume_ids": updated,
    }


@router.patch("/{resume_id}")
def update_resume_metadata(resume_id: str, req: UpdateResumeRequest, user_id: str = Depends(get_current_user)):
    validate_uuid(resume_id, "resume_id")
    updates = {}
    if req.title is not None:
        clean_title = req.title.strip()
        if not clean_title:
            raise HTTPException(status_code=400, detail="Title cannot be empty")
        updates["title"] = clean_title[:160]
    if req.target_type is not None:
        tk = req.target_type.strip().lower()
        if tk not in TRACK_LABELS:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid track '{req.target_type}'. Allowed: {', '.join(sorted(TRACK_LABELS.keys()))}",
            )
        updates["target_type"] = tk

    if not updates:
        raise HTTPException(status_code=400, detail="No updates provided")

    res = supabase.table("resume_versions").update(updates).eq("id", resume_id).eq("user_id", user_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Resume not found")
    row = res.data[0]
    row["track_label"] = TRACK_LABELS.get(row.get("target_type") or "", "Software Engineer")
    return row


@router.delete("/{resume_id}")
def delete_resume(resume_id: str, user_id: str = Depends(get_current_user)):
    validate_uuid(resume_id, "resume_id")
    verify = supabase.table("resume_versions").select("id").eq("id", resume_id).eq("user_id", user_id).execute()
    if not verify.data:
        raise HTTPException(status_code=404, detail="Resume not found")

    try:
        supabase.table("job_analyses").update({"recommended_resume_version_id": None}).eq("recommended_resume_version_id", resume_id).eq("user_id", user_id).execute()
    except Exception:
        pass
    try:
        supabase.table("application_drafts").update({"resume_version_id": None}).eq("resume_version_id", resume_id).eq("user_id", user_id).execute()
    except Exception:
        pass
    try:
        supabase.table("applications").update({"resume_version_id": None}).eq("resume_version_id", resume_id).eq("user_id", user_id).execute()
    except Exception:
        pass

    # Remove from Multi-Primary Resume Pool if present
    try:
        current = get_primary_resume_ids(user_id)
        if resume_id in current:
            set_primary_resume_ids(user_id, [x for x in current if x != resume_id])
    except Exception:
        pass

    supabase.table("resume_versions").delete().eq("id", resume_id).eq("user_id", user_id).execute()
    return {"status": "success"}


@router.post("/{resume_id}/check-links")
def check_resume_links_endpoint(resume_id: str, user_id: str = Depends(get_current_user)):
    """
    Extracts all URLs from the resume's raw_content and checks them concurrently.
    Returns broken links with error details for display in the Resumes page.
    """
    validate_uuid(resume_id, "resume_id")
    from app.services.link_checker import check_resume_links

    res = supabase.table("resume_versions").select("raw_content, skills_summary").eq("id", resume_id).eq("user_id", user_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Resume not found")

    record = res.data[0]
    text = record.get("raw_content") or record.get("skills_summary") or ""
    broken_links = check_resume_links(text)
    return {"broken_links": broken_links, "total_checked": len(broken_links)}
