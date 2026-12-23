import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { getWorkspaceById } from "@captureflow/quota";
import { readThemeFromCookieHeader } from "@captureflow/ui/theme";
import { getAppWebEnv } from "@/lib/cf-env";
import { requireSessionOrStall } from "@/lib/session-guard";
import { SessionStalled } from "@/components/session-stalled";
import { AppI18n } from "@/components/app-i18n";
import { getRecordingForUser } from "@/lib/recordings-db";
import {
  parseRecordingConfigJson,
  recordingBackgroundImageFile,
  recordingBackgroundImageKey,
} from "@/lib/recording-config";
import { getTranscript } from "@/lib/recording/db";
import { withVersion } from "@/lib/recording/media-url";
import {
  isCurrentCopy,
  isOriginalPrivate,
  parseSafeCopy,
  sourceUrl,
} from "@/lib/recording/safe-copy";
import { resolveTranscript } from "@/lib/recording/transcript";
import { CDN_BASE_URL, viewUrlFor } from "@/lib/site";
import { RecordingEditor } from "./RecordingEditor";

export const dynamic = "force-dynamic";

export default async function RecordingEditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await requireSessionOrStall();
  if (!session) {
    return (
      <AppI18n>
        <SessionStalled />
      </AppI18n>
    );
  }
  const recording = await getRecordingForUser(session.user.id, id);
  if (!recording) notFound();

  const initialConfig = parseRecordingConfigJson(recording.configJson);
  const env = await getAppWebEnv();
  const [transcriptRow, workspaceRow] = await Promise.all([
    getTranscript(id),
    env?.DB && recording.workspaceId
      ? getWorkspaceById(env.DB, recording.workspaceId)
      : null,
  ]);
  const {
    transcript,
    hasEdits,
    status: transcriptStatus,
  } = resolveTranscript(transcriptRow);

  // Always the original, by an address that stays good when a blur moves the file.
  const videoUrl = withVersion(sourceUrl(id, "video"), recording.sizeBytes);
  const posterUrl = recording.posterKey
    ? withVersion(sourceUrl(id, "poster"), recording.sizeBytes)
    : undefined;
  const webcamUrl =
    recording.webcamStorageKey && recording.webcamState === "ready"
      ? `${CDN_BASE_URL}/${recording.webcamStorageKey}?v=${recording.webcamSizeBytes}`
      : null;
  const backgroundFile = recordingBackgroundImageFile(initialConfig.background);
  const viewUrl = viewUrlFor(recording.slug);
  const theme = readThemeFromCookieHeader((await headers()).get("cookie"));

  return (
    <RecordingEditor
      initialTheme={theme}
      slug={recording.slug}
      initialTitle={recording.title}
      videoUrl={videoUrl}
      posterUrl={posterUrl}
      webcamUrl={webcamUrl}
      viewUrl={viewUrl}
      width={recording.width}
      height={recording.height}
      durationMs={recording.durationMs}
      sizeBytes={recording.totalBytes}
      viewCount={recording.viewCount}
      createdAt={recording.createdAt}
      initialVisibility={recording.visibility}
      initialConfig={initialConfig}
      initialBackgroundImageUrl={
        backgroundFile
          ? `${CDN_BASE_URL}/${recordingBackgroundImageKey(backgroundFile)}`
          : null
      }
      initialTranscript={transcript}
      transcriptStatus={transcriptStatus}
      transcriptHasEdits={hasEdits}
      initialState={recording.state}
      originalDeleted={recording.originalDeletedAt !== null}
      canDeleteOriginal={
        isOriginalPrivate(recording) &&
        isCurrentCopy(
          parseSafeCopy(recording.safeCopyJson),
          initialConfig.blurs,
        )
      }
      workspaceName={workspaceRow?.name ?? null}
      allowPublicLinks={workspaceRow?.allow_public_links ?? true}
    />
  );
}
