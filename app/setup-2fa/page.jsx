import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { Logo } from "@/components/Logo";
import { SetupTwoFactor } from "./SetupTwoFactor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Turn on two-step sign-in" };

// Admins land here when the company requires two-step sign-in and theirs isn't on yet.
export default async function SetupTwoFactorPage() {
  const user = await requireUser({ allowPasswordChange: true });
  if (user.mustChangePassword) redirect("/change-password");
  if (!user.needs2fa) redirect("/home");
  return (
    <main className="tfa-page">
      <section className="card card-pad tfa-card">
        <div className="row" style={{ gap: 12, marginBottom: 6 }}>
          <Logo size={40} className="brand-logo" />
          <div>
            <h1 className="title-2">One more step, {user.name.split(" ")[0]}</h1>
            <p className="caption">Your role can change accounts and company settings, so it needs two-step sign-in.</p>
          </div>
        </div>
        <SetupTwoFactor />
      </section>
    </main>
  );
}
