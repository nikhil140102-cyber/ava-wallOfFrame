"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AppProvider, useApp } from "./AppContext";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { CommandPalette } from "./CommandPalette";
import { RecognizeSheet } from "./RecognizeSheet";
import { TabBar } from "./TabBar";
import { ShortcutsSheet } from "./ShortcutsSheet";
import { AnnouncementBar } from "./AnnouncementBar";
import { useI18n } from "@/components/I18nProvider";
import { PulsePopup } from "../PulsePopup";

const COLLAPSE_KEY = "wof_sidebar_collapsed";

function UrlSignals() {
  const params = useSearchParams();
  const router = useRouter();
  const { openRecognize, toast } = useApp();
  const { t } = useI18n();
  useEffect(() => {
    if (params.get("recognize")) {
      openRecognize(params.get("to") ? [params.get("to")] : []);
      router.replace(window.location.pathname);
    }
    if (params.get("denied")) {
      toast(t("nav.accessDenied"), { tone: "error" });
      router.replace(window.location.pathname);
    }
  }, [params, openRecognize, toast, router, t]);
  return null;
}

function Frame({ children }) {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  // Remembered per browser, not per account — purely a layout convenience.
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {}
  }, []);
  function toggleCollapsed() {
    setCollapsed((c) => {
      const next = !c;
      try {
        localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }

  return (
    <div className="shell">
      <Sidebar open={open} onClose={() => setOpen(false)} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
      <div className="main">
        <TopBar onOpenMobileSidebar={() => setOpen(true)} />
        <AnnouncementBar />
        {children}
      </div>
      <TabBar onMore={() => setOpen(true)} />
      <CommandPalette />
      <RecognizeSheet />
      <ShortcutsSheet />
      <PulsePopup />
      <Suspense>
        <UrlSignals />
      </Suspense>
    </div>
  );
}

export function AppShell({ data, children }) {
  return (
    <AppProvider data={data}>
      <Frame>{children}</Frame>
    </AppProvider>
  );
}
