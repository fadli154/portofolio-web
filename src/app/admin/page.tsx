import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getPortfolioSnapshot } from "@/lib/data/portfolio-repository";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { AdminCommandCenterClient } from "@/components/AdminCommandCenterClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin Command Center",
  description:
    "Private CMS Command Center for managing portfolio case studies, coursework sessions, attendance proofs, and Supabase PostgreSQL records.",
  alternates: {
    canonical: "/admin",
  },
  robots: { index: false, follow: false },
};

const AUTH_TIMEOUT_MS = 4000;

export default async function AdminDashboardPage() {
  const cookieStore = await cookies();
  const hasLocalCookie =
    cookieStore.get("fadli_admin_auth")?.value === "authenticated";

  let hasSupabaseUser = false;
  const hasSupabaseAuthCookie = cookieStore
    .getAll()
    .some(
      (cookie) =>
        cookie.name.startsWith("sb-") && cookie.name.includes("auth-token")
    );

  if (!hasLocalCookie && hasSupabaseAuthCookie) {
    const supabase = await createServerSupabaseClient();
    if (supabase) {
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new Error("Supabase auth verification timed out"));
          }, AUTH_TIMEOUT_MS);
        });
        const {
          data: { user },
        } = await Promise.race([supabase.auth.getUser(), timeoutPromise]);
        if (user) {
          hasSupabaseUser = true;
        }
      } catch (error) {
        console.warn(
          "[admin] Supabase session check failed or timed out:",
          error instanceof Error ? error.message : "unknown"
        );
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      }
    }
  }

  if (!hasLocalCookie && !hasSupabaseUser) {
    redirect("/admin/login");
  }

  const snapshot = await getPortfolioSnapshot();
  return <AdminCommandCenterClient dataSource={snapshot.dataSource} />;
}
