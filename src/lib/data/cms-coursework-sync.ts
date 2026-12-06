"use client";

import type { KwuSessionItem } from "@/data/site";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  loadCmsStoreClient,
  upsertCourseworkSession,
  type CmsDynamicStore,
} from "@/lib/data/cms-persistence";

export interface CourseworkSyncStatus {
  liveCount: number | null;
  unsyncedNumbers: number[];
  hasAuthSession: boolean;
  isAdminRegistered: boolean | null;
  authEmail: string | null;
  errorMessage?: string;
  mergedSessions?: KwuSessionItem[];
}

interface CourseworkRow {
  id?: string;
  session_number: number;
  code?: string;
  title_id?: string;
  title_en?: string;
  desc_id?: string;
  desc_en?: string;
  session_date?: string;
  attendance_status?: KwuSessionItem["attendanceStatus"];
  attendance_proof_url?: string | null;
  task_title?: string;
  task_description?: string;
  task_url?: string;
  task_status?: KwuSessionItem["taskStatus"];
  is_visible?: boolean;
}

function mapCourseworkRow(row: CourseworkRow): KwuSessionItem {
  return {
    id: row.id || `kwu-${String(row.session_number).padStart(2, "0")}`,
    number: row.session_number,
    code:
      row.code || `PERTEMUAN ${String(row.session_number).padStart(2, "0")}`,
    titleId: row.title_id || "",
    titleEn: row.title_en || row.title_id || "",
    descId: row.desc_id || "",
    descEn: row.desc_en || row.desc_id || "",
    sessionDate: row.session_date || `Minggu ${row.session_number} · 2026`,
    attendanceStatus: row.attendance_status || "Hadir",
    attendanceProofUrl:
      row.attendance_proof_url ||
      `/coursework/proof-session-${row.session_number}.png`,
    taskTitle: row.task_title || undefined,
    taskDescription: row.task_description || undefined,
    taskUrl: row.task_url || undefined,
    taskStatus: row.task_status || undefined,
  };
}

export async function fetchLiveCourseworkStatus(
  localSessions: KwuSessionItem[]
): Promise<CourseworkSyncStatus> {
  if (!isSupabaseConfigured()) {
    return {
      liveCount: null,
      unsyncedNumbers: [],
      hasAuthSession: false,
      isAdminRegistered: null,
      authEmail: null,
      errorMessage: "Supabase belum dikonfigurasi.",
    };
  }

  const supabase = createClient();
  if (!supabase) {
    return {
      liveCount: null,
      unsyncedNumbers: [],
      hasAuthSession: false,
      isAdminRegistered: null,
      authEmail: null,
      errorMessage: "Client Supabase gagal diinisialisasi.",
    };
  }

  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const hasAuthSession = Boolean(user);
    const authEmail = user?.email ?? null;

    let isAdminRegistered: boolean | null = null;
    if (user) {
      const { data: adminRow } = await supabase
        .from("admin_users")
        .select("id, role")
        .eq("id", user.id)
        .maybeSingle();
      isAdminRegistered = Boolean(adminRow);
    }

    const { data, error } = await supabase
      .from("coursework_sessions")
      .select("*")
      .order("session_number", { ascending: true });

    if (error) {
      return {
        liveCount: null,
        unsyncedNumbers: localSessions.map((s) => s.number),
        hasAuthSession,
        isAdminRegistered,
        authEmail,
        errorMessage: error.message,
      };
    }

    const liveSessions = ((data as CourseworkRow[]) || [])
      .filter((r) => r.is_visible !== false)
      .map(mapCourseworkRow);

    const liveNumbers = new Set(liveSessions.map((s) => s.number));
    const localOnlySessions = localSessions.filter(
      (s) => !liveNumbers.has(s.number)
    );
    const unsyncedNumbers = localOnlySessions
      .map((s) => s.number)
      .sort((a, b) => a - b);

    const mergedSessions = [...liveSessions, ...localOnlySessions].sort(
      (a, b) => a.number - b.number
    );

    return {
      liveCount: liveSessions.length,
      unsyncedNumbers,
      hasAuthSession,
      isAdminRegistered,
      authEmail,
      mergedSessions,
    };
  } catch (err) {
    return {
      liveCount: null,
      unsyncedNumbers: localSessions.map((s) => s.number),
      hasAuthSession: false,
      isAdminRegistered: null,
      authEmail: null,
      errorMessage:
        err instanceof Error ? err.message : "Gagal memeriksa status Supabase.",
    };
  }
}

export async function syncUnsyncedCourseworkSessions(
  sessions: KwuSessionItem[],
  targetNumbers: number[]
): Promise<{
  syncedCount: number;
  failedNumbers: number[];
  lastError?: string;
  store: CmsDynamicStore;
}> {
  const targets = sessions.filter((s) => targetNumbers.includes(s.number));
  let syncedCount = 0;
  const failedNumbers: number[] = [];
  let lastError: string | undefined;
  let latestStore = loadCmsStoreClient();

  for (const session of targets) {
    const res = await upsertCourseworkSession(session);
    latestStore = res.store;
    if (res.syncedToSupabase) {
      syncedCount += 1;
    } else {
      failedNumbers.push(session.number);
      lastError = res.errorMessage;
    }
  }

  return { syncedCount, failedNumbers, lastError, store: latestStore };
}
