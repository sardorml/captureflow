import type {
  RecordingCaptureSource,
  RecordingClient,
  RecordingQualityId,
  RecordingSource,
  RecordingPreset,
  RecordingState,
} from "./limits";

export type RecordingVisibility = "public" | "workspace" | "private";

// Companion webcam stream state. Mirrors the screen file's `state`
// machine, plus a `'none'` sentinel for recordings without a camera.
export type WebcamState = "none" | "pending" | "ready" | "failed";

export type RecordingRow = {
  slug: string;
  deviceId: string;
  storageKey: string;
  posterKey: string | null;
  // A tiny JPEG of the poster as a data URL (lib/recording/poster-blur.ts).
  posterBlur: string | null;
  // Card-sized JPEG under a content-addressed key (packages/shared/src/object-keys.ts).
  posterThumbKey: string | null;
  uploadId: string | null;
  sizeBytes: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  source: RecordingSource;
  preset: RecordingPreset;
  // What recorded it, what it captured and at which preset; null when the
  // client predates the fields.
  client: RecordingClient | null;
  captureSource: RecordingCaptureSource | null;
  quality: RecordingQualityId | null;
  createdAt: number;
  lastViewedAt: number;
  viewCount: number;
  title: string | null;
  state: RecordingState;
  // Owning user from better-auth (null for anonymous / pre-auth recordings).
  userId: string | null;
  // Workspace owning the recording, stamped at upload time so the viewer auth gate can check membership in one indexed lookup (no user_id → workspace_member hop). Null for legacy anonymous uploads.
  workspaceId: string | null;
  visibility: RecordingVisibility;
  // Companion webcam fields. The desktop uploads a parallel webcam WebM (video + mic audio); the web edit page composites it over the screen MP4 at play time.
  webcamStorageKey: string | null;
  webcamUploadId: string | null;
  webcamSizeBytes: number;
  webcamState: WebcamState;
  configJson: string | null;
  summaryChaptersJson: string | null;
  // The devices it was made from (lib/recording/capture-report.ts); null before the client reported.
  captureJson: string | null;
  // What keeps a blurred recording's original from viewers (migration 0041).
  sourceKey: string | null;
  originalsId: string | null;
  hideDueAt: number | null;
  safeCopyJson: string | null;
  safeJobJson: string | null;
  originalDeletedAt: number | null;
};

export type InitRequest = {
  contentType: string;
  source: RecordingSource;
  preset?: RecordingPreset;
  durationMs?: number;
  width?: number;
  height?: number;
  title?: string;
  // Initial visibility for an authenticated upload. Ignored without a valid bearer token: anonymous uploads always land public, since there's no owner to gate against.
  visibility?: RecordingVisibility;
  // When true, /api/init reserves a second R2 multipart upload for a parallel webcam companion and returns `webcamUploadId` + `webcamStorageKey`. Omit / false for single-stream (no camera).
  hasWebcam?: boolean;
  // Target workspace for the new recording. The bearer user must be a member; on mismatch we silently fall back to their personal workspace so a stale client never blocks an upload. Omitted means personal workspace.
  workspaceId?: string;
  client?: RecordingClient;
  captureSource?: RecordingCaptureSource;
  quality?: RecordingQualityId;
};

/*
 * Single emoji reaction on a recording at a video timestamp. Since migration
 * 0010 reactions carry the user's better-auth id + display name; legacy
 * rows have nulls and render as "Anonymous".
 */
export type RecordingReaction = {
  id: number;
  slug: string;
  emoji: string;
  timestampMs: number;
  createdAt: number;
  userId: string | null;
  userName: string | null;
  // Joined from `users.image` at read time so an avatar swap shows up across existing reaction/comment rows without backfilling. Null for legacy anonymous rows + visitors with no avatar.
  userImage: string | null;
};

// One viewer of a recording, as `recording_views` has them; the name, email
// and image are joined from `users` at read time and null for anonymous rows.
export type RecordingViewerEntry = {
  userId: string | null;
  name: string | null;
  email: string | null;
  image: string | null;
  lastViewedAt: number;
  views: number;
};

export type AddReactionRequest = {
  emoji: string;
  timestampMs: number;
};

export type AddReactionResponse = {
  reaction: RecordingReaction;
};

export type ListReactionsResponse = {
  reactions: RecordingReaction[];
};

/*
 * Free-form comment on a recording by a signed-in user. `timestampMs` is the
 * optional video offset the comment was anchored to (clicking the chip
 * seeks there). Stored in `recording_activity` with `kind='comment'`; see
 * migration 0012.
 */
export type RecordingComment = {
  id: number;
  slug: string;
  userId: string;
  userName: string;
  // Joined from `users.image` at read time — see RecordingReaction.userImage.
  userImage: string | null;
  body: string;
  createdAt: number;
  timestampMs: number | null;
};

export type AddCommentRequest = {
  body: string;
  timestampMs?: number | null;
};

export type AddCommentResponse = {
  comment: RecordingComment;
};

export type ListCommentsResponse = {
  comments: RecordingComment[];
};

/*
 * `remainingBytes` is how far this recording may grow: on the free tier its
 * own byte ceiling, on a paid one what is left of the pooled storage. The
 * client stops itself there. Absent means unmetered, which is a dev device,
 * where no cap was read.
 */
export type InitResponse = {
  slug: string;
  uploadId: string;
  storageKey: string;
  remainingBytes?: number;
  // Free-tier length cap for this recording; finalize refuses anything longer. Absent means uncapped.
  maxDurationMs?: number;
  // Highest preset this workspace may record at; init refuses a higher declared one. Absent means any.
  maxQuality?: RecordingQualityId;
  // Present only when the request set `hasWebcam: true`. The desktop streams webcam parts to `/api/webcam-part?slug=…&part=N` against this uploadId.
  webcamUploadId?: string;
  webcamStorageKey?: string;
};

/*
 * Part uploads use native R2 bindings (no presigned URLs): the client
 * POSTs each chunk to /api/part?slug=...&part=N and the Worker forwards
 * it to R2. The response ETag must be echoed back in /api/finalize.
 */
export type PartResponse = {
  partNumber: number;
  etag: string;
};

/*
 * Newer recorders POST the file in small pieces to /api/r/segment and
 * finalize with `segments: true`; the server builds the parts from them.
 * Older ones send their own parts.
 */
export type SegmentFinalizeRequest = {
  slug: string;
  segments: true;
  sizeBytes: number;
  durationMs?: number;
  capture?: CaptureReport;
  waveform?: WaveformUpload;
};

export type PartsFinalizeRequest = {
  slug: string;
  parts: { partNumber: number; etag: string }[];
  sizeBytes: number;
  // Uploads stream while recording, so /init can't know it yet.
  durationMs?: number;
  capture?: CaptureReport;
  waveform?: WaveformUpload;
};

/*
 * What the recording was made from, a copy of the engine's CaptureReport
 * (packages/engine/src/media/capture-report.ts). Stored as capture_json so a
 * recording with no sound or camera can be traced to the device picked.
 */
export type CaptureDevice = {
  requested: boolean;
  acquired: boolean;
  deviceId?: string;
  label?: string;
  sampleRate?: number;
  channelCount?: number;
};

export type CaptureAudio =
  | { muxed: "aac"; sampleRate: number; channelCount: number; bitrate: number }
  | { muxed: "webcam" }
  | { muxed: "none"; reason: string };

export type CaptureReport = {
  userAgent: string;
  surface: string | null;
  camera: CaptureDevice;
  mic: CaptureDevice;
  audio: CaptureAudio;
  warnings: string[];
};

export type FinalizeRequest = SegmentFinalizeRequest | PartsFinalizeRequest;

export type RecordingStream = "screen" | "webcam";

// The mic's peaks the recorder measured, WAVEFORM_BUCKETS of them, for the file the mic went into.
export type WaveformUpload = {
  track: RecordingStream;
  peaks: number[];
};

export type UploadSegment = { offset: number; size: number };

// GET /api/r/segment: how far from byte 0 the server has the stream.
export type SegmentCoverageResponse = { covered: number };

export type FinalizeResponse = {
  url: string;
};

export type AbortRequest = {
  slug: string;
};

export type RecordingApiError = {
  error: string;
  code?: string;
};

/*
 * The recorder uploads the mic as short standalone audio chunks
 * (POST /api/r/audio-part) and, once the video is finalized, asks for the
 * transcript with the chunk layout. Times are recording time in milliseconds
 * (pauses removed), the same clock as `durationMs`.
 */
export type TranscribeRequest = {
  slug: string;
  language?: string;
  parts: { partNumber: number; startMs: number; endMs: number }[];
};

export type TranscriptWord = {
  text: string;
  startMs: number;
  endMs: number;
};

export type TranscriptSegment = {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  words?: TranscriptWord[];
};

export type RecordingTranscript = {
  version: 1;
  language: string | null;
  segments: TranscriptSegment[];
};

export type TranscriptStatus = "none" | "pending" | "ready" | "failed";

export type TranscriptResponse = {
  status: TranscriptStatus;
  transcript: RecordingTranscript | null;
  hasEdits: boolean;
};

export type TranscriptRow = {
  slug: string;
  status: "pending" | "ready" | "failed";
  language: string | null;
  partCount: number;
  autoJson: string | null;
  editedJson: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

export type TranscriptPartRow = {
  slug: string;
  partNumber: number;
  storageKey: string;
  startMs: number;
  endMs: number;
  segmentsJson: string | null;
  updatedAt: number;
};

export type TranscriptionJobMessage = {
  slug: string;
  partNumber: number;
};
