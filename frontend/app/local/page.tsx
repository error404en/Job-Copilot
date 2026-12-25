'use client'

import { useState, useMemo, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import {
  MapPin,
  Search,
  RefreshCcw,
  ExternalLink,
  ArrowUpRight,
  Zap,
  Check,
  Plus,
  X,
  Building2,
  BookmarkCheck,
} from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'
import AutoFillModal from '@/components/AutoFillModal'

interface PortalLink {
  platform: string
  label: string
  url: string
}

export default function LocalJobsPage() {
  const queryClient = useQueryClient()
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()

  const [selectedAreas, setSelectedAreas] = useState<string[]>([])
  const [areasInitialized, setAreasInitialized] = useState(false)
  const [areaInput, setAreaInput] = useState('')
  const [includeAdjacent, setIncludeAdjacent] = useState(true)
  const [includeRemote, setIncludeRemote] = useState(false)
  const [hideMegaMncs, setHideMegaMncs] = useState(true)
  const [eligibleOnly, setEligibleOnly] = useState(true)
  const [includeStale, setIncludeStale] = useState(false)
  const [sourceFilter, setSourceFilter] = useState<'all' | 'linkedin' | 'indeed' | 'glassdoor' | 'direct_ats'>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const [syncBanner, setSyncBanner] = useState<string | null>(null)
  const [saveBanner, setSaveBanner] = useState<string | null>(null)
  const [autoFillData, setAutoFillData] = useState<any | null>(null)
  const [trackedIds, setTrackedIds] = useState<Record<string, boolean>>({})
  const PER_PAGE = 12

  const areasParam = areasInitialized && selectedAreas.length > 0 ? selectedAreas.join(',') : ''

  const { data: localData, isLoading } = useQuery({
    queryKey: ['local_jobs', areasParam, includeAdjacent, includeRemote, hideMegaMncs, eligibleOnly, includeStale, sourceFilter],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const params = new URLSearchParams()
      if (areasParam) params.set('areas', areasParam)
      params.set('include_adjacent', String(includeAdjacent))
      params.set('include_remote', String(includeRemote))
      params.set('hide_mega_mncs', String(hideMegaMncs))
      params.set('eligible_only', String(eligibleOnly))
      params.set('include_stale', String(includeStale))
      if (sourceFilter !== 'all') params.set('source', sourceFilter)
      const res = await apiFetch(`/api/local/jobs?${params.toString()}`)
      if (!res.ok) throw new Error('Failed to load nearby jobs')
      return res.json()
    },
  })

  // Hydrate editable area chips once from user profile / backend expansion
  useEffect(() => {
    if (!areasInitialized && localData?.primary_areas && Array.isArray(localData.primary_areas)) {
      setSelectedAreas(localData.primary_areas)
      setAreasInitialized(true)
    }
  }, [areasInitialized, localData])

  const saveAreasMutation = useMutation({
    mutationFn: async (areasToSave: string[]) => {
      const res = await apiFetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_location: areasToSave.join(', ') }),
      })
      if (!res.ok) throw new Error('Failed to save preferred areas')
      return res.json()
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(['profile'], updated)
      queryClient.invalidateQueries({ queryKey: ['local_jobs'] })
      setSaveBanner('Saved your target areas to your profile.')
      setTimeout(() => setSaveBanner(null), 4000)
    },
  })

  const syncMutation = useMutation({
    mutationFn: async () => {
      const res = await apiFetch('/api/local/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          areas: selectedAreas.length > 0 ? selectedAreas : undefined,
          hide_mega_mncs: hideMegaMncs,
          save_areas_to_profile: false,
        }),
      })
      if (!res.ok) throw new Error('Failed to discover local jobs')
      return res.json()
    },
    onSuccess: (data) => {
      const bd = data.sources_breakdown || {}
      setSyncBanner(
        `Scanned ${(data.areas_scanned || []).join(', ')}: added ${data.synced_count} eligible role(s) ` +
          `(LinkedIn: ${bd.linkedin || 0}, Indeed: ${bd.indeed || 0}, Glassdoor: ${bd.glassdoor || 0}). ` +
          `Filtered out ${data.filtered_senior_or_mnc || 0} senior/MNC/low-odds role(s), skipped ${data.skipped_duplicates || 0} duplicates.`
      )
      queryClient.invalidateQueries({ queryKey: ['local_jobs'] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setTimeout(() => setSyncBanner(null), 9000)
    },
    onError: () => {
      setSyncBanner('Could not reach live job portals right now. Try the quick-search links below or retry in a moment.')
    },
  })

  const trackMutation = useMutation({
    mutationFn: async (job: any) => {
      const res = await apiFetch('/api/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_id: job.id,
          company: job.company,
          role_title: job.role_title,
          location: job.location,
          url: job.official_apply_url || job.url,
          status: 'saved',
        }),
      })
      if (!res.ok) throw new Error('Failed to track application')
      return res.json()
    },
    onSuccess: (_, job) => {
      setTrackedIds((prev) => ({ ...prev, [job.id]: true }))
      queryClient.invalidateQueries({ queryKey: ['applications'] })
    },
  })

  const jobs: any[] = localData?.jobs || []
  const adjacentAreas: string[] = localData?.adjacent_areas || []
  const portalLinks: PortalLink[] = localData?.portal_links || []
  const hiddenMncCount: number = localData?.hidden_mnc_count || 0
  const hiddenIneligibleCount: number = localData?.hidden_ineligible_count || 0
  const hiddenStaleCount: number = localData?.hidden_stale_count || 0

  const filteredJobs = useMemo(() => {
    if (!searchQuery.trim()) return jobs
    const q = searchQuery.toLowerCase().trim()
    return jobs.filter(
      (j) =>
        (j.role_title || '').toLowerCase().includes(q) ||
        (j.company || '').toLowerCase().includes(q) ||
        (j.location || '').toLowerCase().includes(q) ||
        (j.matched_area || '').toLowerCase().includes(q) ||
        (j.matched_skills || []).join(' ').toLowerCase().includes(q)
    )
  }, [jobs, searchQuery])

  useEffect(() => {
    setPage(1)
  }, [areasParam, includeAdjacent, includeRemote, hideMegaMncs, eligibleOnly, sourceFilter, searchQuery])

  const totalPages = Math.max(1, Math.ceil(filteredJobs.length / PER_PAGE))
  const safePage = Math.min(page, totalPages)
  const paginatedJobs = filteredJobs.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)

  const addArea = (raw: string) => {
    const clean = raw.trim()
    if (!clean) return
    if (selectedAreas.some((a) => a.toLowerCase() === clean.toLowerCase())) {
      setAreaInput('')
      return
    }
    setSelectedAreas((prev) => [...prev, clean])
    setAreasInitialized(true)
    setAreaInput('')
  }

  const removeArea = (area: string) => {
    setSelectedAreas((prev) => prev.filter((a) => a !== area))
  }

  const tierBadge = (tier: string) => {
    if (tier === 'funded_startup') {
      return (
        <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300">
          Funded Startup
        </span>
      )
    }
    if (tier === 'mega_mnc') {
      return (
        <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-white/5 border border-white/15 text-[#A8A59D]">
          Mega-MNC
        </span>
      )
    }
    return (
      <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
        Small / Mid-Size
      </span>
    )
  }

  const smallMidCount = jobs.filter((j) => j.company_tier === 'small_mid').length

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-10 flex flex-col gap-8">
        {/* Header */}
        <header className="flex flex-wrap gap-6 items-end justify-between">
          <div className="flex flex-col gap-2.5 max-w-2xl">
            <span className="font-mono text-xs uppercase tracking-wider text-[#5EEAA8] flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5" />
              <span>/ Nearby Areas · Small &amp; Mid-Size Companies</span>
            </span>
            <h1 className="font-serif text-4xl sm:text-5xl lg:text-6xl leading-[1.04]">
              Local roles where you can <i className="italic text-[#A9A59C]">actually get hired.</i>
            </h1>
            <p className="text-sm sm:text-base leading-relaxed text-[#B4B1A9]">
              Filters by your preferred cities and adjacent commuter areas automatically — focusing on smaller &amp; mid-size companies (e.g. Ayuta Technologies, Info Edge, regional product teams) from LinkedIn, Indeed, and Glassdoor instead of crowded global MNC pipelines.
            </p>
          </div>

          <button
            type="button"
            disabled={!isSignedIn || syncMutation.isPending}
            onClick={() => syncMutation.mutate()}
            className="pill pill-c h-11 flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <RefreshCcw className={`w-4 h-4 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
            <span>
              {syncMutation.isPending
                ? 'Searching LinkedIn · Indeed · Glassdoor...'
                : 'Discover Local Jobs'}
            </span>
          </button>
        </header>

        {/* Banners */}
        {syncBanner && (
          <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{syncBanner}</span>
          </div>
        )}
        {saveBanner && (
          <div className="p-3.5 rounded-2xl bg-[#2F3DFF]/15 border border-[#2F3DFF]/35 text-[#C9CCFF] text-xs flex items-center gap-2">
            <BookmarkCheck className="w-4 h-4 shrink-0" />
            <span>{saveBanner}</span>
          </div>
        )}

        {/* Dynamic Area Selector Card */}
        <section className="glass p-5 sm:p-6 rounded-2xl border border-white/10 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">
                Your Target Areas (Dynamic — Edit Anytime)
              </span>
              <span className="text-xs text-[#C9C6BE]">
                Loaded from your profile location. Add or remove any city and adjacent commuter hubs expand automatically.
              </span>
            </div>
            <button
              type="button"
              disabled={!isSignedIn || selectedAreas.length === 0 || saveAreasMutation.isPending}
              onClick={() => saveAreasMutation.mutate(selectedAreas)}
              className="h-8 px-3.5 rounded-full bg-white/10 border border-white/15 text-xs font-medium text-[#F3EFE7] hover:bg-white/15 cursor-pointer disabled:opacity-40"
            >
              {saveAreasMutation.isPending ? 'Saving...' : 'Save Areas to Profile'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedAreas.map((area) => (
              <span
                key={area}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-[#2F3DFF]/20 border border-[#2F3DFF]/45 text-xs text-[#F3EFE7] font-medium"
              >
                <MapPin className="w-3 h-3 text-[#8C97FF]" />
                <span>{area}</span>
                <button
                  type="button"
                  onClick={() => removeArea(area)}
                  aria-label={`Remove ${area}`}
                  className="hover:text-rose-300 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}

            {adjacentAreas.slice(0, 6).map((adj) => (
              <button
                key={adj}
                type="button"
                onClick={() => addArea(adj)}
                className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-white/[0.04] border border-dashed border-white/20 text-xs text-[#A8A59D] hover:text-white hover:border-white/40 cursor-pointer transition"
                title={`Add adjacent area ${adj}`}
              >
                <Plus className="w-3 h-3" />
                <span>{adj}</span>
              </button>
            ))}

            <form
              onSubmit={(e) => {
                e.preventDefault()
                addArea(areaInput)
              }}
              className="inline-flex items-center gap-1.5"
            >
              <input
                type="text"
                value={areaInput}
                onChange={(e) => setAreaInput(e.target.value)}
                placeholder="Add city/area..."
                className="h-8 w-36 px-3 rounded-full bg-white/[0.04] border border-white/15 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
              />
              <button
                type="submit"
                className="h-8 px-3 rounded-full bg-white/10 border border-white/15 text-xs text-[#F3EFE7] hover:bg-white/20 cursor-pointer"
              >
                Add
              </button>
            </form>
          </div>
        </section>

        {/* KPI Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Matching Local Roles</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#5EEAA8]">{jobs.length}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Small / Mid-Size</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#F3EFE7]">{smallMidCount}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Mega-MNCs Filtered</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#8C97FF]">{hiddenMncCount}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Senior / Skip Hidden</span>
            <span className="font-serif text-3xl sm:text-4xl text-amber-300">{hiddenIneligibleCount}</span>
          </div>
        </section>

        {/* Filters & Toggles */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setHideMegaMncs((v) => !v)}
                className={`h-8 px-3.5 rounded-full text-xs font-semibold border cursor-pointer transition ${
                  hideMegaMncs
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                    : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
                }`}
              >
                {hideMegaMncs ? '✓ Small & Mid-Size Only' : 'Include Mega-MNCs'}
              </button>
              <button
                type="button"
                onClick={() => setEligibleOnly((v) => !v)}
                className={`h-8 px-3.5 rounded-full text-xs font-semibold border cursor-pointer transition ${
                  eligibleOnly
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                    : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
                }`}
              >
                {eligibleOnly ? '✓ Eligible Only (0–2 yrs)' : 'Show All Experience'}
              </button>
              <button
                type="button"
                onClick={() => setIncludeAdjacent((v) => !v)}
                className={`h-8 px-3.5 rounded-full text-xs font-medium border cursor-pointer transition ${
                  includeAdjacent
                    ? 'bg-[#2F3DFF]/20 text-[#C9CCFF] border-[#2F3DFF]/45'
                    : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
                }`}
              >
                {includeAdjacent ? '✓ Adjacent Areas On' : 'Exact Areas Only'}
              </button>
              <button
                type="button"
                onClick={() => setIncludeRemote((v) => !v)}
                className={`h-8 px-3.5 rounded-full text-xs font-medium border cursor-pointer transition ${
                  includeRemote
                    ? 'bg-[#2F3DFF]/20 text-[#C9CCFF] border-[#2F3DFF]/45'
                    : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
                }`}
              >
                {includeRemote ? '✓ + Remote India' : '+ Remote India'}
              </button>
              <button
                type="button"
                onClick={() => setIncludeStale((v) => !v)}
                className={`h-8 px-3.5 rounded-full text-xs font-medium border cursor-pointer transition ${
                  includeStale
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                    : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
                }`}
                title="Show or hide local postings older than 30 days"
              >
                {includeStale
                  ? '✓ Including 30d+ Older'
                  : `Fresh Only ≤30d${hiddenStaleCount > 0 ? ` (-${hiddenStaleCount} stale)` : ''}`}
              </button>
            </div>

            <label className="flex items-center gap-2.5 h-10 px-4 min-w-[240px] rounded-full bg-white/[0.04] border border-white/[0.1] focus-within:border-[#8C97FF] transition">
              <Search className="w-3.5 h-3.5 text-[#A8A59D] shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search company, role, or area..."
                className="w-full bg-transparent border-0 outline-none text-[#F3EFE7] text-xs placeholder:text-[#8E8C86]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'all', label: 'All Sources' },
              { id: 'linkedin', label: 'LinkedIn' },
              { id: 'indeed', label: 'Indeed' },
              { id: 'glassdoor', label: 'Glassdoor' },
              { id: 'direct_ats', label: 'Direct ATS' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSourceFilter(tab.id as any)}
                className={`h-8 px-3.5 rounded-full text-xs font-medium border cursor-pointer transition ${
                  sourceFilter === tab.id
                    ? 'bg-[#F3EFE7] text-[#0A0A0C] border-[#F3EFE7] font-semibold'
                    : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Job Results */}
        {!isSignedIn ? (
          <div className="glass p-12 rounded-2xl text-center flex flex-col items-center gap-3">
            <MapPin className="w-8 h-8 text-[#5EEAA8]" />
            <h2 className="font-serif text-3xl text-[#F3EFE7]">Sign in to see jobs in your areas.</h2>
            <p className="text-xs text-[#A8A59D] max-w-md">
              We automatically read your saved locations and pull matching small &amp; mid-size company roles from LinkedIn, Indeed, and Glassdoor.
            </p>
          </div>
        ) : isLoading ? (
          <div className="glass p-12 rounded-2xl flex items-center justify-center gap-3 text-sm text-[#C9C6BE]">
            <RefreshCcw className="w-4 h-4 text-[#5EEAA8] animate-spin" />
            <span>Filtering jobs near your areas...</span>
          </div>
        ) : paginatedJobs.length === 0 ? (
          <div className="glass p-12 rounded-2xl text-center flex flex-col items-center gap-4">
            <Building2 className="w-8 h-8 text-[#8C97FF]" />
            <div className="flex flex-col gap-1">
              <h2 className="font-serif text-3xl text-[#F3EFE7]">No matching small-company local roles yet.</h2>
              <p className="text-xs text-[#A8A59D] max-w-md">
                Click below to scan LinkedIn, Indeed, and Glassdoor for entry-level roles at smaller companies in your active areas.
              </p>
            </div>
            <button
              type="button"
              disabled={syncMutation.isPending}
              onClick={() => syncMutation.mutate()}
              className="pill pill-c h-11 flex items-center gap-2 cursor-pointer"
            >
              <RefreshCcw className={`w-4 h-4 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
              <span>Discover Local Jobs Now</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {paginatedJobs.map((j) => {
              const score = typeof j.match_score === 'number' ? j.match_score : 0
              const color = score >= 80 ? '#5EEAA8' : score >= 65 ? '#8C97FF' : '#F59E0B'
              const applyUrl = j.effective_apply_url || j.official_apply_url || j.url
              return (
                <div
                  key={j.id}
                  className="glass p-5 rounded-2xl border border-white/10 hover:border-[#8C97FF]/50 transition flex flex-col gap-3"
                >
                  <div className="flex items-start gap-4">
                    <Link
                      href={`/jobs/${j.id}`}
                      className="shrink-0 w-14 h-14 rounded-full p-[3px] flex items-center justify-center"
                      style={{ background: `conic-gradient(${color} ${score || 50}%, rgba(255,255,255,0.12) 0)` }}
                    >
                      <div className="font-serif w-full h-full rounded-full bg-[#0A0B0F] flex items-center justify-center text-2xl text-[#F3EFE7]">
                        {score || '—'}
                      </div>
                    </Link>

                    <div className="flex-1 min-w-0 flex flex-col gap-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Link
                          href={`/jobs/${j.id}`}
                          className="text-base sm:text-lg font-semibold text-[#F3EFE7] hover:text-[#8C97FF] transition inline-flex items-center gap-1.5"
                        >
                          <span>{j.role_title}</span>
                          <ArrowUpRight className="w-4 h-4 text-[#8C97FF]" />
                        </Link>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {tierBadge(j.company_tier)}
                          {typeof j.age_days === 'number' && (
                            <span
                              className={`font-mono text-[10px] px-2 py-0.5 rounded-full border ${
                                j.age_days > 30
                                  ? 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                                  : 'bg-emerald-500/10 border-emerald-500/30 text-[#5EEAA8]'
                              }`}
                            >
                              {j.age_days <= 1 ? 'Today' : `${j.age_days}d ago`}
                            </span>
                          )}
                          <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/15 text-[#D8D4CA]">
                            {j.source_platform}
                          </span>
                          <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[#2F3DFF]/15 border border-[#2F3DFF]/35 text-[#C9CCFF] inline-flex items-center gap-1">
                            <MapPin className="w-2.5 h-2.5" />
                            {j.matched_area}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#C9C6BE]">
                        <span className="font-medium text-[#F3EFE7]">{j.company}</span>
                        <span>·</span>
                        <span>{j.location || j.matched_area}</span>
                        {j.verdict && (
                          <span
                            className={`font-mono text-[10px] uppercase px-2 py-0.5 rounded-full border ${
                              j.verdict === 'apply'
                                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                : j.verdict === 'stretch'
                                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                : 'bg-white/5 border-white/15 text-[#A8A59D]'
                            }`}
                          >
                            {j.verdict}
                          </span>
                        )}
                      </div>

                      {j.fit_reason && (
                        <p className="text-xs text-[#A8A59D] line-clamp-2 mt-0.5">{j.fit_reason}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
                    <div className="flex flex-wrap gap-1.5">
                      {(j.matched_skills || []).slice(0, 4).map((sk: string, idx: number) => (
                        <span
                          key={idx}
                          className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300"
                        >
                          {sk}
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {applyUrl && (
                        <a
                          href={applyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="h-8 px-3 rounded-full bg-white/5 border border-white/10 text-xs text-[#C9C6BE] hover:bg-white/10 inline-flex items-center gap-1"
                        >
                          <span>Apply</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => setAutoFillData(j)}
                        className="h-8 px-3 rounded-full bg-white text-[#0A0A0C] text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-white/90"
                      >
                        <Zap className="w-3.5 h-3.5 text-[#2F3DFF]" />
                        <span>Auto-Fill</span>
                      </button>
                      <button
                        type="button"
                        disabled={!!trackedIds[j.id] || trackMutation.isPending}
                        onClick={() => trackMutation.mutate(j)}
                        className={`h-8 px-3 rounded-full text-xs font-medium border flex items-center gap-1 cursor-pointer ${
                          trackedIds[j.id]
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-white/5 border-white/10 text-[#C9C6BE] hover:bg-white/10'
                        }`}
                      >
                        {trackedIds[j.id] ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        <span>{trackedIds[j.id] ? 'Tracked' : 'Track'}</span>
                      </button>
                      <Link
                        href={`/jobs/${j.id}`}
                        className="h-8 px-3 rounded-full bg-[#8C97FF]/15 border border-[#8C97FF]/35 text-xs font-mono text-[#8C97FF] hover:bg-[#8C97FF]/25 inline-flex items-center gap-1"
                      >
                        <span>Studio</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-2 text-xs">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-9 px-4 rounded-full border border-white/15 bg-white/5 text-[#F3EFE7] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              ← Previous
            </button>
            <span className="font-mono text-[#A8A59D]">
              Page {safePage} of {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="h-9 px-4 rounded-full border border-white/15 bg-white/5 text-[#F3EFE7] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              Next →
            </button>
          </div>
        )}

        {/* Live Portal Quick-Search Strip */}
        {portalLinks.length > 0 && (
          <section className="glass p-5 sm:p-6 rounded-2xl border border-white/10 flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">
                Live Portal Quick-Searches (Pre-Filled With Your Areas)
              </span>
              <span className="text-xs text-[#C9C6BE]">
                Open any portal directly to discover more small-company postings and save them in 1 click using the JobCopilot Chrome extension.
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {portalLinks.map((pl) => (
                <a
                  key={pl.platform}
                  href={pl.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-10 px-4 rounded-xl bg-white/[0.04] border border-white/10 hover:border-[#8C97FF]/50 hover:bg-white/[0.08] transition text-xs text-[#F3EFE7] flex items-center justify-between gap-2"
                >
                  <span className="truncate">{pl.label}</span>
                  <ExternalLink className="w-3.5 h-3.5 text-[#8C97FF] shrink-0" />
                </a>
              ))}
            </div>
          </section>
        )}
      </main>

      {autoFillData && (
        <AutoFillModal
          isOpen={!!autoFillData}
          data={autoFillData}
          onClose={() => setAutoFillData(null)}
          onMarkApplied={() => {
            if (autoFillData?.id) {
              trackMutation.mutate(autoFillData)
            }
            setAutoFillData(null)
          }}
        />
      )}
    </div>
  )
}
