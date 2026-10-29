# Familiar editor workflow, October 29 2026

Reo's 14:43 feedback: research Canva/CapCut's features, operations and controller placement before proceeding. 14:45: every manual edit must be AI-accessible against the same editable timeline. A complete AI first cut remains the starting point, not a blank editor. This is implementation steering, not a claim that all competitor features are already supported.

## Grounding and limits

Browser-read current first-party guides and inspected their actual published UI screenshots. Canva's documentation explicitly labels its updated media-first timeline a gradual rollout; behavior can differ from the old page-based editor. CapCut's how-to guide depicts desktop control placement, while the creative-suite pages describe web features. The unauthenticated web editor entry asks for sign-in. No competitor account created and no private project mutated. These are direct vendor documentation and screenshot observations, not hands-on tests of every editing feature.

- https://www.canva.com/help/creating-and-editing-videos/
- https://www.canva.com/help/trim-audio-and-adjust-volume/
- https://www.canva.com/help/trim-videos/
- https://www.capcut.com/resource/how-to-use-capcut
- https://www.capcut.com/creative-suite
- https://www.capcut.com/features/how-do-i-make-a-video-with-my-music
- https://www.capcut.com/tools/online-audio-editor
- https://www.nngroup.com/articles/consistency-and-standards/

Canva: bottom timeline with playhead/time ruler, main media track, upper graphics/text tracks and audio tracks; edge handles trim, body drag moves, select + playhead + S splits, ruler click seeks, Space plays, zoom controls at bottom. Volume is contextual toolbar slider/textbox. CapCut: media/audio/text/effects library at upper left, player center, selected clip's Video/Audio/Speed/Animation inspector right, split/delete tools immediately above bottom timeline, export top right. Those are the patterns to reuse, not their branding or assets.

## Implementation mapping

| Familiar operation | Current development implementation | Remaining acceptance |
| --- | --- | --- |
| Media left, preview center, properties right, timeline bottom | Dedicated library/canvas/inspector and bottom toolbar | Editor-focused workspace size and responsive layout refinement |
| Playhead/ruler/seek/Space | Ruler click/drag seeks shared Player; timeline play button, timecode | AI viewport/session commands and frame-step visual tests |
| Split at playhead, S | Shared split action, preserves source offset/volume and IDs of existing segments | Live complete-project acceptance |
| Trim edges | Pointer handles, source bounds and neighboring clip limits | Touch/keyboard accessibility and waveform/thumbnails |
| Drag main clips | Reorder action, closes main-track ordering gaps; independent overlays retain timing | Multi-select, snapping precision and configurable ripple/link behavior |
| Clip volume/mute | Direct timeline toolbar slider/mute and contextual controls | Real-audio parity test |
| Text layers/timing | Editable text, separate timed lane, body drag/edge handles, add/duplicate/delete | Canvas direct positioning, richer typography/background controls |
| Undo/redo | Bounded history and Ctrl/Cmd Z, Shift Z | Shared AI undo and revision history integration |
| Speed | Typed action changes duration/ripple and retimes overlays, shared Player/server render | Real-media speed/render/audio acceptance |
| Transform | Fit/fill, scale, rotate, position, opacity via shared action/schema | Crop handles, keyframes, color/effects beyond opacity |
| Clip fades | Cut/fade visuals and per-clip audio in/out properties | Listen/measure preview-export parity |
| Music/SFX | Existing one-track selection/volume and rights gate | Multiple independent audio clips, trim/split/fade/waveforms, licensed source |
| Export | Authenticated async job, shared composition | Render service deployment, resource limits, full parity/staging acceptance |
| AI same edits | Server and mouse call identical typed edit functions; proposed actions require review and create node revisions | Actual model behavior, session view commands, unified undo/session action catalog |

No fake buttons for unsupported features. Planned features remain absent or clearly marked. No auto-caption transcription is invented for silent video: editable ad text differs from speech captions. Future tools should share schemas/validation rather than a second AI-only renderer.
