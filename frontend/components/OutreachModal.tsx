'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { X, Users, Copy, Check, Mail, ExternalLink, Send, Sparkles, RefreshCw } from 'lucide-react'
import { useApiClient } from '@/lib/useApiClient'

interface OutreachModalProps {
  isOpen: boolean
  onClose: () => void
  job: {
    id?: string
    company?: string
    role_title?: string
    url?: string
    official_apply_url?: string
    effective_apply_url?: string
    matched_skills?: string[]
    founder_email?: string
  } | null
}

export default function OutreachModal({ isOpen, onClose, job }: OutreachModalProps) {
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient()
  const [activeTab, setActiveTab] = useState<'dm' | 'alumni' | 'email'>('dm')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const company = job?.company || ''
  const roleTitle = job?.role_title || ''
  const applyUrl = job?.effective_apply_url || job?.official_apply_url || job?.url || ''

  const { data: kit, isFetching } = useQuery({
    queryKey: ['outreach_kit', job?.id, company, roleTitle],
    enabled: isOpen && !!job && isLoaded && !!isSignedIn && Boolean(company && roleTitle),
    staleTime: 60_000,
    queryFn: async () => {
      const res = await apiFetch('/api/outreach/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_id: job?.id || null,
          company,
          role_title: roleTitle,
          apply_url: applyUrl,
          matched_skills: job?.matched_skills || [],
          founder_email: job?.founder_email || '',
        }),
      })
      if (!res.ok) throw new Error('Failed to generate outreach kit')
      return res.json()
    },
  })

  if (!isOpen || !job) return null

  const copyText = (key: string, text?: string) => {
    if (!text) return
    navigator.clipboard?.writeText(text).catch(() => {})
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  const mailtoHref = kit?.cold_email
    ? `mailto:${encodeURIComponent(kit.cold_email.to || '')}?subject=${encodeURIComponent(kit.cold_email.subject || '')}&body=${encodeURIComponent(kit.cold_email.body || '')}`
    : ''

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="bg-[#0A0B0F] border border-white/15 rounded-2xl max-w-xl w-full max-h-[90vh] overflow-hidden shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#5EEAA8] inline-flex items-center gap-1">
              <Users className="w-3 h-3" />
              Referral & Founder Outreach Kit
            </span>
            <h2 className="font-serif text-2xl text-[#F3EFE7] truncate mt-0.5">
              {roleTitle || 'Role'} <span className="text-[#A8A59D]">at</span> {company || 'Company'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full bg-white/5 hover:bg-white/10 text-[#C9C6BE] border border-white/10 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* LinkedIn People Quick Launchers */}
        <div className="px-6 py-4 border-b border-white/10 bg-white/[0.02] space-y-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] block">
            1-Click LinkedIn People Search
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {[
              { label: 'Find Alumni', href: kit?.linkedin_searches?.alumni_search, icon: Users },
              { label: 'Hiring Managers', href: kit?.linkedin_searches?.hiring_manager_search, icon: Sparkles },
              { label: 'Recruiters', href: kit?.linkedin_searches?.recruiter_search, icon: Send },
            ].map((item) => {
              const Icon = item.icon
              return (
                <a
                  key={item.label}
                  href={item.href || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`h-9 px-3 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] hover:border-[#8C97FF]/50 text-xs text-[#F3EFE7] flex items-center justify-between gap-1.5 transition ${
                    !item.href ? 'opacity-50 pointer-events-none' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <Icon className="w-3.5 h-3.5 text-[#8C97FF] shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <ExternalLink className="w-3 h-3 text-[#A8A59D] shrink-0" />
                </a>
              )
            })}
          </div>
        </div>

        {/* Tabs */}
        <div className="px-6 border-b border-white/10 flex items-center gap-4">
          {[
            { id: 'dm', label: 'Referral DM' },
            { id: 'alumni', label: 'Alumni Note (<280)' },
            { id: 'email', label: 'Cold Email' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as any)}
              className={`py-2.5 text-xs font-medium border-b-2 transition cursor-pointer ${
                activeTab === t.id ? 'border-[#8C97FF] text-[#F3EFE7]' : 'border-transparent text-[#A8A59D] hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 overflow-y-auto">
          {isFetching && !kit ? (
            <div className="py-8 text-center text-xs text-[#A8A59D] flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin text-[#8C97FF]" />
              <span>Drafting grounded outreach messages...</span>
            </div>
          ) : !kit ? (
            <div className="py-6 text-center text-xs text-[#A8A59D]">
              Sign in and open a job with a valid company and title to generate outreach drafts.
            </div>
          ) : (
            <>
              {activeTab === 'dm' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#C9CCFF]">3-Line LinkedIn Referral DM</span>
                    <button
                      type="button"
                      onClick={() => copyText('dm', kit.referral_dm)}
                      className="h-7 px-3 rounded-full bg-[#8C97FF]/15 border border-[#8C97FF]/35 text-[#C9CCFF] text-xs inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === 'dm' ? <Check className="w-3 h-3 text-[#5EEAA8]" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'dm' ? 'Copied' : 'Copy DM'}</span>
                    </button>
                  </div>
                  <pre className="p-4 rounded-xl bg-white/[0.03] border border-white/10 text-xs text-[#E7E4DC] leading-relaxed whitespace-pre-wrap font-sans">
                    {kit.referral_dm}
                  </pre>
                </div>
              )}

              {activeTab === 'alumni' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#5EEAA8]">
                      Connection Note ({kit.alumni_note?.length || 0}/280 chars)
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText('alumni', kit.alumni_note)}
                      className="h-7 px-3 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[#5EEAA8] text-xs inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === 'alumni' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'alumni' ? 'Copied' : 'Copy Note'}</span>
                    </button>
                  </div>
                  <pre className="p-4 rounded-xl bg-white/[0.03] border border-white/10 text-xs text-[#E7E4DC] leading-relaxed whitespace-pre-wrap font-sans">
                    {kit.alumni_note}
                  </pre>
                </div>
              )}

              {activeTab === 'email' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-medium text-amber-300">
                      {kit.cold_email?.to ? `To: ${kit.cold_email.to}` : 'Founder / Hiring Manager Email'}
                    </span>
                    <div className="flex items-center gap-2">
                      {mailtoHref && (
                        <a
                          href={mailtoHref}
                          className="h-7 px-3 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-xs inline-flex items-center gap-1"
                        >
                          <Mail className="w-3 h-3" />
                          <span>Open Mail</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => copyText('email', `Subject: ${kit.cold_email?.subject}\n\n${kit.cold_email?.body}`)}
                        className="h-7 px-3 rounded-full bg-white/10 border border-white/15 text-[#F3EFE7] text-xs inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedKey === 'email' ? <Check className="w-3 h-3 text-[#5EEAA8]" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedKey === 'email' ? 'Copied' : 'Copy Email'}</span>
                      </button>
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-white/[0.03] border border-white/10 space-y-2 text-xs">
                    <div className="font-semibold text-[#F3EFE7] border-b border-white/10 pb-2">
                      Subject: {kit.cold_email?.subject}
                    </div>
                    <pre className="text-[#E7E4DC] leading-relaxed whitespace-pre-wrap font-sans">
                      {kit.cold_email?.body}
                    </pre>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
