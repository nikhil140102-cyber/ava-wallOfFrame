"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ThemeToggle } from "../ThemeToggle";
import { Icon } from "../Icon";
import { Avatar, LevelPill } from "../Avatar";
import { useApp } from "./AppContext";
import { logout } from "@/app/actions";
import { useI18n } from "@/components/I18nProvider";

/**
 * The app's persistent top header. Holds everything that used to live at the top/bottom of the
 * sidebar — search, "Frame a moment", notifications, theme, and the profile menu — so the sidebar
 * itself is just navigation. On narrow screens it also carries the button that opens the sidebar
 * as an overlay (the desktop collapse arrow lives on the sidebar itself instead — see Sidebar.jsx).
 */
export function TopBar({ onOpenMobileSidebar }) {
  const { data, can, openRecognize, openPalette } = useApp();
  const { t, fmt } = useI18n();
  const [menu, setMenu] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e) => !menuRef.current?.contains(e.target) && setMenu(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  return (
    <header className="topbar">
      <button
        className="icon-btn topbar-mobile-menu"
        onClick={onOpenMobileSidebar}
        aria-label={t("nav.openNavigation")}
      >
        <Icon name="sidebar" size={20} />
      </button>

      <div className="topbar-side" />

      <button className="topbar-search" onClick={openPalette}>
        <Icon name="search" size={15} />
        <span>{t("nav.search")}</span>
        <kbd>⌘K</kbd>
      </button>

      <div className="topbar-side topbar-side-right">
        {can("recognition.give") && (
          <button className="btn btn-filled btn-sm topbar-cta" onClick={() => openRecognize()}>
            <Icon name="sparkles" size={16} /> <span>{t("nav.recognizeSomeone")}</span>
          </button>
        )}

        <Link href="/notifications" className="icon-btn topbar-bell" aria-label={t("nav.notifications")}>
          <Icon name="bell" size={19} />
          {!!data.unread && <span className="count-badge count-badge-dot">{data.unread > 99 ? "99+" : data.unread}</span>}
        </Link>

        <ThemeToggle className="icon-btn" />

        <div className="topbar-me" ref={menuRef}>
          <button className="me-btn me-btn-compact" onClick={() => setMenu(!menu)} aria-expanded={menu} aria-haspopup="menu">
            <Avatar name={data.me.name} size={32} ring={data.level.color} />
          </button>
          {menu && (
            <div className="popover me-menu topbar-me-menu" role="menu">
              <div className="me-menu-head">
                <b>{data.me.name}</b>
                <span className="caption">
                  {data.me.title} · <span style={{ color: data.me.roleColor, fontWeight: 600 }}>{data.me.roleName}</span>
                </span>
                {data.level.nextName && (
                  <div style={{ marginTop: 10 }}>
                    <div className="progress">
                      <span style={{ width: `${data.level.progress * 100}%`, background: data.level.color }} />
                    </div>
                    <span className="caption">
                      {t("nav.pointsToNext", { points: fmt.num(data.level.toNext), level: data.level.nextName })}
                    </span>
                  </div>
                )}
                <div style={{ marginTop: 8 }}>
                  <LevelPill name={data.level.name} color={data.level.color} size="sm" />{" "}
                  <span className="num caption">{t("nav.points", { points: fmt.num(data.balance) })}</span>
                </div>
              </div>
              <div className="menu-sep" />
              <Link className="menu-item" href={`/people/${data.me.id}`} role="menuitem">
                <Icon name="person" size={16} /> {t("nav.myProfile")}
              </Link>
              <Link className="menu-item" href="/settings" role="menuitem">
                <Icon name="gear" size={16} /> {t("nav.settings")}
              </Link>
            </div>
          )}
        </div>

        <form action={logout}>
          <button className="icon-btn topbar-signout" aria-label={t("nav.signOut")} title={t("nav.signOut")}>
            <Icon name="logout" size={18} />
          </button>
        </form>
      </div>
    </header>
  );
}
