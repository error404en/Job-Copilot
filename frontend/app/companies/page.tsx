'use client'

import { useState, useMemo, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import {
  Search,
  Check,
  ExternalLink,
  RefreshCcw,
  Sparkles,
  Rocket,
} from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'
import CompanyDeepDiveModal from '@/components/CompanyDeepDiveModal'

interface CompanyCard {
  id: string
  name: string
  industry: string
  ats: string
  best: string
  score: number
  ctcHighlight: string
  locations: string[]
  fresherFriendly: boolean
  careersUrl: string
  verdict?: string
}

const SIGNED_OUT_PREVIEW: CompanyCard[] = [
  { id: 'stripe', name: 'Stripe', industry: 'Fintech', ats: 'Greenhouse', best: 'Software Engineer', score: 90, ctcHighlight: '₹35L–₹55L CTC', locations: ['Bengaluru'], fresherFriendly: true, careersUrl: 'https://stripe.com/jobs' },
  { id: 'goldmansachs', name: 'Goldman Sachs', industry: 'Banking & Fintech', ats: 'Workday', best: 'Summer Analyst — Engineering', score: 86, ctcHighlight: '₹22L–₹32L CTC', locations: ['Bengaluru', 'Hyderabad'], fresherFriendly: true, careersUrl: 'https://www.goldmansachs.com/careers' },
  { id: 'atlassian', name: 'Atlassian', industry: 'SaaS', ats: 'Greenhouse', best: 'Associate Software Engineer', score: 87, ctcHighlight: '₹28L–₹45L CTC', locations: ['Bengaluru', 'Remote'], fresherFriendly: true, careersUrl: 'https://www.atlassian.com/company/careers' },
]

function detectAtsFromInput(raw: string): { token: string; system: 'greenhouse' | 'lever' | 'ashby' } {
  const s = raw.trim()
  const lower = s.toLowerCase()
  const ghMatch = s.match(/greenhouse\.io\/([^/?#]+)/i)
  if (ghMatch) return { token: ghMatch[1], system: 'greenhouse' }
  const levMatch = s.match(/lever\.co\/([^/?#]+)/i)
  if (levMatch) return { token: levMatch[1], system: 'lever' }
  const ashMatch = s.match(/ashbyhq\.com\/([^/?#]+)/i)
  if (ashMatch) return { token: ashMatch[1], system: 'ashby' }
  const cleanToken = lower.replace(/[^a-z0-9_-]/g, '')
  if (lower.includes('lever')) return { token: cleanToken, system: 'lever' }
  if (lower.includes('ashby')) return { token: cleanToken, system: 'ashby' }
  return { token: cleanToken, system: 'greenhouse' }
}

export default function CompaniesPage() {
  const queryClient = useQueryClient()
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()

  const [searchQuery, setSearchQuery] = useState('')
  const [industryFilter, setIndustryFilter] = useState('all')
  const [fresherOnly, setFresherOnly] = useState(false)
  const [newCompanyInput, setNewCompanyInput] = useState('')
  const [selectedDeepDiveCompany, setSelectedDeepDiveCompany] = useState<string | null>(null)
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [page, setPage] = useState(1)
  const PER_PAGE = 12

  const { data: serverCompanies, isLoading: isLoadingCompanies } = useQuery({
    queryKey: ['companies'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/companies')
      if (!res.ok) throw new Error('Failed to load companies')
      return res.json()
    },
  })

  const { data: scoreboardData, isLoading: isLoadingScoreboard, refetch: refetchScoreboard } = useQuery({
    queryKey: ['companies_scoreboard'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/companies/scoreboard')
      if (!res.ok) throw new Error('Failed to load scoreboard')
      return res.json()
    },
  })

  const addBoardMutation = useMutation({
    mutationFn: async (input: string) => {
      const { token, system } = detectAtsFromInput(input)
      if (!token) throw new Error('Enter a valid company name or Greenhouse/Lever/Ashby board URL.')
      const res = await apiFetch('/api/jobs/fetch-ats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company_tokens: [token],
          system,
          subscribe: true,
        }),
      })
      if (!res.ok) {
        const text = await res.text()
        throw new Error(text || 'Failed to subscribe to ATS board')
      }
      return { ...(await res.json()), token, system }
    },
    onSuccess: (data) => {
      setBanner({
        type: 'ok',
        text: `Subscribed & fetching live openings for "${data.token}" (${data.system}). New roles will appear in your Jobs Feed.`,
      })
      setNewCompanyInput('')
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setTimeout(() => setBanner(null), 5000)
    },
    onError: (err: any) => {
      setBanner({ type: 'err', text: err.message || 'Could not add board.' })
    },
  })

  const companiesList: CompanyCard[] = useMemo(() => {
    if (!isSignedIn) return SIGNED_OUT_PREVIEW
    const rawList = Array.isArray(serverCompanies) ? serverCompanies : []
    const scores = scoreboardData?.scores || {}
    return rawList.map((c: any) => {
      const s = scores[c.id] || {}
      return {
        id: c.id,
        name: c.name,
        industry: c.industry || 'Tech',
        ats: c.careers_url?.includes('greenhouse')
          ? 'Greenhouse'
          : c.careers_url?.includes('lever')
          ? 'Lever'
          : c.careers_url?.includes('ashby')
          ? 'Ashby'
          : c.careers_url?.includes('workday')
          ? 'Workday'
          : 'Careers Portal',
        best: s.role_title || c.verified_levels?.[0]?.role || 'Software Engineer',
        score: typeof s.match_score === 'number' ? s.match_score : 0,
        ctcHighlight: s.ctc_highlight || c.compensation_highlight || '',
        locations: Array.isArray(c.locations) ? c.locations : [],
        fresherFriendly: !!c.fresher_friendly,
        careersUrl: s.careers_url || c.careers_url || '',
        verdict: s.verdict,
      }
    }).sort((a: CompanyCard, b: CompanyCard) => b.score - a.score)
  }, [isSignedIn, serverCompanies, scoreboardData])

  const industries = useMemo(() => {
    const set = new Set<string>()
    companiesList.forEach((c) => {
      if (c.industry) set.add(c.industry)
    })
    return Array.from(set).sort()
  }, [companiesList])

  const filtered = useMemo(() => {
    return companiesList.filter((c) => {
      if (fresherOnly && !c.fresherFriendly) return false
      if (industryFilter !== 'all' && c.industry !== industryFilter) return false
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        return (
          c.name.toLowerCase().includes(q) ||
          c.industry.toLowerCase().includes(q) ||
          c.best.toLowerCase().includes(q) ||
          c.ats.toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [companiesList, fresherOnly, industryFilter, searchQuery])

  useEffect(() => {
    setPage(1)
  }, [fresherOnly, industryFilter, searchQuery])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const safePage = Math.min(page, totalPages)
  const paginated = filtered.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)

  const summary = scoreboardData?.summary
  const isLoading = isSignedIn && (isLoadingCompanies || isLoadingScoreboard)

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-10 flex flex-col gap-8">
        {/* Header */}
        <header className="flex flex-wrap gap-6 items-end justify-between">
          <div className="flex flex-col gap-2.5 max-w-2xl">
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-xs uppercase tracking-wider text-[#8C97FF]">/ Company ATS scoreboard</span>
              <Link
                href="/startups"
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-[#2F3DFF]/15 border border-[#2F3DFF]/35 text-[#C9CCFF] hover:bg-[#2F3DFF]/25 transition"
              >
                <Rocket className="w-3 h-3" />
                <span>Looking for YC & funded startups? →</span>
              </Link>
            </div>
            <h1 className="font-serif text-4xl sm:text-5xl lg:text-6xl leading-[1.04]">
              Live fit across <i className="italic text-[#A9A59C]">target employers.</i>
            </h1>
            <p className="text-sm sm:text-base leading-relaxed text-[#B4B1A9]">
              Every company score is computed live against your uploaded resume and compensation floor. Subscribe to any Greenhouse, Lever, or Ashby board to pull new roles straight into your feed.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (newCompanyInput.trim()) addBoardMutation.mutate(newCompanyInput)
            }}
            className="flex flex-wrap gap-2.5 items-center"
          >
            <label className="flex items-center h-11 px-4 min-w-[260px] rounded-full bg-white/[0.06] border border-white/[0.14] focus-within:border-[#8C97FF] transition">
              <input
                type="text"
                value={newCompanyInput}
                onChange={(e) => setNewCompanyInput(e.target.value)}
                placeholder="Board URL or token (e.g. stripe)..."
                className="w-full bg-transparent border-0 outline-none text-[#F3EFE7] text-sm placeholder:text-[#8E8C86]"
              />
            </label>
            <button type="submit" disabled={addBoardMutation.isPending || !newCompanyInput.trim()} className="pill pill-c h-11 cursor-pointer">
              {addBoardMutation.isPending ? 'Subscribing...' : 'Add & Sync Board'}
            </button>
          </form>
        </header>

        {/* Banner */}
        {banner && (
          <div
            className={`p-3.5 rounded-2xl text-xs flex items-center gap-2 border ${
              banner.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}
          >
            <Check className="w-4 h-4 shrink-0" />
            <span>{banner.text}</span>
          </div>
        )}

        {/* Live KPI Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="glass p-5 rounded-2xl flex flex-col gap-1.5">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Monitored Companies</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#F3EFE7]">{summary?.total_companies ?? companiesList.length}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1.5">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Average Fit Score</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#8C97FF]">{summary?.avg_match_score ?? '—'}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1.5">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Top Fit Employer</span>
            <span className="font-serif text-2xl sm:text-3xl text-[#5EEAA8] truncate">{summary?.top_company ?? '—'}</span>
          </div>
          <div className="glass p-5 rounded-2xl flex flex-col gap-1.5">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#A8A59D]">Fresher-Friendly</span>
            <span className="font-serif text-3xl sm:text-4xl text-[#F3EFE7]">
              {summary?.fresher_friendly_count ?? companiesList.filter((c) => c.fresherFriendly).length}
            </span>
          </div>
        </section>

        {/* Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="flex items-center gap-2.5 h-10 px-4 min-w-[240px] rounded-full bg-white/[0.04] border border-white/[0.1] focus-within:border-[#8C97FF] transition">
              <Search className="w-3.5 h-3.5 text-[#A8A59D] shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search companies or roles..."
                className="w-full bg-transparent border-0 outline-none text-[#F3EFE7] text-xs placeholder:text-[#8E8C86]"
              />
            </label>

            <select
              value={industryFilter}
              onChange={(e) => setIndustryFilter(e.target.value)}
              className="h-10 px-3 rounded-full bg-white/[0.05] border border-white/[0.12] text-xs text-[#C9C6BE] outline-none cursor-pointer"
            >
              <option value="all" className="bg-[#0A0B0F]">All Industries</option>
              {industries.map((ind) => (
                <option key={ind} value={ind} className="bg-[#0A0B0F]">{ind}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setFresherOnly((v) => !v)}
              className={`h-10 px-3.5 rounded-full text-xs font-medium border transition cursor-pointer ${
                fresherOnly
                  ? 'bg-[#F3EFE7] text-[#0A0A0C] border-[#F3EFE7]'
                  : 'bg-white/[0.05] text-[#C9C6BE] border-white/[0.12] hover:bg-white/[0.1]'
              }`}
            >
              Fresher-Friendly Only
            </button>
          </div>

          <div className="flex items-center gap-2">
            {isSignedIn && (
              <button
                type="button"
                onClick={() => refetchScoreboard()}
                className="h-9 px-3.5 rounded-full bg-white/5 border border-white/10 text-xs font-mono text-[#C9C6BE] hover:bg-white/10 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCcw className="w-3.5 h-3.5 text-[#8C97FF]" />
                <span>Refresh Scores</span>
              </button>
            )}
            <span className="font-mono text-xs text-[#A8A59D]">
              {filtered.length} employers
            </span>
          </div>
        </div>

        {/* Loading state */}
        {isLoading && (
          <div className="glass p-10 rounded-2xl flex items-center justify-center gap-3 text-sm text-[#C9C6BE]">
            <RefreshCcw className="w-4 h-4 text-[#8C97FF] animate-spin" />
            <span>Computing live ATS scores against your resume...</span>
          </div>
        )}

        {/* Cards Grid */}
        {!isLoading && (
          <section aria-label="Company ATS Scoreboard" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {paginated.map((c) => {
              const scoreColor = c.score >= 80 ? '#5EEAA8' : c.score >= 65 ? '#8C97FF' : '#F59E0B'
              return (
                <div
                  key={c.id}
                  onClick={() => setSelectedDeepDiveCompany(c.name)}
                  className="glass p-6 rounded-2xl flex flex-col justify-between gap-4 cursor-pointer border border-white/10 hover:border-[#8C97FF]/60 hover:-translate-y-0.5 transition group min-h-[210px]"
                >
                  <div className="flex justify-between items-center gap-2">
                    <span className="font-mono text-[10px] px-2.5 py-1 rounded-full bg-white/[0.08] border border-white/[0.14] text-[#D8D4CA]">
                      {c.ats}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {c.fresherFriendly && (
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                          0–2 yr
                        </span>
                      )}
                      <span className="text-[11px] text-[#A8A59D]">{c.industry}</span>
                    </div>
                  </div>

                  <div>
                    <h2 className="font-serif text-3xl leading-tight text-[#F3EFE7] group-hover:text-[#8C97FF] transition">
                      {c.name}
                    </h2>
                    {c.ctcHighlight && (
                      <p className="text-[11px] text-emerald-300/90 mt-1 line-clamp-1">{c.ctcHighlight}</p>
                    )}
                    {c.locations.length > 0 && (
                      <p className="text-[11px] text-[#A8A59D] mt-0.5 line-clamp-1">{c.locations.slice(0, 3).join(' · ')}</p>
                    )}
                  </div>

                  <div className="flex justify-between items-end gap-3 pt-3 border-t border-white/10">
                    <div className="flex flex-col gap-1 min-w-0">
                      <span className="font-mono text-[10px] text-[#A8A59D]">Top matched role</span>
                      <span className="text-xs text-[#F3EFE7] truncate font-medium">{c.best}</span>
                      {c.careersUrl && (
                        <a
                          href={c.careersUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="text-[11px] font-mono text-[#8C97FF] hover:underline inline-flex items-center gap-1 mt-0.5"
                        >
                          <span>Careers</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>

                    <div className="flex flex-col items-end shrink-0">
                      <span className="font-serif text-4xl leading-none" style={{ color: c.score ? scoreColor : '#A8A59D' }}>
                        {c.score || '—'}
                      </span>
                      <span className="font-mono text-[9px] uppercase text-[#A8A59D] mt-0.5">Fit Score</span>
                    </div>
                  </div>
                </div>
              )
            })}
          </section>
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

      {selectedDeepDiveCompany && (
        <CompanyDeepDiveModal
          isOpen={!!selectedDeepDiveCompany}
          companyName={selectedDeepDiveCompany}
          onClose={() => setSelectedDeepDiveCompany(null)}
        />
      )}
    </div>
  )
}
