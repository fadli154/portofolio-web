"use client";

import {
  CERTIFICATES,
  EXPERIENCES,
  KWU_SESSIONS,
  PROJECTS,
  type CertificateItem,
  type ExperienceItem,
  type KwuSessionItem,
  type ProjectCaseStudy,
} from "@/data/site";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";

const CMS_STORAGE_KEY = "fadli_cms_store_v2";
const LEGACY_PROOF_STORAGE_KEY = "fadli_kwu_proofs_v1";

export interface CmsDynamicStore {
  experiences: ExperienceItem[];
  projects: ProjectCaseStudy[];
  courseworkSessions: KwuSessionItem[];
  certificates: CertificateItem[];
  updatedAt: string;
}

export interface CmsMutationResult {
  syncedToSupabase: boolean;
  errorMessage?: string;
  store: CmsDynamicStore;
}

function normalizeAttendanceStatus(
  status?: string
): "Hadir" | "Izin" | "Sakit" | "Belum Dimulai" {
  if (status === "Izin" || status === "Sakit" || status === "Belum Dimulai") {
    return status;
  }
  if (status === "Dispensasi Lomba") {
    return "Izin";
  }
  return "Hadir";
}

function formatSupabaseWriteError(error: { code?: string; message?: string }): string {
  const msg = error.message || "Gagal menyimpan ke Supabase.";
  if (error.code === "42501" || msg.toLowerCase().includes("row-level security")) {
    return "Ditolak RLS Supabase: pastikan akun login Anda terdaftar di tabel public.admin_users.";
  }
  return msg;
}

async function runSupabaseMutation(
  store: CmsDynamicStore,
  label: string,
  mutate: (client: NonNullable<ReturnType<typeof createClient>>) => Promise<{ error: { code?: string; message?: string } | null }>
): Promise<CmsMutationResult> {
  if (!isSupabaseConfigured()) {
    return { syncedToSupabase: false, errorMessage: "Supabase belum dikonfigurasi.", store };
  }
  try {
    const supabase = createClient();
    if (!supabase) {
      return { syncedToSupabase: false, errorMessage: "Client Supabase gagal diinisialisasi.", store };
    }
    const { error } = await mutate(supabase);
    if (error) {
      console.error(`[CMS] ${label} failed:`, error);
      return { syncedToSupabase: false, errorMessage: formatSupabaseWriteError(error), store };
    }
    if (typeof window !== "undefined") {
      fetch("/api/revalidate", { method: "POST" }).catch(() => {});
    }
    return { syncedToSupabase: true, store };
  } catch (err) {
    return {
      syncedToSupabase: false,
      errorMessage: err instanceof Error ? err.message : "Gagal menghubungi Supabase.",
      store,
    };
  }
}

export function getDefaultCmsStore(): CmsDynamicStore {
  return {
    experiences: EXPERIENCES,
    projects: PROJECTS,
    courseworkSessions: KWU_SESSIONS,
    certificates: CERTIFICATES,
    updatedAt: new Date().toISOString(),
  };
}

export function loadCmsStoreClient(): CmsDynamicStore {
  const defaults = getDefaultCmsStore();
  if (typeof window === "undefined") {
    return defaults;
  }

  try {
    const raw = window.localStorage.getItem(CMS_STORAGE_KEY);
    const legacyProofsRaw = window.localStorage.getItem(LEGACY_PROOF_STORAGE_KEY);
    let legacyProofs: Record<number, string> = {};
    if (legacyProofsRaw) {
      try {
        legacyProofs = JSON.parse(legacyProofsRaw);
      } catch {
        legacyProofs = {};
      }
    }

    if (!raw) {
      const mergedSessions = defaults.courseworkSessions.map((s) => ({
        ...s,
        attendanceProofUrl: legacyProofs[s.number] || s.attendanceProofUrl || `/coursework/proof-session-${s.number}.png`,
      }));
      return {
        ...defaults,
        courseworkSessions: mergedSessions,
      };
    }

    const parsed = JSON.parse(raw) as Partial<CmsDynamicStore>;
    let sessions = defaults.courseworkSessions;
    if (Array.isArray(parsed.courseworkSessions) && parsed.courseworkSessions.length > 0) {
      if (parsed.courseworkSessions.length >= defaults.courseworkSessions.length) {
        sessions = parsed.courseworkSessions.map((s) => {
          const def = defaults.courseworkSessions.find((d) => d.number === s.number);
          return {
            ...s,
            attendanceProofUrl:
              s.attendanceProofUrl || legacyProofs[s.number] || def?.attendanceProofUrl || `/coursework/proof-session-${s.number}.png`,
          };
        });
      } else {
        // Merge so we never lose newly registered sessions (e.g. upgraded from 6 to 10 sessions)
        sessions = defaults.courseworkSessions.map((defSession) => {
          const found = parsed.courseworkSessions!.find((s) => s.number === defSession.number);
          if (found) {
            return {
              ...defSession,
              ...found,
              attendanceProofUrl:
                found.attendanceProofUrl || legacyProofs[found.number] || defSession.attendanceProofUrl || `/coursework/proof-session-${found.number}.png`,
            };
          }
          return defSession;
        });
      }
    }

    return {
      experiences:
        Array.isArray(parsed.experiences) && parsed.experiences.length > 0
          ? (() => {
              const savedList = parsed.experiences as any[];
              const merged = defaults.experiences.map((def) => {
                const saved = savedList.find((e) => e.id === def.id || e.company === def.company);
                return saved ? { ...def, ...saved } : def;
              });
              savedList.forEach((s) => {
                if (!merged.some((m) => m.id === s.id || m.company === s.company)) {
                  merged.push(s);
                }
              });
              return merged;
            })()
          : defaults.experiences,
      projects:
        Array.isArray(parsed.projects) && parsed.projects.length > 0
          ? (() => {
              const savedList = parsed.projects as any[];
              return defaults.projects.map((def) => {
                const saved = savedList.find((p) => p.id === def.id || p.slug === def.slug);
                return saved ? { ...def, ...saved, clientOrContext: def.clientOrContext, category: def.category } : def;
              });
            })()
          : defaults.projects,
      certificates:
        Array.isArray(parsed.certificates) && parsed.certificates.length > 0
          ? [...parsed.certificates].sort((a, b) => a.sortOrder - b.sortOrder)
          : defaults.certificates,
      courseworkSessions: sessions.sort((a, b) => a.number - b.number),
      updatedAt: parsed.updatedAt || defaults.updatedAt,
    };
  } catch {
    return defaults;
  }
}

export function saveCmsStoreClient(nextStore: CmsDynamicStore): void {
  if (typeof window === "undefined") return;
  try {
    const normalized: CmsDynamicStore = {
      ...nextStore,
      courseworkSessions: [...nextStore.courseworkSessions].sort(
        (a, b) => a.number - b.number
      ),
      certificates: [...(nextStore.certificates || [])].sort(
        (a, b) => a.sortOrder - b.sortOrder
      ),
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(CMS_STORAGE_KEY, JSON.stringify(normalized));

    // Also mirror attendance proofs to legacy key for backward compatibility
    const proofsMap: Record<number, string> = {};
    for (const s of normalized.courseworkSessions) {
      if (s.attendanceProofUrl) {
        proofsMap[s.number] = s.attendanceProofUrl;
      }
    }
    window.localStorage.setItem(LEGACY_PROOF_STORAGE_KEY, JSON.stringify(proofsMap));
    window.dispatchEvent(new CustomEvent("fadli-cms-updated", { detail: normalized }));
  } catch {
    // Ignore localStorage quota errors
  }
}

/**
 * Synchronizes a Coursework Session (Pertemuan, Absen, Bukti, Tugas)
 * to Supabase PostgreSQL (`public.coursework_sessions`) when configured,
 * and always updates the local CMS store immediately.
 */
export async function upsertCourseworkSession(
  session: KwuSessionItem
): Promise<CmsMutationResult> {
  const normalizedSession: KwuSessionItem = {
    ...session,
    attendanceStatus: normalizeAttendanceStatus(session.attendanceStatus),
  };
  const current = loadCmsStoreClient();
  const existsIdx = current.courseworkSessions.findIndex((s) => s.number === normalizedSession.number);
  const updatedSessions =
    existsIdx >= 0
      ? current.courseworkSessions.map((s, i) => (i === existsIdx ? normalizedSession : s))
      : [...current.courseworkSessions, normalizedSession];

  const nextStore: CmsDynamicStore = {
    ...current,
    courseworkSessions: updatedSessions.sort((a, b) => a.number - b.number),
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);

  return runSupabaseMutation(nextStore, "upsert coursework_sessions", async (supabase) =>
    supabase.from("coursework_sessions").upsert(
      {
        session_number: normalizedSession.number,
        code: normalizedSession.code,
        title_id: normalizedSession.titleId,
        title_en: normalizedSession.titleEn || normalizedSession.titleId,
        desc_id: normalizedSession.descId,
        desc_en: normalizedSession.descEn || normalizedSession.descId,
        session_date: normalizedSession.sessionDate || "2026",
        attendance_status: normalizeAttendanceStatus(normalizedSession.attendanceStatus),
        attendance_proof_url: normalizedSession.attendanceProofUrl || null,
        task_title: normalizedSession.taskTitle || "",
        task_description: normalizedSession.taskDescription || "",
        task_url: normalizedSession.taskUrl || "",
        task_status: normalizedSession.taskStatus || "Selesai",
        sort_order: normalizedSession.number,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "session_number" }
    )
  );
}

export async function deleteCourseworkSession(
  sessionNumber: number
): Promise<CmsMutationResult> {
  const current = loadCmsStoreClient();
  const nextStore: CmsDynamicStore = {
    ...current,
    courseworkSessions: current.courseworkSessions.filter((s) => s.number !== sessionNumber),
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);

  return runSupabaseMutation(nextStore, "delete coursework_sessions", async (supabase) =>
    supabase.from("coursework_sessions").delete().eq("session_number", sessionNumber)
  );
}

/**
 * Synchronizes an Experience item to Supabase (`public.experiences`) and local store.
 */
export async function upsertExperienceItem(
  experience: ExperienceItem
): Promise<{ syncedToSupabase: boolean; store: CmsDynamicStore }> {
  const current = loadCmsStoreClient();
  const existsIdx = current.experiences.findIndex((e) => e.id === experience.id);
  const updatedExperiences =
    existsIdx >= 0
      ? current.experiences.map((e, i) => (i === existsIdx ? experience : e))
      : [...current.experiences, experience];

  const nextStore: CmsDynamicStore = {
    ...current,
    experiences: updatedExperiences,
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);

  if (isSupabaseConfigured()) {
    try {
      const supabase = createClient();
      if (supabase) {
        const { error } = await supabase.from("experiences").upsert({
          company: experience.company,
          role_en: experience.roleEn || experience.roleId,
          role_id: experience.roleId,
          employment_type: experience.employmentType,
          location: experience.location,
          period_label: experience.period,
          is_current: experience.isCurrent,
          highlights_en: experience.highlightsEn,
          highlights_id: experience.highlightsId,
          is_visible: true,
        });
        if (!error) {
          return { syncedToSupabase: true, store: nextStore };
        }
      }
    } catch {
      // Fallback
    }
  }

  return { syncedToSupabase: false, store: nextStore };
}

export async function deleteExperienceItem(
  id: string
): Promise<{ syncedToSupabase: boolean; store: CmsDynamicStore }> {
  const current = loadCmsStoreClient();
  const nextStore: CmsDynamicStore = {
    ...current,
    experiences: current.experiences.filter((e) => e.id !== id),
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);
  return { syncedToSupabase: false, store: nextStore };
}

/**
 * Synchronizes a Project Case Study item to Supabase (`public.projects`) and local store.
 */
export async function upsertProjectItem(
  project: ProjectCaseStudy
): Promise<{ syncedToSupabase: boolean; store: CmsDynamicStore }> {
  const current = loadCmsStoreClient();
  const existsIdx = current.projects.findIndex((p) => p.id === project.id);
  const updatedProjects =
    existsIdx >= 0
      ? current.projects.map((p, i) => (i === existsIdx ? project : p))
      : [...current.projects, project];

  const nextStore: CmsDynamicStore = {
    ...current,
    projects: updatedProjects,
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);

  if (isSupabaseConfigured()) {
    try {
      const supabase = createClient();
      if (supabase) {
        const { error } = await supabase.from("projects").upsert(
          {
            slug: project.slug,
            title: project.title,
            category: project.category,
            year_label: project.year,
            role_en: project.roleEn || project.roleId,
            role_id: project.roleId,
            summary_en: project.summaryEn || project.summaryId,
            summary_id: project.summaryId,
            problem_en: project.problemEn || project.summaryId,
            problem_id: project.problemId || project.summaryId,
            architecture_en: project.architectureEn || project.summaryId,
            architecture_id: project.architectureId || project.summaryId,
            live_url: project.liveUrl,
            repo_url: project.repoUrl,
            status: project.status,
            is_featured: project.featured,
          },
          { onConflict: "slug" }
        );
        if (!error) {
          return { syncedToSupabase: true, store: nextStore };
        }
      }
    } catch {
      // Fallback
    }
  }

  return { syncedToSupabase: false, store: nextStore };
}

export async function deleteProjectItem(
  id: string
): Promise<{ syncedToSupabase: boolean; store: CmsDynamicStore }> {
  const current = loadCmsStoreClient();
  const nextStore: CmsDynamicStore = {
    ...current,
    projects: current.projects.filter((p) => p.id !== id),
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);
  return { syncedToSupabase: false, store: nextStore };
}

/**
 * Synchronizes a Certificate item to Supabase (`public.certificates`) and local store.
 */
export async function upsertCertificateItem(
  cert: CertificateItem
): Promise<{ syncedToSupabase: boolean; store: CmsDynamicStore }> {
  const current = loadCmsStoreClient();
  const existsIdx = current.certificates.findIndex((c) => c.id === cert.id);
  const updatedCerts =
    existsIdx >= 0
      ? current.certificates.map((c, i) => (i === existsIdx ? cert : c))
      : [...current.certificates, cert];

  const nextStore: CmsDynamicStore = {
    ...current,
    certificates: updatedCerts.sort((a, b) => a.sortOrder - b.sortOrder),
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);

  if (isSupabaseConfigured()) {
    try {
      const supabase = createClient();
      if (supabase) {
        const { error } = await supabase.from("certificates").upsert(
          {
            id: cert.id,
            title: cert.title,
            issuer: cert.issuer,
            issue_date: cert.issueDate,
            credential_id: cert.credentialId || "",
            category: cert.category || "Kompetisi",
            image_url: cert.imageUrl,
            file_url: cert.fileUrl,
            verify_url: cert.verifyUrl,
            summary_id: cert.summaryId,
            summary_en: cert.summaryEn || cert.summaryId,
            sort_order: cert.sortOrder,
            is_visible: cert.isVisible,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "id" }
        );
        if (!error) {
          return { syncedToSupabase: true, store: nextStore };
        }
      }
    } catch {
      // Fallback
    }
  }

  return { syncedToSupabase: false, store: nextStore };
}

export async function deleteCertificateItem(
  id: string
): Promise<{ syncedToSupabase: boolean; store: CmsDynamicStore }> {
  const current = loadCmsStoreClient();
  const nextStore: CmsDynamicStore = {
    ...current,
    certificates: current.certificates.filter((c) => c.id !== id),
    updatedAt: new Date().toISOString(),
  };
  saveCmsStoreClient(nextStore);

  if (isSupabaseConfigured()) {
    try {
      const supabase = createClient();
      if (supabase) {
        await supabase.from("certificates").delete().eq("id", id);
        return { syncedToSupabase: true, store: nextStore };
      }
    } catch {
      // Fallback
    }
  }

  return { syncedToSupabase: false, store: nextStore };
}


