import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import type { Metadata } from "next";
import {
  getOwnerName,
  getRecording,
  getTranscript,
  listComments,
  listReactions,
  listViewers,
  recordView,
  touchLastViewed,
} from "@/lib/recording/db";
import { hydrateStartSeconds } from "@/lib/recording/share-time";
import { viewerKeyFor } from "@/lib/recording/viewer-key";
import { resolveTranscript } from "@/lib/recording/transcript";
import {
  verifySession,
  type VerifiedSession,
} from "@/lib/recording/verify-session";
import { canViewResource } from "@/lib/visibility";
import type { RecordingRow, RecordingVisibility } from "@/lib/recording/types";
import {
  posterMimeOf,
  backgroundImageUrlFor,
  exportSourcesFor,
  viewerMediaUrl,
  withVersion,
} from "@/lib/recording/media-url";
import { mediaKeyOf, viewerRecording } from "@/lib/recording/safe-copy";
import { safeStatusOf } from "@/lib/recording/safe-job";
import { parseRecordingConfigJson } from "@/lib/recording-config";
import { parseSummaryChaptersJson } from "@/lib/recording/summary-chapters";
import { isValidSlug } from "@/lib/recording/slug";
import { shareTitle } from "@/lib/recording/title";
import { formatDuration } from "@/lib/format";
import { getAppI18n } from "@/lib/i18n/app/server";
import { fmt } from "@/lib/i18n/format";
import {
  APP_WEB_SITE_URL,
  PRODUCT_NAME,
  RECORDING_SITE_URL,
  embedUrlFor,
  viewUrlFor,
} from "@/lib/site";
import { ViewerNav } from "../../_components/screenshot";
import { AppThemeToggle } from "@/components/app-theme-toggle";
import {
  readThemeFromCookieHeader,
  readThemePreferenceFromCookieHeader,
} from "@captureflow/ui/theme";
import { getWorkspaceForUpload } from "@/lib/recording/quota";
import { AuthSync } from "./AuthSync";
import { PendingRecording } from "./PendingRecording";
import { SafeCopyMaker } from "./SafeCopyMaker";
import { RequestAccess } from "./RequestAccess";
import { SessionLoadingShell } from "./SessionLoadingShell";
import { AuthPrompt } from "./AuthPrompt";
import { RecordingActions } from "./RecordingActions";
import { shareImageLinkFor } from "@/lib/recording/share-image-link";
import { RecordingViewer } from "./RecordingViewer";
import { UpgradeBanner, getFreePlanUsage } from "./UpgradeBanner";
import { NotificationsBell } from "@/app/_components/NotificationsBell";
import { SidebarDrawer } from "@/app/_components/SidebarDrawer";
import { ViewerUserMenu } from "@/app/_components/ViewerUserMenu";
import { Sidebar } from "@/app/(dashboard)/Sidebar";
import { MARKETING_SITE_URL } from "@/lib/site";
import { isSelfHosted } from "@captureflow/quota";
import { getAppWebEnv } from "@/lib/cf-env";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { id } = await params;
  if (!isValidSlug(id)) {
    return { title: PRODUCT_NAME, robots: { index: false, follow: false } };
  }

  const row = await getRecording(id);
  if (!row) {
    return { title: PRODUCT_NAME, robots: { index: false, follow: false } };
  }
  const meta = (await getAppI18n()).messages.viewer.meta;
  if (row.state === "pending") {
    return {
      title: fmt(meta.preparingTitle, { product: PRODUCT_NAME }),
      robots: { index: false, follow: false },
    };
  }
  if (row.state !== "ready") {
    return { title: PRODUCT_NAME, robots: { index: false, follow: false } };
  }
  // Non-public recordings: unauthorized visitors get a flat "Not found" so
  // metadata reveals nothing more than a deleted row.
  if (row.visibility !== "public") {
    const cookieHeader = (await headers()).get("cookie");
    const visitorResult = await verifySession(cookieHeader);
    const visitor = visitorResult === "unknown" ? null : visitorResult;
    if (!canViewResource(visitor, row)) return { title: meta.notFoundTitle };
  }

  const title = row.title ? shareTitle(row.title) : PRODUCT_NAME;
  const description = row.durationMs
    ? fmt(meta.descriptionTimed, {
        duration: formatDuration(row.durationMs),
        product: PRODUCT_NAME,
      })
    : fmt(meta.description, { product: PRODUCT_NAME });
  const page = {
    title,
    description,
    // noindex: user-generated recordings must never surface in organic search.
    robots: { index: false, follow: false },
  };
  const openGraph = {
    type: "video.other" as const,
    url: viewUrlFor(id),
    title,
    description,
    siteName: PRODUCT_NAME,
  };
  const media = viewerRecording(row);
  if (!media) {
    return {
      ...page,
      openGraph,
      twitter: { card: "summary", title, description },
    };
  }

  const [videoUrlRaw, posterUrlRaw] = await Promise.all([
    viewerMediaUrl(media, mediaKeyOf(media)),
    media.posterKey
      ? viewerMediaUrl(media, media.posterKey)
      : Promise.resolve(undefined),
  ]);
  // Content-version query so a post-finalize mutation of the same R2 key
  // (e.g. poster regeneration) yields a distinct URL and bypasses caching.
  const versioned = (url: string) =>
    new URL(withVersion(url, media.sizeBytes), RECORDING_SITE_URL).href;
  const videoUrl = versioned(videoUrlRaw);
  const posterUrl = posterUrlRaw ? versioned(posterUrlRaw) : undefined;

  // Facebook/Instagram skip the image without explicit og:image dimensions.
  const framed = await shareImageLinkFor(media);
  const imageUrl = framed?.url ?? posterUrl;
  const posterType = framed ? "image/jpeg" : posterMimeOf(media.posterKey);
  const imageWidth = framed?.width ?? row.width ?? 1280;
  const imageHeight = framed?.height ?? row.height ?? 720;

  return {
    ...page,
    openGraph: {
      ...openGraph,
      images: imageUrl
        ? [
            {
              url: imageUrl,
              secureUrl: imageUrl,
              type: posterType,
              width: imageWidth,
              height: imageHeight,
              alt: title,
            },
          ]
        : undefined,
      videos: [
        {
          url: videoUrl,
          secureUrl: videoUrl,
          width: row.width ?? undefined,
          height: row.height ?? undefined,
          type: "video/mp4",
        },
      ],
    },
    twitter: {
      card: "player",
      title,
      description,
      images: imageUrl ? [imageUrl] : undefined,
      players: [
        {
          // X frames this address, and only /embed allows framing.
          playerUrl: embedUrlFor(id),
          streamUrl: videoUrl,
          width: row.width ?? 1280,
          height: row.height ?? 720,
        },
      ],
    },
  };
}

export default async function RecordingPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const { id } = await params;
  const startAtSeconds = hydrateStartSeconds((await searchParams).t);
  if (!isValidSlug(id)) notFound();

  const row = await getRecording(id);
  if (!row) notFound();

  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie");
  const theme = readThemeFromCookieHeader(cookieHeader);
  const themePreference = readThemePreferenceFromCookieHeader(cookieHeader);
  // /api/r/init reserves the id at record-start so desktop hands the user a
  // copyable link immediately; the row flips to 'ready' on /api/r/finalize
  // and the loading shell polls /api/r/state to reload on flip.
  if (row.state === "pending") {
    const pendingVisitor = await verifySession(cookieHeader);
    return (
      <WaitingPage
        row={row}
        visitor={pendingVisitor === "unknown" ? null : pendingVisitor}
        theme={theme}
        themePreference={themePreference}
      />
    );
  }
  if (row.state !== "ready") notFound();

  // 'unknown' means the auth lookup failed transiently (cold-start, D1 blip).
  // Do NOT collapse it to "no session" — it used to flash RequestAccess at
  // the owner on the first hit from the dashboard. Render a loading shell and
  // let the browser re-probe.
  const visitorResult = await verifySession(cookieHeader);
  if (visitorResult === "unknown" && row.visibility !== "public") {
    return <SessionLoadingShell appWebUrl={APP_WEB_SITE_URL} />;
  }
  const visitor = visitorResult === "unknown" ? null : visitorResult;
  const selfHosted = isSelfHosted(await getAppWebEnv());

  // Unauthorized branches render <RequestAccess> (a path forward) rather than
  // a flat 404, while generateMetadata returns "Not found" for crawlers.
  if (row.visibility !== "public") {
    if (!canViewResource(visitor, row)) {
      const ownerNameForGate = row.userId
        ? await getOwnerName(row.userId)
        : null;
      return (
        <RequestAccess
          appWebUrl={APP_WEB_SITE_URL}
          slug={id}
          viewer={visitor ? { email: visitor.email, name: visitor.name } : null}
          returnUrl={viewUrlFor(id)}
          ownerName={ownerNameForGate}
        />
      );
    }
  }

  const media = viewerRecording(row);
  const safe = safeStatusOf(row);
  if (!media) {
    return (
      <WaitingPage
        row={row}
        visitor={visitor}
        theme={theme}
        themePreference={themePreference}
        processing={{ failed: safe.failed }}
      />
    );
  }

  const isOwner = !!(visitor && row.userId && visitor.userId === row.userId);
  // The owner's own visits are not views.
  void (
    isOwner
      ? touchLastViewed(id)
      : viewerKeyFor(visitor?.userId ?? null, requestHeaders).then((key) =>
          recordView(id, key, visitor?.userId ?? null),
        )
  ).catch(() => undefined);

  const [
    videoUrlRaw,
    posterUrlRaw,
    reactions,
    comments,
    ownerName,
    webcamUrlRaw,
    transcriptRow,
    viewers,
    freePlanUsage,
  ] = await Promise.all([
    viewerMediaUrl(media, mediaKeyOf(media)),
    media.posterKey
      ? viewerMediaUrl(media, media.posterKey)
      : Promise.resolve(undefined),
    listReactions(id),
    listComments(id),
    row.userId ? getOwnerName(row.userId) : Promise.resolve(null),
    row.webcamStorageKey && row.webcamState === "ready"
      ? viewerMediaUrl(row, row.webcamStorageKey)
      : Promise.resolve(undefined),
    getTranscript(id),
    // Only the owner sees who watched.
    isOwner ? listViewers(id, row.userId) : Promise.resolve(null),
    visitor && !selfHosted
      ? getFreePlanUsage(visitor).catch(() => null)
      : Promise.resolve(null),
  ]);
  const recordingConfig = parseRecordingConfigJson(media.configJson);
  const [backgroundImageUrl, exportSources] = await Promise.all([
    backgroundImageUrlFor(row, recordingConfig.background),
    isOwner
      ? exportSourcesFor(media, recordingConfig.background)
      : Promise.resolve(null),
  ]);
  const summaryChapters = parseSummaryChaptersJson(row.summaryChaptersJson);
  const { transcript, status: transcriptStatus } =
    resolveTranscript(transcriptRow);
  const videoUrl = withVersion(videoUrlRaw, media.sizeBytes);
  const posterUrl = posterUrlRaw
    ? withVersion(posterUrlRaw, media.sizeBytes)
    : undefined;
  const webcamUrl =
    webcamUrlRaw && row.webcamSizeBytes > 0
      ? withVersion(webcamUrlRaw, row.webcamSizeBytes)
      : undefined;

  // recordView increments atomically but runs after we read the row, so
  // add 1 to reflect the current load.
  const displayViews = isOwner ? row.viewCount : row.viewCount + 1;
  const headlineText = row.title ?? PRODUCT_NAME;

  const loginUrl = loginUrlFor(id);

  const workspaceRow = row.workspaceId
    ? await getWorkspaceForUpload(row.workspaceId)
    : null;
  const workspaceName = workspaceRow?.name ?? null;
  const allowPublicLinks = workspaceRow?.allow_public_links ?? true;
  const editUrl = `${APP_WEB_SITE_URL}/recordings/${id}/edit`;

  return (
    <div className="flex min-h-screen flex-col bg-panel text-fg lg:h-screen lg:overflow-hidden">
      <AuthSync initialUserId={visitor?.userId ?? null} />
      {visitor && freePlanUsage && (
        <UpgradeBanner
          usage={freePlanUsage}
          email={visitor.email}
          userId={visitor.userId}
        />
      )}
      <RecordingNav
        slug={id}
        title={headlineText}
        visitor={visitor}
        theme={theme}
        themePreference={themePreference}
        selfHosted={selfHosted}
        loginUrl={loginUrl}
        visibility={row.visibility}
        isOwner={isOwner}
        workspaceName={workspaceName}
        allowPublicLinks={allowPublicLinks}
      />
      {isOwner && safe.state === "outdated" && (
        <SafeCopyMaker slug={id} failed={safe.failed} variant="bar" />
      )}
      <RecordingViewer
        slug={id}
        startAtSeconds={startAtSeconds}
        videoUrl={videoUrl}
        posterUrl={posterUrl}
        posterBlur={media.posterBlur}
        webcamUrl={webcamUrl}
        serverDurationMs={row.durationMs}
        serverWidth={row.width}
        serverHeight={row.height}
        config={recordingConfig}
        backgroundImageUrl={backgroundImageUrl}
        exportSources={exportSources}
        initialReactions={reactions}
        initialComments={comments}
        viewer={
          visitor
            ? {
                userId: visitor.userId,
                name: visitor.name,
                email: visitor.email,
                image: visitor.image,
              }
            : null
        }
        loginUrl={loginUrl}
        headlineText={headlineText}
        ownerName={ownerName}
        createdAt={row.createdAt}
        viewCount={displayViews}
        viewers={viewers}
        isOwner={isOwner}
        initialSummary={summaryChapters.summary}
        initialChapters={summaryChapters.chapters}
        initialTranscript={transcript}
        initialTranscriptStatus={transcriptStatus}
        editUrl={editUrl}
      />
    </div>
  );
}

// The share page before there is a video a viewer may watch.
async function WaitingPage({
  row,
  visitor,
  theme,
  themePreference,
  processing,
}: {
  row: RecordingRow;
  visitor: VerifiedSession | null;
  theme: ReturnType<typeof readThemeFromCookieHeader>;
  themePreference: ReturnType<typeof readThemePreferenceFromCookieHeader>;
  processing?: { failed: boolean };
}) {
  const isOwner = !!(visitor && row.userId && visitor.userId === row.userId);
  const [ownerName, workspaceRow, env] = await Promise.all([
    row.userId ? getOwnerName(row.userId) : Promise.resolve(null),
    row.workspaceId
      ? getWorkspaceForUpload(row.workspaceId)
      : Promise.resolve(null),
    getAppWebEnv(),
  ]);
  return (
    <div className="flex min-h-screen flex-col bg-panel text-fg lg:h-screen lg:overflow-hidden">
      <RecordingNav
        slug={row.slug}
        title={row.title ?? PRODUCT_NAME}
        visitor={visitor}
        theme={theme}
        themePreference={themePreference}
        selfHosted={isSelfHosted(env)}
        loginUrl={loginUrlFor(row.slug)}
        visibility={row.visibility}
        isOwner={isOwner}
        workspaceName={workspaceRow?.name ?? null}
        allowPublicLinks={workspaceRow?.allow_public_links ?? true}
      />
      <PendingRecording
        slug={row.slug}
        titleLine={row.title ?? PRODUCT_NAME}
        ownerName={ownerName}
        createdAt={row.createdAt}
        viewCount={row.viewCount}
        isOwner={isOwner}
        viewer={
          visitor
            ? {
                userId: visitor.userId,
                name: visitor.name,
                email: visitor.email,
                image: visitor.image,
              }
            : null
        }
        width={row.width ?? null}
        height={row.height ?? null}
        generated={row.client === "agent"}
        processing={processing}
      />
    </div>
  );
}

const loginUrlFor = (slug: string): string =>
  `${APP_WEB_SITE_URL}/login?next=${encodeURIComponent(viewUrlFor(slug))}`;

function RecordingNav({
  slug,
  visitor,
  theme,
  themePreference,
  selfHosted,
  loginUrl,
  visibility,
  isOwner,
  workspaceName,
  allowPublicLinks,
  title,
}: {
  slug: string;
  title: string;
  visitor: VerifiedSession | null;
  theme: ReturnType<typeof readThemeFromCookieHeader>;
  themePreference: ReturnType<typeof readThemePreferenceFromCookieHeader>;
  selfHosted: boolean;
  loginUrl: string;
  visibility: RecordingVisibility;
  isOwner: boolean;
  workspaceName: string | null;
  allowPublicLinks: boolean;
}) {
  return (
    <ViewerNav
      homeUrl={APP_WEB_SITE_URL}
      productName={PRODUCT_NAME}
      className="border-b border-black/[0.06] bg-panel dark:border-white/[0.07]"
      /* The workspace panel is the signed-in user's own; an anonymous viewer
         has nothing to put in it, and Sidebar's requireSession would bounce
         them to /auth/clear mid-render. Suspense keeps its workspace queries
         off the critical path — the drawer is shut on arrival either way. */
      leading={
        visitor ? (
          <SidebarDrawer>
            <div data-split="sidebar" className="contents">
              <Suspense fallback={null}>
                <Sidebar collapsible="none" />
              </Suspense>
            </div>
          </SidebarDrawer>
        ) : null
      }
      viewer={visitor ? { name: visitor.name, email: visitor.email } : null}
      /* Signed in, the theme lives in the account menu exactly as it does on
         the dashboard; anonymous viewers have no menu, so they keep the
         standalone toggle. */
      themeToggle={
        visitor ? null : (
          <AppThemeToggle initialTheme={theme} className="h-9 w-9 rounded-xl" />
        )
      }
      notifications={
        visitor ? (
          <NotificationsBell
            user={{ id: visitor.userId, email: visitor.email }}
            base={APP_WEB_SITE_URL}
          />
        ) : null
      }
      userMenu={
        visitor ? (
          <ViewerUserMenu
            userId={visitor.userId}
            name={visitor.name}
            email={visitor.email}
            imageUrl={visitor.image}
            appWebUrl={APP_WEB_SITE_URL}
            themePreference={themePreference}
            selfHosted={selfHosted}
          />
        ) : (
          <AuthPrompt marketingUrl={MARKETING_SITE_URL} loginUrl={loginUrl} />
        )
      }
      actions={
        <RecordingActions
          slug={slug}
          recordingUrl={viewUrlFor(slug)}
          embedUrl={embedUrlFor(slug)}
          shareText={title}
          editUrl={`${APP_WEB_SITE_URL}/recordings/${slug}/edit`}
          initialVisibility={visibility}
          isOwner={isOwner}
          workspaceName={workspaceName}
          allowPublicLinks={allowPublicLinks}
          signedIn={!!visitor}
        />
      }
    />
  );
}
