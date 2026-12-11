"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "./Icon";
import { PulseQuestion } from "./PulseQuestion";
import { useApp } from "./shell/AppContext";
import { useI18n } from "./I18nProvider";
import { markPopupSeen, submitSurvey } from "@/app/actions";

// Today's pulse survey, popping up by itself the first time someone opens the app each day.
// As soon as it shows, it's marked as seen, so it won't pop up again until tomorrow
// (people can still answer it on the Pulse page until the day ends).

function greetingKey() {
  const h = new Date(Date.now() + 330 * 60_000).getUTCHours(); // India time
  return h < 12 ? "home.greeting.morning" : h < 17 ? "home.greeting.afternoon" : "home.greeting.evening";
}

export function PulsePopup() {
  const { data, toast } = useApp();
  const { t, fmt } = useI18n();
  const router = useRouter();
  const sv = data.popup;
  const [open, setOpen] = useState(Boolean(sv));
  const [answers, setAnswers] = useState({});
  const [pending, start] = useTransition();
  const marked = useRef(null);
  const sendRef = useRef(null);

  useEffect(() => {
    if (!sv || marked.current === sv.day) return;
    marked.current = sv.day;
    setOpen(true);
    markPopupSeen();
  }, [sv]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!sv || !open) return null;
  const missing = sv.questions.filter((q) => {
    const v = answers[q.id];
    return q.required && (v === undefined || v === "" || (Array.isArray(v) && !v.length));
  }).length;
  const firstName = data.me.name.split(" ")[0];

  return (
    <div className="pp-scrim" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <section className="pp-modal" role="dialog" aria-modal="true" aria-labelledby="pp-title">
        <header className="pp-top">
          <div className="pp-kicker">
            <span>
              <Icon name="heart" size={14} /> {t("pulse.popup.label")}
            </span>
            <span className="pp-day">{fmt.date(Date.parse(`${sv.day}T06:30:00Z`), { weekday: "long", day: "numeric", month: "long" })}</span>
          </div>
          <h2 id="pp-title" className="pp-hello">
            {t(greetingKey(), { name: firstName })} 👋
          </h2>
          <p className="pp-sub" dir="auto">
            <b>{sv.title}</b>
            {sv.intro ? ` · ${sv.intro}` : ""}
          </p>
          <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: "wrap" }}>
            <span className={`tag ${sv.anonymous ? "tag-green" : "tag-orange"}`}>
              <Icon name={sv.anonymous ? "eyeOff" : "eye"} size={12} /> {sv.anonymous ? t("pulse.anonymous") : t("pulse.named")}
            </span>
            <span className="tag">{t("pulse.questions", { count: sv.questions.length })}</span>
          </div>
          <button className="icon-btn pp-close" onClick={() => setOpen(false)} aria-label={t("pulse.popup.skip")}>
            <Icon name="x" size={16} />
          </button>
        </header>
        <div className="pp-body">
          {sv.questions.map((q, i) => (
            <PulseQuestion key={q.id} q={q} index={i} value={answers[q.id]} onChange={(v) => setAnswers({ ...answers, [q.id]: v })} />
          ))}
        </div>
        <footer className="pp-foot">
          <button className="btn btn-plain" onClick={() => setOpen(false)}>
            {t("pulse.popup.skip")}
          </button>
          <span className="caption pp-note">{missing > 0 ? t("pulse.left", { count: missing }) : t("pulse.popup.note")}</span>
          <button
            ref={sendRef}
            className="btn btn-filled"
            disabled={pending || missing > 0}
            onClick={() =>
              start(async () => {
                const r = await submitSurvey(sv.id, answers);
                if (!r.ok) return toast(r.error, { tone: "error" });
                toast(t("pulse.thanks"));
                setOpen(false);
                router.refresh();
              })
            }
          >
            <Icon name="send" size={16} /> {t("pulse.submit")}
          </button>
        </footer>
      </section>
    </div>
  );
}
