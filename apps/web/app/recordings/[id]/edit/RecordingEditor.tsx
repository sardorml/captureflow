"use client";

import dynamic from "next/dynamic";
import { withSplitLoaded } from "@/components/dev/split-loaded";
import { createContext, useContext, useEffect, useState } from "react";
import { useAppMessages } from "@/components/app-i18n-provider";
import { Spinner } from "@/components/ui/spinner";
import { type Theme } from "@captureflow/ui";
import { useRouter } from "next/navigation";
import type { RecordingConfig } from "@/lib/recording-config";
import type { RecordingState, RecordingVisibility } from "@/lib/recordings-db";
import type {
  RecordingTranscript,
  TranscriptStatus,
} from "@/lib/recording/types";
import { EditorSkeleton } from "./EditorSkeleton";

export type RecordingEditorProps = {
  slug: string;
  initialBackgroundImageUrl: string | null;
  initialTitle: string | null;
  videoUrl: string;
  posterUrl?: string;
  webcamUrl: string | null;
  viewUrl: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  sizeBytes: number;
  viewCount: number;
  createdAt: number;
  initialVisibility: RecordingVisibility;
  initialConfig: RecordingConfig;
  initialTranscript: RecordingTranscript | null;
  transcriptStatus: TranscriptStatus;
  transcriptHasEdits: boolean;
  initialState: RecordingState;
  originalDeleted: boolean;
  // Viewers have a copy with the saved blurs painted in.
  canDeleteOriginal: boolean;
  workspaceName: string | null;
  allowPublicLinks: boolean;
  initialTheme: Theme;
};

const RECORDING_API = "/r";

type SkeletonProps = Pick<RecordingEditorProps, "posterUrl">;

// dynamic()'s loading component gets no props, so the skeleton reads the
// poster from context.
const SkeletonContext = createContext<SkeletonProps | null>(null);

function LoadingSkeleton() {
  const props = useContext(SkeletonContext);
  return <EditorSkeleton {...props} />;
}

const RecordingEditorImpl = dynamic(
  () =>
    import("./RecordingEditorImpl").then((m) =>
      withSplitLoaded("recording-editor", m.RecordingEditorImpl),
    ),
  {
    ssr: false,
    loading: LoadingSkeleton,
  },
);

// Desktop can open the edit URL before /api/finalize lands; poll until the
// recording state flips, then router.refresh() renders the real editor.
export function RecordingEditor(props: RecordingEditorProps) {
  const router = useRouter();
  const [state, setState] = useState<RecordingState>(props.initialState);

  useEffect(() => {
    if (state !== "pending") return;
    let cancelled = false;
    const tick = async (): Promise<void> => {
      try {
        const res = await fetch(
          `${RECORDING_API}/api/state?slug=${encodeURIComponent(props.slug)}`,
          { cache: "no-store" },
        );
        if (!res.ok) return;
        const data = (await res.json()) as { state?: string };
        if (cancelled) return;
        if (data.state === "ready" || data.state === "failed") {
          setState(data.state);
          router.refresh();
        }
      } catch {
        // retry on the next tick
      }
    };
    void tick();
    const interval = window.setInterval(tick, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [state, props.slug, router]);

  if (state === "pending") return <PreparingRecording />;
  if (state === "failed") return <RecordingFailed />;
  return (
    <SkeletonContext.Provider value={{ posterUrl: props.posterUrl }}>
      <div data-split="recording-editor" className="contents">
        <RecordingEditorImpl {...props} />
      </div>
    </SkeletonContext.Provider>
  );
}

function PreparingRecording() {
  const m = useAppMessages();
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-sm text-neutral-300">
      <Spinner className="size-6" />
      <p className="font-medium">{m.recordingEditor.preparing.title}</p>
      <p className="text-xs text-neutral-500">
        {m.recordingEditor.preparing.description}
      </p>
    </div>
  );
}

function RecordingFailed() {
  const m = useAppMessages();
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-2 text-sm text-neutral-300">
      <p className="font-medium text-red-300">
        {m.recordingEditor.failed.title}
      </p>
      <p className="text-xs text-neutral-500">
        {m.recordingEditor.failed.description}
      </p>
    </div>
  );
}
