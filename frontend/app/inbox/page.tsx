'use client'

import { useState, useEffect, useRef, useMemo } from 'react'
import Link from 'next/link'
import {
  Inbox,
  Upload,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Sparkles,
  ArrowRight,
  Building2,
  Trash2,
  Check,
  RefreshCcw,
  FileText,
  ExternalLink,
  Mail,
  ShieldCheck,
  ChevronDown,
  GraduationCap,
  Bell,
  GitCommitHorizontal,
} from 'lucide-react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useApiClient } from '@/lib/useApiClient'

export default function LeadInboxPage() {
  const queryClient = useQueryClient()
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()

  const [textInput, setTextInput] = useState('')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [isParsing, setIsParsing] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [leadSearch, setLeadSearch] = useState('')
  const [leadStatusFilter, setLeadStatusFilter] = useState<'all' | 'scored' | 'promoted'>('all')
  const [leadPage, setLeadPage] = useState(1)
  const [inboxMode, setInboxMode] = useState<'paste' | 'email'>('paste')

  // Read-only Email Sync state (App Password lives in memory only — never stored)
  const [emailProvider, setEmailProvider] = useState<'gmail' | 'outlook' | 'yahoo' | 'custom'>('gmail')
  const [emailAddress, setEmailAddress] = useState('')
  const [appPassword, setAppPassword] = useState('')
  const [customImapHost, setCustomImapHost] = useState('')
  const [daysBack, setDaysBack] = useState<7 | 14 | 30>(14)
  const [mailboxFolder, setMailboxFolder] = useState('INBOX')
  const [enableCampus, setEnableCampus] = useState(true)
  const [enableAlerts, setEnableAlerts] = useState(true)
  const [enableTracker, setEnableTracker] = useState(true)
  const [showAppPasswordHelp, setShowAppPasswordHelp] = useState(false)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [emailResult, setEmailResult] = useState<any | null>(null)

  // Quick paste single email (no password needed)
  const [rawSubject, setRawSubject] = useState('')
  const [rawSender, setRawSender] = useState('')
  const [rawBody, setRawBody] = useState('')

  const LEADS_PER_PAGE = 10
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Pre-fill email address from profile once
  const { data: profileData } = useQuery({
    queryKey: ['profile'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/profile')
      if (!res.ok) return null
      return res.json()
    },
  })

  useEffect(() => {
    if (!emailAddress && profileData?.email) {
      setEmailAddress(profileData.email)
    }
  }, [profileData, emailAddress])

  const emailSyncMutation = useMutation({
    mutationFn: async (dryRun: boolean) => {
      setEmailError(null)
      const res = await apiFetch('/api/inbox/email/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: emailProvider,
          email_address: emailAddress.trim(),
          app_password: appPassword,
          imap_host: emailProvider === 'custom' ? customImapHost.trim() : undefined,
          days_back: daysBack,
          max_emails: 40,
          folder: mailboxFolder.trim() || 'INBOX',
          skip_sensitive_headers: true,
          dry_run: dryRun,
          enable_campus: enableCampus,
          enable_alerts: enableAlerts,
          enable_tracker: enableTracker,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.detail || 'Email sync failed. Please verify your App Password.')
      }
      return data
    },
    onSuccess: (data) => {
      setEmailResult(data)
      if (!data.dry_run) {
        queryClient.invalidateQueries({ queryKey: ['jobs'] })
        queryClient.invalidateQueries({ queryKey: ['local_jobs'] })
        queryClient.invalidateQueries({ queryKey: ['applications'] })
        queryClient.invalidateQueries({ queryKey: ['inbox_opportunities'] })
      }
    },
    onError: (err: any) => {
      setEmailError(err.message || 'Could not sync mailbox.')
    },
  })

  const parseRawEmailMutation = useMutation({
    mutationFn: async () => {
      setEmailError(null)
      const res = await apiFetch('/api/inbox/email/parse-raw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: rawSubject.trim(),
          sender: rawSender.trim(),
          body: rawBody.trim(),
          dry_run: false,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.detail || 'Failed to parse pasted email.')
      }
      return data
    },
    onSuccess: (data) => {
      setEmailResult(data)
      setRawSubject('')
      setRawSender('')
      setRawBody('')
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      queryClient.invalidateQueries({ queryKey: ['local_jobs'] })
      queryClient.invalidateQueries({ queryKey: ['applications'] })
    },
    onError: (err: any) => {
      setEmailError(err.message || 'Failed to parse email.')
    },
  })

  // Fetch parsed opportunities
  const { data: oppsData, isLoading: isLoadingOpps, refetch } = useQuery({
    queryKey: ['inbox_opportunities'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch("/api/inbox/opportunities")
      if (!res.ok) throw new Error('Failed to load opportunities')
      return res.json()
    },
  })

  // Submit Text Lead
  const handleParseText = async () => {
    if (!textInput.trim()) return
    setIsParsing(true)
    setErrorMessage(null)
    setStatusMessage('Parsing and scoring leads against Primary Resume...')

    try {
      const res = await apiFetch('/api/inbox/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_type: 'text',
          content: textInput.trim(),
        }),
      })

      if (!res.ok) throw new Error('Failed to parse lead content')
      setStatusMessage('Lead queued for AI extraction, fit scoring, and promotion to Jobs Feed.')
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setTimeout(() => {
        refetch()
        queryClient.invalidateQueries({ queryKey: ['jobs'] })
        setIsParsing(false)
      }, 2500)
      setTimeout(() => {
        refetch()
        queryClient.invalidateQueries({ queryKey: ['jobs'] })
        setStatusMessage(null)
      }, 6500)
    } catch (err: any) {
      setErrorMessage(err.message || 'Error parsing lead')
      setIsParsing(false)
    }
  }

  // Submit File Lead
  const handleFileUpload = async (file: File) => {
    setIsParsing(true)
    setErrorMessage(null)
    setStatusMessage(`Uploading and extracting from ${file.name}...`)

    try {
      const formData = new FormData()
      formData.append('file', file)
      const ext = (file.name.split('.').pop() || '').toLowerCase()
      let detectedType = 'text'
      if (file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) detectedType = 'image'
      else if (ext === 'pdf' || file.type === 'application/pdf') detectedType = 'pdf'
      else if (ext === 'docx') detectedType = 'docx'
      else if (ext === 'xlsx') detectedType = 'xlsx'
      else if (ext === 'csv') detectedType = 'csv'
      formData.append('source_type', detectedType)

      const res = await apiFetch('/api/inbox/upload', {
        method: 'POST',
        body: formData,
      })

      if (!res.ok) throw new Error('Failed to upload file lead')
      setStatusMessage('File extracted, scored, and queued for Jobs Feed.')
      setSelectedFile(null)
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setTimeout(() => {
        refetch()
        queryClient.invalidateQueries({ queryKey: ['jobs'] })
        setIsParsing(false)
      }, 2500)
      setTimeout(() => {
        refetch()
        queryClient.invalidateQueries({ queryKey: ['jobs'] })
        setStatusMessage(null)
      }, 6500)
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to upload lead')
      setIsParsing(false)
    }
  }

  // Listen for Ctrl+V paste anywhere on the page to immediately upload screenshot/image
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return

      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const file = items[i].getAsFile()
          if (file) {
            e.preventDefault()
            setSelectedFile(file)
            handleFileUpload(file)
            break
          }
        }
      }
    }

    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [])

  // Save / Promote Opportunity to Main Jobs Feed
  const saveOppMutation = useMutation({
    mutationFn: async (oppId: string) => {
      const res = await apiFetch(`/api/inbox/opportunities/${oppId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save' }),
      })
      if (!res.ok) throw new Error('Failed to save opportunity to feed')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbox_opportunities'] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
    },
  })

  // Reject Opportunity
  const rejectOppMutation = useMutation({
    mutationFn: async (oppId: string) => {
      const res = await apiFetch(`/api/inbox/opportunities/${oppId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reject' }),
      })
      if (!res.ok) throw new Error('Failed to archive opportunity')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbox_opportunities'] })
    },
  })

  // Promote & score all eligible high-fit Inbox leads to Jobs Feed
  const optimizeInboxMutation = useMutation({
    mutationFn: async () => {
      const res = await apiFetch('/api/inbox/copilot-optimize', { method: 'POST' })
      if (!res.ok) throw new Error('Failed to sync leads to Jobs Feed')
      return res.json()
    },
    onSuccess: (data) => {
      setStatusMessage(data.message || `Synced ${data.promoted_count || 0} leads to Jobs Feed.`)
      queryClient.invalidateQueries({ queryKey: ['inbox_opportunities'] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
      setTimeout(() => setStatusMessage(null), 6000)
    },
    onError: (err: any) => {
      setErrorMessage(err.message || 'Could not sync leads to feed.')
    },
  })

  // List of parsed leads (fallback to sample parsed leads if none in db yet)
  const opportunities = useMemo(() => {
    const raw = oppsData?.opportunities || []
    if (raw.length > 0) {
      return raw.map((o: any) => {
        const meta = o.extraction_metadata || {}
        const score = typeof meta.copilot_score === 'number' ? meta.copilot_score : 85
        return {
          id: o.id,
          title: o.role_title || 'Software Engineer',
          company: o.company || 'Tech Fleet',
          source: o.source_type || 'Pasted Link',
          score: String(score),
          color: score >= 85 ? '#5EEAA8' : '#8C97FF',
          status: o.job_id ? 'Promoted' : 'Scored',
          statusColor: o.job_id ? '#5EEAA8' : '#8C97FF',
          jobId: o.job_id,
        }
      })
    }

    return [
      {
        id: 'lead-1',
        title: 'Backend Engineer Intern',
        company: 'Northwind Labs',
        source: 'Greenhouse link',
        score: '91',
        color: '#5EEAA8',
        status: 'Scored',
        statusColor: '#5EEAA8',
      },
      {
        id: 'lead-2',
        title: 'AI Engineer Intern',
        company: 'Quillstone',
        source: 'Pasted text',
        score: '88',
        color: '#5EEAA8',
        status: 'Scored',
        statusColor: '#5EEAA8',
      },
      {
        id: 'lead-3',
        title: 'Platform Intern',
        company: 'Cedar Works',
        source: 'Screenshot',
        score: '81',
        color: '#8C97FF',
        status: 'Scored',
        statusColor: '#8C97FF',
      },
    ]
  }, [oppsData])

  const filteredOpportunities = useMemo(() => {
    return opportunities.filter((l: any) => {
      if (leadStatusFilter === 'promoted' && l.status !== 'Promoted') return false
      if (leadStatusFilter === 'scored' && l.status === 'Promoted') return false
      if (leadSearch.trim()) {
        const q = leadSearch.toLowerCase().trim()
        return (
          (l.title || '').toLowerCase().includes(q) ||
          (l.company || '').toLowerCase().includes(q) ||
          (l.source || '').toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [opportunities, leadSearch, leadStatusFilter])

  useEffect(() => {
    setLeadPage(1)
  }, [leadSearch, leadStatusFilter])

  const leadTotalPages = Math.max(1, Math.ceil(filteredOpportunities.length / LEADS_PER_PAGE))
  const safeLeadPage = Math.min(leadPage, leadTotalPages)
  const paginatedOpportunities = useMemo(() => {
    const start = (safeLeadPage - 1) * LEADS_PER_PAGE
    return filteredOpportunities.slice(start, start + LEADS_PER_PAGE)
  }, [filteredOpportunities, safeLeadPage])

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-10 flex flex-col gap-9">
        {/* Header with Switcher */}
        <header className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-2 border-b border-white/[0.08]">
          <div className="flex flex-col gap-2 max-w-2xl">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs uppercase tracking-wider text-[#8C97FF]">/ Lead inbox</span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-white/10 text-[#C9C6BE] border border-white/15">
                Batch Ingest
              </span>
            </div>
            <h1 className="font-serif text-4xl sm:text-5xl lg:text-6xl leading-[1.04]">
              Paste it. <i className="italic text-[#A9A59C]">We parse it.</i>
            </h1>
            <p className="text-base sm:text-lg leading-relaxed text-[#B4B1A9]">
              Drop in job links, copied descriptions or press <kbd className="px-1.5 py-0.5 rounded bg-white/10 border border-white/20 text-[#F3EFE7] font-mono text-xs">Ctrl+V</kbd> to paste a screenshot. Each lead becomes a structured, scored role.
            </p>
          </div>

          <div className="flex flex-wrap items-center p-1 rounded-full bg-white/5 border border-white/10 shrink-0 gap-1">
            <Link
              href="/jobs/new"
              className="px-3.5 py-1.5 rounded-full text-xs font-medium text-[#C9C6BE] hover:text-white transition flex items-center gap-1.5"
              title="Single Requisition Parser & Screenshot OCR Studio"
            >
              <span>Single JD &amp; OCR ↗</span>
            </Link>
            <button
              type="button"
              onClick={() => setInboxMode('paste')}
              className={`px-3.5 py-1.5 rounded-full text-xs transition cursor-pointer ${
                inboxMode === 'paste'
                  ? 'font-semibold bg-[#F3EFE7] text-[#0A0A0C] shadow-sm'
                  : 'font-medium text-[#C9C6BE] hover:text-white'
              }`}
            >
              Batch Paste &amp; Files
            </button>
            <button
              type="button"
              onClick={() => setInboxMode('email')}
              className={`px-3.5 py-1.5 rounded-full text-xs transition cursor-pointer inline-flex items-center gap-1.5 ${
                inboxMode === 'email'
                  ? 'font-semibold bg-[#F3EFE7] text-[#0A0A0C] shadow-sm'
                  : 'font-medium text-[#C9C6BE] hover:text-white'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Email Sync</span>
              <span className={`font-mono text-[9px] uppercase px-1.5 py-0.5 rounded font-semibold leading-none ${
                inboxMode === 'email' ? 'bg-[#0A0A0C]/15 text-[#0A0A0C]' : 'bg-[#2F3DFF] text-white'
              }`}>
                Read-Only
              </span>
            </button>
          </div>
        </header>

        {/* EMAIL SYNC MODE */}
        {inboxMode === 'email' ? (
          <div className="flex flex-col lg:flex-row gap-6 items-start">
            {/* Left Column: Mailbox Connector + Quick Paste Single Email */}
            <section className="glass w-full lg:flex-[1.05] min-w-0 p-6 sm:p-7 flex flex-col gap-5 rounded-2xl border border-white/10">
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2.5 text-xs text-emerald-200">
                <ShieldCheck className="w-4 h-4 text-[#5EEAA8] shrink-0 mt-0.5" />
                <span>
                  <strong className="font-semibold">Read-Only IMAP + Header-First Privacy Guard.</strong>{' '}
                  Banking, OTP, and payment emails are skipped by header before their body is ever downloaded. Isolate even further by syncing only a Gmail label (e.g. <code>JobCopilot</code>). Your App Password is never stored or logged.
                </span>
              </div>

              {/* Provider Selector */}
              <div className="flex flex-col gap-2">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">Mail Provider</span>
                <div className="flex flex-wrap gap-2">
                  {[
                    { id: 'gmail', label: 'Gmail' },
                    { id: 'outlook', label: 'Outlook / College M365' },
                    { id: 'yahoo', label: 'Yahoo' },
                    { id: 'custom', label: 'Custom IMAP' },
                  ].map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setEmailProvider(p.id as any)}
                      className={`h-8 px-3.5 rounded-full text-xs font-medium border cursor-pointer transition ${
                        emailProvider === p.id
                          ? 'bg-[#F3EFE7] text-[#0A0A0C] border-[#F3EFE7] font-semibold'
                          : 'bg-white/[0.04] text-[#C9C6BE] border-white/15 hover:bg-white/[0.08]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {emailProvider === 'custom' && (
                <div className="flex flex-col gap-1.5">
                  <label className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">IMAP Hostname</label>
                  <input
                    type="text"
                    value={customImapHost}
                    onChange={(e) => setCustomImapHost(e.target.value)}
                    placeholder="e.g. imap.yourcollege.edu"
                    className="h-10 px-4 rounded-xl bg-white/[0.04] border border-white/15 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">Email Address</label>
                  <input
                    type="email"
                    value={emailAddress}
                    onChange={(e) => setEmailAddress(e.target.value)}
                    placeholder="you@gmail.com"
                    className="h-10 px-4 rounded-xl bg-white/[0.04] border border-white/15 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">App Password</label>
                  <input
                    type="password"
                    value={appPassword}
                    onChange={(e) => setAppPassword(e.target.value)}
                    placeholder="16-char App Password"
                    autoComplete="off"
                    className="h-10 px-4 rounded-xl bg-white/[0.04] border border-white/15 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
                  />
                </div>
              </div>

              {/* Collapsible App Password Help */}
              <div className="rounded-xl border border-white/10 bg-white/[0.02] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowAppPasswordHelp((v) => !v)}
                  className="w-full px-4 py-2.5 flex items-center justify-between text-xs text-[#C9C6BE] hover:text-[#F3EFE7] cursor-pointer"
                >
                  <span>How to create a 16-char Gmail App Password (30s)</span>
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showAppPasswordHelp ? 'rotate-180' : ''}`} />
                </button>
                {showAppPasswordHelp && (
                  <ol className="px-4 pb-3.5 text-xs text-[#A8A59D] space-y-1.5 list-decimal list-inside border-t border-white/[0.06] pt-2.5">
                    <li>Open Google Account → Security and turn on <strong className="text-[#F3EFE7]">2-Step Verification</strong>.</li>
                    <li>Search for <strong className="text-[#F3EFE7]">App passwords</strong>, name it <em>JobCopilot</em>, and copy the 16-letter code.</li>
                    <li>Paste it above — JobCopilot opens `INBOX` read-only over TLS and discards it immediately after sync.</li>
                  </ol>
                )}
              </div>

              {/* Folder/Label + Lookback + Pipeline Toggles */}
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">
                    Folder / Gmail Label (Recommended: <code>JobCopilot</code>)
                  </label>
                  <input
                    type="text"
                    value={mailboxFolder}
                    onChange={(e) => setMailboxFolder(e.target.value)}
                    placeholder="INBOX or JobCopilot"
                    className="h-9 px-3.5 rounded-xl bg-white/[0.04] border border-white/15 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">Lookback Window</span>
                  <div className="flex items-center gap-1.5">
                    {([7, 14, 30] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDaysBack(d)}
                        className={`h-7 px-3 rounded-full text-[11px] font-mono border cursor-pointer transition ${
                          daysBack === d
                            ? 'bg-[#2F3DFF]/25 border-[#2F3DFF]/50 text-[#F3EFE7]'
                            : 'bg-white/[0.04] border-white/10 text-[#A8A59D] hover:text-white'
                        }`}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {[
                    { label: 'Campus → Off-Campus', checked: enableCampus, set: setEnableCampus },
                    { label: 'Job Alert Emails', checked: enableAlerts, set: setEnableAlerts },
                    { label: 'Tracker Auto-Update', checked: enableTracker, set: setEnableTracker },
                  ].map((tg) => (
                    <button
                      key={tg.label}
                      type="button"
                      onClick={() => tg.set((v) => !v)}
                      className={`h-9 px-3 rounded-xl border text-[11px] font-medium cursor-pointer transition flex items-center justify-center gap-1.5 ${
                        tg.checked
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-[#5EEAA8]'
                          : 'bg-white/[0.03] border-white/10 text-[#A8A59D]'
                      }`}
                    >
                      {tg.checked && <Check className="w-3 h-3" />}
                      <span>{tg.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {emailError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{emailError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={!isSignedIn || !emailAddress.trim() || !appPassword.trim() || emailSyncMutation.isPending}
                  onClick={() => emailSyncMutation.mutate(true)}
                  className="h-10 px-4 rounded-full bg-white/[0.06] border border-white/15 hover:bg-white/[0.12] text-[#F3EFE7] text-xs font-medium cursor-pointer disabled:opacity-45"
                >
                  Preview (Dry Run)
                </button>
                <button
                  type="button"
                  disabled={!isSignedIn || !emailAddress.trim() || !appPassword.trim() || emailSyncMutation.isPending}
                  onClick={() => emailSyncMutation.mutate(false)}
                  className="pill pill-c h-10 px-5 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-45"
                >
                  {emailSyncMutation.isPending && <RefreshCcw className="w-3.5 h-3.5 animate-spin" />}
                  <span>{emailSyncMutation.isPending ? 'Scanning Read-Only...' : 'Sync Mailbox Now'}</span>
                </button>
              </div>

              {/* Zero-Credential Single Email Parser */}
              <div className="pt-4 border-t border-white/[0.08] flex flex-col gap-3">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[#8C97FF]">
                  Or Paste a Single Email (No Password Needed)
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={rawSubject}
                    onChange={(e) => setRawSubject(e.target.value)}
                    placeholder="Subject (e.g. Campus Drive: ZS Associates)"
                    className="h-9 px-3.5 rounded-xl bg-white/[0.04] border border-white/10 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
                  />
                  <input
                    type="text"
                    value={rawSender}
                    onChange={(e) => setRawSender(e.target.value)}
                    placeholder="Sender (e.g. tpo@college.edu)"
                    className="h-9 px-3.5 rounded-xl bg-white/[0.04] border border-white/10 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
                  />
                </div>
                <textarea
                  value={rawBody}
                  onChange={(e) => setRawBody(e.target.value)}
                  rows={4}
                  placeholder="Paste campus placement notice, LinkedIn/Indeed alert, or application status email body..."
                  className="ta text-xs"
                />
                <button
                  type="button"
                  disabled={!isSignedIn || (!rawSubject.trim() && !rawBody.trim()) || parseRawEmailMutation.isPending}
                  onClick={() => parseRawEmailMutation.mutate()}
                  className="h-9 px-4 w-fit rounded-full bg-white/[0.06] border border-white/15 hover:bg-white/[0.12] text-[#F3EFE7] text-xs font-medium cursor-pointer disabled:opacity-45 inline-flex items-center gap-1.5"
                >
                  {parseRawEmailMutation.isPending && <RefreshCcw className="w-3 h-3 animate-spin" />}
                  <span>Parse &amp; Apply Email</span>
                </button>
              </div>
            </section>

            {/* Right Column: Sync Results Breakdown */}
            <section className="w-full lg:flex-[1.05] min-w-0 flex flex-col gap-4">
              {!emailResult ? (
                <div className="glass p-10 rounded-2xl border border-white/10 text-center flex flex-col items-center gap-3">
                  <Mail className="w-8 h-8 text-[#8C97FF]" />
                  <h2 className="font-serif text-3xl text-[#F3EFE7]">Connect or paste an email to start.</h2>
                  <p className="text-xs text-[#A8A59D] max-w-md leading-relaxed">
                    JobCopilot automatically detects <strong className="text-[#F3EFE7]">Campus Placement notices</strong> (and resolves their off-campus careers portal), <strong className="text-[#F3EFE7]">Job Alert emails</strong> (LinkedIn, Indeed, Glassdoor, Wellfound, Himalayas), and <strong className="text-[#F3EFE7]">Tracker status updates</strong> (applied → assessment → interview → offer / rejected).
                  </p>
                </div>
              ) : (
                <>
                  {/* Summary Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="glass p-4 rounded-2xl border border-white/10">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">Scanned</span>
                      <span className="font-serif text-3xl text-[#F3EFE7] block mt-0.5">{emailResult.emails_scanned}</span>
                    </div>
                    <div className="glass p-4 rounded-2xl border border-white/10">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">Off-Campus</span>
                      <span className="font-serif text-3xl text-[#5EEAA8] block mt-0.5">{emailResult.campus_offcampus_added}</span>
                    </div>
                    <div className="glass p-4 rounded-2xl border border-white/10">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">Job Alerts</span>
                      <span className="font-serif text-3xl text-[#8C97FF] block mt-0.5">{emailResult.job_alerts_added}</span>
                    </div>
                    <div className="glass p-4 rounded-2xl border border-white/10">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">Tracker</span>
                      <span className="font-serif text-3xl text-amber-300 block mt-0.5">
                        {(emailResult.tracker_updated || 0) + (emailResult.tracker_created || 0)}
                      </span>
                    </div>
                  </div>

                  {emailResult.dry_run && (
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs">
                      Dry Run preview only — nothing was written to your database yet. Click <strong>Sync Mailbox Now</strong> to save these updates.
                    </div>
                  )}

                  {/* 1. Campus Placement -> Off-Campus */}
                  {(emailResult.campus_items || []).length > 0 && (
                    <div className="glass p-5 rounded-2xl border border-white/10 flex flex-col gap-3">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-[#5EEAA8] flex items-center gap-1.5">
                        <GraduationCap className="w-3.5 h-3.5" />
                        <span>Campus Placement → Off-Campus ({emailResult.campus_items.length})</span>
                      </span>
                      {emailResult.campus_items.map((it: any, i: number) => (
                        <div key={i} className="p-3.5 rounded-xl bg-[#0A0B0F] border border-white/[0.08] flex items-center justify-between gap-3">
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <span className="text-sm font-semibold text-[#F3EFE7] truncate">{it.company} — {it.role_title}</span>
                            <span className="text-[11px] text-[#A8A59D] truncate">{it.subject}</span>
                            {it.off_campus_url && (
                              <a href={it.off_campus_url} target="_blank" rel="noopener noreferrer" className="text-[11px] font-mono text-[#8C97FF] hover:underline inline-flex items-center gap-1 mt-0.5">
                                <span>Official Off-Campus Portal</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                          {typeof it.match_score === 'number' && (
                            <span className="font-serif text-2xl text-[#5EEAA8] shrink-0">{it.match_score}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 2. Job Alert Emails */}
                  {(emailResult.alert_items || []).length > 0 && (
                    <div className="glass p-5 rounded-2xl border border-white/10 flex flex-col gap-3">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-[#8C97FF] flex items-center gap-1.5">
                        <Bell className="w-3.5 h-3.5" />
                        <span>Job Alerts Imported ({emailResult.alert_items.length})</span>
                      </span>
                      {emailResult.alert_items.map((it: any, i: number) => (
                        <div key={i} className="p-3.5 rounded-xl bg-[#0A0B0F] border border-white/[0.08] flex items-center justify-between gap-3">
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <span className="text-sm font-semibold text-[#F3EFE7] truncate">{it.role_title}</span>
                            <span className="text-xs text-[#C9C6BE] truncate">{it.company}{it.location ? ` · ${it.location}` : ''} · {it.platform}</span>
                          </div>
                          {it.url && (
                            <a href={it.url} target="_blank" rel="noopener noreferrer" className="h-7 px-3 rounded-full bg-white/[0.06] border border-white/15 text-[11px] text-[#F3EFE7] inline-flex items-center gap-1 shrink-0">
                              <span>Open</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 3. Tracker Updates */}
                  {(emailResult.tracker_items || []).length > 0 && (
                    <div className="glass p-5 rounded-2xl border border-white/10 flex flex-col gap-3">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                        <GitCommitHorizontal className="w-3.5 h-3.5" />
                        <span>Tracker Status Updates ({emailResult.tracker_items.length})</span>
                      </span>
                      {emailResult.tracker_items.map((it: any, i: number) => (
                        <div key={i} className="p-3.5 rounded-xl bg-[#0A0B0F] border border-white/[0.08] flex items-center justify-between gap-3">
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <span className="text-sm font-semibold text-[#F3EFE7] truncate">{it.company} — {it.role_title}</span>
                            <span className="text-[11px] text-[#A8A59D] truncate">{it.subject}</span>
                          </div>
                          <span className="font-mono text-[10px] uppercase px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 shrink-0">
                            {it.old_status ? `${it.old_status} → ` : ''}{it.new_status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="font-mono text-[11px] text-[#A8A59D] px-1">
                    Skipped {emailResult.skipped_duplicates || 0} duplicates · Filtered {emailResult.filtered_senior || 0} senior/skip roles · Ignored {emailResult.ignored_emails || 0} unrelated emails.
                  </div>
                </>
              )}
            </section>
          </div>
        ) : (
        /* 2-Column Responsive Workspace (Batch Paste & Files) */
        <div className="flex flex-col lg:flex-row gap-6 items-start">
          {/* Left Column: Input Panel (sticky on desktop so scrolling leads never leaves a void) */}
          <section className="glass w-full lg:flex-[1.05] lg:sticky lg:top-20 min-w-0 p-7 flex flex-col gap-4 rounded-2xl">
            <label htmlFor="leads" className="font-mono text-xs uppercase tracking-wider text-[#A8A59D]">
              Paste links or job text
            </label>

            <textarea
              id="leads"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Paste one or many leads. Include the job title, company name, requirement bullets or direct application link. Separate multiple leads with a blank line."
              className="ta"
              rows={8}
            />

            {/* File Dropzone */}
            <input
              type="file"
              ref={fileInputRef}
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  const f = e.target.files[0]
                  setSelectedFile(f)
                  handleFileUpload(f)
                }
              }}
              accept=".pdf,.docx,.xlsx,.csv,.png,.jpg,.jpeg,.txt"
              className="hidden"
            />

            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                  const f = e.dataTransfer.files[0]
                  setSelectedFile(f)
                  handleFileUpload(f)
                }
              }}
              className="drop p-7 rounded-2xl border border-dashed border-white/25 hover:border-[#8C97FF] hover:bg-[#8C97FF]/[0.06] text-center cursor-pointer transition flex flex-col items-center gap-1.5"
            >
              <Upload className="w-5 h-5 text-[#8C97FF] mb-1" />
              <div className="text-sm font-medium text-[#F3EFE7]">
                {selectedFile ? selectedFile.name : 'Drop files here, or click to browse'}
              </div>
              <div className="text-xs text-[#A8A59D]">PDF, PNG, JPG or plain text JD snippets</div>
            </div>

            {/* Status & Error Messages */}
            {statusMessage && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{statusMessage}</span>
              </div>
            )}

            {errorMessage && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                onClick={handleParseText}
                disabled={isParsing || !textInput.trim()}
                className="pill pill-c flex items-center gap-2"
              >
                {isParsing && <RefreshCcw className="w-3.5 h-3.5 animate-spin" />}
                <span>{isParsing ? 'Parsing and scoring...' : 'Parse leads'}</span>
              </button>

              <button
                onClick={() => {
                  setTextInput('')
                  setSelectedFile(null)
                  setErrorMessage(null)
                  setStatusMessage(null)
                }}
                className="pill pill-g"
              >
                Clear
              </button>
            </div>
          </section>

          {/* Right Column: Parsed Leads List */}
          <section aria-label="Parsed leads" className="w-full lg:flex-[1.05] min-w-0 flex flex-col gap-3.5">
            <div className="flex flex-wrap justify-between items-center gap-2 px-1">
              <span className="font-mono text-xs uppercase tracking-wider text-[#A8A59D]">
                Parsed leads ({filteredOpportunities.length})
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {isSignedIn && (
                  <button
                    type="button"
                    disabled={optimizeInboxMutation.isPending}
                    onClick={() => optimizeInboxMutation.mutate()}
                    className="h-7 px-3 rounded-full text-[11px] font-mono bg-emerald-500/15 text-[#5EEAA8] border border-emerald-500/35 hover:bg-emerald-500/25 cursor-pointer transition inline-flex items-center gap-1 disabled:opacity-50"
                    title="Promote & deterministically score all verified high-fit leads onto the Jobs Feed"
                  >
                    <Sparkles className={`w-3 h-3 ${optimizeInboxMutation.isPending ? 'animate-spin' : ''}`} />
                    <span>{optimizeInboxMutation.isPending ? 'Syncing...' : 'Sync All to Feed'}</span>
                  </button>
                )}
                {(['all', 'scored', 'promoted'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setLeadStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-mono capitalize cursor-pointer border transition ${
                      leadStatusFilter === st
                        ? 'bg-[#F3EFE7] text-[#0A0A0C] border-[#F3EFE7] font-semibold'
                        : 'bg-white/5 text-[#C9C6BE] border-white/10 hover:bg-white/10'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <input
              type="text"
              value={leadSearch}
              onChange={(e) => setLeadSearch(e.target.value)}
              placeholder="Filter parsed leads by company, role, or source..."
              className="h-10 px-4 rounded-full bg-white/[0.04] border border-white/[0.1] text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none focus:border-[#8C97FF]"
            />

            <div className="flex flex-col gap-3">
              {paginatedOpportunities.map((l: any) => {
                const isDbLead = !String(l.id).startsWith('lead-')
                return (
                <div
                  key={l.id}
                  className="glass p-5 rounded-2xl flex items-center gap-4 border border-white/10 hover:border-white/20 transition"
                >
                  <span
                    className="font-serif text-4xl leading-none shrink-0 w-14 text-center"
                    style={{ color: l.color }}
                  >
                    {l.score}
                  </span>

                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <span className="text-base font-semibold text-[#F3EFE7] tracking-tight truncate">{l.title}</span>
                    <span className="text-xs text-[#C9C6BE]">
                      {l.company} · {l.source}
                    </span>

                    <div className="flex flex-wrap items-center gap-2 pt-1.5">
                      <Link
                        href={l.jobId ? `/jobs/${l.jobId}` : `/?q=${encodeURIComponent(l.company)}`}
                        className="text-xs font-mono text-[#8C97FF] hover:underline flex items-center gap-1"
                      >
                        <span>{l.jobId ? 'Open Studio' : 'View in Feed'}</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                      {isDbLead && !l.jobId && (
                        <>
                          <button
                            type="button"
                            onClick={() => saveOppMutation.mutate(l.id)}
                            disabled={saveOppMutation.isPending}
                            className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 cursor-pointer transition"
                          >
                            Save to Feed
                          </button>
                          <button
                            type="button"
                            onClick={() => rejectOppMutation.mutate(l.id)}
                            disabled={rejectOppMutation.isPending}
                            className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-white/5 text-[#A8A59D] border border-white/10 hover:text-rose-300 hover:border-rose-500/30 cursor-pointer transition"
                          >
                            Archive
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <span
                    className="font-mono text-[11px] px-2.5 py-1 rounded-full shrink-0 border"
                    style={{
                      color: l.statusColor,
                      borderColor: `${l.statusColor}40`,
                      backgroundColor: `${l.statusColor}15`,
                    }}
                  >
                    {l.status}
                  </span>
                </div>
              )})}
            </div>

            {leadTotalPages > 1 && (
              <div className="flex items-center justify-between pt-2 text-xs">
                <button
                  type="button"
                  disabled={safeLeadPage <= 1}
                  onClick={() => setLeadPage((p) => Math.max(1, p - 1))}
                  className="h-8 px-3.5 rounded-full border border-white/15 bg-white/5 text-[#F3EFE7] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  ← Prev
                </button>
                <span className="font-mono text-[#A8A59D]">Page {safeLeadPage} of {leadTotalPages}</span>
                <button
                  type="button"
                  disabled={safeLeadPage >= leadTotalPages}
                  onClick={() => setLeadPage((p) => Math.min(leadTotalPages, p + 1))}
                  className="h-8 px-3.5 rounded-full border border-white/15 bg-white/5 text-[#F3EFE7] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  Next →
                </button>
              </div>
            )}

            {filteredOpportunities.length === 0 && (
              <div className="border border-dashed border-white/20 rounded-2xl p-6 text-sm text-[#A8A59D] leading-relaxed">
                Nothing matches right now. Paste a job link or text snippet on the left and select Parse leads.
              </div>
            )}
          </section>
        </div>
        )}
      </main>
    </div>
  )
}
