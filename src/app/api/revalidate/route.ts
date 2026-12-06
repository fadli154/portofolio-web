import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const AUTH_TIMEOUT_MS = 4000;

export async function POST() {
  const cookieStore = await cookies();
  const hasLocalCookie =
    cookieStore.get("fadli_admin_auth")?.value === "authenticated";

  let hasSupabaseUser = false;
  if (!hasLocalCookie) {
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
        hasSupabaseUser = Boolean(user);
      } catch {
        hasSupabaseUser = false;
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      }
    }
  }

  if (!hasLocalCookie && !hasSupabaseUser) {
    return NextResponse.json(
      { ok: false, message: "Unauthorized" },
      { status: 401 }
    );
  }

  revalidatePath("/");
  revalidatePath("/projects");
  revalidatePath("/certificates");

  return NextResponse.json({
    ok: true,
    revalidated: true,
    timestamp: new Date().toISOString(),
  });
}
