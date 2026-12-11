"use client";

import { useRouter } from "next/navigation";
import { TwoFactorSetup } from "@/components/TwoFactorSetup";

export function SetupTwoFactor() {
  const router = useRouter();
  return <TwoFactorSetup enabled={false} required onDone={() => router.replace("/home")} />;
}
