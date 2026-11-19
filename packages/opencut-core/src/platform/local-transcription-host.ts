export type VedLocalLanguage = 'ja' | 'en' | 'auto';
export interface VedLocalProgress {phase: 'preparing' | 'loading-model' | 'transcribing'; percent?: number;}
export interface VedLocalCaptionResult {
 readonly id: string;
 readonly language: VedLocalLanguage;
 readonly model: 'whisper-small-q4';
 readonly text: string;
 readonly segments: ReadonlyArray<{text:string;start:number;end:number}>;
 readonly inputVersion: number;
 readonly durationSeconds: number;
}
/** Session-only drafts. No server ASR job or automatic insertion. */
export interface VedLocalTranscriptionHost {
 start(language: VedLocalLanguage, onProgress?: (progress:VedLocalProgress)=>void): Promise<VedLocalCaptionResult>;
 cancel(): void;
 discard(): void;
 apply(result: VedLocalCaptionResult): Promise<void>;
}
