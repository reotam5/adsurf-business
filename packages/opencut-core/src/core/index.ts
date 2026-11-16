import { PlaybackManager } from "./managers/playback-manager.js";
import { TimelineManager } from "./managers/timeline-manager.js";
import { ScenesManager } from "./managers/scenes-manager.js";
import { ProjectManager } from "./managers/project-manager.js";
import { MediaManager } from "./managers/media-manager.js";
import { RendererManager } from "./managers/renderer-manager.js";
import { CommandManager } from "./managers/commands.js";
import { SaveManager } from "./managers/save-manager.js";
import { AudioManager } from "./managers/audio-manager.js";
import { SelectionManager } from "./managers/selection-manager.js";
import { ClipboardManager } from "./managers/clipboard-manager.js";
import { DiagnosticsManager } from "./managers/diagnostics-manager.js";
import { registerDefaultEffects } from "../effects/index.js";
import { registerDefaultTransitions } from "../transitions/index.js";
import { registerDefaultFilters } from "../filters/definitions/index.js";
import { registerDefaultMasks } from "../masks/index.js";
import { registerTranscriptionDiagnostics } from "../transcription/diagnostics.js";

export class EditorCore {
	private static instance: EditorCore | null = null;
	public readonly timeline: TimelineManager;
	public readonly command: CommandManager;
	public readonly playback: PlaybackManager;
	public readonly scenes: ScenesManager;
	public readonly project: ProjectManager;
	public readonly media: MediaManager;
	public readonly renderer: RendererManager;
	public readonly save: SaveManager;
	public readonly audio: AudioManager;
	public readonly selection: SelectionManager;
	public readonly clipboard: ClipboardManager;
	public readonly diagnostics: DiagnosticsManager;

	private constructor() {
		registerDefaultEffects();
		registerDefaultMasks();
		registerDefaultTransitions();
		registerDefaultFilters();
		this.command = new CommandManager(this);
		this.timeline = new TimelineManager(this);
		this.playback = new PlaybackManager(this);
		this.scenes = new ScenesManager(this);
		this.project = new ProjectManager(this);
		this.media = new MediaManager(this);
		this.renderer = new RendererManager(this);
		this.save = new SaveManager({ editor: this });
		this.audio = new AudioManager(this);
		this.selection = new SelectionManager(this);
		this.clipboard = new ClipboardManager(this);
		this.diagnostics = new DiagnosticsManager(this);
		registerTranscriptionDiagnostics({ diagnostics: this.diagnostics });
		this.playback.bindTimelineScope();
		this.command.registerReactor(() => {
			const activeScene = this.scenes.getActiveSceneOrNull();
			if (!activeScene) {
				return;
			}

			const tracks = activeScene.tracks;
			const prunedTracks = {
				...tracks,
				overlay: tracks.overlay.filter((track) => track.elements.length > 0),
				audio: tracks.audio.filter((track) => track.elements.length > 0),
			};
			if (
				prunedTracks.overlay.length !== tracks.overlay.length ||
				prunedTracks.audio.length !== tracks.audio.length
			) {
				this.timeline.updateTracks(prunedTracks);
			}
		});
		this.save.start();
	}

	static getInstance(): EditorCore {
		if (!EditorCore.instance) {
			EditorCore.instance = new EditorCore();
		}
		return EditorCore.instance;
	}

	static reset(): void {
		EditorCore.instance = null;
	}
}
