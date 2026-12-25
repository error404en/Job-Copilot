'use client'

import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { useState, useEffect } from 'react'
import { useApiClient } from '@/lib/useApiClient'
import { useViewedJobs } from '@/lib/useViewedJobs'
import TailoringStudio from './TailoringStudio'
import CopilotCoach from '@/components/CopilotCoach'
import AutoFillModal from '@/components/AutoFillModal'
import CompanyDeepDiveModal from '@/components/CompanyDeepDiveModal'
import CareersPortalExplorer from '@/components/CareersPortalExplorer'
import OutreachModal from '@/components/OutreachModal'
import { 
  ArrowUpRight, 
  Zap, 
  Target, 
  ListTodo, 
  Calendar, 
  MapPin, 
  Building2, 
  Clock, 
  Briefcase, 
  Activity,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  RotateCcw,
  Trash2,
  ExternalLink,
  ChevronRight,
  ChevronDown,
  FileText,
  Bot,
  Layers,
  Banknote,
  Search,
  Star,
  Users,
  Scale,
  Award,
  ArrowLeft,
  GraduationCap,
  X,
  PanelLeftClose,
  PanelLeft,
  Eye,
  EyeOff,
  Globe,
  Laptop,
  IndianRupee,
} from 'lucide-react'
import { 
  getJobWorkMode, 
  getJobCompensation, 
  getJobReleaseInfo, 
  getCompanyMonogram, 
  getCompanyMonogramGradient 
} from '@/app/page'

function formatSeniority(sen?: string): string {
  if (!sen) return 'Not Stated'
  const s = sen.toLowerCase()
  if (s.includes('fresher') || s.includes('intern') || s.includes('0-1') || s.includes('entry')) return 'Fresher / Entry Level'
  if (s.includes('2-5') || s.includes('mid')) return 'Mid-Level (2–5 Yrs)'
  if (s.includes('senior') || s.includes('5+')) return 'Senior (5+ Yrs)'
  if (s.includes('lead') || s.includes('staff')) return 'Lead / Staff'
  return sen.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

function cleanReasoning(text?: string): string {
  if (!text) return ''
  return text
    .replace(/\bgood_fit\b/gi, 'Optimal Seniority Alignment')
    .replace(/\bunderqualified\b/gi, 'Seniority Stretch')
    .replace(/\bAlgorithmic Evaluation:\s*/gi, '')
    .trim()
}

function formatDeadlineDate(dateStr?: string | null): string {
  if (!dateStr) return 'Rolling Applications'
  try {
    const d = new Date(dateStr)
    if (isNaN(d.getTime())) return dateStr
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  } catch {
    return dateStr
  }
}

function getApplySourceLabel(url?: string, sourceType?: string): { label: string; isOfficial: boolean } {
  if (!url) return { label: 'Application Link', isOfficial: false }
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (['greenhouse.io', 'lever.co', 'ashbyhq.com', 'smartrecruiters.com', 'workdayjobs.com', 'myworkdayjobs.com', 'oraclecloud.com', 'taleo.net', 'icims.com'].some(ats => host.includes(ats))) {
      return { label: 'Official ATS Portal', isOfficial: true }
    }
    if (sourceType === 'curated_official' || sourceType === 'official_portal') {
      return { label: 'Official Careers Portal', isOfficial: true }
    }
    if (host.includes('linkedin.com')) {
      return { label: 'LinkedIn Posting', isOfficial: false }
    }
    if (host.includes('wellfound.com') || host.includes('instahyre.com')) {
      return { label: 'Direct Board Posting', isOfficial: false }
    }
    if (!['glassdoor', 'indeed', 'naukri', 'monster', 'shine'].some(agg => host.includes(agg))) {
      return { label: 'Company Portal', isOfficial: true }
    }
    return { label: 'External Job Link', isOfficial: false }
  } catch {
    return { label: 'Application Portal', isOfficial: false }
  }
}

function cleanTitle(title?: string): string {
  if (!title) return 'Job Opportunity'
  return title
    .replace(/[\uFFFD]/g, '—')
    .replace(/\s+/g, ' ')
    .trim()
}

function isJobInternship(job: any): boolean {
  if (!job) return false
  if (job.is_internship === true) return true
  const title = (job.role_title || '').toLowerCase()
  if (/\b(intern|internship|trainee|apprentice|co-op|summer analyst|summer associate|winter intern)\b/i.test(title)) {
    return true
  }
  if (/\b(new grad|graduate engineer|full-time|full time|permanent|developer|engineer|analyst|associate|manager|lead)\b/i.test(title) && !/\b(intern|internship|trainee)\b/i.test(title)) {
    return false
  }
  const seniority = (job.seniority_required || '').toLowerCase()
  if (seniority === 'intern') return true
  const rawJd = (job.raw_jd || '').toLowerCase()
  if (/\b(this internship|internship position|internship role|duration of the internship|summer internship program|winter internship program|internship stipend)\b/i.test(rawJd)) {
    return true
  }
  return false
}

export default function JobDetailPage() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const queryClient = useQueryClient()
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()
  const { isViewed, markAsViewed, markAsUnviewed } = useViewedJobs()
  
  const jobId = params.id as string
  const initialTab = (searchParams.get('tab') as any) || 'analysis'
  const [activeTab, setActiveTab] = useState<'analysis' | 'studio' | 'coach' | 'description' | 'resume-target'>('analysis')
  const [tailorPrompt, setTailorPrompt] = useState('')
  const [isEditingDeadline, setIsEditingDeadline] = useState(false)
  const [deadlineInput, setDeadlineInput] = useState('')
  const [trackingDropdownOpen, setTrackingDropdownOpen] = useState(false)
  const [copiedResumeTitle, setCopiedResumeTitle] = useState(false)
  const [copiedJd, setCopiedJd] = useState(false)
  const [jdSearchQuery, setJdSearchQuery] = useState('')
  const [autoFillModalData, setAutoFillModalData] = useState<any | null>(null)
  const [isSyncingResume, setIsSyncingResume] = useState(false)
  const [deepDiveOpen, setDeepDiveOpen] = useState(false)
  const [outreachOpen, setOutreachOpen] = useState(false)

  // Auto-mark as viewed when user inspects the full job page
  useEffect(() => {
    if (jobId) {
      markAsViewed(jobId)
    }
  }, [jobId, markAsViewed])

  // Sync tab with URL search parameter and sessionStorage on browser popstate / back button / mount
  useEffect(() => {
    const syncTab = () => {
      if (typeof window === 'undefined') return
      const sp = new URLSearchParams(window.location.search)
      let tab = sp.get('tab') as any
      if (!tab) {
        try {
          tab = sessionStorage.getItem(`apply_tool_job_tab_${jobId}`)
        } catch {}
      }
      if (['analysis', 'studio', 'coach', 'description', 'resume-target'].includes(tab)) {
        setActiveTab(tab)
      } else {
        setActiveTab('analysis')
      }
    }
    syncTab()

    const handlePopState = () => {
      syncTab()
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [jobId])

  const handleTabChange = (newTab: 'analysis' | 'studio' | 'coach' | 'description' | 'resume-target') => {
    setActiveTab(newTab)
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem(`apply_tool_job_tab_${jobId}`, newTab)
      } catch {}
      const url = new URL(window.location.href)
      url.searchParams.set('tab', newTab)
      window.history.replaceState(null, '', url.pathname + url.search)
    }
  }

  // 1. Fetch Job
  const { data: job, isLoading } = useQuery({
    queryKey: ['job', jobId],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch(`/api/jobs/${jobId}`)
      if (!res.ok) throw new Error('Failed to fetch job')
      return res.json()
    },
    refetchInterval: (query) => {
      const data = query.state.data as any
      if (data && (!data.job_analyses || data.job_analyses.length === 0)) {
        return 3000
      }
      return false
    }
  })

  // 2. Fetch User Profile (for Dream Company sync)
  const { data: profile } = useQuery({
    queryKey: ['profile'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/profile')
      if (!res.ok) return null
      return res.json()
    }
  })

  // 3. Fetch tracked applications to know current tracking status
  const { data: applications } = useQuery({
    queryKey: ['applications'],
    enabled: isLoaded && !!isSignedIn,
    queryFn: async () => {
      const res = await apiFetch('/api/applications')
      if (!res.ok) return []
      return res.json()
    }
  })

  const currentApplication = applications?.find((a: any) => a.job_id === jobId)
  const isDreamCompany = !!(profile?.dream_companies && job?.company && profile.dream_companies.includes(job.company))

  // Mutations
  const updateJobMutation = useMutation({
    mutationFn: async (updates: any) => {
      if ('is_bookmarked' in updates && Object.keys(updates).length === 1) {
        const res = await apiFetch(`/api/jobs/${jobId}/bookmark`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_bookmarked: updates.is_bookmarked }),
        })
        if (!res.ok) throw new Error('Failed to update bookmark')
        return res.json()
      }
      const res = await apiFetch(`/api/jobs/${jobId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      })
      if (!res.ok) throw new Error('Failed to update job')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['job', jobId] })
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
    },
  })

  const reanalyzeMutation = useMutation({
    mutationFn: async () => {
      const res = await apiFetch(`/api/jobs/${jobId}/reanalyze`, {
        method: 'POST'
      })
      if (!res.ok) throw new Error('Failed to re-analyze job')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['job', jobId] })
    }
  })

  const deleteJobMutation = useMutation({
    mutationFn: async () => {
      const res = await apiFetch(`/api/jobs/${jobId}`, {
        method: 'DELETE'
      })
      if (!res.ok) throw new Error('Failed to delete job')
      return res.json()
    },
    onSuccess: () => {
      router.push('/')
    }
  })

  const trackMutation = useMutation({
    mutationFn: async ({ jobData, status }: { jobData: any; status: string }) => {
      const res = await apiFetch('/api/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_id: jobData.id,
          company: jobData.company,
          role_title: jobData.role_title,
          location: jobData.location,
          url: jobData.official_apply_url || jobData.url,
          status: status,
          notes: `Added from Job Copilot detail view`
        })
      })
      if (!res.ok) throw new Error('Failed to track job')
      return res.json()
    },
    onSuccess: (data, variables) => {
      setTrackingDropdownOpen(false)
      queryClient.setQueryData(['applications'], (old: any) => {
        if (!old) return [data]
        const filtered = old.filter((a: any) => a.job_id !== jobId)
        return [...filtered, data]
      })
      queryClient.invalidateQueries({ queryKey: ['applications'] })
    }
  })

  const dreamCompanyMutation = useMutation({
    mutationFn: async (companyName: string) => {
      const current = profile?.dream_companies || []
      const updated = current.includes(companyName)
        ? current.filter((c: string) => c !== companyName)
        : [...current, companyName]
      const res = await apiFetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dream_companies: updated })
      })
      if (!res.ok) throw new Error('Failed to update dream companies')
      return updated
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(['profile'], (old: any) => old ? { ...old, dream_companies: updated } : { dream_companies: updated })
      queryClient.invalidateQueries({ queryKey: ['profile'] })
    }
  })

  const autoApplyMutation = useMutation({
    mutationFn: async ({ url, jobId }: { url: string; jobId: string }) => {
      // 1. Fetch Auto-Fill data packet immediately from /api/auto-apply/data (fast & resilient)
      const dataRes = await apiFetch(
        `/api/auto-apply/data?url=${encodeURIComponent(url || '')}&job_id=${encodeURIComponent(jobId || '')}`
      )
      if (dataRes.ok) {
        const packet = await dataRes.json()
        return { autofill: packet, ...packet }
      }
      // 2. Fallback to POST /api/applications/auto-apply
      const res = await apiFetch('/api/applications/auto-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, job_id: jobId })
      })
      if (!res.ok) throw new Error('Failed to build auto-fill kit')
      return res.json()
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['applications'] })
      setAutoFillModalData(data)
    },
    onError: (err: any) => {
      console.error('AutoApply mutation error:', err)
      // Still open modal with job data so AutoFillModal can fetch/enrich cleanly
      if (job) {
        setAutoFillModalData(job)
      }
    }
  })

  const handleSyncIdentityFromResume = async () => {
    setIsSyncingResume(true)
    try {
      const res = await apiFetch('/api/profile/sync-from-resume', { method: 'POST' })
      if (res.ok && autoFillModalData) {
        const currentUrl = autoFillModalData?.autofill?.apply_url || ''
        const refreshed = await apiFetch(`/api/auto-apply/data?url=${encodeURIComponent(currentUrl)}&job_id=${jobId}`)
        if (refreshed.ok) {
          const newPacket = await refreshed.json()
          setAutoFillModalData({ ...autoFillModalData, autofill: newPacket })
        }
      }
      queryClient.invalidateQueries({ queryKey: ['profile'] })
    } finally {
      setIsSyncingResume(false)
    }
  }

  const toggleBookmark = () => {
    const nextBm = !job?.is_bookmarked
    queryClient.setQueryData(['job', jobId], (old: any) => (old ? { ...old, is_bookmarked: nextBm } : old))
    queryClient.setQueryData(['jobs'], (old: any) => {
      if (!old) return old
      return old.map((j: any) => (j.id === jobId ? { ...j, is_bookmarked: nextBm } : j))
    })
    updateJobMutation.mutate({ is_bookmarked: nextBm })
  }

  const handleSaveDeadline = () => {
    updateJobMutation.mutate({ deadline: deadlineInput ? new Date(deadlineInput).toISOString() : null })
    setIsEditingDeadline(false)
  }

  const handleWeaveSkillIntoStudio = (skill: string) => {
    setTailorPrompt(`Weave in demonstrated proficiency with ${skill}.`)
    setActiveTab('studio')
  }

  const handleCopyTitle = (title: string) => {
    navigator.clipboard.writeText(title)
    setCopiedResumeTitle(true)
    setTimeout(() => setCopiedResumeTitle(false), 2000)
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans">
        <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-10 flex flex-col gap-6 animate-pulse">
          <div className="h-5 w-40 bg-white/[0.06] rounded-full" />
          <div className="glass p-8 rounded-2xl border border-white/10 flex flex-col md:flex-row justify-between items-start gap-6">
            <div className="space-y-4 flex-1 w-full">
              <div className="h-9 bg-white/[0.07] rounded-xl w-2/3" />
              <div className="h-5 bg-white/[0.05] rounded-full w-1/3" />
              <div className="h-10 bg-white/[0.04] rounded-full w-full" />
            </div>
            <div className="w-24 h-24 bg-white/[0.06] rounded-full shrink-0" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[...Array(6)].map((_, i) => (
              <div key={i} className="glass p-4 rounded-2xl border border-white/10 h-20" />
            ))}
          </div>
        </main>
      </div>
    )
  }

  if (!job) {
    return (
      <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans flex items-center justify-center px-4">
        <div className="glass p-10 rounded-2xl border border-white/10 flex flex-col items-center text-center max-w-md gap-4">
          <div className="w-14 h-14 rounded-2xl bg-white/[0.05] border border-white/10 flex items-center justify-center text-2xl">
            🔍
          </div>
          <h2 className="font-serif text-3xl text-[#F3EFE7]">Job requisition not found.</h2>
          <p className="text-xs text-[#A8A59D] leading-relaxed">
            This job may have been removed or the requisition link has expired.
          </p>
          <Link href="/" className="pill pill-c h-10 px-6 inline-flex items-center text-xs font-semibold">
            Return to Live Feed
          </Link>
        </div>
      </div>
    )
  }

  const analysis = job.job_analyses && job.job_analyses[0]

  if (!analysis) {
    const rawTime = job.fetched_at || ''
    const dateStr = rawTime ? (rawTime.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(rawTime) ? rawTime : `${rawTime}Z`) : new Date().toISOString()
    const fetchedAt = new Date(dateStr).getTime()
    const isTimeout = (Date.now() - fetchedAt) > 3 * 60 * 1000

    if (isTimeout) {
      return (
        <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans flex items-center justify-center px-4">
          <div className="glass p-10 rounded-2xl border border-white/10 flex flex-col items-center text-center max-w-lg gap-4">
            <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-2xl text-amber-300">
              ⏳
            </div>
            <h2 className="font-serif text-3xl text-[#F3EFE7]">Analysis queued or timed out.</h2>
            <p className="text-xs text-[#A8A59D] leading-relaxed">
              The background evaluation worker timed out while parsing this requisition. Click below to run deterministic scoring immediately.
            </p>
            <button
              onClick={() => reanalyzeMutation.mutate()}
              disabled={reanalyzeMutation.isPending}
              className="pill pill-c h-10 px-6 text-xs font-semibold disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${reanalyzeMutation.isPending ? 'animate-spin' : ''}`} />
              <span>{reanalyzeMutation.isPending ? 'Analyzing...' : 'Re-analyze Requisition'}</span>
            </button>
          </div>
        </div>
      )
    }

    return (
      <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans flex items-center justify-center px-4">
        <div className="glass p-12 rounded-2xl border border-white/10 flex flex-col items-center text-center gap-5 max-w-md">
          <div className="relative">
            <div className="w-16 h-16 border-[3px] border-[#2F3DFF]/20 border-t-[#8C97FF] rounded-full animate-spin" />
            <div className="absolute inset-0 flex items-center justify-center text-xl">
              <Sparkles className="w-5 h-5 text-[#8C97FF]" />
            </div>
          </div>
          <div className="space-y-1">
            <h2 className="font-serif text-3xl text-[#F3EFE7]">Synthesizing fit evaluation...</h2>
            <p className="text-xs text-[#A8A59D]">
              Comparing technical requirements, experience eligibility, and company intelligence.
            </p>
          </div>
        </div>
      </div>
    )
  }

  const verdictStyles: Record<string, { bg: string; text: string; border: string; label: string }> = {
    apply: {
      bg: 'bg-emerald-500/15',
      text: 'text-[#5EEAA8]',
      border: 'border-emerald-500/35',
      label: 'Optimal Apply Match'
    },
    stretch: {
      bg: 'bg-amber-500/15',
      text: 'text-amber-300',
      border: 'border-amber-500/35',
      label: 'Growth Stretch Role'
    },
    skip: {
      bg: 'bg-rose-500/15',
      text: 'text-rose-300',
      border: 'border-rose-500/35',
      label: 'Seniority / Pay Skip'
    }
  }

  const vStyle = verdictStyles[analysis.verdict] || {
    bg: 'bg-white/[0.06]',
    text: 'text-[#C9C6BE]',
    border: 'border-white/15',
    label: analysis.verdict?.toUpperCase() || 'EVALUATED'
  }

  const displayScore = typeof job.match_score === 'number' ? job.match_score : (typeof analysis.match_score === 'number' ? analysis.match_score : 0)
  const scoreRingColor = displayScore >= 80 ? '#5EEAA8' : displayScore >= 55 ? '#8C97FF' : '#F59E0B'
  const scoreTextClass = displayScore >= 80 ? 'text-[#5EEAA8]' : displayScore >= 55 ? 'text-[#8C97FF]' : 'text-amber-300'

  const rawApplyUrl = job.effective_apply_url || job.official_apply_url || job.url || ''
  const applyUrl = /^https?:\/\/\S+$/i.test(rawApplyUrl.trim()) ? rawApplyUrl.trim() : ''
  const applySource = getApplySourceLabel(applyUrl, job.source_type || job.source)

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] font-sans antialiased">
      <main className="max-w-[1360px] mx-auto px-4 sm:px-8 py-8 pb-20 flex flex-col gap-6">
        {/* Top Navigation & Actions Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-mono text-[#A8A59D] hover:text-[#F3EFE7] transition-colors group"
          >
            <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
            <span>Back to Live Feed</span>
          </Link>
          <div className="flex items-center gap-2">
            <button
              onClick={() => reanalyzeMutation.mutate()}
              disabled={reanalyzeMutation.isPending}
              className="h-9 px-3.5 rounded-full bg-white/[0.04] border border-white/10 hover:border-white/25 hover:bg-white/[0.08] text-[#C9C6BE] hover:text-[#F3EFE7] transition inline-flex items-center gap-1.5 cursor-pointer text-xs font-medium"
              title="Re-run AI scoring"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${reanalyzeMutation.isPending ? 'animate-spin' : ''}`} />
              <span>Re-score</span>
            </button>
            <button
              onClick={() => {
                if (confirm('Are you sure you want to delete this job from your pipeline?')) {
                  deleteJobMutation.mutate()
                }
              }}
              disabled={deleteJobMutation.isPending}
              className="h-9 px-3.5 rounded-full bg-white/[0.04] border border-white/10 hover:border-rose-500/40 hover:bg-rose-500/10 text-[#C9C6BE] hover:text-rose-300 transition inline-flex items-center gap-1.5 cursor-pointer text-xs font-medium"
              title="Delete requisition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
          </div>
        </div>

        {/* 1. EDITORIAL HERO COMMAND CENTER */}
        {(() => {
          const workMode = getJobWorkMode(job)
          const comp = getJobCompensation(job)
          const release = getJobReleaseInfo(job)
          const isIntern = isJobInternship(job)
          const text = (job.raw_jd || '') + ' ' + (job.role_title || '')
          const m = text.match(/\b(?:cgpa|gpa|pointer)\s*(?:of|>=|:|is|cutoff|minimum)?\s*([6-9](?:\.\d{1,2})?)\b/i) || text.match(/\b([6-9](?:\.\d{1,2})?)\s*(?:\+|and above)?\s*(?:cgpa|gpa|pointer)\b/i)
          const cgpaCutoff = job.min_cgpa || (m ? parseFloat(m[1]) : null)

          return (
            <div className="flex flex-col gap-4">
              <section className="glass rounded-2xl border border-white/10 overflow-hidden relative">
                <div className="p-6 sm:p-8 flex flex-col gap-5 relative z-10">
                  <div className="flex flex-col lg:flex-row items-start justify-between gap-6">
                    <div className="flex items-start gap-5 flex-1 min-w-0">
                      {/* Conic-gradient Match Score Dial */}
                      <div
                        className="shrink-0 w-20 h-20 rounded-full p-[3.5px] flex items-center justify-center shadow-lg"
                        style={{ background: `conic-gradient(${scoreRingColor} ${Math.max(6, displayScore)}%, rgba(255,255,255,0.12) 0)` }}
                      >
                        <div className="w-full h-full rounded-full bg-[#0A0B0F] flex flex-col items-center justify-center">
                          <span className="font-serif text-3xl leading-none text-[#F3EFE7]">{displayScore}</span>
                          <span className="font-mono text-[9px] uppercase tracking-widest text-[#A8A59D] mt-0.5">Fit</span>
                        </div>
                      </div>

                      <div className="flex-1 min-w-0 flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-[#8C97FF]">
                            / Full Analysis Studio
                          </span>
                          <span className={`font-mono text-[10px] uppercase tracking-wider px-2.5 py-0.5 rounded-full border font-semibold ${vStyle.bg} ${vStyle.text} ${vStyle.border}`}>
                            {analysis.verdict}
                          </span>
                          <span className="font-mono text-[10px] px-2.5 py-0.5 rounded-full bg-white/[0.04] border border-white/10 text-[#C9C6BE]">
                            {applySource.label}
                          </span>
                        </div>

                        <h1 className="font-serif text-3xl sm:text-4xl lg:text-[42px] leading-[1.08] text-[#F3EFE7]">
                          {cleanTitle(job.role_title)}
                        </h1>

                        {/* Company Subtitle & Quick Controls */}
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#C9C6BE] pt-0.5">
                          <button
                            type="button"
                            onClick={() => setDeepDiveOpen(true)}
                            className="inline-flex items-center gap-1.5 font-medium text-[#F3EFE7] hover:text-[#8C97FF] transition cursor-pointer"
                          >
                            <span className={`w-5 h-5 rounded-md bg-gradient-to-br ${getCompanyMonogramGradient(job.company)} border inline-flex items-center justify-center text-[9px] font-mono font-bold`}>
                              {getCompanyMonogram(job.company)}
                            </span>
                            <span>{job.company}</span>
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-[#2F3DFF]/15 border border-[#2F3DFF]/30 text-[#C9CCFF]">
                              Intel ↗
                            </span>
                          </button>

                          {job.cooldown_policy && (
                            <button
                              type="button"
                              onClick={() => setDeepDiveOpen(true)}
                              className="px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-mono inline-flex items-center gap-1 hover:bg-amber-500/25 transition cursor-pointer"
                              title={job.cooldown_policy.description}
                            >
                              <Clock className="w-2.5 h-2.5" /> {job.cooldown_policy.cooldown_days}d Cooldown
                            </button>
                          )}

                          <button
                            onClick={() => dreamCompanyMutation.mutate(job.company)}
                            disabled={dreamCompanyMutation.isPending}
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono transition inline-flex items-center gap-1 border cursor-pointer ${
                              isDreamCompany
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                : 'bg-white/[0.04] text-[#A8A59D] hover:text-[#F3EFE7] border-white/10'
                            }`}
                          >
                            <Target className="w-2.5 h-2.5" />
                            <span>{isDreamCompany ? 'Dream Company' : '+ Dream Target'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => (isViewed(jobId) ? markAsUnviewed(jobId) : markAsViewed(jobId))}
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono border inline-flex items-center gap-1 transition cursor-pointer ${
                              !isViewed(jobId)
                                ? 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300'
                                : 'bg-white/[0.04] border-white/10 text-[#A8A59D]'
                            }`}
                          >
                            {!isViewed(jobId) ? <EyeOff className="w-2.5 h-2.5" /> : <Eye className="w-2.5 h-2.5 text-[#5EEAA8]" />}
                            <span>{!isViewed(jobId) ? 'Unreviewed' : 'Looked At'}</span>
                          </button>

                          <button
                            onClick={toggleBookmark}
                            className="p-1.5 rounded-full bg-white/[0.04] border border-white/10 text-[#A8A59D] hover:text-amber-300 hover:border-amber-500/30 transition cursor-pointer"
                            title={job.is_bookmarked ? 'Bookmarked Role' : 'Bookmark Role'}
                          >
                            <Star className={`w-3.5 h-3.5 ${job.is_bookmarked ? 'fill-amber-400 text-amber-400' : ''}`} />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Top Action Launchpad */}
                    <div className="flex items-center gap-2 shrink-0 flex-wrap w-full lg:w-auto pt-4 lg:pt-0 border-t lg:border-t-0 border-white/10">
                      <button
                        type="button"
                        onClick={() => autoApplyMutation.mutate({ url: applyUrl || '', jobId: job.id })}
                        disabled={autoApplyMutation.isPending}
                        className="pill pill-c h-10 px-5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Zap className="w-3.5 h-3.5 fill-white" />
                        <span>{autoApplyMutation.isPending ? 'Preparing...' : '1-Click Auto-Fill'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setOutreachOpen(true)}
                        className="h-10 px-4 rounded-full border border-[#8C97FF]/35 bg-[#8C97FF]/10 hover:bg-[#8C97FF]/20 text-[#C9CCFF] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>Get Referral</span>
                      </button>

                      {applyUrl && <CareersPortalExplorer job={job} />}

                      {/* Track Status Dropdown */}
                      <div className="relative">
                        <button
                          onClick={() => setTrackingDropdownOpen(!trackingDropdownOpen)}
                          disabled={trackMutation.isPending}
                          className={`h-10 px-4 rounded-full border text-xs font-medium transition inline-flex items-center gap-1.5 cursor-pointer ${
                            currentApplication
                              ? 'bg-emerald-500/15 text-[#5EEAA8] border-emerald-500/35'
                              : 'bg-white/[0.05] hover:bg-white/[0.1] text-[#F3EFE7] border-white/15'
                          }`}
                          title="Track Application Status"
                        >
                          <ListTodo className={`w-3.5 h-3.5 ${currentApplication ? 'text-[#5EEAA8]' : 'text-[#8C97FF]'}`} />
                          <span className="capitalize">{trackMutation.isPending ? 'Saving...' : currentApplication ? currentApplication.status : 'Track'}</span>
                          <ChevronDown className="w-3 h-3 opacity-70" />
                        </button>

                        {trackingDropdownOpen && (
                          <div className="absolute right-0 top-full mt-2 w-52 bg-[#0B0C10] border border-white/15 rounded-2xl shadow-2xl p-1.5 z-50 space-y-1">
                            <div className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] px-2.5 py-1">
                              Set Pipeline Status
                            </div>
                            {[
                              { id: 'saved', label: 'Wishlist / Saved' },
                              { id: 'applied', label: 'Applied' },
                              { id: 'interviewing', label: 'Interviewing' },
                              { id: 'offer', label: 'Offer Received' },
                            ].map((st) => (
                              <button
                                key={st.id}
                                onClick={() => trackMutation.mutate({ jobData: job, status: st.id })}
                                className={`w-full text-left px-3 py-2 rounded-xl text-xs font-medium transition flex items-center justify-between cursor-pointer ${
                                  currentApplication?.status === st.id
                                    ? 'bg-[#2F3DFF]/25 text-[#F3EFE7] font-semibold'
                                    : 'text-[#C9C6BE] hover:bg-white/[0.06] hover:text-[#F3EFE7]'
                                }`}
                              >
                                <span>{st.label}</span>
                                {currentApplication?.status === st.id ? (
                                  <Check className="w-3.5 h-3.5 text-[#5EEAA8]" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-[#A8A59D]" />
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Upfront Vital Factors Strip */}
                  <div className="flex flex-wrap items-center gap-2 pt-4 border-t border-white/[0.08] text-xs">
                    <span className="h-7 px-3 rounded-full text-[11px] font-medium bg-white/[0.04] border border-white/10 text-[#D8D4CA] inline-flex items-center gap-1.5">
                      {workMode.type === 'remote' ? <Globe className="w-3 h-3 text-[#5EEAA8]" /> : workMode.type === 'hybrid' ? <Laptop className="w-3 h-3 text-[#8C97FF]" /> : <Building2 className="w-3 h-3 text-[#A8A59D]" />}
                      <span>{workMode.label} · {workMode.sublabel}</span>
                    </span>

                    <span className="h-7 px-3 rounded-full text-[11px] font-medium bg-white/[0.04] border border-white/10 text-[#D8D4CA] inline-flex items-center gap-1.5 cursor-help" title={`${comp.note} (Base condition: ₹600,000 INR lower threshold)`}>
                      <IndianRupee className="w-3 h-3 text-[#5EEAA8]" />
                      <span>{comp.display}</span>
                    </span>

                    <span className="h-7 px-3 rounded-full text-[11px] font-medium bg-white/[0.04] border border-white/10 text-[#D8D4CA] inline-flex items-center gap-1.5 cursor-help" title={release.applyFactor}>
                      {release.isFresh ? <Zap className="w-3 h-3 text-[#5EEAA8]" /> : <Calendar className="w-3 h-3 text-[#A8A59D]" />}
                      <span>{release.label}</span>
                    </span>

                    <span className="h-7 px-3 rounded-full text-[11px] bg-white/[0.04] border border-white/10 text-[#D8D4CA] inline-flex items-center gap-1.5">
                      <MapPin className="w-3 h-3 text-[#8C97FF]" />
                      <span>{job.location || 'India Tech Hub'}</span>
                    </span>

                    <span className="h-7 px-3 rounded-full text-[11px] bg-white/[0.04] border border-white/10 text-[#D8D4CA] inline-flex items-center">
                      {cgpaCutoff ? `Min ${cgpaCutoff} CGPA` : 'No CGPA Cutoff'}
                    </span>

                    <span className="h-7 px-3 rounded-full text-[11px] bg-white/[0.04] border border-white/10 text-[#D8D4CA] inline-flex items-center">
                      {isIntern ? 'Internship / Trainee' : formatSeniority(job.seniority_required)}
                    </span>

                    <div className="h-7 px-3 rounded-full bg-white/[0.04] border border-white/10 inline-flex items-center gap-1.5 text-[11px] text-[#D8D4CA] relative">
                      <Clock className="w-3 h-3 text-[#A8A59D]" />
                      <span>{formatDeadlineDate(job.deadline)}</span>
                      <button
                        onClick={() => {
                          setDeadlineInput(job.deadline ? job.deadline.split('T')[0] : '')
                          setIsEditingDeadline(!isEditingDeadline)
                        }}
                        className="text-[10px] font-mono text-[#8C97FF] hover:text-[#C9CCFF] ml-1 underline cursor-pointer"
                      >
                        {job.deadline ? 'Edit' : '+ Set'}
                      </button>
                      {isEditingDeadline && (
                        <div className="absolute top-full left-0 mt-2 p-3 bg-[#0B0C10] border border-white/15 rounded-2xl shadow-2xl z-50 flex items-center gap-2">
                          <input
                            type="date"
                            value={deadlineInput}
                            onChange={(e) => setDeadlineInput(e.target.value)}
                            className="bg-white/[0.04] border border-white/15 rounded-lg px-2.5 py-1 text-xs text-[#F3EFE7] focus:outline-none focus:border-[#8C97FF]"
                          />
                          <button
                            onClick={handleSaveDeadline}
                            className="px-3 py-1 rounded-full bg-[#2F3DFF] hover:bg-[#3D4CFF] text-white text-xs font-semibold cursor-pointer"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setIsEditingDeadline(false)}
                            className="text-[#A8A59D] hover:text-[#F3EFE7] p-1 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Experience Eligibility Warning Strip (for clamped Senior / 3+ YoE roles) */}
                {job.entry_level_eligible === false && (
                  <div className="border-t border-rose-500/25 bg-rose-500/10 px-6 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
                      <span>
                        <strong className="font-semibold">Not Entry-Level Eligible:</strong>{' '}
                        {job.eligibility_reason || 'Role requires more experience than 0–2 years.'} Score clamped to ≤ 25 (Skip).
                      </span>
                    </div>
                  </div>
                )}

                {/* Company Cooldown Callout Strip if Applicable */}
                {job.cooldown_policy && (
                  <div className="border-t border-amber-500/25 bg-amber-500/10 px-6 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 text-amber-200">
                      <Clock className="w-4 h-4 shrink-0 text-amber-300" />
                      <span className="font-medium">
                        {job.cooldown_policy.company_name} enforces a {job.cooldown_policy.cooldown_days}-day reapplication cooldown.
                      </span>
                      <span className="hidden sm:inline text-[#C9C6BE]">
                        {job.cooldown_policy.recommendation}
                      </span>
                    </div>
                    <button
                      onClick={() => setDeepDiveOpen(true)}
                      className="text-amber-300 hover:text-amber-200 font-mono text-[11px] shrink-0 underline cursor-pointer"
                    >
                      Policy Details →
                    </button>
                  </div>
                )}
              </section>

              {/* 2. SIX-FACTOR VITAL METRIC GRID */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="glass p-4 rounded-2xl border border-white/10">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] block">Match Score</span>
                  <span className={`font-serif text-3xl leading-tight mt-0.5 block ${scoreTextClass}`}>{displayScore}%</span>
                  <span className="text-[11px] text-[#A8A59D] block truncate">{vStyle.label}</span>
                </div>

                <div className="glass p-4 rounded-2xl border border-white/10">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] block">Work Mode</span>
                  <span className="text-sm font-medium text-[#F3EFE7] mt-2 flex items-center gap-1.5 truncate">
                    {workMode.type === 'remote' ? <Globe className="w-3.5 h-3.5 text-[#5EEAA8] shrink-0" /> : workMode.type === 'hybrid' ? <Laptop className="w-3.5 h-3.5 text-[#8C97FF] shrink-0" /> : <Building2 className="w-3.5 h-3.5 text-[#A8A59D] shrink-0" />}
                    <span>{workMode.label}</span>
                  </span>
                  <span className="text-[11px] text-[#A8A59D] block truncate mt-0.5">{workMode.sublabel}</span>
                </div>

                <div className="glass p-4 rounded-2xl border border-white/10">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] block">Compensation</span>
                  <span className={`text-sm font-mono font-semibold mt-2 block truncate ${comp.status === 'above_floor' || comp.status === 'meets_floor' ? 'text-[#5EEAA8]' : 'text-[#F3EFE7]'}`}>
                    {comp.display}
                  </span>
                  <span className="text-[11px] text-[#A8A59D] block truncate mt-0.5" title={comp.note}>{comp.note}</span>
                </div>

                <div className="glass p-4 rounded-2xl border border-white/10">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] block">Recency</span>
                  <span className={`text-sm font-medium mt-2 flex items-center gap-1.5 truncate ${release.isFresh ? 'text-[#5EEAA8]' : 'text-[#F3EFE7]'}`}>
                    {release.isFresh ? <Zap className="w-3.5 h-3.5 shrink-0" /> : <Calendar className="w-3.5 h-3.5 text-[#A8A59D] shrink-0" />}
                    <span>{release.shortLabel}</span>
                  </span>
                  <span className="text-[11px] text-[#A8A59D] block truncate mt-0.5">
                    {release.isFresh ? 'High response window' : 'Active requisition'}
                  </span>
                </div>

                <div className="glass p-4 rounded-2xl border border-white/10">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] block">Role Track</span>
                  <span className="text-sm font-medium text-[#F3EFE7] mt-2 block truncate">
                    {isIntern ? 'Internship' : formatSeniority(job.seniority_required)}
                  </span>
                  <span className="text-[11px] text-[#A8A59D] block truncate mt-0.5">
                    {typeof job.min_years_experience === 'number' && job.min_years_experience > 0 ? `${job.min_years_experience}+ yr required` : '0–2 yr friendly'}
                  </span>
                </div>

                <div className="glass p-4 rounded-2xl border border-white/10">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] block">Cutoff</span>
                  <span className="text-sm font-mono font-semibold text-amber-300 mt-2 block truncate">
                    {cgpaCutoff ? `Min ${cgpaCutoff} CGPA` : 'No Cutoff'}
                  </span>
                  <span className="text-[11px] text-[#A8A59D] block truncate mt-0.5">Academic eligibility</span>
                </div>
              </div>
            </div>
          )
        })()}

        {/* 3. SEGMENTED WORKSPACE TAB BAR */}
        <div className="flex items-center gap-1 bg-white/[0.04] p-1.5 rounded-full border border-white/10 overflow-x-auto no-scrollbar w-fit max-w-full">
          {analysis.recommended_resume_title && (
            <button
              onClick={() => handleTabChange('resume-target')}
              className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition shrink-0 cursor-pointer ${
                activeTab === 'resume-target'
                  ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold'
                  : 'text-[#C9C6BE] hover:text-[#F3EFE7]'
              }`}
              title={`Recommended Resume: ${analysis.recommended_resume_title}`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Recommended Resume</span>
            </button>
          )}

          <button
            onClick={() => handleTabChange('analysis')}
            className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition shrink-0 cursor-pointer ${
              activeTab === 'analysis'
                ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold'
                : 'text-[#C9C6BE] hover:text-[#F3EFE7]'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Analysis &amp; Intel</span>
          </button>

          <button
            onClick={() => handleTabChange('studio')}
            className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition shrink-0 cursor-pointer ${
              activeTab === 'studio'
                ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold'
                : 'text-[#C9C6BE] hover:text-[#F3EFE7]'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Tailoring Studio</span>
            {analysis.missing_keywords && analysis.missing_keywords.length > 0 && (
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded-full ${
                activeTab === 'studio'
                  ? 'bg-[#0A0A0C]/15 text-[#0A0A0C]'
                  : 'bg-amber-500/20 text-amber-300'
              }`}>
                {analysis.missing_keywords.length}
              </span>
            )}
          </button>

          <button
            onClick={() => handleTabChange('coach')}
            className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition shrink-0 cursor-pointer ${
              activeTab === 'coach'
                ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold'
                : 'text-[#C9C6BE] hover:text-[#F3EFE7]'
            }`}
          >
            <Bot className="w-3.5 h-3.5" />
            <span>Interview Coach</span>
          </button>

          <button
            onClick={() => handleTabChange('description')}
            className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition shrink-0 cursor-pointer ${
              activeTab === 'description'
                ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold'
                : 'text-[#C9C6BE] hover:text-[#F3EFE7]'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Job Description</span>
          </button>
        </div>

        {/* 4. TAB PANELS */}

        {/* TAB 1: ROLE ANALYSIS & COMPANY INTEL */}
        {activeTab === 'analysis' && (
          <div className="flex flex-col gap-5 animate-in fade-in duration-300">
            {/* Executive Reasoning Card */}
            {(job.reasoning || analysis.reasoning) && (
              <div className="glass p-6 rounded-2xl border border-white/10 space-y-2">
                <span className="font-mono text-[10px] uppercase tracking-wider text-[#8C97FF] block">
                  / Scoring Verdict Summary
                </span>
                <p className="text-sm text-[#D8D4CA] leading-relaxed">
                  {cleanReasoning(job.reasoning || analysis.reasoning)}
                </p>
              </div>
            )}

            {/* Matched vs Missing Skills Matrix */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="glass p-6 rounded-2xl border border-white/10 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#5EEAA8] flex items-center gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Matched From Your Resume
                  </h3>
                  <span className="font-mono text-[10px] text-[#A8A59D]">
                    {analysis.matched_keywords?.length || 0} skills
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  {analysis.matched_keywords?.map((kw: string) => (
                    <span
                      key={kw}
                      className="px-3 py-1 bg-emerald-500/10 text-[#5EEAA8] border border-emerald-500/30 rounded-full text-xs font-mono inline-flex items-center gap-1.5"
                    >
                      <Check className="w-3 h-3" />
                      {kw}
                    </span>
                  ))}
                  {!analysis.matched_keywords?.length && (
                    <span className="text-xs text-[#A8A59D] italic">No direct keyword overlap identified.</span>
                  )}
                </div>
              </div>

              <div className="glass p-6 rounded-2xl border border-white/10 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-amber-300 flex items-center gap-2">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Gaps To Address
                  </h3>
                  <span className="font-mono text-[10px] text-[#A8A59D]">Click to tailor</span>
                </div>

                <div className="flex flex-wrap gap-2">
                  {analysis.missing_keywords?.map((kw: string) => (
                    <button
                      key={kw}
                      onClick={() => handleWeaveSkillIntoStudio(kw)}
                      className="px-3 py-1 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 hover:border-amber-500/50 rounded-full text-xs font-mono inline-flex items-center gap-1.5 transition cursor-pointer group"
                      title="Switch to Tailoring Studio and weave into prompt"
                    >
                      <span>{kw}</span>
                      <Sparkles className="w-3 h-3 group-hover:scale-110 transition-transform" />
                    </button>
                  ))}
                  {!analysis.missing_keywords?.length && (
                    <div className="text-xs text-[#5EEAA8] flex items-center gap-1.5 bg-emerald-500/10 p-3 rounded-xl border border-emerald-500/25 w-full">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>No missing technical requirements detected.</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Company Intelligence Grid */}
            {analysis.company_info ? (
              <div className="glass p-6 sm:p-8 rounded-2xl border border-white/10 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
                  <div className="flex items-center gap-2.5">
                    <Building2 className="w-4 h-4 text-[#8C97FF]" />
                    <h3 className="font-serif text-2xl text-[#F3EFE7]">
                      Company intelligence · <i className="italic text-[#A9A59C]">{job.company}</i>
                    </h3>
                  </div>
                  {analysis.company_info.overall_sentiment && (
                    <span className="font-mono text-[11px] px-3 py-1 bg-white/[0.05] text-[#D8D4CA] rounded-full border border-white/10">
                      Sentiment: {analysis.company_info.overall_sentiment}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="p-4 bg-[#0A0B0F] rounded-2xl border border-white/[0.08] space-y-1.5">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] flex items-center gap-1.5">
                      <Users className="w-3 h-3 text-[#8C97FF]" />
                      Work Culture
                    </span>
                    <p className="text-xs text-[#C9C6BE] leading-relaxed">
                      {analysis.company_info.work_culture || 'Engineering-driven culture with structured project cycles.'}
                    </p>
                  </div>

                  <div className="p-4 bg-[#0A0B0F] rounded-2xl border border-white/[0.08] space-y-1.5">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] flex items-center gap-1.5">
                      <Scale className="w-3 h-3 text-sky-300" />
                      Work / Life Balance
                    </span>
                    <p className="text-xs text-[#C9C6BE] leading-relaxed">
                      {analysis.company_info.work_life_balance || 'Competitive pace aligned with high-growth technology expectations.'}
                    </p>
                  </div>

                  <div className="p-4 bg-[#0A0B0F] rounded-2xl border border-white/[0.08] space-y-1.5">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] flex items-center gap-1.5">
                      <Banknote className="w-3 h-3 text-[#5EEAA8]" />
                      Comp Estimates
                    </span>
                    <p className="text-xs text-[#C9C6BE] leading-relaxed">
                      {analysis.company_info.compensation_estimates || 'Market-competitive base pay plus stock equity bands.'}
                    </p>
                  </div>

                  <div className="p-4 bg-[#0A0B0F] rounded-2xl border border-white/[0.08] space-y-1.5">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] flex items-center gap-1.5">
                      <Award className="w-3 h-3 text-amber-300" />
                      Perks &amp; Benefits
                    </span>
                    <p className="text-xs text-[#C9C6BE] leading-relaxed">
                      {analysis.company_info.perks || 'Comprehensive healthcare, wellness allowances, and learning stipend.'}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="glass p-8 rounded-2xl border border-white/10 text-center text-xs text-[#A8A59D]">
                Company intelligence will populate on next automatic pipeline sync.
              </div>
            )}
          </div>
        )}

        {/* TAB 2: TAILORING STUDIO */}
        {activeTab === 'studio' && (
          <div className="animate-in fade-in duration-300">
            <TailoringStudio
              jobId={jobId}
              missingKeywords={analysis.missing_keywords || []}
              companyName={job.company}
              roleTitle={job.role_title}
              initialPrompt={tailorPrompt}
            />
          </div>
        )}

        {/* TAB 3: AI COPILOT COACH */}
        {activeTab === 'coach' && (
          <div className="glass p-6 sm:p-8 rounded-2xl border border-white/10 space-y-5 animate-in fade-in duration-300">
            <div>
              <span className="font-mono text-[10px] uppercase tracking-wider text-[#8C97FF]">/ Interview Preparation</span>
              <h3 className="font-serif text-2xl sm:text-3xl text-[#F3EFE7] mt-1">
                Strategic coach · <i className="italic text-[#A9A59C]">{job.company}</i>
              </h3>
              <p className="text-xs text-[#A8A59D] mt-1">
                Simulate technical rounds, prepare system design arguments, and ask questions specific to this role.
              </p>
            </div>

            <div className="rounded-2xl overflow-hidden border border-white/10">
              <CopilotCoach jobId={jobId} inline={true} />
            </div>
          </div>
        )}

        {/* TAB 4: RAW JOB DESCRIPTION */}
        {activeTab === 'description' && (
          <div className="glass p-6 sm:p-8 rounded-2xl border border-white/10 space-y-5 animate-in fade-in duration-300">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-white/[0.08] pb-4">
              <div>
                <h3 className="font-serif text-2xl text-[#F3EFE7] flex items-center gap-2">
                  Original job requisition
                </h3>
                <p className="text-xs text-[#A8A59D] mt-0.5">Directly parsed from the posting source</p>
              </div>

              <div className="flex items-center gap-2.5 w-full sm:w-auto">
                <label className="flex items-center gap-2 h-9 px-3.5 flex-1 sm:w-64 rounded-full bg-white/[0.04] border border-white/10 focus-within:border-[#8C97FF] transition">
                  <Search className="w-3.5 h-3.5 text-[#A8A59D] shrink-0" />
                  <input
                    type="text"
                    placeholder="Filter keywords in JD..."
                    value={jdSearchQuery}
                    onChange={(e) => setJdSearchQuery(e.target.value)}
                    className="w-full bg-transparent text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] outline-none"
                  />
                </label>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(job.raw_jd || '')
                    setCopiedJd(true)
                    setTimeout(() => setCopiedJd(false), 2000)
                  }}
                  className={`h-9 px-4 rounded-full text-xs font-medium transition inline-flex items-center gap-1.5 shrink-0 border cursor-pointer ${
                    copiedJd
                      ? 'bg-emerald-500/15 text-[#5EEAA8] border-emerald-500/35'
                      : 'bg-white/[0.05] hover:bg-white/[0.1] text-[#F3EFE7] border-white/15'
                  }`}
                >
                  {copiedJd ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedJd ? 'Copied' : 'Copy JD'}</span>
                </button>
              </div>
            </div>

            <div className="bg-[#0A0B0F] border border-white/[0.08] rounded-2xl p-6 text-xs text-[#D8D4CA] leading-relaxed font-mono whitespace-pre-wrap max-h-[540px] overflow-y-auto custom-scrollbar">
              {job.raw_jd ? (
                jdSearchQuery ? (
                  job.raw_jd.split('\n').filter((l: string) => l.toLowerCase().includes(jdSearchQuery.toLowerCase())).join('\n') || 'No matching lines found.'
                ) : (
                  job.raw_jd
                )
              ) : (
                <span className="text-[#A8A59D] italic">No raw job description available for this requisition.</span>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: RECOMMENDED RESUME TO APPLY FROM */}
        {activeTab === 'resume-target' && analysis.recommended_resume_title && (
          <div className="glass p-6 sm:p-8 rounded-2xl border border-white/10 space-y-6 animate-in fade-in duration-300">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-white/[0.08] pb-5">
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <span className="font-mono text-[10px] uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-[#5EEAA8] border border-emerald-500/35">
                    Targeted Submission Variant
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#2F3DFF]/15 text-[#C9CCFF] border border-[#2F3DFF]/35">
                    {displayScore}% Fit
                  </span>
                </div>
                <h3 className="font-serif text-3xl text-[#F3EFE7]">
                  Recommended resume for <i className="italic text-[#A9A59C]">{job.company}</i>
                </h3>
                <p className="text-xs text-[#A8A59D] mt-1">
                  Use this specific resume version when submitting your application.
                </p>
              </div>

              <div className="flex items-center gap-2.5 w-full sm:w-auto">
                <button
                  onClick={() => handleCopyTitle(analysis.recommended_resume_title)}
                  className="pill pill-c h-10 px-5 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {copiedResumeTitle ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedResumeTitle ? 'Copied' : 'Copy Title'}</span>
                </button>

                {applyUrl && (
                  <a
                    href={applyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-10 px-4 rounded-full bg-white/[0.05] hover:bg-white/[0.1] text-[#F3EFE7] text-xs font-medium inline-flex items-center justify-center gap-1.5 border border-white/15"
                  >
                    <span>Open Portal</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="md:col-span-2 p-6 bg-[#0A0B0F] rounded-2xl border border-white/[0.08] space-y-4">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] flex items-center gap-2">
                  <FileText className="w-3.5 h-3.5 text-[#8C97FF]" />
                  Selected Resume Identity
                </div>
                <div className="font-serif text-2xl text-[#F3EFE7]">
                  {analysis.recommended_resume_title}
                </div>
                <p className="text-xs text-[#C9C6BE] leading-relaxed">
                  Matched because its core skills overlap with {analysis.matched_keywords?.length || 'core'} technical proficiencies required by {job.company} for {job.role_title}.
                </p>

                <div className="pt-3 border-t border-white/[0.06] flex flex-wrap gap-2">
                  {analysis.matched_keywords?.map((kw: string) => (
                    <span key={kw} className="px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-[#5EEAA8] border border-emerald-500/30 text-[11px] font-mono inline-flex items-center gap-1">
                      <Check className="w-3 h-3" /> {kw}
                    </span>
                  ))}
                </div>
              </div>

              <div className="p-6 bg-[#0A0B0F] rounded-2xl border border-white/[0.08] space-y-4 flex flex-col justify-between">
                <div>
                  <h4 className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] mb-3 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#8C97FF]" />
                    Pre-Submission Steps
                  </h4>
                  <ul className="text-xs text-[#C9C6BE] space-y-3">
                    <li className="flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#2F3DFF]/20 text-[#C9CCFF] font-mono flex items-center justify-center text-[10px] font-semibold shrink-0 mt-0.5">1</span>
                      <span>Verify your PDF in the <Link href="/resumes" className="text-[#8C97FF] underline">Resumes tab</Link>.</span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#2F3DFF]/20 text-[#C9CCFF] font-mono flex items-center justify-center text-[10px] font-semibold shrink-0 mt-0.5">2</span>
                      <span>Open <button onClick={() => setActiveTab('studio')} className="text-[#8C97FF] underline cursor-pointer">Tailoring Studio</button> to export a single-page DOCX.</span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#2F3DFF]/20 text-[#C9CCFF] font-mono flex items-center justify-center text-[10px] font-semibold shrink-0 mt-0.5">3</span>
                      <span>Apply on {job.company}&apos;s portal and mark as <strong className="text-[#F3EFE7]">Applied</strong>.</span>
                    </li>
                  </ul>
                </div>

                <Link
                  href="/resumes"
                  className="w-full h-9 rounded-full bg-white/[0.05] hover:bg-white/[0.1] text-[#F3EFE7] text-xs font-medium transition inline-flex items-center justify-center border border-white/15"
                >
                  Manage All Resumes →
                </Link>
              </div>
            </div>
          </div>
        )}

        {/* Copilot Auto-Fill Launchpad Modal */}
        <AutoFillModal
          isOpen={Boolean(autoFillModalData)}
          onClose={() => setAutoFillModalData(null)}
          data={autoFillModalData}
          onSyncFromResume={handleSyncIdentityFromResume}
          isSyncingResume={isSyncingResume}
          onMarkApplied={() => {
            trackMutation.mutate({ jobData: job, status: 'applied' })
            setAutoFillModalData(null)
          }}
        />

        {/* High-Intelligence Executive Company Deep Dive Modal */}
        <CompanyDeepDiveModal
          companyName={job?.company}
          isOpen={deepDiveOpen}
          onClose={() => setDeepDiveOpen(false)}
        />

        {/* Referral & Founder Outreach Modal */}
        <OutreachModal isOpen={outreachOpen} job={job} onClose={() => setOutreachOpen(false)} />
      </main>
    </div>
  )
}
