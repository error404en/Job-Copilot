'use client'

import { useState, useMemo, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import {
  Rocket,
  Search,
  RefreshCcw,
  ExternalLink,
  ArrowUpRight,
  Zap,
  Check,
  Plus,
  Globe,
  MapPin,
} from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'
import AutoFillModal from '@/components/AutoFillModal'

interface StartupItem {
  id: string
  name: string
  ats: string
  token: string
  yc_batch: string | null
  stage: string
  funding_label: string
  sector: string
  locations: string[]
  remote_friendly: boolean
  india_friendly: boolean
  careers_url: string
  description: string
}

export default function StartupsPage() {
  const queryClient = useQueryClient()
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()

  const [viewMode, setViewMode] = useState<'roles' | 'boards' | 'directory'>('roles')
  const [eligibleOnly, setEligibleOnly] = useState(true)
  const [includeStale, setIncludeStale] = useState(false)
  const [filterChip, setFilterChip] = useState<'all' | 'yc' | 'seed_series_a' | 'india' | 'remote'>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const [syncBanner, setSyncBanner] = useState<string | null>(null)
  const [syncingOne, setSyncingOne] = useState<string | null>(null)
  const [autoFillData, setAutoFillData] = useState<any | null>(null)
  const [trackedIds, setTrackedIds] = useState<Record<string, boolean>>({})
  const PER_PAGE = 12

  // Support deep linking via /startups?view=boards
  useEffect(() => {
    if (typeof window === 'undefined') return
    const v = new URLSearchParams(window.location.search).get('view')
    if (v === 'boards' || v === 'directory' || v === 'roles') {
      setViewMode(v)
    }
  }, [])

  const { data: dirData, isLoading: isLoadingDir } = useQuery({
    queryKey: ['startups_directory', eligibleOnly],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch(`/api/startups/directory?eligible_only=${eligibleOnly}`)
      if (!res.ok) throw new Error('Failed to load funded startups directory')
      return res.json()
    },
  })

  const { data: jobsData, isLoading: isLoadingJobs } = useQuery({
    queryKey: ['startup_jobs', eligibleOnly, includeStale],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch(`/api/startups/jobs?eligible_only=${eligibleOnly}&include_stale=${includeStale}`)
      if (!res.ok) throw new Error('Failed to load startup roles')
      return res.json()
    },
  })

  const saveLiveMutation = useMutation({
    mutationFn: async (job: any) => {
      const res = await apiFetch('/api/explore/save-to-feed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company: job.company,
          role_title: job.role_title,
          url: job.official_apply_url || job.url,
          location: job.location,
          raw_jd: job.raw_jd,
          source: job.source,
          source_type: job.source_type,
          external_job_id: job.external_job_id,
          remote_type: job.remote_type,
        }),
      })
      if (!res.ok) throw new Error('Failed to save startup role')
      return { ...(await res.json()), previewId: job.id }
    },
    onSuccess: (res) => {
      setTrackedIds((prev) => ({ ...prev, [res.previewId]: true }))
      setSyncBanner(res.is_duplicate ? 'Already saved in your Jobs Feed.' : 'Saved & scored in your Jobs Feed!')
      queryClient.invalidateQueries({ queryKey: ['startup_jobs'] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setTimeout(() => setSyncBanner(null), 5000)
    },
  })

  const syncMutation = useMutation({
    mutationFn: async (opts?: { startup_ids?: string[]; yc_only?: boolean; stage?: string }) => {
      if (opts?.startup_ids?.length === 1) setSyncingOne(opts.startup_ids[0])
      const res = await apiFetch('/api/startups/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startup_ids: opts?.startup_ids,
          yc_only: opts?.yc_only || false,
          stage: opts?.stage || undefined,
          max_per_startup: 3,
          eligible_only: eligibleOnly,
          india_or_remote_only: eligibleOnly,
        }),
      })
      if (!res.ok) throw new Error('Failed to sync funded startup roles')
      return res.json()
    },
    onSuccess: (data) => {
      setSyncingOne(null)
      const filteredMsg = data.filtered_out_ineligible ? `, filtered out ${data.filtered_out_ineligible} senior/overseas/low-odds role(s)` : ''
      setSyncBanner(
        `Scanned ${data.startups_scanned} funded startup(s): added ${data.synced_count} eligible scored role(s)${data.himalayas_synced ? ` (incl. ${data.himalayas_synced} from Himalayas)` : ''} (${data.skipped_duplicates} already in feed${filteredMsg}).`
      )
      queryClient.invalidateQueries({ queryKey: ['startup_jobs'] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setViewMode('roles')
      setTimeout(() => setSyncBanner(null), 7000)
    },
    onError: () => {
      setSyncingOne(null)
      setSyncBanner('Could not fetch live startup roles right now. Please try again.')
    },
  })

  const syncBoardsMutation = useMutation({
    mutationFn: async () => {
      const res = await apiFetch('/api/startups/sync-boards', { method: 'POST' })
      if (!res.ok) throw new Error('Failed to sync high-response boards')
      return res.json()
    },
    onSuccess: (data) => {
      const bd = data.breakdown || {}
      setSyncBanner(
        `High-Response Boards synced: added ${data.synced_count} entry-level role(s) ` +
          `(Himalayas: ${bd.himalayas || 0}, Wellfound: ${bd.wellfound || 0}, Hiring.cafe: ${bd.hiring_cafe || 0}, Remote.co: ${bd.remote_co || 0}). ` +
          `Filtered out ${data.filtered_out_ineligible || 0} senior/non-tech/low-odds role(s).`
      )
      queryClient.invalidateQueries({ queryKey: ['startup_jobs'] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setViewMode('roles')
      setTimeout(() => setSyncBanner(null), 8000)
    },
    onError: () => {
      setSyncBanner('Could not reach Himalayas / remote boards right now. Try the pre-filtered links below.')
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

  const startups: StartupItem[] = dirData?.startups || []
  const startupJobs: any[] = jobsData?.jobs || []
  const boardLinks: { platform: string; label: string; url: string; sync_mode: string }[] = jobsData?.board_links || []

  const filteredDirectory = useMemo(() => {
    return startups.filter((s) => {
      if (filterChip === 'yc' && !s.yc_batch) return false
      if (filterChip === 'seed_series_a' && s.stage !== 'seed_series_a') return false
      if (filterChip === 'india' && !s.india_friendly) return false
      if (filterChip === 'remote' && !s.remote_friendly) return false
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        return (
          s.name.toLowerCase().includes(q) ||
          s.sector.toLowerCase().includes(q) ||
          s.funding_label.toLowerCase().includes(q) ||
          s.locations.join(' ').toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [startups, filterChip, searchQuery])

  const filteredJobs = useMemo(() => {
    return startupJobs.filter((j) => {
      const m = j.startup_meta
      if (filterChip === 'yc' && !m?.yc_batch) return false
      if (filterChip === 'seed_series_a' && m?.stage !== 'seed_series_a') return false
      if (filterChip === 'india' && !m?.india_friendly) return false
      if (filterChip === 'remote' && !m?.remote_friendly && !(j.remote_type === 'remote')) return false
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        return (
          (j.role_title || '').toLowerCase().includes(q) ||
          (j.company || '').toLowerCase().includes(q) ||
          (j.location || '').toLowerCase().includes(q) ||
          (m?.sector || '').toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [startupJobs, filterChip, searchQuery])

  useEffect(() => {
    setPage(1)
  }, [viewMode, filterChip, searchQuery, eligibleOnly])

  const activeTotal = viewMode === 'roles' ? filteredJobs.length : filteredDirectory.length
  const totalPages = Math.max(1, Math.ceil(activeTotal / PER_PAGE))
  const safePage = Math.min(page, totalPages)
  const paginatedJobs = filteredJobs.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)
  const paginatedDirectory = filteredDirectory.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)

  const ycCount = startups.filter((s) => !!s.yc_batch).length
  const earlyCount = startups.filter((s) => s.stage === 'seed_series_a').length
  const indiaCount = startups.filter((s) => s.india_friendly).length
  const hiddenCount = jobsData?.hidden_ineligible_count || 0

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-10 flex flex-col gap-8">
        {/* Header */}
        <header className="flex flex-wrap gap-6 items-end justify-between">
          <div className="flex flex-col gap-2.5 max-w-2xl">
            <span className="font-mono text-xs uppercase tracking-wider text-[#8C97FF] flex items-center gap-1.5">
              <Rocket className="w-3.5 h-3.5" />
              <span>/ YC & Recently Funded Startups</span>
            </span>
            <h1 className="font-serif text-4xl sm:text-5xl lg:text-6xl leading-[1.04]">
              High-odds roles at <i className="italic text-[#A9A59C]">funded startups.</i>
            </h1>
            <p className="text-sm sm:text-base leading-relaxed text-[#B4B1A9]">
              Pull live engineering roles directly from verified YC-backed, Seed, Series A–D, and India-friendly AI startups via Ashby & Greenhouse — faster hiring loops and stronger reply rates than giant MNCs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!isSignedIn || syncBoardsMutation.isPending}
              onClick={() => syncBoardsMutation.mutate()}
              className="h-11 px-4 rounded-full bg-white/[0.06] border border-white/15 hover:bg-white/[0.12] text-[#F3EFE7] text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-60 transition"
            >
              <Globe className={`w-4 h-4 text-[#5EEAA8] ${syncBoardsMutation.isPending ? 'animate-spin' : ''}`} />
              <span>{syncBoardsMutation.isPending ? 'Syncing Himalayas...' : 'Sync Himalayas Live'}</span>
            </button>
            <button
              type="button"
              disabled={!isSignedIn || syncMutation.isPending}
              onClick={() => syncMutation.mutate({ yc_only: filterChip === 'yc', stage: filterChip === 'seed_series_a' ? 'seed_series_a' : undefined })}
              className="pill pill-c h-11 flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <RefreshCcw className={`w-4 h-4 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
              <span>{syncMutation.isPending ? 'Fetching live roles...' : 'Fetch Live Startup Roles'}</span>
            </button>
          </div>
        </header>

        {/* High-Response Remote & Startup Boards Strip */}
        {boardLinks.length > 0 && (
          <section className="glass p-5 rounded-2xl border border-white/10 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[#5EEAA8]">
                  High-Response Job Boards · Higher Reply Rates Than LinkedIn/Indeed
                </span>
                <span className="text-xs text-[#A8A59D]">
                  <strong className="text-[#F3EFE7]">Himalayas</strong> syncs automatically via official API. <strong className="text-[#F3EFE7]">Hiring.cafe, Wellfound &amp; Remote.co</strong> open pre-filtered for your target roles (1-click capture with the JobCopilot extension v3.0).
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {boardLinks.map((bl) => (
                <a
                  key={bl.platform}
                  href={bl.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-3 rounded-xl bg-white/[0.04] border border-white/10 hover:border-[#8C97FF]/50 hover:bg-white/[0.08] transition flex items-center justify-between gap-2"
                >
                  <div className="flex flex-col min-w-0">
                    <span className="text-xs font-semibold text-[#F3EFE7] truncate">{bl.platform}</span>
                    <span className="font-mono text-[10px] text-[#A8A59D] truncate">
                      {bl.sync_mode === 'live_api' ? '● Live API Sync' : '↗ Pre-filtered + Extension'}
                    </span>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-[#8C97FF] shrink-0" />
                </a>
              ))}
            </div>
          </section>
        )}

        {/* Sync Feedback */}
        {syncBanner && (
          <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{syncBanner}</span>
          </div>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Live Startup Roles</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#5EEAA8]">{startupJobs.length}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">YC-Backed Boards</span>
            <span className="font-serif text-3xl sm:text-4xl text-amber-300">{ycCount || 7}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Seed / Series A</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#8C97FF]">{earlyCount || 5}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">India / Remote-Friendly</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#F3EFE7]">{indiaCount || 15}</span>
          </div>
        </section>

        {/* View Switcher + Filter Chips + Search */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center p-1 rounded-full bg-white/5 border border-white/10 gap-1">
              <button
                type="button"
                onClick={() => setViewMode('roles')}
                className={`px-4 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  viewMode === 'roles' ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold' : 'text-[#C9C6BE] hover:text-white'
                }`}
              >
                Live Startup Roles ({filteredJobs.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('boards')}
                className={`px-4 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  viewMode === 'boards' ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold' : 'text-[#C9C6BE] hover:text-white'
                }`}
              >
                Remote Boards ({boardLinks.length || 4})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('directory')}
                className={`px-4 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  viewMode === 'directory' ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold' : 'text-[#C9C6BE] hover:text-white'
                }`}
              >
                Startup Directory ({filteredDirectory.length})
              </button>
            </div>

            <label className="flex items-center gap-2.5 h-10 px-4 min-w-[260px] rounded-full bg-white/[0.04] border border-white/[0.1] focus-within:border-[#8C97FF] transition">
              <Search className="w-3.5 h-3.5 text-[#A8A59D] shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search startups, YC batch, sector, or role..."
                className="w-full bg-transparent border-0 outline-none text-[#F3EFE7] text-xs placeholder:text-[#8E8C86]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEligibleOnly((v) => !v)}
              className={`h-8 px-3.5 rounded-full text-xs font-semibold border cursor-pointer transition ${
                eligibleOnly
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                  : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
              }`}
            >
              {eligibleOnly ? '✓ Eligible for You (0–2 yrs · India/Global)' : 'Showing All Start-ups'}
            </button>
            {[
              { id: 'all', label: 'All Funded' },
              { id: 'yc', label: 'YC-Backed' },
              { id: 'seed_series_a', label: 'Seed / Series A' },
              { id: 'india', label: 'India-Friendly' },
              { id: 'remote', label: 'Remote-Friendly' },
            ].map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilterChip(chip.id as any)}
                className={`h-8 px-3.5 rounded-full text-xs font-medium border cursor-pointer transition ${
                  filterChip === chip.id
                    ? 'bg-[#F3EFE7] text-[#0A0A0C] border-[#F3EFE7] font-semibold'
                    : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
                }`}
              >
                {chip.label}
              </button>
            ))}
            {eligibleOnly && hiddenCount > 0 && (
              <span className="font-mono text-[10px] px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/10 text-[#A8A59D]">
                {hiddenCount} senior / overseas / low-odds role(s) hidden
              </span>
            )}
          </div>
        </div>

        {/* Content */}
        {!isSignedIn ? (
          <div className="glass p-12 rounded-2xl text-center flex flex-col items-center gap-3">
            <Rocket className="w-8 h-8 text-[#8C97FF]" />
            <h2 className="font-serif text-3xl text-[#F3EFE7]">Sign in to fetch live funded startup roles.</h2>
            <p className="text-xs text-[#A8A59D] max-w-md">
              Once signed in, JobCopilot fetches live Ashby & Greenhouse openings from 22 YC and high-growth startups and scores them against your resume.
            </p>
          </div>
        ) : viewMode === 'boards' ? (
          <div className="flex flex-col gap-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {boardLinks.map((bl) => {
                const isLive = bl.sync_mode === 'live_api'
                const descriptions: Record<string, string> = {
                  Himalayas: 'Official public JSON API — fetches entry-level India & Worldwide software/AI roles directly into your feed with AI-labeling/gig noise stripped out.',
                  'Hiring.cafe': 'Cloudflare-protected aggregator — opens pre-filtered to No Prior Experience / Entry Level so you can save roles in 1 click with the Chrome extension.',
                  Wellfound: 'High-response startup board — opens pre-filtered to your target role & India/Remote startups. Works with Extension v3.0 capture & auto-fill.',
                  'Remote.co': 'Curated remote engineering board — opens pre-filtered to your role keywords. Capture any posting into your feed via Extension v3.0.',
                }
                return (
                  <div key={bl.platform} className="glass p-6 rounded-2xl border border-white/10 hover:border-[#8C97FF]/50 transition flex flex-col justify-between gap-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="font-serif text-3xl text-[#F3EFE7]">{bl.platform}</h2>
                        <span className={`font-mono text-[10px] px-2.5 py-0.5 rounded-full border ${
                          isLive
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-[#5EEAA8]'
                            : 'bg-[#2F3DFF]/15 border-[#2F3DFF]/35 text-[#C9CCFF]'
                        }`}>
                          {isLive ? '● Live API Sync' : '↗ Pre-filtered + Extension'}
                        </span>
                      </div>
                      <p className="text-xs text-[#A8A59D] leading-relaxed">
                        {descriptions[bl.platform] || bl.label}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-white/[0.08]">
                      {isLive && (
                        <button
                          type="button"
                          disabled={!isSignedIn || syncBoardsMutation.isPending}
                          onClick={() => syncBoardsMutation.mutate()}
                          className="pill pill-c h-9 px-4 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCcw className={`w-3.5 h-3.5 ${syncBoardsMutation.isPending ? 'animate-spin' : ''}`} />
                          <span>{syncBoardsMutation.isPending ? 'Syncing...' : `Sync ${bl.platform} Now`}</span>
                        </button>
                      )}
                      <a
                        href={bl.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-9 px-4 rounded-full bg-white/[0.06] border border-white/15 hover:bg-white/[0.12] text-[#F3EFE7] text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        <span>Open Pre-Filtered Board</span>
                        <ExternalLink className="w-3.5 h-3.5 text-[#8C97FF]" />
                      </a>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Already-synced roles from these 4 boards */}
            {startupJobs.some((j) => ['Himalayas', 'Wellfound', 'Hiring.cafe', 'Remote.co'].includes(j.source_platform)) && (
              <div className="flex flex-col gap-3">
                <span className="font-mono text-xs uppercase tracking-wider text-[#5EEAA8]">
                  Synced Roles From Remote Boards
                </span>
                {startupJobs
                  .filter((j) => ['Himalayas', 'Wellfound', 'Hiring.cafe', 'Remote.co'].includes(j.source_platform))
                  .map((j) => (
                    <div key={j.id} className="glass p-4 rounded-2xl border border-white/10 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <Link href={`/jobs/${j.id}`} className="text-sm font-semibold text-[#F3EFE7] hover:text-[#8C97FF] transition">
                          {j.role_title}
                        </Link>
                        <div className="text-xs text-[#A8A59D]">
                          {j.company} · {j.location || 'Remote'} · {j.source_platform}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setAutoFillData(j)}
                          className="h-8 px-3 rounded-full bg-white text-[#0A0A0C] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Zap className="w-3 h-3 text-[#2F3DFF]" />
                          <span>Auto-Fill</span>
                        </button>
                        <Link href={`/jobs/${j.id}`} className="h-8 px-3 rounded-full bg-[#8C97FF]/15 border border-[#8C97FF]/35 text-xs font-mono text-[#8C97FF] inline-flex items-center">
                          Studio ↗
                        </Link>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>
        ) : viewMode === 'roles' ? (
          isLoadingJobs ? (
            <div className="glass p-12 rounded-2xl flex items-center justify-center gap-3 text-sm text-[#C9C6BE]">
              <RefreshCcw className="w-4 h-4 text-[#8C97FF] animate-spin" />
              <span>Loading startup roles...</span>
            </div>
          ) : paginatedJobs.length === 0 ? (
            <div className="glass p-12 rounded-2xl text-center flex flex-col items-center gap-4">
              <Rocket className="w-8 h-8 text-[#8C97FF]" />
              <div className="flex flex-col gap-1">
                <h2 className="font-serif text-3xl text-[#F3EFE7]">No funded startup roles synced yet.</h2>
                <p className="text-xs text-[#A8A59D] max-w-md">
                  Click below to pull live roles from YC-backed, Seed/Series A, and high-growth AI startups right into your feed with instant fit scoring.
                </p>
              </div>
              <button
                type="button"
                disabled={syncMutation.isPending}
                onClick={() => syncMutation.mutate({})}
                className="pill pill-c h-11 flex items-center gap-2 cursor-pointer"
              >
                <RefreshCcw className={`w-4 h-4 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
                <span>Fetch Live Startup Roles Now</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {(jobsData?.hidden_stale_count > 0 || includeStale) && (
                <div className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-white/[0.03] border border-white/10 text-xs text-[#C9C6BE]">
                  <span>
                    {includeStale
                      ? 'Showing all startup roles including postings older than 30 days.'
                      : `Hiding ${jobsData?.hidden_stale_count || 0} stale startup posting(s) older than 30 days.`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setIncludeStale((v) => !v)}
                    className="font-mono text-[11px] text-[#8C97FF] hover:underline cursor-pointer shrink-0"
                  >
                    {includeStale ? 'Hide 30d+ Older' : 'Include 30d+ Older'}
                  </button>
                </div>
              )}
              {paginatedJobs.map((j) => {
                const isLive = Boolean(j.live_preview)
                const score = typeof j.match_score === 'number' ? j.match_score : 0
                const color = score >= 80 ? '#5EEAA8' : score >= 65 ? '#8C97FF' : '#F59E0B'
                const meta = j.startup_meta
                return (
                  <div
                    key={j.id}
                    className="glass p-5 rounded-2xl border border-white/10 hover:border-[#8C97FF]/50 transition flex flex-col gap-3"
                  >
                    <div className="flex items-start gap-4">
                      {isLive ? (
                        <div
                          className="shrink-0 w-14 h-14 rounded-full p-[3px] flex items-center justify-center"
                          style={{ background: 'conic-gradient(#5EEAA8 100%, rgba(255,255,255,0.12) 0)' }}
                        >
                          <div className="font-mono w-full h-full rounded-full bg-[#0A0B0F] flex items-center justify-center text-[10px] font-bold text-[#5EEAA8] uppercase">
                            Live
                          </div>
                        </div>
                      ) : (
                        <Link
                          href={`/jobs/${j.id}`}
                          className="shrink-0 w-14 h-14 rounded-full p-[3px] flex items-center justify-center"
                          style={{ background: `conic-gradient(${color} ${score || 50}%, rgba(255,255,255,0.12) 0)` }}
                        >
                          <div className="font-serif w-full h-full rounded-full bg-[#0A0B0F] flex items-center justify-center text-2xl text-[#F3EFE7]">
                            {score || '—'}
                          </div>
                        </Link>
                      )}

                      <div className="flex-1 min-w-0 flex flex-col gap-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          {isLive ? (
                            <a
                              href={j.official_apply_url || j.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-base sm:text-lg font-semibold text-[#F3EFE7] hover:text-[#8C97FF] transition inline-flex items-center gap-1.5"
                            >
                              <span>{j.role_title}</span>
                              <ExternalLink className="w-4 h-4 text-[#5EEAA8]" />
                            </a>
                          ) : (
                            <Link
                              href={`/jobs/${j.id}`}
                              className="text-base sm:text-lg font-semibold text-[#F3EFE7] hover:text-[#8C97FF] transition inline-flex items-center gap-1.5"
                            >
                              <span>{j.role_title}</span>
                              <ArrowUpRight className="w-4 h-4 text-[#8C97FF]" />
                            </Link>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isLive && (
                              <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[#5EEAA8] font-semibold">
                                Live Feed
                              </span>
                            )}
                            {typeof j.age_days === 'number' && (
                              <span className={`font-mono text-[10px] px-2 py-0.5 rounded-full border ${j.age_days > 30 ? 'bg-amber-500/10 border-amber-500/35 text-amber-300' : 'bg-white/[0.04] border-white/10 text-[#A8A59D]'}`}>
                                {j.age_days <= 1 ? 'Today' : `${j.age_days}d ago`}
                              </span>
                            )}
                            {j.source_platform && (
                              <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/15 text-[#D8D4CA]">
                                {j.source_platform}
                              </span>
                            )}
                            {meta?.yc_batch && (
                              <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 font-semibold">
                                {meta.yc_batch}
                              </span>
                            )}
                            {meta?.funding_label && (
                              <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[#2F3DFF]/15 border border-[#2F3DFF]/35 text-[#C9CCFF]">
                                {meta.funding_label}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#C9C6BE]">
                          <span className="font-medium text-[#F3EFE7]">{j.company}</span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-[#8C97FF]" />
                            {j.location || 'Remote'}
                          </span>
                          {meta?.sector && (
                            <>
                              <span>·</span>
                              <span>{meta.sector}</span>
                            </>
                          )}
                          {j.entry_level_eligible && (
                            <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                              0–2 YoE Eligible
                            </span>
                          )}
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
                          <span key={idx} className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                            {sk}
                          </span>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        {isLive ? (
                          <>
                            <a
                              href={j.official_apply_url || j.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="h-8 px-3 rounded-full bg-white text-[#0A0A0C] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-white/90"
                            >
                              <span>Direct Apply</span>
                              <ExternalLink className="w-3.5 h-3.5 text-[#2F3DFF]" />
                            </a>
                            <button
                              type="button"
                              disabled={!!trackedIds[j.id] || saveLiveMutation.isPending}
                              onClick={() => saveLiveMutation.mutate(j)}
                              className={`h-8 px-3 rounded-full text-xs font-medium border flex items-center gap-1 cursor-pointer ${
                                trackedIds[j.id]
                                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                  : 'bg-[#8C97FF]/15 border-[#8C97FF]/35 text-[#C9CCFF] hover:bg-[#8C97FF]/25'
                              }`}
                            >
                              {trackedIds[j.id] ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                              <span>{trackedIds[j.id] ? 'Saved' : 'Save to Feed'}</span>
                            </button>
                          </>
                        ) : (
                          <>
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
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        ) : isLoadingDir ? (
          <div className="glass p-12 rounded-2xl flex items-center justify-center gap-3 text-sm text-[#C9C6BE]">
            <RefreshCcw className="w-4 h-4 text-[#8C97FF] animate-spin" />
            <span>Loading funded startup directory...</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {paginatedDirectory.map((s) => (
              <div key={s.id} className="glass p-6 rounded-2xl border border-white/10 hover:border-[#8C97FF]/50 transition flex flex-col justify-between gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[10px] px-2.5 py-0.5 rounded-full bg-white/[0.08] border border-white/[0.14] text-[#D8D4CA] uppercase">
                    {s.ats}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {s.yc_batch && (
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 font-semibold">
                        {s.yc_batch}
                      </span>
                    )}
                    {s.remote_friendly && (
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                        Remote
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <h2 className="font-serif text-3xl text-[#F3EFE7]">{s.name}</h2>
                  <p className="text-xs font-mono text-[#8C97FF] mt-1">{s.funding_label}</p>
                  <p className="text-xs text-[#A8A59D] mt-2 leading-relaxed">{s.description}</p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/10">
                  <a
                    href={s.careers_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-mono text-[#C9C6BE] hover:text-white inline-flex items-center gap-1"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>Board</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <button
                    type="button"
                    disabled={syncMutation.isPending}
                    onClick={() => syncMutation.mutate({ startup_ids: [s.id] })}
                    className="h-8 px-3.5 rounded-full bg-[#2F3DFF] text-white text-xs font-semibold hover:bg-[#3D4CFF] cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    <RefreshCcw className={`w-3 h-3 ${syncingOne === s.id ? 'animate-spin' : ''}`} />
                    <span>{syncingOne === s.id ? 'Fetching...' : 'Fetch Roles'}</span>
                  </button>
                </div>
              </div>
            ))}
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
            <span className="font-mono text-[#A8A59D]">Page {safePage} of {totalPages}</span>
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
