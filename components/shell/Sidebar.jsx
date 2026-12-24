"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { Icon } from "../Icon";
import { useApp } from "./AppContext";
import { useI18n } from "@/components/I18nProvider";
import { Logo } from "../Logo";

export function Sidebar({ open, onClose, collapsed, onToggleCollapsed }) {
  const { data, can } = useApp();
  const { t } = useI18n();
  const path = usePathname();

  useEffect(onClose, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  const main = [
    { href: "/home", label: t("nav.home"), icon: "home" },
    { href: "/notifications", label: t("nav.notifications"), icon: "bell", count: data.unread },
    { href: "/people", label: t("nav.people"), icon: "people" },
    { href: "/badges", label: t("nav.badges"), icon: "award" },
    { href: "/rewards", label: t("nav.rewards"), icon: "gift" },
    { href: "/leaderboard", label: t("nav.leaderboard"), icon: "trophy" },
    { href: "/wall", label: t("nav.wall"), icon: "image" },
    { href: "/talk", label: t("nav.talk"), icon: "chat" },
    { href: "/pulse", label: t("nav.pulse"), icon: "heart", count: data.openSurveys },
  ];
  const team = [{ href: "/team", label: t("nav.team"), icon: "users", perm: "team.view" }];
  const admin = [
    { href: "/admin", label: t("nav.adminOverview"), icon: "chart", perm: "analytics.view" },
    { href: "/admin/users", label: t("nav.adminUsers"), icon: "personPlus", perm: "users.manage" },
    { href: "/admin/roles", label: t("nav.adminRoles"), icon: "key", perm: "roles.manage" },
    { href: "/admin/levels", label: t("nav.adminLevels"), icon: "stairs", perm: "levels.manage" },
    { href: "/admin/badges", label: t("nav.adminBadges"), icon: "award", perm: "badges.manage" },
    { href: "/admin/rewards", label: t("nav.adminRewards"), icon: "gift", perm: "rewards.manage", count: data.pendingRedemptions },
    { href: "/admin/moderation", label: t("nav.adminModeration"), icon: "flag", perm: "moderation.manage", count: data.openReports },
    { href: "/admin/announcements", label: t("nav.adminAnnouncements"), icon: "megaphone", perm: "feed.announce" },
    { href: "/admin/pulse", label: t("nav.adminPulse"), icon: "chart", perm: "surveys.manage" },
    { href: "/admin/points", label: t("nav.adminPoints"), icon: "sparkles", perm: "points.manage" },
    { href: "/admin/settings", label: t("nav.adminSettings"), icon: "building", perm: "settings.manage" },
    { href: "/admin/audit", label: t("nav.adminAudit"), icon: "list", perm: "audit.view" },
  ].filter((i) => can(i.perm));

  const isActive = (href) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(href + "/"));

  const renderItem = (i) => (
    <Link
      key={i.href}
      href={i.href}
      className="nav-item"
      aria-current={isActive(i.href) ? "page" : undefined}
      title={collapsed ? i.label : undefined}
    >
      <Icon name={i.icon} size={18} />
      <span className="label">{i.label}</span>
      {!!i.count && <span className="count-badge">{i.count > 99 ? "99+" : i.count}</span>}
    </Link>
  );

  return (
    <>
      {open && <div className="sidebar-scrim" onClick={onClose} />}
      <aside className="sidebar" data-open={open || undefined} data-collapsed={collapsed || undefined} aria-label={t("nav.sidebar")}>
        <div className="sidebar-brand">
          <Logo size={28} className="brand-logo" />
          <span className="sidebar-brand-name">Wall of Frames</span>
        </div>

        <button
          className="sidebar-collapse-btn"
          onClick={onToggleCollapsed}
          aria-label={t("nav.sidebar")}
          aria-pressed={collapsed}
        >
          <Icon name="chevronRight" size={14} style={{ transform: collapsed ? undefined : "rotate(180deg)" }} />
        </button>

        <nav className="nav" aria-label={t("nav.mainNavigation")}>
          {main.map(renderItem)}
          {can("team.view") && (
            <>
              <div className="nav-label">{t("nav.section.manage")}</div>
              {team.map(renderItem)}
            </>
          )}
          {admin.length > 0 && (
            <>
              <div className="nav-label">{t("nav.section.admin")}</div>
              {admin.map(renderItem)}
            </>
          )}
        </nav>
      </aside>
    </>
  );
}
