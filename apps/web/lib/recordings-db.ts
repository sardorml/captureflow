/// <reference types="@cloudflare/workers-types" />

import {
  DEFAULT_LIST_FILTERS,
  accessParam,
  orderBySql,
  type ListFilters,
} from "@/lib/list-filters";
import { getAppWebEnv } from "./cf-env";
import type { RecordingClient } from "./recording/limits";

export type RecordingVisibility = "public" | "workspace" | "private";
export type RecordingState = "pending" | "ready" | "failed";
export type RecordingSource = "instant" | "edited";
export type RecordingPreset = "recording";
export type WebcamState = "none" | "pending" | "ready" | "failed";

export type DashboardRecordingRow = {
  slug: string;
  userId: string;
  storageKey: string;
  posterKey: string | null;
  posterBlur: string | null;
  posterThumbKey: string | null;
  sizeBytes: number;
  // Screen plus webcam: what the recording takes of the storage quota.
  totalBytes: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  source: RecordingSource;
  preset: RecordingPreset;
  createdAt: number;
  lastViewedAt: number;
  viewCount: number;
  commentCount: number;
  reactionCount: number;
  title: string | null;
  state: RecordingState;
  visibility: RecordingVisibility;
  webcamStorageKey: string | null;
  webcamSizeBytes: number;
  webcamState: WebcamState;
  workspaceId: string | null;
  configJson: string | null;
  summaryChaptersJson: string | null;
  client: RecordingClient | null;
  sourceKey: string | null;
  originalsId: string | null;
  safeCopyJson: string | null;
  originalDeletedAt: number | null;
};

type D1Row = {
  slug: string;
  user_id: string;
  storage_key: string;
  poster_key: string | null;
  poster_blur: string | null;
  poster_thumb_key: string | null;
  size_bytes: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  source: string;
  preset: string;
  created_at: number;
  last_viewed_at: number;
  view_count: number;
  comment_count: number;
  reaction_count: number;
  title: string | null;
  state: string;
  visibility: string;
  webcam_storage_key: string | null;
  webcam_size_bytes: number;
  webcam_state: string;
  workspace_id: string | null;
  config_json: string | null;
  summary_chapters_json: string | null;
  client: string | null;
  source_key: string | null;
  originals_id: string | null;
  safe_copy_json: string | null;
  original_deleted_at: number | null;
};

const COLUMNS_SELECT =
  "slug, user_id, storage_key, poster_key, poster_blur, poster_thumb_key, size_bytes, duration_ms, width, height, " +
  "source, preset, created_at, last_viewed_at, view_count, title, state, " +
  "visibility, webcam_storage_key, webcam_size_bytes, webcam_state, workspace_id, " +
  "config_json, summary_chapters_json, client, source_key, originals_id, " +
  "safe_copy_json, original_deleted_at, " +
  "(SELECT COUNT(*) FROM recording_activity WHERE recording_activity.slug = recordings.slug AND recording_activity.kind = 'comment') AS comment_count, " +
  "(SELECT COUNT(*) FROM recording_activity WHERE recording_activity.slug = recordings.slug AND recording_activity.kind = 'reaction') AS reaction_count";

function rowFromD1(r: D1Row): DashboardRecordingRow {
  return {
    slug: r.slug,
    userId: r.user_id,
    storageKey: r.storage_key,
    posterKey: r.poster_key,
    posterBlur: r.poster_blur ?? null,
    posterThumbKey: r.poster_thumb_key ?? null,
    sizeBytes: r.size_bytes,
    totalBytes: r.size_bytes + (r.webcam_size_bytes ?? 0),
    durationMs: r.duration_ms,
    width: r.width,
    height: r.height,
    source: r.source as RecordingSource,
    preset: r.preset as RecordingPreset,
    createdAt: r.created_at,
    lastViewedAt: r.last_viewed_at,
    viewCount: r.view_count ?? 0,
    commentCount: r.comment_count ?? 0,
    reactionCount: r.reaction_count ?? 0,
    title: r.title ?? null,
    state: r.state as RecordingState,
    visibility: (r.visibility as RecordingVisibility) ?? "public",
    webcamStorageKey: r.webcam_storage_key ?? null,
    webcamSizeBytes: r.webcam_size_bytes ?? 0,
    webcamState: (r.webcam_state as WebcamState) ?? "none",
    workspaceId: r.workspace_id ?? null,
    configJson: r.config_json ?? null,
    summaryChaptersJson: r.summary_chapters_json ?? null,
    client: (r.client as RecordingClient | null) ?? null,
    sourceKey: r.source_key ?? null,
    originalsId: r.originals_id ?? null,
    safeCopyJson: r.safe_copy_json ?? null,
    originalDeletedAt: r.original_deleted_at ?? null,
  };
}

async function getDb(): Promise<D1Database> {
  const env = await getAppWebEnv();
  if (!env?.DB) {
    throw new Error(
      "D1 binding (DB) not available. Run under OpenNext / Cloudflare.",
    );
  }
  return env.DB;
}

export async function listRecordingsForUser(
  userId: string,
): Promise<DashboardRecordingRow[]> {
  const db = await getDb();
  const res = await db
    .prepare(
      `SELECT ${COLUMNS_SELECT} FROM recordings
         WHERE user_id = ?1
         ORDER BY created_at DESC`,
    )
    .bind(userId)
    .all<D1Row>();
  return res.results.map(rowFromD1);
}

// What the viewer may see of a workspace: everything but other members'
// private recordings, narrowed to one visibility when ?3 names it. The list
// and the count must agree on this.
const VISIBLE_IN_WORKSPACE =
  "workspace_id = ?1 AND (visibility != 'private' OR user_id = ?2) AND (?3 = '' OR visibility = ?3)";

export async function listRecordingsForWorkspace(
  workspaceId: string,
  viewerUserId: string,
  page: { limit: number; offset: number },
  filters: ListFilters = DEFAULT_LIST_FILTERS,
): Promise<DashboardRecordingRow[]> {
  const db = await getDb();
  const res = await db
    .prepare(
      `SELECT ${COLUMNS_SELECT} FROM recordings
         WHERE ${VISIBLE_IN_WORKSPACE}
         ORDER BY ${orderBySql(filters.sort)}
         LIMIT ?4 OFFSET ?5`,
    )
    .bind(
      workspaceId,
      viewerUserId,
      accessParam(filters.access),
      page.limit,
      page.offset,
    )
    .all<D1Row>();
  return res.results.map(rowFromD1);
}

export async function countRecordingsForWorkspace(
  workspaceId: string,
  viewerUserId: string,
  filters: ListFilters = DEFAULT_LIST_FILTERS,
): Promise<number> {
  const db = await getDb();
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM recordings WHERE ${VISIBLE_IN_WORKSPACE}`,
    )
    .bind(workspaceId, viewerUserId, accessParam(filters.access))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function getRecordingForUser(
  userId: string,
  slug: string,
): Promise<
  | (DashboardRecordingRow & { posterKey: string | null; storageKey: string })
  | null
> {
  const db = await getDb();
  const r = await db
    .prepare(
      `SELECT ${COLUMNS_SELECT} FROM recordings
         WHERE slug = ?1 AND user_id = ?2
         LIMIT 1`,
    )
    .bind(slug, userId)
    .first<D1Row>();
  return r ? rowFromD1(r) : null;
}

export async function updateRecordingTitleForUser(
  userId: string,
  slug: string,
  title: string | null,
): Promise<boolean> {
  const db = await getDb();
  const res = await db
    .prepare(
      `UPDATE recordings SET title = ?3
         WHERE slug = ?1 AND user_id = ?2`,
    )
    .bind(slug, userId, title)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// `hides` when the config has a blur: files that show what it covers have to go.
export async function updateRecordingConfigForUser(
  userId: string,
  slug: string,
  configJson: string,
  hides: boolean,
): Promise<boolean> {
  const db = await getDb();
  const res = await db
    .prepare(
      `UPDATE recordings
          SET config_json = ?3,
              hide_due_at = CASE
                WHEN ?4 THEN COALESCE(hide_due_at, 0) ELSE hide_due_at END
        WHERE slug = ?1 AND user_id = ?2`,
    )
    .bind(slug, userId, configJson, hides ? 1 : 0)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// Null clears the owner's edits so the auto transcript shows again.
export async function updateTranscriptEditsForUser(
  userId: string,
  slug: string,
  editedJson: string | null,
): Promise<boolean> {
  const db = await getDb();
  const res = await db
    .prepare(
      `UPDATE recording_transcripts SET edited_json = ?3, updated_at = ?4
         WHERE slug = ?1
           AND EXISTS (SELECT 1 FROM recordings WHERE slug = ?1 AND user_id = ?2)`,
    )
    .bind(slug, userId, editedJson, Date.now())
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function updateRecordingVisibilityForUser(
  userId: string,
  slug: string,
  visibility: RecordingVisibility,
): Promise<boolean> {
  const db = await getDb();
  const res = await db
    .prepare(
      `UPDATE recordings SET visibility = ?3
         WHERE slug = ?1 AND user_id = ?2`,
    )
    .bind(slug, userId, visibility)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deleteRecordingForUser(
  userId: string,
  slug: string,
): Promise<boolean> {
  const db = await getDb();
  const res = await db
    .prepare(`DELETE FROM recordings WHERE slug = ?1 AND user_id = ?2`)
    .bind(slug, userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function getRecordingForAdmin(
  actorUserId: string,
  slug: string,
): Promise<DashboardRecordingRow | null> {
  const db = await getDb();
  const r = await db
    .prepare(
      `SELECT ${COLUMNS_SELECT}
         FROM recordings
         WHERE slug = ?1
           AND (
             user_id = ?2
             OR workspace_id IN (
               SELECT id FROM workspace WHERE owner_user_id = ?2
             )
           )
         LIMIT 1`,
    )
    .bind(slug, actorUserId)
    .first<D1Row>();
  return r ? rowFromD1(r) : null;
}

export async function updateRecordingVisibilityForAdmin(
  actorUserId: string,
  slug: string,
  visibility: RecordingVisibility,
): Promise<boolean> {
  const db = await getDb();
  const res = await db
    .prepare(
      `UPDATE recordings SET visibility = ?3
         WHERE slug = ?1
           AND (
             user_id = ?2
             OR workspace_id IN (
               SELECT id FROM workspace WHERE owner_user_id = ?2
             )
           )`,
    )
    .bind(slug, actorUserId, visibility)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deleteRecordingForAdmin(
  actorUserId: string,
  slug: string,
): Promise<boolean> {
  const db = await getDb();
  const res = await db
    .prepare(
      `DELETE FROM recordings
         WHERE slug = ?1
           AND (
             user_id = ?2
             OR workspace_id IN (
               SELECT id FROM workspace WHERE owner_user_id = ?2
             )
           )`,
    )
    .bind(slug, actorUserId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// Despite the name, removes all recording_activity (reactions + comments).
// recording_activity rows cascade with the recording (migration 0008).
