import { ensureAllBundledFontsReady } from "../../fonts/bundled-fonts.js";
("use client");

import { useEffect, useState } from "react";
import { useRouter } from "../../platform/next-navigation.js";
import { Loader2 } from "lucide-react";
import { EditorCore } from "../../core/index.js";
import { useEditor } from "../../editor/use-editor.js";
import { useKeybindingsListener } from "../../actions/use-keybindings.js";
import { useKeybindingsStore } from "../../actions/keybindings-store.js";
import { useTimelineStore } from "../../timeline/timeline-store.js";
import { useEditorActions } from "../../actions/use-editor-actions.js";
import { loadFontAtlas } from "../../fonts/google-fonts.js";
import { initializeGpuRenderer, isGpuAvailable } from "../../services/renderer/gpu-renderer.js";

interface EditorProviderProps {
  projectId: string;
  children: React.ReactNode;
  // VED sessions own entity hydration + media intake ordering in their
  // session coordinator (HIS v7 blocker 6): the provider must not re-run
  // loadProject on mount and wipe server-registered media.
  skipInitialLoad?: boolean;
}

export function EditorProvider({ projectId, children, skipInitialLoad }: EditorProviderProps) {
  const activeProject = useEditor((e) => e.project.getActiveOrNull());
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { setLoadingProject } = useKeybindingsStore();

  useEffect(() => {
    setLoadingProject(isLoading);
  }, [isLoading, setLoadingProject]);

  useEffect(() => {
    let cancelled = false;
    const editor = EditorCore.getInstance();

    const loadProject = async () => {
      if (skipInitialLoad) {
        setIsLoading(false);
        return;
      }

      try {
        setIsLoading(true);
        await ensureAllBundledFontsReady();
        await initializeGpuRenderer();
        editor.renderer.setDegraded(!isGpuAvailable());
        await editor.project.loadProject({ id: projectId });

        if (cancelled) return;

        setIsLoading(false);
        loadFontAtlas();
      } catch (err) {
        if (cancelled) return;

        const isNotFound =
          err instanceof Error && (err.message.includes("not found") || err.message.includes("does not exist"));

        if (isNotFound) {
          try {
            const newProjectId = await editor.project.createNewProject({
              name: "Untitled Project",
            });
            router.replace(`/editor/${newProjectId}`);
          } catch (_createErr) {
            setError("Failed to create project");
            setIsLoading(false);
          }
        } else {
          const wasmPanic = (window as Window & { __wasmPanic?: string }).__wasmPanic;
          if (wasmPanic) {
            delete (window as Window & { __wasmPanic?: string }).__wasmPanic;
            setError(wasmPanic);
          } else {
            setError(err instanceof Error ? err.message : "Failed to load project");
          }

          setIsLoading(false);
        }
      }
    };

    loadProject();

    return () => {
      cancelled = true;
    };
  }, [projectId, router, skipInitialLoad]);

  if (error) {
    return (
      <div className="bg-background flex h-screen w-screen items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <p className="text-destructive text-sm">{error}</p>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="bg-background flex h-screen w-screen items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="text-muted-foreground size-8 animate-spin" />
          <p className="text-muted-foreground text-sm">Loading project...</p>
        </div>
      </div>
    );
  }

  if (!activeProject) {
    return (
      <div className="bg-background flex h-screen w-screen items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="text-muted-foreground size-8 animate-spin" />
          <p className="text-muted-foreground text-sm">Exiting project...</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <EditorRuntimeBindings />
      {children}
    </>
  );
}

function EditorRuntimeBindings() {
  const editor = useEditor();
  const rippleEditingEnabled = useTimelineStore((state) => state.rippleEditingEnabled);

  useEffect(() => {
    editor.command.isRippleEnabled = rippleEditingEnabled;
  }, [editor, rippleEditingEnabled]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!editor.save.getIsDirty()) return;
      event.preventDefault();
      (event as unknown as { returnValue: string }).returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [editor]);

  useEditorActions();
  useKeybindingsListener();
  return null;
}
