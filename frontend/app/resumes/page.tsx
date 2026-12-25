'use client'

import { useState, useMemo, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import {
  Upload,
  Trash2,
  RefreshCw,
  Star,
  CheckCircle2,
  AlertCircle,
  X,
  Search,
  ArrowUpRight,
  Copy,
} from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'

const TRACK_OPTIONS: { value: string; label: string }[] = [
  { value: 'software_engineer', label: 'Software Engineer' },
  { value: 'backend', label: 'Backend' },
  { value: 'fullstack', label: 'Full-Stack' },
  { value: 'genai', label: 'AI / GenAI' },
  { value: 'fintech', label: 'FinTech' },
  { value: 'data', label: 'Data / Analytics' },
  { value: 'frontend', label: 'Frontend' },
  { value: 'sales', label: 'Tech Sales' },
  { value: 'other', label: 'General' },
]

const TRACK_BADGE_STYLES: Record<string, string> = {
  software_engineer: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  backend: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35',
  fullstack: 'bg-violet-500/15 text-violet-300 border-violet-500/35',
  genai: 'bg-emerald-500/15 text-[#5EEAA8] border-emerald-500/35',
  fintech: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  data: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
  frontend: 'bg-pink-500/15 text-pink-300 border-pink-500/35',
  sales: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
  other: 'bg-white/10 text-[#D8D4CA] border-white/20',
}

function labelForTrack(trackKey?: string, fallbackLabel?: string): string {
  if (fallbackLabel) return fallbackLabel
  const hit = TRACK_OPTIONS.find((t) => t.value === (trackKey || '').toLowerCase())
  return hit ? hit.label : 'Software Engineer'
}

export default function ResumesPage() {
  const queryClient = useQueryClient()
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()

  const [selectedResumeId, setSelectedResumeId] = useState<string | null>(null)
  const [highlightedDuplicateId, setHighlightedDuplicateId] = useState<string | null>(null)
  const [trackFilter, setTrackFilter] = useState<string>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [isUploading, setIsUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [syncSuccessMsg, setSyncSuccessMsg] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({})

  // Fetch resumes from backend
  const { data: resumes, isLoading } = useQuery({
    queryKey: ['resumes'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/resumes')
      if (!res.ok) throw new Error('Failed to fetch resumes')
      return res.json()
    },
  })

  // Auto-select first resume when loaded
  useEffect(() => {
    if (resumes && resumes.length > 0 && !selectedResumeId) {
      setSelectedResumeId(resumes[0].id)
    }
  }, [resumes, selectedResumeId])

  // Clear duplicate pulse highlight after 7s
  useEffect(() => {
    if (!highlightedDuplicateId) return
    const timer = setTimeout(() => setHighlightedDuplicateId(null), 7000)
    return () => clearTimeout(timer)
  }, [highlightedDuplicateId])

  // Toggle Primary in Multi-Primary Resume Pool (backend persisted)
  const togglePrimaryMutation = useMutation({
    mutationFn: async ({ id, isPrimary }: { id: string; isPrimary: boolean }) => {
      const res = await apiFetch(`/api/resumes/${id}/primary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_primary: isPrimary }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body?.detail || 'Failed to update primary resume pool')
      }
      return res.json()
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['resumes'] })
      setSyncSuccessMsg(
        data.is_primary
          ? `Added to Primary pool (${data.primary_resume_ids?.length || 1} active for scoring).`
          : `Removed from Primary pool (${data.primary_resume_ids?.length || 0} active).`
      )
      setTimeout(() => setSyncSuccessMsg(null), 3500)
    },
    onError: (err: any) => {
      setUploadError(err.message || 'Could not update primary resume.')
    },
  })

  // Update track classification
  const updateTrackMutation = useMutation({
    mutationFn: async ({ id, target_type }: { id: string; target_type: string }) => {
      const res = await apiFetch(`/api/resumes/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_type }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body?.detail || 'Failed to update track')
      }
      return res.json()
    },
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['resumes'] })
      setSyncSuccessMsg(`Track updated to ${updated.track_label || labelForTrack(updated.target_type)}.`)
      setTimeout(() => setSyncSuccessMsg(null), 3000)
    },
  })

  // Upload mutation (surfaces 409 duplicate errors loudly & highlights existing resume)
  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('title', file.name)
      const res = await apiFetch('/api/resumes/upload', {
        method: 'POST',
        body: formData,
      })
      if (!res.ok) {
        const dupId = res.headers.get('X-Duplicate-Resume-Id')
        const body = await res.json().catch(() => ({}))
        const err: any = new Error(body?.detail || `Upload failed (HTTP ${res.status})`)
        err.status = res.status
        err.duplicateId = dupId || null
        throw err
      }
      return res.json()
    },
    onSuccess: (newResume) => {
      setIsUploading(false)
      setUploadError(null)
      setHighlightedDuplicateId(null)
      queryClient.invalidateQueries({ queryKey: ['resumes'] })
      if (newResume?.id) setSelectedResumeId(newResume.id)
      setSyncSuccessMsg(`Uploaded '${newResume?.title || 'Resume'}' cleanly.`)
      setTimeout(() => setSyncSuccessMsg(null), 4000)
    },
    onError: (err: any) => {
      setIsUploading(false)
      setUploadError(err.message || 'Upload failed')
      if (err.duplicateId) {
        setHighlightedDuplicateId(err.duplicateId)
        setSelectedResumeId(err.duplicateId)
        setTrackFilter('all')
        setTimeout(() => {
          cardRefs.current[err.duplicateId]?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }, 120)
      }
    },
  })

  // Sync profile from primary resume mutation
  const syncProfileMutation = useMutation({
    mutationFn: async () => {
      const res = await apiFetch('/api/profile/sync-from-resume', { method: 'POST' })
      if (!res.ok) throw new Error('Failed to sync profile from resume')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['profile'] })
      setSyncSuccessMsg('Candidate Auto-Fill profile synced from your resume.')
      setTimeout(() => setSyncSuccessMsg(null), 3500)
    },
  })

  // Delete resume mutation
  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiFetch(`/api/resumes/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('Failed to delete resume')
      return res.json()
    },
    onSuccess: (_, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ['resumes'] })
      if (selectedResumeId === deletedId) setSelectedResumeId(null)
    },
  })

  // Normalized document list (sample items shown ONLY when logged out)
  const docList = useMemo(() => {
    if (isSignedIn) {
      if (!Array.isArray(resumes)) return []
      return resumes.map((r: any) => {
        const trackKey = (r.target_type || 'software_engineer').toLowerCase()
        const trackLabel = labelForTrack(trackKey, r.track_label)
        const isPrimary = Boolean(r.is_primary)
        return {
          id: r.id,
          name: r.title || 'Untitled Resume',
          trackKey,
          trackLabel,
          isPrimary,
          duplicateOfId: r.duplicate_of_id || null,
          duplicateOfTitle: r.duplicate_of_title || null,
          similarityPct: r.similarity_pct || null,
          meta: r.specialization || `${trackLabel} track`,
          raw: r,
        }
      })
    }

    return [
      {
        id: 'sample-swe',
        name: 'Software_Engineer_Resume.pdf',
        trackKey: 'software_engineer',
        trackLabel: 'Software Engineer',
        isPrimary: true,
        duplicateOfId: null,
        duplicateOfTitle: null,
        similarityPct: null,
        meta: 'Core Software Engineering & Systems',
        raw: null,
      },
      {
        id: 'sample-ai',
        name: 'AI_Engineer_Resume.pdf',
        trackKey: 'genai',
        trackLabel: 'AI / GenAI',
        isPrimary: true,
        duplicateOfId: null,
        duplicateOfTitle: null,
        similarityPct: null,
        meta: 'RAG & Semantic Knowledge Retrieval',
        raw: null,
      },
      {
        id: 'sample-fintech',
        name: 'FinTech_Engineer_Resume.pdf',
        trackKey: 'fintech',
        trackLabel: 'FinTech',
        isPrimary: false,
        duplicateOfId: null,
        duplicateOfTitle: null,
        similarityPct: null,
        meta: 'FinTech, Payments & Quantitative Systems',
        raw: null,
      },
    ]
  }, [isSignedIn, resumes])

  const primaryPool = useMemo(() => docList.filter((d) => d.isPrimary), [docList])
  const primaryTracks = useMemo(
    () => Array.from(new Set(primaryPool.map((d) => d.trackLabel))),
    [primaryPool]
  )
  const duplicateCount = useMemo(() => docList.filter((d) => Boolean(d.duplicateOfTitle)).length, [docList])

  const availableTrackCounts = useMemo(() => {
    const counts: Record<string, { label: string; count: number }> = {}
    docList.forEach((d) => {
      if (!counts[d.trackKey]) {
        counts[d.trackKey] = { label: d.trackLabel, count: 0 }
      }
      counts[d.trackKey].count += 1
    })
    return Object.entries(counts).sort((a, b) => b[1].count - a[1].count)
  }, [docList])

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return docList.filter((d) => {
      if (trackFilter === 'primary' && !d.isPrimary) return false
      if (trackFilter === 'duplicates' && !d.duplicateOfTitle) return false
      if (trackFilter !== 'all' && trackFilter !== 'primary' && trackFilter !== 'duplicates' && d.trackKey !== trackFilter) {
        return false
      }
      if (q) {
        const hay = `${d.name} ${d.trackLabel} ${d.meta} ${d.raw?.skills_summary || ''} ${(d.raw?.key_skills || []).join(' ')}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [docList, trackFilter, searchQuery])

  const activeDoc = useMemo(() => {
    return (
      filteredDocs.find((d) => d.id === selectedResumeId) ||
      docList.find((d) => d.id === selectedResumeId) ||
      filteredDocs[0] ||
      docList[0] ||
      null
    )
  }, [filteredDocs, docList, selectedResumeId])

  const skills = useMemo(() => {
    if (!activeDoc) return []
    if (Array.isArray(activeDoc.raw?.key_skills) && activeDoc.raw.key_skills.length > 0) {
      return activeDoc.raw.key_skills
    }
    if (!isSignedIn) {
      if (activeDoc.trackKey === 'fintech') return ['Python', 'SQL', 'Payments', 'PostgreSQL', 'Risk Modeling', 'APIs']
      if (activeDoc.trackKey === 'genai') return ['PyTorch', 'RAG', 'LangChain', 'Qdrant', 'FastAPI', 'LLMs']
      return ['Python', 'FastAPI', 'React', 'TypeScript', 'PostgreSQL', 'Docker']
    }
    return []
  }, [activeDoc, isSignedIn])

  const projects = useMemo(() => {
    if (!activeDoc) return []
    if (Array.isArray(activeDoc.raw?.parsed_projects) && activeDoc.raw.parsed_projects.length > 0) {
      return activeDoc.raw.parsed_projects
    }
    return []
  }, [activeDoc])

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-10 flex flex-col gap-7">
        {/* Header */}
        <header className="flex flex-wrap gap-5 items-end justify-between">
          <div className="flex flex-col gap-2.5">
            <span className="font-mono text-xs uppercase tracking-wider text-[#8C97FF]">/ Resume vault</span>
            <h1 className="font-serif text-4xl sm:text-5xl lg:text-6xl leading-[1.04]">
              Versions that <i className="italic text-[#A9A59C]">stay organised.</i>
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            <input
              type="file"
              ref={fileInputRef}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) {
                  setUploadError(null)
                  setIsUploading(true)
                  uploadMutation.mutate(file)
                }
                e.target.value = ''
              }}
              accept=".pdf,.docx"
              className="hidden"
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className="pill pill-c flex items-center gap-2 h-11 cursor-pointer disabled:opacity-60"
            >
              <Upload className="w-4 h-4" />
              <span>{isUploading ? 'Uploading...' : 'Upload a resume'}</span>
            </button>
          </div>
        </header>

        {/* Duplicate / Upload Error Banner */}
        {uploadError && (
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-amber-200 text-xs sm:text-sm flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <span>{uploadError}</span>
            </div>
            <button
              type="button"
              onClick={() => setUploadError(null)}
              className="text-amber-300/80 hover:text-amber-100 cursor-pointer shrink-0"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Success / Pool Update Banner */}
        {syncSuccessMsg && (
          <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{syncSuccessMsg}</span>
          </div>
        )}

        {/* Multi-Primary Explainer Banner */}
        <div className="glass p-4 rounded-2xl border border-[#8C97FF]/25 bg-[#8C97FF]/[0.05] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-start sm:items-center gap-2.5 text-[#D8D4CA]">
            <Star className="w-4 h-4 text-amber-300 fill-amber-300 shrink-0 mt-0.5 sm:mt-0" />
            <span>
              <strong className="text-[#F3EFE7]">
                {primaryPool.length} Primary {primaryPool.length === 1 ? 'resume' : 'resumes'} active
              </strong>
              {primaryTracks.length > 0 && (
                <span className="text-[#C9CCFF]"> ({primaryTracks.join(', ')})</span>
              )}
              {' '}— JobCopilot automatically matches each job to your best Primary track (you can keep multiple Primaries active across roles).
            </span>
          </div>
        </div>

        {/* Search + Track Filter Chips */}
        <section aria-label="Filter resumes" className="glass p-4 rounded-2xl border border-white/10 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="flex items-center gap-2 h-9 px-3.5 flex-1 min-w-[240px] rounded-full bg-white/[0.05] border border-white/[0.12] focus-within:border-[#8C97FF] transition">
              <Search className="w-3.5 h-3.5 text-[#A8A59D] shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search resumes by title, track, or skill..."
                className="w-full bg-transparent border-0 outline-none text-xs text-[#F3EFE7] placeholder:text-[#8E8C86]"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery('')} className="text-[#A8A59D] hover:text-white cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </label>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            <button
              type="button"
              onClick={() => setTrackFilter('all')}
              className={`h-8 px-3.5 rounded-full text-xs font-medium border transition cursor-pointer shrink-0 ${
                trackFilter === 'all'
                  ? 'bg-[#F3EFE7] text-[#0A0A0C] border-[#F3EFE7] font-semibold'
                  : 'bg-white/[0.04] text-[#C9C6BE] border-white/10 hover:bg-white/[0.09]'
              }`}
            >
              All ({docList.length})
            </button>

            <button
              type="button"
              onClick={() => setTrackFilter('primary')}
              className={`h-8 px-3.5 rounded-full text-xs font-medium border transition cursor-pointer shrink-0 flex items-center gap-1.5 ${
                trackFilter === 'primary'
                  ? 'bg-amber-400 text-[#0A0A0C] border-amber-400 font-semibold'
                  : 'bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20'
              }`}
            >
              <Star className="w-3 h-3" />
              <span>Primary Pool ({primaryPool.length})</span>
            </button>

            {availableTrackCounts.map(([key, info]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTrackFilter(key)}
                className={`h-8 px-3.5 rounded-full text-xs font-medium border transition cursor-pointer shrink-0 ${
                  trackFilter === key
                    ? 'bg-[#2F3DFF] text-white border-[#2F3DFF] font-semibold'
                    : 'bg-white/[0.04] text-[#C9C6BE] border-white/10 hover:bg-white/[0.09]'
                }`}
              >
                {info.label} ({info.count})
              </button>
            ))}

            {duplicateCount > 0 && (
              <button
                type="button"
                onClick={() => setTrackFilter('duplicates')}
                className={`h-8 px-3.5 rounded-full text-xs font-medium border transition cursor-pointer shrink-0 flex items-center gap-1.5 ${
                  trackFilter === 'duplicates'
                    ? 'bg-rose-500 text-white border-rose-500 font-semibold'
                    : 'bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20'
                }`}
              >
                <Copy className="w-3 h-3" />
                <span>Duplicates ({duplicateCount})</span>
              </button>
            )}
          </div>
        </section>

        {/* 2-Column Responsive Workspace */}
        <div className="flex flex-col lg:flex-row gap-6 items-start">
          {/* Left Column: Your Resumes */}
          <section aria-label="Your resumes" className="w-full lg:flex-[1.1] min-w-0 flex flex-col gap-3.5">
            <span className="font-mono text-xs uppercase tracking-wider text-[#A8A59D] px-1">
              Showing {filteredDocs.length} of {docList.length} resume files
            </span>

            {isSignedIn && isLoading && (
              <div className="glass p-8 rounded-2xl text-center text-xs text-[#A8A59D]">
                Loading your resume vault...
              </div>
            )}

            {!isLoading && filteredDocs.length === 0 && (
              <div className="glass p-8 rounded-2xl text-center text-xs text-[#A8A59D] flex flex-col items-center gap-2">
                <span>No resumes match your current filter.</span>
                {(trackFilter !== 'all' || searchQuery) && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrackFilter('all')
                      setSearchQuery('')
                    }}
                    className="text-[#8C97FF] hover:underline cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-col gap-3">
              {filteredDocs.map((d) => {
                const isSelected = activeDoc?.id === d.id
                const isDupHighlighted = highlightedDuplicateId === d.id
                const badgeClass = TRACK_BADGE_STYLES[d.trackKey] || TRACK_BADGE_STYLES.other

                return (
                  <div
                    key={d.id}
                    ref={(el) => {
                      cardRefs.current[d.id] = el
                    }}
                    onClick={() => setSelectedResumeId(d.id)}
                    className={`glass doc p-5 rounded-2xl flex items-center gap-4 cursor-pointer transition border ${
                      isDupHighlighted
                        ? 'border-amber-400 bg-amber-500/10 ring-2 ring-amber-400/50 animate-pulse'
                        : isSelected
                        ? 'border-[#8C97FF] bg-white/[0.05] shadow-[0_0_20px_rgba(140,151,255,0.1)]'
                        : 'border-white/10 hover:border-white/20'
                    }`}
                  >
                    {/* Mini PDF icon */}
                    <div
                      className="shrink-0 w-11 h-14 rounded-lg bg-[#F3EFE7] flex flex-col justify-between p-2"
                      aria-hidden="true"
                    >
                      <div className="h-1 bg-[#0A0A0C] w-3/5 rounded-full" />
                      <div className="h-0.5 bg-[#9A9890] w-full rounded-full" />
                      <div className="h-0.5 bg-[#9A9890] w-full rounded-full" />
                      <div className="h-0.5 bg-[#9A9890] w-4/5 rounded-full" />
                    </div>

                    {/* Metadata */}
                    <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-base font-semibold text-[#F3EFE7] truncate">{d.name}</span>
                        <span className={`font-mono text-[10px] px-2.5 py-0.5 rounded-full border ${badgeClass}`}>
                          {d.trackLabel}
                        </span>
                        {d.isPrimary && (
                          <span className="font-mono text-[10px] px-2.5 py-0.5 rounded-full bg-[#2F3DFF] text-white inline-flex items-center gap-1">
                            <Star className="w-2.5 h-2.5 fill-white" />
                            <span>Primary</span>
                          </span>
                        )}
                        {isDupHighlighted && (
                          <span className="font-mono text-[10px] px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/50">
                            Already uploaded
                          </span>
                        )}
                        {d.duplicateOfTitle && (
                          <span
                            className="font-mono text-[10px] px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35"
                            title={`Similar to ${d.duplicateOfTitle}`}
                          >
                            ~{d.similarityPct || 85}% Duplicate
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-[#A8A59D] truncate">{d.meta}</span>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                      {d.raw?.id && (
                        <button
                          type="button"
                          disabled={togglePrimaryMutation.isPending}
                          onClick={() =>
                            togglePrimaryMutation.mutate({
                              id: d.raw.id,
                              isPrimary: !d.isPrimary,
                            })
                          }
                          className={`h-8 px-3 rounded-full text-xs font-mono transition cursor-pointer border inline-flex items-center gap-1 disabled:opacity-50 ${
                            d.isPrimary
                              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
                              : 'bg-white/5 border-white/15 text-[#C9C6BE] hover:text-[#F3EFE7] hover:bg-white/10'
                          }`}
                          title={d.isPrimary ? 'Remove from Primary scoring pool' : 'Add to Primary scoring pool'}
                        >
                          <Star className={`w-3 h-3 ${d.isPrimary ? 'fill-amber-300' : ''}`} />
                          <span>{d.isPrimary ? 'Primary' : '+ Set Primary'}</span>
                        </button>
                      )}
                      {d.raw?.id && (
                        <button
                          type="button"
                          onClick={() => {
                            if (confirm(`Delete ${d.name}?`)) {
                              deleteMutation.mutate(d.raw.id)
                            }
                          }}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-[#A8A59D] hover:text-rose-400 hover:bg-white/10 transition cursor-pointer"
                          title="Delete Resume"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Drop PDF box */}
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border border-dashed border-white/25 hover:border-[#8C97FF] rounded-2xl p-6 text-center text-xs text-[#A8A59D] cursor-pointer transition"
            >
              Drop a PDF or DOCX here to add a role-specific version (duplicates are caught automatically).
            </div>
          </section>

          {/* Right Column: Parsed Profile Inspector */}
          {activeDoc && (
            <aside
              aria-label="Parsed profile"
              className="glass w-full lg:flex-[1.2] min-w-0 p-7 sm:p-8 flex flex-col gap-6 rounded-2xl sticky top-20 shadow-xl"
            >
              <div className="flex justify-between items-start gap-3 pb-3 border-b border-white/10">
                <div className="flex flex-col gap-1 min-w-0">
                  <span className="font-mono text-xs uppercase tracking-wider text-[#8C97FF]">What JobCopilot read</span>
                  <span className="text-sm font-semibold text-[#F3EFE7] truncate max-w-sm">{activeDoc.name}</span>
                  {activeDoc.duplicateOfTitle && (
                    <span className="text-[11px] text-amber-300">
                      ~{activeDoc.similarityPct || 85}% overlap with &ldquo;{activeDoc.duplicateOfTitle}&rdquo;
                    </span>
                  )}
                </div>
                <span className="inline-flex items-center gap-2 text-xs text-[#A7F3D0] shrink-0">
                  <span className="w-2 h-2 rounded-full bg-[#5EEAA8]" />
                  <span>Parsed</span>
                </span>
              </div>

              {/* Track Classification Selector (re-categorize in 1 click) */}
              {activeDoc.raw?.id && (
                <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white/[0.03] border border-white/10">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Role Track</span>
                  <select
                    value={activeDoc.trackKey}
                    disabled={updateTrackMutation.isPending}
                    onChange={(e) =>
                      updateTrackMutation.mutate({
                        id: activeDoc.raw.id,
                        target_type: e.target.value,
                      })
                    }
                    className="bg-[#0A0B0F] border border-white/15 rounded-lg px-3 py-1.5 text-xs text-[#F3EFE7] outline-none cursor-pointer"
                  >
                    {TRACK_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Skills (Clickable chips to search feed) */}
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">
                    Extracted Skills (Click to filter feed)
                  </span>
                  <span className="text-[10px] font-mono text-[#8C97FF]">{skills.length} skills</span>
                </div>
                {skills.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {skills.map((s: string, idx: number) => (
                      <Link
                        key={idx}
                        href={`/?q=${encodeURIComponent(s)}`}
                        className="text-xs px-3 py-1 rounded-full bg-[#8C97FF]/10 hover:bg-[#8C97FF]/25 border border-[#8C97FF]/35 text-[#C9CCFF] hover:text-white font-mono transition cursor-pointer flex items-center gap-1 group"
                        title={`Search jobs matching ${s}`}
                      >
                        <span>{s}</span>
                        <Search className="w-2.5 h-2.5 opacity-60 group-hover:opacity-100" />
                      </Link>
                    ))}
                  </div>
                ) : (
                  <span className="text-xs text-[#A8A59D]">No structured skills extracted yet.</span>
                )}
              </div>

              {/* Projects (strictly extracted from this resume) */}
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Projects detected</span>
                  <span className="text-[10px] font-mono text-zinc-500">Parsed from file</span>
                </div>
                {projects.length > 0 ? (
                  <div className="flex flex-col divide-y divide-white/10">
                    {projects.map((p: any, idx: number) => (
                      <div
                        key={idx}
                        onClick={() => p.url && window.open(p.url, '_blank', 'noopener,noreferrer')}
                        className="pt-3 pb-3 flex flex-col gap-1 hover:bg-white/[0.04] cursor-pointer -mx-2 px-2 rounded-lg transition group"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-serif text-xl sm:text-2xl text-[#F3EFE7] group-hover:text-[#8C97FF] transition leading-tight">
                            {p.name}
                          </span>
                          {p.url && (
                            <a
                              href={p.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-xs text-[#8C97FF] hover:underline flex items-center gap-1 font-mono"
                            >
                              <span>Repository</span>
                              <ArrowUpRight className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                        <span className="text-xs sm:text-sm text-[#A8A59D] leading-relaxed">{p.line}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] text-xs text-[#A8A59D]">
                    No GitHub project URLs parsed from this file.
                  </div>
                )}
              </div>

              {/* Tip Box */}
              <div className="bg-[#FFC861]/[0.08] border border-[#FFC861]/35 rounded-2xl p-4 flex gap-3 items-start">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[#FFC861] shrink-0 pt-0.5">Tip</span>
                <span className="text-xs text-[#FFE2A8] leading-relaxed">
                  Keep 1 Primary resume per track (e.g. Software Engineer, AI / GenAI, FinTech). JobCopilot scores each role against the closest Primary track.
                </span>
              </div>

              {/* Sync Action */}
              <button
                type="button"
                onClick={() => syncProfileMutation.mutate()}
                disabled={syncProfileMutation.isPending}
                className="pill pill-c w-full text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncProfileMutation.isPending ? 'animate-spin' : ''}`} />
                <span>Sync Auto-Fill Identity from Resume</span>
              </button>
            </aside>
          )}
        </div>
      </main>
    </div>
  )
}
