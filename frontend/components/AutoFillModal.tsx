'use client'

import { useState, useMemo } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import {
  X,
  Zap,
  Copy,
  Check,
  ExternalLink,
  FileText,
  Sparkles,
  User,
  Mail,
  Phone,
  MapPin,
  Link2,
  Download,
  CheckCircle2,
  RefreshCw,
  Terminal
} from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'

interface AutoFillModalProps {
  isOpen: boolean
  onClose: () => void
  data: any
  onSyncFromResume?: () => Promise<void>
  isSyncingResume?: boolean
  onMarkApplied?: () => void
}

function normalizeExternalApplyUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return ''
  const val = raw.trim()
  if (!val || /\s/.test(val)) return ''
  const lower = val.toLowerCase()
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('file:') ||
    lower.startsWith('blob:')
  ) {
    return ''
  }
  const candidate = lower.startsWith('http://') || lower.startsWith('https://')
    ? val
    : /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(val)
      ? `https://${val}`
      : ''
  if (!candidate) return ''
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.toString()
  } catch {
    return ''
  }
}

export default function AutoFillModal({
  isOpen,
  onClose,
  data,
  onSyncFromResume,
  isSyncingResume = false,
  onMarkApplied
}: AutoFillModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'kit' | 'pitch' | 'browser'>('kit')
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()

  // Extract rawPayload safely before hooks (never return early before hooks!)
  const rawPayload = data ? (data.autofill || data) : {}
  const targetJobId = rawPayload?.job_id || rawPayload?.id || ''
  const targetUrl = normalizeExternalApplyUrl(
    rawPayload?.effective_apply_url || rawPayload?.apply_url || rawPayload?.official_apply_url || rawPayload?.url || ''
  )

  // Fetch candidate profile for auto-fill enrichment
  const { data: profile } = useQuery({
    queryKey: ['profile'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/profile')
      if (!res.ok) return null
      return res.json()
    },
  })

  // Auto-fetch full auto-fill packet whenever modal is opened with a bare job object
  const { data: fetchedPacket, isFetching: isFetchingPacket } = useQuery({
    queryKey: ['autofill_packet', targetJobId, targetUrl],
    enabled:
      isOpen &&
      !!data &&
      isLoaded &&
      !!isSignedIn &&
      !rawPayload?.autofill_script &&
      Boolean(targetJobId || targetUrl),
    staleTime: 60_000,
    queryFn: async () => {
      const params = new URLSearchParams()
      if (targetUrl) params.set('url', targetUrl)
      if (targetJobId) params.set('job_id', String(targetJobId))
      const res = await apiFetch(`/api/auto-apply/data?${params.toString()}`)
      if (!res.ok) return null
      return res.json()
    },
  })

  // Merge fetched packet -> rawPayload -> user profile (no hardcoded personal data)
  const payload = useMemo(() => {
    const merged = fetchedPacket ? { ...rawPayload, ...fetchedPacket } : { ...rawPayload }
    const firstName = merged.first_name || profile?.first_name || ''
    const lastName = merged.last_name || profile?.last_name || ''
    const fullName = merged.full_name || `${firstName} ${lastName}`.trim()
    const email = merged.email || profile?.email || ''
    const phone = merged.phone || profile?.phone || ''
    const location = merged.location || profile?.base_location || ''
    const linkedin = merged.linkedin_url || profile?.linkedin_url || ''
    const github = merged.github_url || profile?.github_url || ''
    const portfolio = merged.portfolio_url || profile?.portfolio_url || ''
    const applyLink = normalizeExternalApplyUrl(
      merged.effective_apply_url || merged.apply_url || merged.official_apply_url || merged.url || ''
    )
    return {
      ...merged,
      apply_url: applyLink,
      first_name: firstName,
      last_name: lastName,
      full_name: fullName,
      email,
      phone,
      location,
      linkedin_url: linkedin,
      github_url: github,
      portfolio_url: portfolio,
      school: merged.school || '',
      degree: merged.degree || '',
      current_title: merged.current_title || '',
      notice_period: merged.notice_period || '',
      expected_salary: merged.expected_salary || '',
      authorized_to_work: merged.authorized_to_work || '',
    }
  }, [rawPayload, fetchedPacket, profile])

  if (!isOpen || !data) return null

  const applyUrl = payload.apply_url || ''
  const company = payload.company || 'Target Company'
  const roleTitle = payload.role_title || 'Software Engineer'

  const fallbackCopyText = (text: string) => {
    try {
      const textArea = document.createElement('textarea')
      textArea.value = text
      textArea.style.position = 'fixed'
      textArea.style.left = '-999999px'
      textArea.style.top = '-999999px'
      document.body.appendChild(textArea)
      textArea.focus()
      textArea.select()
      document.execCommand('copy')
      document.body.removeChild(textArea)
    } catch (e) {
      console.warn('Fallback copy failed:', e)
    }
  }

  const copyText = (key: string, value?: string) => {
    if (!value) return
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).catch(() => {
          fallbackCopyText(value)
        })
      } else {
        fallbackCopyText(value)
      }
    } catch {
      fallbackCopyText(value)
    }
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  const handleLaunchAndCopyScript = () => {
    if (payload.autofill_script) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(payload.autofill_script).catch(() => {
            fallbackCopyText(payload.autofill_script)
          })
        } else {
          fallbackCopyText(payload.autofill_script)
        }
      } catch {
        fallbackCopyText(payload.autofill_script)
      }
      setCopiedKey('launch_script')
      setTimeout(() => setCopiedKey(null), 3500)
    }
    if (applyUrl) {
      window.open(applyUrl, '_blank', 'noopener,noreferrer')
    }
  }

  const identityFields = [
    { key: 'full_name', label: 'Full Name', value: payload.full_name, icon: User },
    { key: 'email', label: 'Email Address', value: payload.email, icon: Mail },
    { key: 'phone', label: 'Phone Number', value: payload.phone, icon: Phone },
    { key: 'location', label: 'Current Location', value: payload.location, icon: MapPin },
    { key: 'linkedin_url', label: 'LinkedIn URL', value: payload.linkedin_url, icon: Link2 },
    { key: 'github_url', label: 'GitHub URL', value: payload.github_url, icon: Link2 },
    { key: 'portfolio_url', label: 'Portfolio / Website', value: payload.portfolio_url, icon: Link2 },
    { key: 'first_name', label: 'First Name', value: payload.first_name, icon: User },
    { key: 'last_name', label: 'Last Name', value: payload.last_name, icon: User },
  ]

  const extendedFields = [
    { key: 'school', label: 'College / University', value: payload.school, icon: FileText },
    { key: 'degree', label: 'Degree / Major', value: (payload.degree ? `${payload.degree} (${payload.major || ''})` : payload.major) || '', icon: FileText },
    { key: 'current_title', label: 'Current Designation', value: payload.current_title, icon: User },
    { key: 'notice_period', label: 'Notice Period', value: payload.notice_period, icon: Zap },
    { key: 'expected_salary', label: 'Expected Compensation', value: payload.expected_salary ? `₹${payload.expected_salary}` : '', icon: Zap },
    { key: 'work_auth', label: 'Work Auth & Sponsorship', value: (typeof payload.authorized_to_work === 'string' ? payload.authorized_to_work.trim() : payload.authorized_to_work === true) ? `Authorized: ${payload.authorized_to_work === true ? 'Yes' : payload.authorized_to_work} | Sponsor: ${payload.requires_sponsorship || 'Not set'}` : '', icon: CheckCircle2 },
  ]

  const missingCoreIdentity = !payload.first_name || !payload.email || !payload.phone

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150 font-sans">
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-hidden shadow-2xl flex flex-col">
        
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-800/80 flex items-start justify-between gap-4 bg-zinc-900/40">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md text-[10px] font-medium uppercase tracking-wider bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 flex items-center gap-1">
                <Zap className="w-3 h-3 text-indigo-400" />
                Auto-Fill Kit
              </span>
              {data.mode === 'playwright' && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-zinc-800 text-zinc-300 border border-zinc-700">
                  Verified
                </span>
              )}
            </div>
            <h2 className="text-base sm:text-lg font-semibold text-zinc-100 truncate">
              {roleTitle} <span className="text-zinc-500 font-normal">at</span> {company}
            </h2>
            <p className="text-xs text-zinc-400">
              Identity tokens, recommended resume, and tailored answers pre-loaded for instant form filling.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 border border-zinc-800 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Primary Launch Bar */}
        <div className="px-6 py-3 bg-zinc-900/20 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center text-indigo-400 shrink-0">
              <FileText className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] uppercase font-medium tracking-wider text-zinc-500">Recommended Resume</div>
              <div className="text-xs font-medium text-zinc-200 truncate">
                {payload.recommended_resume_title || 'Primary Technical Resume'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {applyUrl ? (
              <button
                type="button"
                onClick={handleLaunchAndCopyScript}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-3.5 py-1.5 rounded-lg text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Open Portal & Copy Auto-Fill</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            ) : (
              <a
                href={`https://www.google.com/search?q=${encodeURIComponent(`${company} ${roleTitle} careers apply`)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-3.5 py-1.5 rounded-lg text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Search Official Portal</span>
              </a>
            )}
            {onMarkApplied && (
              <button
                type="button"
                onClick={onMarkApplied}
                className="bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-800 font-medium px-3 py-1.5 rounded-lg text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Mark Applied</span>
              </button>
            )}
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 border-b border-zinc-800/80 flex items-center gap-4 bg-zinc-950">
          {[
            { id: 'kit', label: 'Field Values' },
            { id: 'pitch', label: 'Cover Letter & Pitch' },
            { id: 'browser', label: 'Browser Extension & Script' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as any)}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                activeTab === t.id
                  ? 'border-indigo-500 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {copiedKey === 'launch_script' && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Opened portal and copied Auto-Fill script. If using the Chrome Extension, click <strong>Auto-Fill Form</strong> in the bottom-right corner of the portal.
              </span>
            </div>
          )}

          {activeTab === 'kit' && (
            <div className="space-y-4">
              {missingCoreIdentity && (
                <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div className="text-xs text-amber-200">
                    <strong>Some identity fields are empty.</strong> Auto-populate your Name, Email, Phone, LinkedIn & GitHub directly from your uploaded PDF resume:
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {onSyncFromResume && (
                      <button
                        type="button"
                        onClick={onSyncFromResume}
                        disabled={isSyncingResume}
                        className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isSyncingResume ? 'animate-spin' : ''}`} />
                        <span>{isSyncingResume ? 'Extracting...' : 'Sync from Resume'}</span>
                      </button>
                    )}
                    <Link
                      href="/settings"
                      className="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-semibold"
                    >
                      Edit Settings
                    </Link>
                  </div>
                </div>
              )}

              <div>
                <div className="text-[10px] uppercase font-bold tracking-wider text-zinc-500 mb-2">
                  Identity & Contact Tokens
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {identityFields.map((item) => {
                  const Icon = item.icon
                  const isCopied = copiedKey === item.key
                  return (
                    <div
                      key={item.key}
                      onClick={() => item.value && copyText(item.key, item.value)}
                      className={`p-3 rounded-2xl border transition-all flex items-center justify-between gap-3 ${
                        item.value
                          ? 'bg-zinc-950/60 border-zinc-800/80 hover:border-indigo-500/40 cursor-pointer group'
                          : 'bg-zinc-950/30 border-zinc-800/40 opacity-60'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Icon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-[10px] uppercase font-bold tracking-wider text-zinc-500">
                            {item.label}
                          </div>
                          <div className="text-xs font-semibold text-zinc-200 truncate">
                            {item.value || 'Not configured'}
                          </div>
                        </div>
                      </div>
                      {item.value && (
                        <span className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 group-hover:text-white shrink-0">
                          {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>

              </div>

              {/* Extended Academic & Work Auth Tokens */}
              <div className="pt-2">
                <div className="text-[10px] uppercase font-bold tracking-wider text-zinc-500 mb-2">
                  Academic, Career & Work Auth Tokens (Auto-Filled into Dropdowns & Selects)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {extendedFields.map((item) => {
                    const Icon = item.icon
                    const isCopied = copiedKey === item.key
                    return (
                      <div
                        key={item.key}
                        onClick={() => item.value && copyText(item.key, item.value)}
                        className={`p-3 rounded-2xl border transition-all flex items-center justify-between gap-3 ${
                          item.value
                            ? 'bg-zinc-950/60 border-zinc-800/80 hover:border-indigo-500/40 cursor-pointer group'
                            : 'bg-zinc-950/30 border-zinc-800/40 opacity-60'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-[10px] uppercase font-bold tracking-wider text-zinc-500">
                              {item.label}
                            </div>
                            <div className="text-xs font-semibold text-zinc-200 truncate">
                              {item.value || 'Auto-derived from resume'}
                            </div>
                          </div>
                        </div>
                        {item.value && (
                          <span className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 group-hover:text-white shrink-0">
                            {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>

              {payload.matched_skills && payload.matched_skills.length > 0 && (
                <div className="p-4 rounded-2xl bg-zinc-950/60 border border-zinc-800/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] uppercase font-bold tracking-wider text-zinc-500">
                      Matched Technical Keywords (Copy for ATS Skills Box)
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText('skills', payload.matched_skills.join(', '))}
                      className="text-xs font-bold text-indigo-400 hover:text-indigo-300 flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === 'skills' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'skills' ? 'Copied' : 'Copy All'}</span>
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {payload.matched_skills.map((skill: string) => (
                      <span
                        key={skill}
                        onClick={() => copyText(`skill_${skill}`, skill)}
                        className="px-2.5 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 text-xs font-semibold cursor-pointer hover:bg-indigo-500/20"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'pitch' && (
            <div className="space-y-4">
              {isFetchingPacket && !payload.why_company_pitch && !payload.cover_letter && (
                <div className="p-3 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-xs text-indigo-300 flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>Preparing tailored pitch & auto-fill script...</span>
                </div>
              )}
              {/* Short Why Company Pitch */}
              <div className="p-4 rounded-2xl bg-zinc-950/70 border border-zinc-800/80 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                    &ldquo;Why are you interested in {company}?&rdquo; (Short ATS Question)
                  </span>
                  <button
                    type="button"
                    disabled={!payload.why_company_pitch}
                    onClick={() => copyText('why_pitch', payload.why_company_pitch)}
                    className="px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {copiedKey === 'why_pitch' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'why_pitch' ? 'Copied!' : 'Copy Answer'}</span>
                  </button>
                </div>
                <p className="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap">
                  {payload.why_company_pitch || (isFetchingPacket ? 'Generating tailored pitch...' : 'Open a specific job from your Feed or Studio to generate a company-specific pitch & cover letter.')}
                </p>
              </div>

              {/* Full Tailored Cover Letter */}
              <div className="p-4 rounded-2xl bg-zinc-950/70 border border-zinc-800/80 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-emerald-400" />
                    Tailored Cover Letter for {roleTitle}
                  </span>
                  <button
                    type="button"
                    disabled={!payload.cover_letter}
                    onClick={() => copyText('cover_letter', payload.cover_letter)}
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {copiedKey === 'cover_letter' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'cover_letter' ? 'Copied!' : 'Copy Cover Letter'}</span>
                  </button>
                </div>
                <pre className="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap font-sans max-h-56 overflow-y-auto pr-2">
                  {payload.cover_letter || (isFetchingPacket ? 'Generating tailored cover letter...' : 'Open a specific job from your Feed or Studio to generate a company-specific pitch & cover letter.')}
                </pre>
              </div>
            </div>
          )}

          {activeTab === 'browser' && (
            <div className="space-y-4">
              {isFetchingPacket && !payload.autofill_script && (
                <div className="p-3 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-xs text-indigo-300 flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>Preparing tailored pitch & auto-fill script...</span>
                </div>
              )}
              {/* Option 1: Universal Bookmarklet / Console Script */}
              <div className="p-4 rounded-2xl bg-zinc-950/70 border border-zinc-800/80 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5 text-amber-400" />
                      Option 1: Universal 1-Click Auto-Fill Script (Zero Install)
                    </h4>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Drag the button below to your browser Bookmarks Bar (or copy the script) to instantly fill Greenhouse, Lever, Workday, Ashby & Keka forms.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  {payload.bookmarklet_url && (
                    <a
                      href={payload.bookmarklet_url}
                      onClick={(e) => e.preventDefault()}
                      draggable
                      className="px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-indigo-500/40 text-zinc-200 text-xs font-medium flex items-center gap-1.5 cursor-grab active:cursor-grabbing"
                      title="Drag me to your Chrome/Edge Bookmarks Bar, then click me on any job application page"
                    >
                      <Zap className="w-3.5 h-3.5 text-indigo-400" />
                      <span>JobCopilot Auto-Fill (Drag to Bookmarks Bar)</span>
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={!payload.autofill_script}
                    onClick={() => copyText('autofill_script', payload.autofill_script)}
                    className="px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {copiedKey === 'autofill_script' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Terminal className="w-3.5 h-3.5 text-indigo-400" />}
                    <span>{copiedKey === 'autofill_script' ? 'Copied Auto-Fill JS' : 'Copy Auto-Fill Console JS'}</span>
                  </button>
                </div>
              </div>

              {/* Option 2: Unpacked Chrome Extension */}
              <div className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                      <Download className="w-3.5 h-3.5 text-indigo-400" />
                      Option 2: JobCopilot Chrome Extension (Floating HUD)
                    </h4>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Automatically injects a floating <strong>JobCopilot Auto-Fill</strong> button on Greenhouse, Lever, Ashby, Workday, SmartRecruiters & Keka pages.
                    </p>
                  </div>
                  <a
                    href="/JobCopilot_Extension.zip"
                    download="JobCopilot_Extension.zip"
                    className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium flex items-center gap-1.5 shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Extension (.zip)</span>
                  </a>
                </div>
                <ol className="text-[11px] text-zinc-400 list-decimal list-inside space-y-1">
                  <li>Download and unzip <code>JobCopilot_Extension.zip</code>.</li>
                  <li>Open <code>chrome://extensions</code> in Chrome/Edge/Brave and enable <strong>Developer mode</strong>.</li>
                  <li>Click <strong>Load unpacked</strong> and select the unzipped folder.</li>
                </ol>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

