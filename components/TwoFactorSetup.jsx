"use client";

import { useState, useTransition } from "react";
import { Icon } from "./Icon";
import { confirmTwoFactor, disableTwoFactor, startTwoFactor } from "@/app/actions";

// Turn two-step sign-in on (scan a QR code, type one code) or off. Used in Settings and /setup-2fa.
export function TwoFactorSetup({ enabled, required = false, onDone, toast = () => {} }) {
  const [on, setOn] = useState(enabled);
  const [setup, setSetup] = useState(null); // { qr, secret }
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();

  const run = (fn) =>
    start(async () => {
      setErr("");
      const r = await fn();
      if (r && !r.ok) setErr(r.error);
    });

  if (on && !setup)
    return (
      <div className="tfa">
        <p className="tfa-status">
          <Icon name="check" size={16} /> Two-step sign-in is <b>on</b>. You'll be asked for a code from your authenticator app each time
          you sign in.
        </p>
        {!required && (
          <div className="tfa-row">
            <input
              className="field tfa-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              placeholder="6-digit code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-label="Code from your app to turn it off"
            />
            <button
              className="btn btn-gray"
              disabled={pending || code.replace(/\s/g, "").length !== 6}
              onClick={() =>
                run(async () => {
                  const r = await disableTwoFactor(code);
                  if (r.ok) {
                    setOn(false);
                    setCode("");
                    toast("Two-step sign-in turned off");
                  }
                  return r;
                })
              }
            >
              Turn off
            </button>
          </div>
        )}
        {required && (
          <p className="caption">
            Admins must keep it on. If you lose your phone, ask the Super Admin to reset your password; that also resets two-step sign-in.
          </p>
        )}
        {err && (
          <p className="tfa-err" role="alert">
            {err}
          </p>
        )}
      </div>
    );

  if (!setup)
    return (
      <div className="tfa">
        <p className="secondary">
          Protect your account with a second step: after your password, type a 6-digit code from an authenticator app on your phone (Google
          Authenticator, Microsoft Authenticator, 1Password…). Someone who steals your password still can't get in.
        </p>
        <button
          className="btn btn-filled"
          disabled={pending}
          onClick={() =>
            run(async () => {
              const r = await startTwoFactor();
              if (r.ok) setSetup(r.data);
              return r;
            })
          }
        >
          <Icon name="lock" size={16} /> Turn on two-step sign-in
        </button>
        {err && (
          <p className="tfa-err" role="alert">
            {err}
          </p>
        )}
      </div>
    );

  return (
    <div className="tfa">
      <ol className="tfa-steps">
        <li>Open your authenticator app and add an account by scanning this QR code.</li>
        <li>
          Can't scan? Type this key instead: <code className="tfa-secret">{setup.secret}</code>
        </li>
        <li>Type the 6-digit code the app shows.</li>
      </ol>
      <img className="tfa-qr" src={setup.qr} alt="QR code for your authenticator app" width={180} height={180} />
      <div className="tfa-row">
        <input
          className="field tfa-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          placeholder="6-digit code"
          value={code}
          autoFocus
          onChange={(e) => setCode(e.target.value)}
          aria-label="6-digit code from your app"
        />
        <button
          className="btn btn-filled"
          disabled={pending || code.replace(/\s/g, "").length !== 6}
          onClick={() =>
            run(async () => {
              const r = await confirmTwoFactor(code);
              if (r.ok) {
                setOn(true);
                setSetup(null);
                setCode("");
                toast("Two-step sign-in is on");
                onDone?.();
              }
              return r;
            })
          }
        >
          Confirm
        </button>
      </div>
      {err && (
        <p className="tfa-err" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}
