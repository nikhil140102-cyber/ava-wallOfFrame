# Security

Found a security problem in Wall of Frames? Please report it privately to **security@avadhesh.co**
(or the contact in `/.well-known/security.txt`). Don't open a public issue. We'll reply within 2 working days.

## How the app is protected

- Passwords: bcrypt, at least 10 characters, common passwords refused, 5 wrong tries → 15-minute pause.
- Two-step sign-in (authenticator app) for admins; required on the live site unless switched off in Company Settings.
- Sign-in cookie: HttpOnly, Secure, SameSite=Lax, 7 days; signing out or changing a password cancels it on the server.
- Every action checks permissions on the server; the screen only hides buttons for convenience.
- Security headers (CSP, HSTS, no framing, nosniff), uploads checked by content, photos only for signed-in people.
- Automatic checks on GitHub: gitleaks (secrets), npm audit and Dependabot (packages), CodeQL and Semgrep (code), OWASP ZAP (live site, run by hand).

## If something goes wrong

See the "Incident response" sheet in the security report: who to call, how to lock things down, rotate keys and tell people.
