'use client'

import { useState, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Search,
  RefreshCcw,
  ExternalLink,
  Plus,
  Check,
  EyeOff,
  Ban,
  Users,
  Radar,
  Mail,
  Sparkles,
  X,
} from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'
import OutreachModal from '@/components/OutreachModal'

const STACK_CHIPS = ['Python', 'FastAPI', 'React', 'TypeScript', 'AI / LLM', 'SQL', 'FinTech']

export default function ExplorePage() {
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()
  const queryClient = useQueryClient()

  const [searchQuery, setSearchQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<'all' | 'hn_founders' | 'direct_ats' | 'himalayas' | 'remotive'>('all')
  const [freshnessFilter, setFreshnessFilter] = useState<'all' | '1' | '3' | '7' | '30'>('all')
  const [workFilter, setWorkFilter] = useState<'all' | 'remote' | 'india'>('all')
  const [selectedStacks, setSelectedStacks] = useState<string[]>([])
  const [watchInput, setWatchInput] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({})
  const [outreachJob, setOutreachJob] = useState<any | null>(null)

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['explore_feed'],
    enabled: isLoaded && !!isSignedIn,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await apiFetch('/api/explore/feed')
      if (!res.ok) throw new Error('Failed to load explore feed')
      return res.json()
    },
  })

  const watchMutation = useMutation({
    mutationFn: async (company_input: string) => {
      const res = await apiFetch('/api/explore/watch-company', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company_input }),
      })
      if (!res.ok) throw new Error('Failed to detect ATS')
      return res.json()
    },
    onSuccess: (res) => {
      setWatchInput('')
      setNotice(res.message || 'Company radar updated.')
      queryClient.invalidateQueries({ queryKey: ['explore_feed'] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setTimeout(() => setNotice(null), 6000)
    },
  })

  const syncLiveMutation = useMutation({
    mutationFn: async () => {
      const res = await apiFetch('/api/explore/sync-live', { method: 'POST' })
      if (!res.ok) throw new Error('Sync failed')
      return res.json()
    },
    onSuccess: (res) => {
      setNotice(
        `Refreshed ${res.public_roles_refreshed || 0} live founder/remote roles · synced ${res.watched_synced || 0} watched ATS boards · cleared ${res.closed_removed || 0} closed.`
      )
      refetch()
      setTimeout(() => setNotice(null), 6000)
    },
  })

  const hideMutation = useMutation({
    mutationFn: async (payload: { job_id?: string; company?: string; unhide?: boolean }) => {
      const res = await apiFetch('/api/explore/hide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) throw new Error('Failed to hide item')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['explore_feed'] })
    },
  })

  const saveMutation = useMutation({
    mutationFn: async (job: any) => {
      const res = await apiFetch('/api/explore/save-to-feed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company: job.company,
          role_title: job.role_title,
          url: job.url,
          location: job.location,
          raw_jd: job.raw_jd,
          source: job.source,
          source_type: job.source_type,
          external_job_id: job.external_job_id,
          remote_type: job.remote_type,
        }),
      })
      if (!res.ok) throw new Error('Save failed')
      return { ...(await res.json()), localId: job.id }
    },
    onSuccess: (res) => {
      setSavedIds((prev) => ({ ...prev, [res.localId]: true }))
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setNotice(res.is_duplicate ? 'Already in your Jobs Feed.' : 'Saved & scored in your Jobs Feed!')
      setTimeout(() => setNotice(null), 4000)
    },
  })

  const jobs = data?.jobs || []
  const watchedCompanies = data?.watched_companies || []
  const hiddenCompanies: string[] = data?.hidden_companies || []
  const stats = data?.stats || { total: 0, direct_ats: 0, hn_founders: 0, remotive: 0, himalayas: 0, watched_companies: 0 }

  const toggleStack = (chip: string) => {
    setSelectedStacks((prev) => (prev.includes(chip) ? prev.filter((c) => c !== chip) : [...prev, chip]))
  }

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return jobs.filter((j: any) => {
      if (sourceFilter !== 'all' && j.source !== sourceFilter) return false
      if (freshnessFilter !== 'all' && (j.age_days ?? 99) > Number(freshnessFilter)) return false
      if (workFilter === 'remote') {
        const loc = `${j.location || ''} ${j.remote_type || ''}`.toLowerCase()
        if (!loc.includes('remote') && !loc.includes('worldwide') && !loc.includes('anywhere')) return false
      } else if (workFilter === 'india') {
        const loc = (j.location || '').toLowerCase()
        if (!/(india|bengaluru|bangalore|noida|gurgaon|gurugram|delhi|hyderabad|pune|mumbai|worldwide|global)/i.test(loc)) return false
      }
      if (selectedStacks.length > 0) {
        const jobStacks = (j.stack_tags || []).map((s: string) => s.toLowerCase())
        const hay = `${j.role_title || ''} ${j.raw_jd || ''} ${jobStacks.join(' ')}`.toLowerCase()
        if (!selectedStacks.every((st) => hay.includes(st.toLowerCase()) || jobStacks.includes(st.toLowerCase()))) return false
      }
      if (q) {
        const hay = `${j.company || ''} ${j.role_title || ''} ${j.location || ''} ${(j.stack_tags || []).join(' ')}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [jobs, sourceFilter, freshnessFilter, workFilter, selectedStacks, searchQuery])

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-8 flex flex-col gap-6">
        {/* Header */}
        <header className="flex flex-wrap gap-4 items-end justify-between">
          <div className="flex flex-col gap-2">
            <span className="font-mono text-xs uppercase tracking-wider text-[#5EEAA8]">
              / Explore · Direct ATS & Founder Feeds
            </span>
            <h1 className="font-serif text-4xl sm:text-5xl text-[#F3EFE7] leading-[1.05]">
              Before they hit <i className="italic text-[#A9A59C]">LinkedIn.</i>
            </h1>
          </div>

          <button
            type="button"
            disabled={syncLiveMutation.isPending || !isSignedIn}
            onClick={() => syncLiveMutation.mutate()}
            className="pill pill-c h-10 px-5 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <RefreshCcw className={`w-3.5 h-3.5 ${syncLiveMutation.isPending ? 'animate-spin' : ''}`} />
            <span>{syncLiveMutation.isPending ? 'Refreshing Live...' : 'Live Refresh & Diff'}</span>
          </button>
        </header>

        {/* Stats Row */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: 'DIRECT ATS', value: stats.direct_ats },
            { label: 'HN FOUNDERS', value: stats.hn_founders },
            { label: 'REMOTE BOARDS', value: stats.remotive + stats.himalayas },
            { label: 'WATCHED COMPANIES', value: stats.watched_companies },
          ].map((s) => (
            <div key={s.label} className="glass p-4 rounded-2xl border border-white/10">
              <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">{s.label}</span>
              <div className="font-serif text-3xl text-[#F3EFE7] mt-1">{s.value}</div>
            </div>
          ))}
        </section>

        {/* Notice */}
        {notice && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[#5EEAA8] text-xs flex items-center justify-between gap-2">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Track Any Company ATS Radar */}
        <section className="glass p-4 rounded-2xl border border-[#8C97FF]/25 bg-[#8C97FF]/[0.04] flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Radar className="w-4 h-4 text-[#8C97FF] shrink-0" />
            <span className="font-mono text-xs uppercase tracking-wider text-[#C9CCFF]">
              Track Any Company ATS Radar
            </span>
            <span className="text-xs text-[#A8A59D]">
              Auto-detects Greenhouse, Lever, Ashby, Workable, Recruitee, SmartRecruiters & Keka.
            </span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (watchInput.trim() && isSignedIn) watchMutation.mutate(watchInput.trim())
            }}
            className="flex flex-wrap gap-2"
          >
            <input
              type="text"
              value={watchInput}
              onChange={(e) => setWatchInput(e.target.value)}
              placeholder="Paste company name or domain (e.g. razorpay, stripe, https://linear.app)..."
              className="flex-1 min-w-[240px] h-10 px-4 rounded-full bg-[#0A0B0F] border border-white/15 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
            />
            <button
              type="submit"
              disabled={!watchInput.trim() || watchMutation.isPending || !isSignedIn}
              className="h-10 px-5 rounded-full bg-[#F3EFE7] text-[#0A0A0C] text-xs font-semibold hover:bg-white transition cursor-pointer disabled:opacity-50"
            >
              {watchMutation.isPending ? 'Detecting ATS...' : 'Detect & Watch'}
            </button>
          </form>
          {watchedCompanies.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {watchedCompanies.map((w: any) => (
                <span
                  key={w.id || `${w.ats_system}-${w.company_token}`}
                  className="font-mono text-[10px] px-2.5 py-1 rounded-full bg-white/[0.06] border border-white/15 text-[#D8D4CA]"
                >
                  {w.company_token} · {w.ats_system}
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Faceted Filters */}
        <section className="glass p-4 rounded-2xl border border-white/10 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 h-9 px-3.5 flex-1 min-w-[220px] rounded-full bg-white/[0.05] border border-white/15">
              <Search className="w-3.5 h-3.5 text-[#A8A59D]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search role, company, location, stack..."
                className="w-full bg-transparent border-0 outline-none text-xs text-[#F3EFE7] placeholder:text-[#8E8C86]"
              />
            </label>

            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as any)}
              className="h-9 px-3 rounded-full bg-[#0A0B0F] border border-white/15 text-xs text-[#F3EFE7] outline-none cursor-pointer"
            >
              <option value="all">All Sources</option>
              <option value="hn_founders">HN Founders</option>
              <option value="direct_ats">Direct ATS</option>
              <option value="himalayas">Himalayas</option>
              <option value="remotive">Remotive</option>
            </select>

            <select
              value={freshnessFilter}
              onChange={(e) => setFreshnessFilter(e.target.value as any)}
              className="h-9 px-3 rounded-full bg-[#0A0B0F] border border-white/15 text-xs text-[#F3EFE7] outline-none cursor-pointer"
            >
              <option value="all">Any Age (≤30d)</option>
              <option value="1">Last 24h</option>
              <option value="3">Last 3d</option>
              <option value="7">Last 7d</option>
              <option value="30">Last 30d</option>
            </select>

            <select
              value={workFilter}
              onChange={(e) => setWorkFilter(e.target.value as any)}
              className="h-9 px-3 rounded-full bg-[#0A0B0F] border border-white/15 text-xs text-[#F3EFE7] outline-none cursor-pointer"
            >
              <option value="all">All Locations</option>
              <option value="remote">Remote Only</option>
              <option value="india">India / Worldwide</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {STACK_CHIPS.map((chip) => {
              const active = selectedStacks.includes(chip)
              return (
                <button
                  key={chip}
                  type="button"
                  onClick={() => toggleStack(chip)}
                  className={`h-7 px-3 rounded-full text-[11px] font-mono border transition cursor-pointer ${
                    active
                      ? 'bg-[#2F3DFF] text-white border-[#2F3DFF]'
                      : 'bg-white/[0.04] text-[#C9C6BE] border-white/10 hover:bg-white/[0.09]'
                  }`}
                >
                  {chip}
                </button>
              )
            })}
            {hiddenCompanies.length > 0 && (
              <span className="ml-auto text-[11px] font-mono text-[#A8A59D]">
                {hiddenCompanies.length} blocked co.
              </span>
            )}
          </div>
        </section>

        {/* Results Grid */}
        {!isSignedIn ? (
          <div className="glass p-10 rounded-2xl text-center text-sm text-[#A8A59D]">
            Sign in to explore live direct-ATS, HN founder, and remote board openings.
          </div>
        ) : isLoading ? (
          <div className="glass p-10 rounded-2xl text-center text-xs text-[#A8A59D] flex items-center justify-center gap-2">
            <RefreshCcw className="w-4 h-4 animate-spin text-[#8C97FF]" />
            <span>Loading live direct-ATS & founder feeds...</span>
          </div>
        ) : filteredJobs.length === 0 ? (
          <div className="glass p-10 rounded-2xl text-center text-xs text-[#A8A59D]">
            No matching roles right now. Try clearing a filter or clicking Live Refresh & Diff.
          </div>
        ) : (
          <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredJobs.map((j: any) => {
              const isSaved = j.saved_in_feed || savedIds[j.id]
              return (
                <article
                  key={j.id}
                  className="glass p-5 rounded-2xl border border-white/10 hover:border-[#8C97FF]/40 transition flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#8C97FF]/15 text-[#C9CCFF] border border-[#8C97FF]/30">
                        {j.source_badge}
                      </span>
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] text-[#A8A59D]">
                        {j.age_days <= 1 ? 'Today' : `${j.age_days}d ago`}
                      </span>
                      {j.founder_email && (
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-[#5EEAA8] border border-emerald-500/35 inline-flex items-center gap-1">
                          <Mail className="w-2.5 h-2.5" />
                          <span>Founder Email</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <h2 className="text-base font-semibold text-[#F3EFE7] leading-snug">{j.role_title}</h2>
                    <div className="text-xs text-[#C9C6BE] mt-0.5">
                      <span className="font-medium text-[#F3EFE7]">{j.company}</span>
                      <span> · {j.location}</span>
                    </div>
                  </div>

                  {j.stack_tags && j.stack_tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {j.stack_tags.slice(0, 5).map((tag: string) => (
                        <span
                          key={tag}
                          className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/10 text-[#C9C6BE]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/[0.06] mt-auto">
                    <a
                      href={j.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-8 px-3 rounded-full bg-[#F3EFE7] text-[#0A0A0C] text-xs font-semibold inline-flex items-center gap-1 hover:bg-white transition"
                    >
                      <span>Direct Apply</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>

                    <button
                      type="button"
                      disabled={isSaved || saveMutation.isPending}
                      onClick={() => saveMutation.mutate(j)}
                      className={`h-8 px-3 rounded-full text-xs border inline-flex items-center gap-1 cursor-pointer transition ${
                        isSaved
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-[#5EEAA8]'
                          : 'bg-white/5 border-white/15 text-[#C9C6BE] hover:text-white'
                      }`}
                    >
                      {isSaved ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                      <span>{isSaved ? 'Saved' : 'Save to Feed'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setOutreachJob(j)}
                      className="h-8 px-3 rounded-full text-xs border border-[#8C97FF]/35 bg-[#8C97FF]/10 text-[#C9CCFF] hover:bg-[#8C97FF]/20 inline-flex items-center gap-1 cursor-pointer transition"
                    >
                      <Users className="w-3 h-3" />
                      <span>Get Referral</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => hideMutation.mutate({ job_id: j.id })}
                      className="h-8 px-2.5 rounded-full text-xs border border-white/10 bg-white/[0.03] text-[#A8A59D] hover:text-white inline-flex items-center gap-1 cursor-pointer ml-auto"
                      title="Hide this role permanently"
                    >
                      <EyeOff className="w-3 h-3" />
                      <span>Hide</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => hideMutation.mutate({ company: j.company })}
                      className="h-8 px-2.5 rounded-full text-xs border border-rose-500/25 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 inline-flex items-center gap-1 cursor-pointer"
                      title={`Block ${j.company} from Explore`}
                    >
                      <Ban className="w-3 h-3" />
                      <span>Block Co.</span>
                    </button>
                  </div>
                </article>
              )
            })}
          </section>
        )}
      </main>

      <OutreachModal isOpen={!!outreachJob} job={outreachJob} onClose={() => setOutreachJob(null)} />
    </div>
  )
}
