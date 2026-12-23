import { preconnect } from "react-dom";
import { can, getWorkspaceById, listMembers } from "@captureflow/quota";
import { requireSession } from "@/lib/session-guard";
import { R2_PUBLIC_BASE_URL } from "@/lib/site";
import { getAppWebEnv } from "@/lib/cf-env";
import {
  countRecordingsForWorkspace,
  listRecordingsForWorkspace,
  type DashboardRecordingRow,
} from "@/lib/recordings-db";
import { viewerMediaUrl, withVersion } from "@/lib/recording/media-url";
import { viewerRecording } from "@/lib/recording/safe-copy";
import { resolveCurrentWorkspace } from "@/lib/current-workspace";
import {
  PAGE_SIZE,
  hydratePageNumber,
  pageCount,
  pageOffset,
} from "@/lib/pagination";
import { hydrateListFilters } from "@/lib/list-filters";
import { getAppI18n } from "@/lib/i18n/app/server";
import { plural } from "@/lib/i18n/format";
import { RecordingsList, type RecordingCardRow } from "../../RecordingsList";
import { Pager } from "../../_components/Pager";
import { PageHeader } from "../PageHeader";

export const dynamic = "force-dynamic";

export default async function RecordingsPage({
  searchParams,
}: {
  searchParams: Promise<{
    page?: string | string[];
    access?: string | string[];
    sort?: string | string[];
  }>;
}) {
  // Re-check: the layout's session narrowing doesn't cross the segment boundary.
  const session = await requireSession();
  const { messages, lang } = await getAppI18n();
  const copy = messages.library.recording;

  const current = await resolveCurrentWorkspace(
    session.user.id,
    session.user.name ?? null,
  );
  const viewingOwnWorkspace = current.role === "owner";

  const env = await getAppWebEnv();
  const params = await searchParams;
  const filters = hydrateListFilters(params);
  const total = await countRecordingsForWorkspace(
    current.workspace.id,
    session.user.id,
    filters,
  );
  const page = hydratePageNumber(params.page, total);
  const [recordings, members, workspaceRow] = await Promise.all([
    listRecordingsForWorkspace(
      current.workspace.id,
      session.user.id,
      { limit: PAGE_SIZE, offset: pageOffset(page) },
      filters,
    ),
    env?.DB ? listMembers(env.DB, current.workspace.id) : Promise.resolve([]),
    env?.DB
      ? getWorkspaceById(env.DB, current.workspace.id)
      : Promise.resolve(null),
  ]);
  const allowPublicLinks = workspaceRow?.allow_public_links ?? true;
  const ownerNames = new Map<string, string>(
    members.map((m) => [m.user_id, m.name?.trim() || m.email]),
  );
  const ownerImages: Record<string, string> = {};
  for (const m of members) {
    if (m.image) ownerImages[m.user_id] = m.image;
  }

  const cards = await Promise.all(recordings.map(toCardRow));
  // Public posters come from the CDN host: open that connection with the HTML.
  if (recordings.some((r) => r.visibility === "public")) {
    preconnect(env?.R2_PUBLIC_BASE_URL ?? R2_PUBLIC_BASE_URL);
  }
  const subtitle = plural(copy.count, total, lang);

  return (
    <>
      <PageHeader
        title={copy.pageTitle}
        subtitle={subtitle}
        showRecord={can(current.role, "record")}
      />
      <div className="mt-6">
        <RecordingsList
          recordings={cards}
          filters={filters}
          viewerUserId={session.user.id}
          viewerIsWorkspaceOwner={viewingOwnWorkspace}
          allowPublicLinks={allowPublicLinks}
          workspaceName={current.workspace.name}
          ownerNames={Object.fromEntries(ownerNames)}
          ownerImages={ownerImages}
        />
        <Pager page={page} pageCount={pageCount(total)} />
      </div>
    </>
  );
}

async function toCardRow(
  recording: DashboardRecordingRow,
): Promise<RecordingCardRow> {
  // Members browse here too, so a card shows what viewers get.
  const shown = viewerRecording(recording);
  const {
    storageKey,
    sourceKey,
    posterKey,
    posterThumbKey,
    webcamStorageKey,
    originalsId: _originalsId,
    safeCopyJson: _safeCopyJson,
    ...row
  } = shown ?? { ...recording, posterKey: null, posterThumbKey: null };
  const keys = { ...row, posterKey, posterThumbKey };
  // The card-sized thumbnail where the cron or the upload has made one.
  const posterSource = posterThumbKey ?? posterKey;
  const posterUrl = posterSource
    ? await viewerMediaUrl(keys, posterSource)
    : null;
  const videoUrl =
    shown && row.state === "ready"
      ? withVersion(
          await viewerMediaUrl(keys, sourceKey ?? storageKey),
          row.sizeBytes,
        )
      : null;
  const webcamUrl =
    videoUrl && webcamStorageKey && row.webcamState === "ready"
      ? `${await viewerMediaUrl(row, webcamStorageKey)}?v=${row.webcamSizeBytes}`
      : null;
  return {
    ...row,
    posterBlur: shown ? row.posterBlur : null,
    // Where the blurs are says what they hide.
    configJson: shown ? row.configJson : null,
    sizeBytes: recording.sizeBytes,
    posterUrl,
    videoUrl,
    webcamUrl,
    videoThumbUrl: posterUrl ? null : videoUrl,
  };
}
