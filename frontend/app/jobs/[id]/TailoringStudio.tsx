'use client'

import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useApiClient } from '@/lib/useApiClient'
import { 
  Sparkles, 
  FileText, 
  Mail, 
  Copy, 
  Check, 
  Download, 
  AlertTriangle, 
  ChevronRight, 
  RefreshCw, 
  Sliders, 
  Flame, 
  ExternalLink,
  Plus
} from 'lucide-react'

interface TailoringStudioProps {
  jobId: string
  missingKeywords: string[]
  companyName?: string
  roleTitle?: string
  initialPrompt?: string
}

const TONE_PRESETS = [
  { id: 'metrics', label: '📊 Metrics & High Impact', prompt: 'Emphasize quantifiable metrics, latency reductions, and business impact.' },
  { id: 'architecture', label: '⚙️ Systems Architecture', prompt: 'Highlight distributed system design, clean abstractions, and scalability.' },
  { id: 'stack', label: '🛠️ Deep Tech Stack', prompt: 'Focus heavily on hands-on backend APIs, concurrency, and database tuning.' },
  { id: 'ownership', label: '🚀 Product Ownership', prompt: 'Showcase autonomous problem solving, cross-functional velocity, and end-to-end shipping.' },
]

export default function TailoringStudio({ 
  jobId, 
  missingKeywords = [], 
  companyName = 'Company', 
  roleTitle = 'Software Engineer',
  initialPrompt = ''
}: TailoringStudioProps) {
  const { fetch: apiFetch } = useApiClient()
  const [activeTab, setActiveTab] = useState<'bullets' | 'cover-letter'>('bullets')
  
  const [bullets, setBullets] = useState<string[] | null>(null)
  const [brokenLinks, setBrokenLinks] = useState<any[] | null>(null)
  const [coverLetter, setCoverLetter] = useState<string | null>(null)
  const [copiedAll, setCopiedAll] = useState(false)
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
  const [docxError, setDocxError] = useState<string | null>(null)
  
  const [onePageOnly, setOnePageOnly] = useState(false)
  const [customInstructions, setCustomInstructions] = useState(initialPrompt)
  const [activePreset, setActivePreset] = useState<string | null>(null)

  const tailorMutation = useMutation({
    mutationFn: async (type: 'resume' | 'cover-letter') => {
      const res = await apiFetch(`/api/jobs/${jobId}/tailor/${type}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          custom_instructions: customInstructions,
          one_page_only: onePageOnly
        })
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: `Failed to generate ${type}` }))
        throw new Error(err.detail || `Failed to generate ${type}`)
      }
      return res.json()
    },
    onSuccess: (data, type) => {
      if (type === 'resume') {
        setBullets(data.bullets)
        setBrokenLinks(data.broken_links || [])
      } else {
        setCoverLetter(data.cover_letter)
      }
    }
  })

  const docxMutation = useMutation({
    mutationFn: async () => {
      setDocxError(null)
      const res = await apiFetch(`/api/jobs/${jobId}/tailor/download-docx`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          one_page_only: onePageOnly,
          custom_instructions: customInstructions
        })
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: 'Unknown error' }))
        throw new Error(err.detail || `Server error ${res.status}`)
      }
      const disposition = res.headers.get('Content-Disposition') || ''
      const nameMatch = disposition.match(/filename="?([^"]+)"?/)
      const filename = nameMatch ? nameMatch[1] : `Resume_${companyName.replace(/\s+/g, '_')}.docx`

      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    },
    onError: (err: Error) => {
      setDocxError(err.message)
    }
  })

  const handleGenerate = () => {
    tailorMutation.mutate(activeTab === 'bullets' ? 'resume' : 'cover-letter')
  }

  const handleApplyPreset = (preset: typeof TONE_PRESETS[0]) => {
    if (activePreset === preset.id) {
      setActivePreset(null)
      setCustomInstructions(prev => prev.replace(preset.prompt, '').trim())
    } else {
      setActivePreset(preset.id)
      setCustomInstructions(prev => {
        const clean = prev.trim()
        return clean ? `${clean}\n${preset.prompt}` : preset.prompt
      })
    }
  }

  const handleAddKeywordToPrompt = (kw: string) => {
    const keywordInstruction = `Weave in proficiency with ${kw}.`
    if (customInstructions.includes(kw)) {
      setCustomInstructions(prev => 
        prev.replace(keywordInstruction, '').replace(new RegExp(`Weave in.*?${kw}\\.?`, 'gi'), '').trim()
      )
    } else {
      setCustomInstructions(prev => {
        const clean = prev.trim()
        return clean ? `${clean}\n${keywordInstruction}` : keywordInstruction
      })
    }
  }

  const copyToClipboard = (text: string, index?: number) => {
    navigator.clipboard.writeText(text)
    if (typeof index === 'number') {
      setCopiedIndex(index)
      setTimeout(() => setCopiedIndex(null), 2000)
    } else {
      setCopiedAll(true)
      setTimeout(() => setCopiedAll(false), 2000)
    }
  }

  return (
    <div className="glass rounded-2xl border border-white/10 overflow-hidden font-sans">
      {/* Studio Header Bar */}
      <div className="p-6 border-b border-white/[0.08] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-[#08090D]/60">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-full bg-[#2F3DFF]/15 border border-[#2F3DFF]/35 flex items-center justify-center text-[#8C97FF] shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-serif text-2xl sm:text-3xl text-[#F3EFE7] leading-none">
                Tailoring studio
              </h2>
              <span className="font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-[#5EEAA8] border border-emerald-500/30">
                Anti-Hallucination
              </span>
            </div>
            <p className="text-xs text-[#A8A59D] mt-1">
              Targeted resume bullets and cover letter for <span className="text-[#F3EFE7] font-medium">{companyName}</span>
            </p>
          </div>
        </div>

        {/* Pill Tab Switcher */}
        <div className="flex items-center bg-white/[0.04] p-1 rounded-full border border-white/10">
          <button
            onClick={() => setActiveTab('bullets')}
            className={`flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium transition cursor-pointer ${
              activeTab === 'bullets'
                ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold'
                : 'text-[#C9C6BE] hover:text-[#F3EFE7]'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Resume Bullets</span>
          </button>
          <button
            onClick={() => setActiveTab('cover-letter')}
            className={`flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium transition cursor-pointer ${
              activeTab === 'cover-letter'
                ? 'bg-[#F3EFE7] text-[#0A0A0C] font-semibold'
                : 'text-[#C9C6BE] hover:text-[#F3EFE7]'
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Cover Letter</span>
          </button>
        </div>
      </div>

      {/* Main Studio 2-Column Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[520px]">
        {/* Left Column: Controls */}
        <div className="lg:col-span-5 p-6 border-b lg:border-b-0 lg:border-r border-white/[0.08] bg-[#08090D]/60 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            {/* 1. Missing Keywords Alignment */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] flex items-center gap-1.5">
                  <Flame className="w-3 h-3 text-amber-300" />
                  ATS Keyword Gaps
                </label>
                <span className="font-mono text-[10px] text-[#A8A59D]">Click to include</span>
              </div>

              {missingKeywords.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto custom-scrollbar">
                  {missingKeywords.map((kw: string) => {
                    const isAdded = customInstructions.includes(kw)
                    return (
                      <button
                        key={kw}
                        onClick={() => handleAddKeywordToPrompt(kw)}
                        className={`text-xs px-3 py-1 rounded-full border transition inline-flex items-center gap-1 font-mono cursor-pointer ${
                          isAdded
                            ? 'bg-emerald-500/15 text-[#5EEAA8] border-emerald-500/35'
                            : 'bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20'
                        }`}
                        title="Click to weave into prompt instructions"
                      >
                        {isAdded ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        {kw}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="bg-emerald-500/10 border border-emerald-500/25 p-3 rounded-xl text-xs text-[#5EEAA8] flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0" />
                  <span>Your base resume already covers all required keywords.</span>
                </div>
              )}
            </div>

            {/* 2. Tone & Impact Presets */}
            <div>
              <label className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D] flex items-center gap-1.5 mb-2">
                <Sliders className="w-3 h-3 text-[#8C97FF]" />
                Emphasis Presets
              </label>
              <div className="grid grid-cols-2 gap-2">
                {TONE_PRESETS.map((p) => {
                  const isSelected = activePreset === p.id
                  return (
                    <button
                      key={p.id}
                      onClick={() => handleApplyPreset(p)}
                      className={`text-left p-2.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                        isSelected
                          ? 'bg-[#2F3DFF]/20 border-[#2F3DFF]/50 text-[#F3EFE7]'
                          : 'bg-white/[0.03] border-white/10 text-[#C9C6BE] hover:text-[#F3EFE7] hover:border-white/20'
                      }`}
                    >
                      {p.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* 3. Custom Directives Textarea */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="font-mono text-[10px] uppercase tracking-wider text-[#A8A59D]">
                  Custom Directives
                </label>
                {customInstructions && (
                  <button
                    onClick={() => setCustomInstructions('')}
                    className="font-mono text-[10px] text-[#A8A59D] hover:text-[#F3EFE7] cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <textarea
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
                placeholder="e.g. Highlight FastAPI services, emphasize Python & PostgreSQL projects..."
                rows={3}
                className="w-full bg-white/[0.04] border border-white/10 rounded-xl p-3 text-xs text-[#F3EFE7] placeholder:text-[#8E8C86] focus:outline-none focus:border-[#8C97FF] transition custom-scrollbar resize-none"
              />
            </div>

            {/* 4. Formatting Toggle */}
            <div className="p-3.5 bg-white/[0.03] rounded-xl border border-white/10 flex items-center justify-between gap-3">
              <label htmlFor="onePageOnlyStudio" className="text-xs cursor-pointer flex flex-col">
                <span className="font-medium text-[#F3EFE7]">Strict 1-Page Layout</span>
                <span className="text-[11px] text-[#A8A59D]">Concise bullet density tuned for ATS screeners</span>
              </label>
              <input
                type="checkbox"
                id="onePageOnlyStudio"
                checked={onePageOnly}
                onChange={(e) => setOnePageOnly(e.target.checked)}
                className="w-4 h-4 rounded accent-[#2F3DFF] cursor-pointer"
              />
            </div>
          </div>

          {/* Action Trigger Box */}
          <div className="space-y-2.5 pt-2">
            <button
              onClick={handleGenerate}
              disabled={tailorMutation.isPending}
              className="pill pill-c w-full h-11 text-xs font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {tailorMutation.isPending ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Synthesizing {activeTab === 'bullets' ? 'Bullets' : 'Letter'}...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Generate Tailored {activeTab === 'bullets' ? 'Bullets' : 'Cover Letter'}</span>
                </>
              )}
            </button>

            <button
              onClick={() => docxMutation.mutate()}
              disabled={docxMutation.isPending}
              className="w-full h-10 rounded-full bg-white/[0.05] hover:bg-white/[0.1] text-[#F3EFE7] font-medium text-xs transition border border-white/15 inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              {docxMutation.isPending ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#5EEAA8]" />
                  <span>Building .docx...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5 text-[#5EEAA8]" />
                  <span>Download Tailored Resume (.docx)</span>
                </>
              )}
            </button>

            {docxError && (
              <div className="bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs p-3 rounded-xl flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                <span>{docxError}</span>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Live Workspace Canvas */}
        <div className="lg:col-span-7 p-6 bg-[#050507]/30 flex flex-col justify-between">
          {tailorMutation.isPending ? (
            <div className="h-full flex flex-col justify-center items-center py-16 space-y-4">
              <div className="relative">
                <div className="w-14 h-14 rounded-full bg-[#2F3DFF]/15 border border-[#2F3DFF]/30 flex items-center justify-center">
                  <Sparkles className="w-5 h-5 text-[#8C97FF] animate-pulse" />
                </div>
                <div className="absolute -inset-1 rounded-full border-2 border-[#2F3DFF]/25 border-t-[#8C97FF] animate-spin" />
              </div>
              <div className="text-center">
                <h4 className="font-serif text-2xl text-[#F3EFE7]">Tailoring your narrative...</h4>
                <p className="text-xs text-[#A8A59D] mt-1 max-w-sm">
                  Aligning your real experience bullets with {companyName}&apos;s requirements.
                </p>
              </div>
            </div>
          ) : activeTab === 'bullets' && bullets && bullets.length > 0 ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
                <div>
                  <h3 className="font-serif text-2xl text-[#F3EFE7] flex items-center gap-2">
                    <Check className="w-4 h-4 text-[#5EEAA8]" />
                    Tailored bullets ({bullets.length})
                  </h3>
                  <p className="text-[11px] text-[#A8A59D] mt-0.5">Grounded in your uploaded resume — zero fabricated claims</p>
                </div>
                <button
                  onClick={() => copyToClipboard(bullets.map(b => `• ${b}`).join('\n'))}
                  className="h-8 px-3.5 rounded-full bg-white/[0.05] hover:bg-white/[0.1] text-[#F3EFE7] text-xs font-medium transition inline-flex items-center gap-1.5 border border-white/15 cursor-pointer"
                >
                  {copiedAll ? <Check className="w-3.5 h-3.5 text-[#5EEAA8]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedAll ? 'Copied All' : 'Copy All'}
                </button>
              </div>

              {brokenLinks && brokenLinks.length > 0 && (
                <div className="bg-rose-500/10 border border-rose-500/30 p-3.5 rounded-xl">
                  <h5 className="text-xs font-semibold text-rose-300 flex items-center gap-1.5 mb-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Broken Hyperlinks Detected in Resume
                  </h5>
                  <ul className="text-[11px] text-rose-200/80 space-y-1 list-disc list-inside">
                    {brokenLinks.map((l: any, i: number) => (
                      <li key={i}>
                        <span className="font-mono text-rose-200">{l.url}</span>
                        <span className="opacity-70 ml-1">({l.error})</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="space-y-2.5 max-h-[460px] overflow-y-auto custom-scrollbar pr-1">
                {bullets.map((bullet, idx) => {
                  const isCopied = copiedIndex === idx
                  return (
                    <div
                      key={idx}
                      className="group bg-[#0A0B0F] border border-white/[0.08] hover:border-[#8C97FF]/40 p-4 rounded-2xl text-xs text-[#D8D4CA] leading-relaxed transition relative flex items-start gap-3"
                    >
                      <span className="font-mono text-[10px] text-[#8C97FF] bg-[#2F3DFF]/15 px-2 py-0.5 rounded-full border border-[#2F3DFF]/30 shrink-0 mt-0.5">
                        #{idx + 1}
                      </span>
                      <p className="flex-1 pr-6">{bullet}</p>
                      <button
                        onClick={() => copyToClipboard(bullet, idx)}
                        className={`absolute top-3 right-3 p-1.5 rounded-full transition cursor-pointer ${
                          isCopied
                            ? 'bg-emerald-500/20 text-[#5EEAA8]'
                            : 'text-[#A8A59D] hover:text-[#F3EFE7] hover:bg-white/10 opacity-0 group-hover:opacity-100'
                        }`}
                        title="Copy bullet"
                      >
                        {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : activeTab === 'cover-letter' && coverLetter ? (
            <div className="space-y-4 flex flex-col h-full">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
                <div>
                  <h3 className="font-serif text-2xl text-[#F3EFE7]">
                    Targeted cover letter
                  </h3>
                  <p className="text-[11px] font-mono text-[#A8A59D] mt-0.5">
                    {coverLetter.trim().split(/\s+/).length} words · {companyName}
                  </p>
                </div>
                <button
                  onClick={() => copyToClipboard(coverLetter)}
                  className="h-8 px-3.5 rounded-full bg-white/[0.05] hover:bg-white/[0.1] text-[#F3EFE7] text-xs font-medium transition inline-flex items-center gap-1.5 border border-white/15 cursor-pointer"
                >
                  {copiedAll ? <Check className="w-3.5 h-3.5 text-[#5EEAA8]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedAll ? 'Copied' : 'Copy Letter'}
                </button>
              </div>

              <textarea
                value={coverLetter}
                onChange={(e) => setCoverLetter(e.target.value)}
                className="flex-1 w-full bg-[#0A0B0F] border border-white/[0.08] p-5 rounded-2xl text-xs text-[#D8D4CA] leading-relaxed custom-scrollbar resize-none focus:outline-none focus:border-[#8C97FF] min-h-[360px]"
              />
            </div>
          ) : (
            <div className="h-full flex flex-col justify-center items-center p-6 text-center space-y-5 my-auto">
              <div className="w-12 h-12 rounded-full bg-[#2F3DFF]/15 border border-[#2F3DFF]/35 flex items-center justify-center text-[#8C97FF]">
                <Sparkles className="w-5 h-5" />
              </div>

              <div className="max-w-md space-y-1.5">
                <h3 className="font-serif text-3xl text-[#F3EFE7]">
                  Ready to tailor for <i className="italic text-[#A9A59C]">{roleTitle}.</i>
                </h3>
                <p className="text-xs text-[#A8A59D] leading-relaxed">
                  Aligns your real resume projects with {companyName}&apos;s requirements while preserving every hyperlink intact.
                </p>
              </div>

              <div className="w-full max-w-md space-y-2 text-left opacity-65 pointer-events-none select-none">
                <div className="p-3 bg-[#0A0B0F] rounded-xl border border-dashed border-white/15 text-[11px] text-[#C9C6BE] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#5EEAA8] shrink-0" />
                  <span>Built low-latency FastAPI backend pipelines with PostgreSQL, improving response speed...</span>
                </div>
                <div className="p-3 bg-[#0A0B0F] rounded-xl border border-dashed border-white/15 text-[11px] text-[#C9C6BE] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#8C97FF] shrink-0" />
                  <span>Shipped full-stack workflows end to end with automated tests and clean API contracts...</span>
                </div>
              </div>

              <button
                onClick={handleGenerate}
                className="pill pill-c h-10 px-6 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Synthesize {activeTab === 'bullets' ? 'Resume Bullets' : 'Cover Letter'}</span>
              </button>
            </div>
          )}

          <div className="border-t border-white/[0.08] pt-3 mt-4 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#A8A59D]">
            <span>Gemini → Groq Fallback Chain</span>
            <span>Hyperlink &amp; Anti-Hallucination Guardrails Active</span>
          </div>
        </div>
      </div>
    </div>
  )
}
