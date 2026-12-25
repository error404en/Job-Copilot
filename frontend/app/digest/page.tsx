'use client'

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useState, useMemo } from 'react'
import {
  RefreshCcw,
  Zap,
  ArrowRight,
  Compass,
} from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'
import AutoFillModal from '@/components/AutoFillModal'

export default function DigestPage() {
  const queryClient = useQueryClient()
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()
  const [autoFillJob, setAutoFillJob] = useState<any | null>(null)
  const [isSyncing, setIsSyncing] = useState(false)

  // Fetch real digest from backend
  const { data: digestData, isLoading, refetch } = useQuery({
    queryKey: ['digest'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/jobs/digest')
      if (!res.ok) throw new Error('Failed to fetch digest')
      return res.json()
    },
  })

  // Sync / Re-evaluate mutation
  const syncMutation = useMutation({
    mutationFn: async () => {
      setIsSyncing(true)
      const res = await apiFetch('/api/jobs/sync', { method: 'POST' })
      if (!res.ok) throw new Error('Sync failed')
      return res.json()
    },
    onSuccess: () => {
      refetch()
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setIsSyncing(false)
    },
    onError: () => {
      setIsSyncing(false)
    },
  })

  // Persist Mark Applied from AutoFillModal to Tracker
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
          status: 'applied',
          notes: 'Applied from Daily Digest',
        }),
      })
      if (!res.ok) throw new Error('Failed to track application')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['applications'] })
      queryClient.invalidateQueries({ queryKey: ['digest'] })
    },
  })

  const todayFormatted = useMemo(() => {
    const d = new Date()
    return d.toLocaleDateString('en-US', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    })
  }, [])

  // Real picks when signed in; sample picks shown ONLY when logged out
  const topPicks = useMemo(() => {
    if (isSignedIn) {
      const rawMatches = digestData?.matched || []
      return rawMatches.slice(0, 6).map((j: any) => {
        const rawScore = j.match_score ?? j.job_analyses?.[0]?.match_score
        const posted =
          j.release_info?.short_label ||
          (typeof j.age_days === 'number'
            ? j.age_days <= 1
              ? 'Today'
              : `${j.age_days}d ago`
            : 'Recent')
        return {
          id: j.id,
          score: typeof rawScore === 'number' ? String(rawScore) : '—',
          title: j.role_title,
          company: j.company,
          location: j.location || 'India / Remote',
          why:
            j.fit_reason ||
            j.reasoning ||
            j.job_analyses?.[0]?.reasoning ||
            'Matched against your primary resume skills and entry-level eligibility.',
          posted,
          raw: j,
        }
      })
    }

    return [
      {
        id: 'd1',
        score: '91',
        title: 'Backend Engineer Intern',
        company: 'Northwind Labs',
        location: 'Bengaluru · Hybrid',
        why: 'Sample preview — sign in to see your real daily matches.',
        posted: 'Today',
        raw: {
          id: 'd1',
          role_title: 'Backend Engineer Intern',
          company: 'Northwind Labs',
          location: 'Bengaluru · Hybrid',
          match_score: 91,
          matched_skills: ['Python', 'FastAPI', 'PostgreSQL'],
        },
      },
    ]
  }, [isSignedIn, digestData])

  const closingSoon: any[] = isSignedIn ? digestData?.closing_soon || [] : []
  const pipelineSummary = isSignedIn
    ? digestData?.pipeline_summary || { new_leads_scored: 0, applications_sent: 0, replies_received: 0, total_tracked: 0 }
    : { new_leads_scored: 0, applications_sent: 0, replies_received: 0, total_tracked: 0 }

  const windowDesc = digestData?.window_description || 'Recent'
  const topPick = topPicks[0] || null

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-10 flex flex-col gap-10">
        {/* Header */}
        <header className="flex flex-col gap-3 max-w-3xl">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="font-mono text-xs uppercase tracking-wider text-[#8C97FF]">
              / Daily digest · {todayFormatted}
            </span>
            <button
              type="button"
              onClick={() => syncMutation.mutate()}
              disabled={isSyncing || !isSignedIn}
              className="inline-flex items-center gap-2 h-9 px-4 rounded-full text-xs font-mono uppercase tracking-wider bg-white/5 border border-white/10 text-[#C9C6BE] hover:bg-white/10 transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCcw className={`w-3.5 h-3.5 text-[#8C97FF] ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Scoring...' : 'Refresh Digest'}</span>
            </button>
          </div>
          <h1 className="font-serif text-4xl sm:text-6xl lg:text-7xl leading-[1.03]">
            Good morning.{' '}
            <i className="italic text-[#A9A59C]">
              {isSignedIn
                ? `${topPicks.length} ${topPicks.length === 1 ? 'role' : 'roles'} worth your time (${windowDesc}).`
                : 'Sign in for your daily briefing.'}
            </i>
          </h1>
          <p className="text-base sm:text-lg leading-relaxed text-[#B4B1A9] max-w-xl">
            Fresh entry-level postings ranked against your active Primary resume pool.
          </p>
        </header>

        {/* 2-Column Layout */}
        <div className="flex flex-col lg:flex-row gap-8 items-start">
          {/* Left Column: Top Matches */}
          <section className="w-full lg:flex-[1.5] min-w-0 flex flex-col">
            <span className="font-mono text-xs uppercase tracking-wider text-[#A8A59D] pb-3 border-b border-white/10">
              Top matches ({topPicks.length})
            </span>

            {isSignedIn && isLoading ? (
              <div className="py-12 text-center text-xs text-[#A8A59D] flex items-center justify-center gap-2">
                <RefreshCcw className="w-4 h-4 animate-spin text-[#8C97FF]" />
                <span>Building your real-time digest...</span>
              </div>
            ) : topPicks.length === 0 ? (
              <div className="glass p-10 mt-4 rounded-2xl text-center flex flex-col items-center gap-3 border border-white/10">
                <p className="text-sm font-medium text-[#F3EFE7]">
                  No fresh eligible matches in your digest window yet.
                </p>
                <p className="text-xs text-[#A8A59D] max-w-md">
                  Refresh your ATS boards or browse live founder-posted roles in Explore to pull today&apos;s openings.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => syncMutation.mutate()}
                    disabled={isSyncing}
                    className="pill pill-c h-9 px-4 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCcw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                    <span>Refresh Digest</span>
                  </button>
                  <Link
                    href="/explore"
                    className="h-9 px-4 rounded-full bg-white/5 border border-white/15 text-xs text-[#F3EFE7] hover:bg-white/10 inline-flex items-center gap-1.5"
                  >
                    <Compass className="w-3.5 h-3.5 text-[#5EEAA8]" />
                    <span>Open Explore</span>
                  </Link>
                </div>
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-white/10">
                {topPicks.map((p: any) => (
                  <div
                    key={p.id}
                    onClick={() => setAutoFillJob(p.raw)}
                    className="pick flex flex-col sm:flex-row gap-4 sm:gap-5 items-start sm:items-center py-5 px-3 -mx-3 rounded-2xl cursor-pointer hover:bg-white/[0.04] transition group border border-transparent hover:border-white/10"
                  >
                    <span className="font-serif text-5xl sm:text-6xl leading-none text-[#8C97FF] shrink-0 group-hover:scale-105 transition-transform">
                      {p.score}
                    </span>

                    <div className="flex-1 min-w-0 flex flex-col gap-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h3 className="text-lg font-semibold tracking-tight text-[#F3EFE7] group-hover:text-[#8C97FF] transition">
                          {p.title}
                        </h3>
                        <span className="font-mono text-[11px] text-[#A8A59D] shrink-0">{p.posted}</span>
                      </div>

                      <span className="text-sm text-[#C9C6BE]">
                        {p.company} · {p.location}
                      </span>

                      <p className="text-xs leading-relaxed text-[#A8A59D] mt-0.5 line-clamp-2">{p.why}</p>

                      <div className="flex items-center gap-2 pt-2" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setAutoFillJob(p.raw)}
                          className="h-8 px-3.5 rounded-full bg-[#F3EFE7] text-[#0A0A0C] hover:bg-white text-xs font-medium transition flex items-center gap-1.5 cursor-pointer shadow-sm"
                        >
                          <Zap className="w-3 h-3 text-[#2F3DFF]" />
                          <span>1-Click Auto-Fill</span>
                        </button>

                        {isSignedIn && (
                          <Link
                            href={`/jobs/${p.id}`}
                            className="h-8 px-3 rounded-full bg-white/5 border border-white/10 hover:bg-white/10 text-xs text-[#C9C6BE] hover:text-[#F3EFE7] transition flex items-center gap-1 font-mono"
                          >
                            <span>Open Studio</span>
                            <ArrowRight className="w-3 h-3" />
                          </Link>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-white/10 pt-6 mt-2">
              <Link href="/" className="pill pill-c inline-flex items-center gap-2">
                <span>Open the full feed</span>
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </section>

          {/* Right Column: Real Widgets */}
          <aside className="w-full lg:flex-[1] min-w-0 flex flex-col gap-4">
            {/* Closing Soon (real deadlines next 14d) */}
            <div className="glass p-6 flex flex-col gap-4 rounded-2xl">
              <span className="font-mono text-xs uppercase tracking-wider text-[#FFC861]">Closing soon</span>
              {closingSoon.length === 0 ? (
                <p className="text-xs text-[#A8A59D]">No upcoming deadlines in the next 14 days.</p>
              ) : (
                <div className="flex flex-col divide-y divide-white/[0.08]">
                  {closingSoon.map((item: any) => (
                    <Link
                      key={item.id}
                      href={`/jobs/${item.id}`}
                      className="flex justify-between gap-3 items-baseline py-3 hover:pl-1 transition group cursor-pointer"
                    >
                      <span className="text-sm text-[#F3EFE7] group-hover:text-[#FFC861] transition truncate">
                        {item.company}, {item.role_title}
                      </span>
                      <span className="font-mono text-xs text-[#FFE2A8] shrink-0 group-hover:underline flex items-center gap-1">
                        <span>{item.days_left === 0 ? 'Closes today' : `${item.days_left}d left`}</span>
                        <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* Real Pipeline Summary */}
            <div className="glass p-6 flex flex-col gap-4 rounded-2xl">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs uppercase tracking-wider text-[#8C97FF]">Pipeline snapshot</span>
                <Link href="/tracker" className="text-[11px] font-mono text-zinc-400 hover:text-white transition">
                  View Board →
                </Link>
              </div>
              <div className="flex flex-col divide-y divide-white/[0.08]">
                <Link
                  href="/inbox"
                  className="flex justify-between gap-3 items-baseline py-3 hover:bg-white/[0.02] px-2 -mx-2 rounded-lg transition group cursor-pointer"
                >
                  <span className="text-sm text-[#C9C6BE] group-hover:text-[#F3EFE7] transition">New leads scored</span>
                  <span className="font-serif text-2xl text-[#F3EFE7] group-hover:text-[#8C97FF] transition">
                    {pipelineSummary.new_leads_scored}
                  </span>
                </Link>
                <Link
                  href="/tracker"
                  className="flex justify-between gap-3 items-baseline py-3 hover:bg-white/[0.02] px-2 -mx-2 rounded-lg transition group cursor-pointer"
                >
                  <span className="text-sm text-[#C9C6BE] group-hover:text-[#F3EFE7] transition">Applications sent</span>
                  <span className="font-serif text-2xl text-[#F3EFE7] group-hover:text-[#8C97FF] transition">
                    {pipelineSummary.applications_sent}
                  </span>
                </Link>
                <Link
                  href="/tracker"
                  className="flex justify-between gap-3 items-baseline py-3 hover:bg-white/[0.02] px-2 -mx-2 rounded-lg transition group cursor-pointer"
                >
                  <span className="text-sm text-[#C9C6BE] group-hover:text-[#F3EFE7] transition">Replies received</span>
                  <span className="font-serif text-2xl text-[#5EEAA8]">
                    {pipelineSummary.replies_received}
                  </span>
                </Link>
              </div>
            </div>

            {/* One Thing to Do Today */}
            {topPick && (
              <div className="glass p-6 flex flex-col gap-3 rounded-2xl">
                <span className="font-mono text-xs uppercase tracking-wider text-[#5EEAA8]">One thing to do today</span>
                <p className="font-serif text-2xl leading-snug text-[#F3EFE7] m-0">
                  Apply to {topPick.company} — {topPick.title}.
                </p>
                <button
                  type="button"
                  onClick={() => setAutoFillJob(topPick.raw)}
                  className="pill pill-c self-start mt-1 text-xs cursor-pointer flex items-center gap-1.5"
                >
                  <Zap className="w-3.5 h-3.5 text-[#2F3DFF]" />
                  <span>Auto-fill application now →</span>
                </button>
              </div>
            )}
          </aside>
        </div>
      </main>

      {/* AutoFill Modal */}
      {autoFillJob && (
        <AutoFillModal
          isOpen={!!autoFillJob}
          data={autoFillJob}
          onClose={() => setAutoFillJob(null)}
          onMarkApplied={() => {
            if (isSignedIn && autoFillJob?.id) {
              trackMutation.mutate(autoFillJob)
            }
            setAutoFillJob(null)
          }}
        />
      )}
    </div>
  )
}
