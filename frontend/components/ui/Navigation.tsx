"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect } from "react";
import { Menu, X, Sparkles } from "lucide-react";
import { SignInButton, UserButton, useAuth } from "@clerk/nextjs";
import { useApiClient } from "@/lib/useApiClient";

interface NavItem {
  href: string;
  label: string;
  isNew?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Jobs" },
  { href: "/explore", label: "Explore", isNew: true },
  { href: "/startups", label: "Startups", isNew: true },
  { href: "/local", label: "Nearby", isNew: true },
  { href: "/digest", label: "Digest" },
  { href: "/inbox", label: "Inbox" },
  { href: "/tracker", label: "Tracker" },
  { href: "/resumes", label: "Resumes" },
  { href: "/coach", label: "Coach" },
  { href: "/companies", label: "Companies" },
  { href: "/settings", label: "Settings" },
];

export function Navigation() {
  const pathname = usePathname() || "/";
  const { fetch: apiFetch, isLoaded, isSignedIn } = useApiClient();
  const { isSignedIn: isClerkSignedIn } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [primaryResumeName, setPrimaryResumeName] = useState<string>("Primary_Resume.pdf");

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let mounted = true;
    apiFetch("/api/resumes")
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => {
        if (!mounted || !Array.isArray(list) || list.length === 0) return;
        const primary = list.find((item: any) => item.is_primary) || list[0];
        if (primary?.title) {
          const raw = primary.title.trim();
          const cleanName = raw.includes(" - ") ? raw.split(" - ")[0] + "_Resume.pdf" : raw.endsWith(".pdf") ? raw : `${raw}.pdf`;
          setPrimaryResumeName(cleanName);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [isLoaded, isSignedIn, apiFetch]);

  const isRouteActive = (href: string) => {
    if (href === "/") {
      return pathname === "/" || pathname.startsWith("/jobs");
    }
    return pathname === href || pathname.startsWith(href + "/");
  };

  return (
    <header className="sticky top-0 z-50 w-full bg-[#050507]/92 backdrop-blur-md border-b border-white/10 px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
      {/* Brand logo */}
      <div className="flex items-center gap-3 shrink-0">
        <Link href="/" className="flex items-center gap-2 text-[#F3EFE7] hover:opacity-90 transition-opacity whitespace-nowrap">
          <svg
            aria-hidden="true"
            fill="none"
            height="22"
            viewBox="0 0 24 24"
            stroke="#F3EFE7"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            width="22"
          >
            <path d="M3 20 12 3l9 17" />
            <path d="M7.5 14h9" />
          </svg>
          <span className="text-[16px] font-semibold tracking-tight">JobCopilot</span>
        </Link>

        {/* Secondary Landing pill visible on standard desktop widths */}
        <Link
          href="/welcome"
          className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono text-zinc-400 border border-white/10 hover:border-white/20 hover:text-white transition whitespace-nowrap"
        >
          <Sparkles className="w-3 h-3 text-[#8C97FF]" />
          <span>Landing</span>
        </Link>
      </div>

      {/* Desktop Navigation pill track — flex-1 min-w-0 prevents overlap with right controls */}
      <nav
        aria-label="App Navigation"
        className="nvwrap hidden lg:flex flex-1 min-w-0 items-center justify-start xl:justify-center gap-0.5 overflow-x-auto no-scrollbar px-2"
      >
        {NAV_ITEMS.map((item) => {
          const active = isRouteActive(item.href);
          const itemHref = item.href === "/" && !isClerkSignedIn ? "/?demo=1" : item.href;
          return (
            <Link
              key={item.href}
              href={itemHref}
              className={`nv shrink-0 ${active ? "nvon" : ""}`}
            >
              <span>{item.label}</span>
              {item.isNew && (
                <span className="font-mono text-[9px] uppercase tracking-wider bg-[#2F3DFF] text-white px-1.5 py-0.5 rounded font-semibold leading-none">
                  New
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Right controls cluster */}
      <div className="flex items-center gap-2 shrink-0">
        <Link
          href="/resumes"
          className="hidden 2xl:inline-flex items-center gap-2 text-xs text-[#C9C6BE] border border-white/10 rounded-full px-3 py-1.5 hover:border-white/20 hover:text-white transition truncate max-w-[160px]"
          title={primaryResumeName}
        >
          <span className="w-2 h-2 rounded-full bg-[#5EEAA8] shrink-0" />
          <span className="truncate">{primaryResumeName}</span>
        </Link>

        <Link
          href="/settings"
          className="hidden 2xl:inline-flex items-center gap-2 text-xs text-[#C9C6BE] border border-white/10 rounded-full px-3 py-1.5 hover:border-white/20 hover:text-white transition whitespace-nowrap"
        >
          <span className="w-2 h-2 rounded-full bg-[#5EEAA8] shrink-0" />
          <span>Extension v3.0</span>
        </Link>

        <Link
          href="/jobs/new"
          className="inline-flex items-center justify-center h-9 px-3.5 rounded-full bg-[#2F3DFF] text-white text-xs font-semibold hover:bg-[#3D4CFF] transition-all hover:scale-[1.02] whitespace-nowrap shrink-0"
          title="Paste a job description, link, or screenshot (Ctrl+V)"
        >
          + Paste leads
        </Link>

        {/* User Auth */}
        <div className="flex items-center shrink-0">
          {isClerkSignedIn ? (
            <UserButton />
          ) : (
            <SignInButton mode="modal" forceRedirectUrl="/">
              <button
                type="button"
                className="text-xs font-medium text-[#C9C6BE] hover:text-white px-3 py-1.5 rounded-full border border-white/10 hover:border-white/20 transition whitespace-nowrap"
              >
                Sign In
              </button>
            </SignInButton>
          )}
        </div>

        {/* Mobile menu hamburger toggle */}
        <button
          type="button"
          onClick={() => setMobileOpen(!mobileOpen)}
          className="lg:hidden p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5"
          aria-label="Toggle navigation menu"
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-x-0 top-[61px] bg-[#0A0B0F]/98 backdrop-blur-xl border-b border-white/10 p-5 space-y-2 shadow-2xl z-50 max-h-[calc(100vh-61px)] overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const active = isRouteActive(item.href);
            const itemHref = item.href === "/" && !isClerkSignedIn ? "/?demo=1" : item.href;
            return (
              <Link
                key={item.href}
                href={itemHref}
                onClick={() => setMobileOpen(false)}
                className={`flex items-center justify-between p-3 rounded-xl text-sm transition ${
                  active ? "bg-[#F3EFE7] text-[#0A0A0C] font-semibold" : "text-[#C9C6BE] hover:bg-white/5 hover:text-white"
                }`}
              >
                <span>{item.label}</span>
                {item.isNew && (
                  <span className="font-mono text-[9px] bg-[#2F3DFF] text-white px-2 py-0.5 rounded font-semibold">
                    New
                  </span>
                )}
              </Link>
            );
          })}

          <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
            <Link href="/resumes" onClick={() => setMobileOpen(false)} className="hover:text-white truncate max-w-[180px]">
              {primaryResumeName}
            </Link>
            <Link href="/settings" onClick={() => setMobileOpen(false)} className="text-[#5EEAA8] hover:underline">
              Extension v3.0
            </Link>
            <Link href="/welcome" onClick={() => setMobileOpen(false)} className="text-[#8C97FF] hover:underline">
              Landing →
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}
