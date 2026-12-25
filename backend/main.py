import sys
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')

import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.api import jobs, profile, auto_apply, resumes, research, applications, companies, chat, inbox, coach, startups, local_jobs, explore, outreach
from app.services.scheduler import start_scheduler
from contextlib import asynccontextmanager
from slowapi.errors import RateLimitExceeded
from app.middleware.rate_limit import limiter, _rate_limit_exceeded_handler

@asynccontextmanager
async def lifespan(app: FastAPI):
    start_scheduler()
    yield

app = FastAPI(title="JobCopilot API", version="1.0.0", lifespan=lifespan)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# CORS: set ALLOWED_ORIGINS env var in production (comma-separated).
# Example: ALLOWED_ORIGINS=https://myapp.vercel.app,https://www.myapp.com
_origins_env = os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://localhost:3001")
allowed_origins = [o.strip() for o in _origins_env.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(jobs.router, prefix="/api/jobs", tags=["Jobs"])
app.include_router(applications.router, prefix="/api/applications", tags=["Applications"])
app.include_router(companies.router, prefix="/api/companies", tags=["Companies"])
app.include_router(profile.router, prefix="/api/profile", tags=["Profile"])
app.include_router(auto_apply.router, prefix="/api/auto-apply", tags=["Auto-Apply"])
app.include_router(resumes.router, prefix="/api/resumes", tags=["Resumes"])
app.include_router(research.router, prefix="/api/research", tags=["Research"])
app.include_router(chat.router, prefix="/api/chat", tags=["Chat"])
app.include_router(coach.router, prefix="/api/coach", tags=["Coach"])
app.include_router(inbox.router, prefix="/api/inbox", tags=["Inbox"])
app.include_router(startups.router, prefix="/api/startups", tags=["Startups"])
app.include_router(local_jobs.router, prefix="/api/local", tags=["Local Jobs"])
app.include_router(explore.router, prefix="/api/explore", tags=["Explore"])
app.include_router(outreach.router, prefix="/api/outreach", tags=["Outreach"])

@app.api_route("/", methods=["GET", "HEAD"])
def root():
    return {"status": "ok", "service": "JobCopilot API", "version": "1.0.0"}

@app.get("/health")
def health_check():
    import gc
    mem_info = {}
    try:
        import resource
        max_rss_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        max_rss_mb = round(max_rss_kb / 1024, 2)
        mem_info["max_rss_mb"] = max_rss_mb
        # Proactively collect garbage if memory approaches 280MB
        if max_rss_mb > 280:
            gc.collect()
    except Exception:
        pass
    return {"status": "healthy", "memory": mem_info}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
