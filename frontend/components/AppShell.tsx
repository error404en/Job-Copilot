"use client";

import { Suspense } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { Navigation } from "@/components/ui/Navigation";

/** Routes that render full-bleed without the top app nav bar */
const BARE_ROUTES = ["/welcome", "/sign-in", "/sign-up"];

function AppShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "/";
  const searchParams = useSearchParams();
  const { isSignedIn } = useAuth();
  const isDemo = searchParams.get("demo") === "1" || searchParams.get("demo") === "true";
  const isLandingOnRoot = pathname === "/" && !isSignedIn && !isDemo;
  const isBare = BARE_ROUTES.some((r) => pathname === r || pathname.startsWith(r + "/")) || isLandingOnRoot;

  if (isBare) {
    return <>{children}</>;
  }

  return (
    <div className="min-h-screen bg-[#050507] text-[#F3EFE7] flex flex-col selection:bg-[#2F3DFF]/30">
      <Navigation />
      <main className="flex-1 w-full min-w-0">
        {children}
      </main>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#050507] text-[#F3EFE7]">{children}</div>}>
      <AppShellInner>{children}</AppShellInner>
    </Suspense>
  );
}
