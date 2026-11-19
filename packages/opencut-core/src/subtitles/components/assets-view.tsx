import {useTranslation} from "react-i18next";
import {getVedTranscriptionHost,subscribeVedTranscriptionHost} from "../../platform/transcription-host.js";
import {ServerTranscription} from "./server-transcription.js";
import {LocalTranscription} from "./local-transcription.js";
import { Button } from "../../components/ui/button.js";
import { PanelView } from "../../components/editor/panels/assets/views/base-panel.js";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../../components/ui/select.js";
import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { extractTimelineAudio } from "../../media/mediabunny.js";
import { useEditor } from "../../editor/use-editor.js";
import { TRANSCRIPTION_DIAGNOSTICS_SCOPE } from "../../transcription/diagnostics.js";
import { DEFAULT_TRANSCRIPTION_SAMPLE_RATE } from "../../transcription/audio.js";
import { TRANSCRIPTION_LANGUAGES } from "../../transcription/supported-languages.js";
import type {
	CaptionChunk,
	TranscriptionLanguage,
	TranscriptionProgress,
} from "../../transcription/types.js";
import { transcriptionService } from "../../services/transcription/service.js";
import { decodeAudioToFloat32 } from "../../media/audio.js";
import { buildCaptionChunks } from "../../transcription/caption.js";
import { insertCaptionChunksAsTextTrack } from "../insert.js";
import { parseSubtitleFile } from "../parse.js";
import { Spinner } from "../../components/ui/spinner.js";
import {
	Section,
	SectionContent,
	SectionField,
	SectionFields,
} from "../../components/section.js";
import { AlertCircleIcon, CloudUploadIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "../../components/ui/tooltip.js";
import type { DiagnosticSeverity } from "../../diagnostics/types.js";

const DIAGNOSTIC_BUTTON_VARIANT: Record<
	DiagnosticSeverity,
	"caution" | "destructive-foreground"
> = {
	caution: "caution",
	error: "destructive-foreground",
};

type ProcessingState =
	| { status: "idle"; error: string | null; warnings: string[] }
	| { status: "processing"; step: string };

type ProcessingAction =
	| { type: "start"; step: string }
	| { type: "update_step"; step: string }
	| { type: "succeed"; warnings: string[] }
	| { type: "fail"; error: string };

const IDLE_STATE: ProcessingState = {
	status: "idle",
	error: null,
	warnings: [],
};

/* eslint-disable opencut/prefer-object-params -- React reducers must accept (state, action). */
function processingReducer(
	state: ProcessingState,
	action: ProcessingAction,
): ProcessingState {
	switch (action.type) {
		case "start":
			return { status: "processing", step: action.step };
		case "update_step":
			if (state.status !== "processing") return state;
			return { status: "processing", step: action.step };
		case "succeed":
			return { status: "idle", error: null, warnings: action.warnings };
		case "fail":
			return { status: "idle", error: action.error, warnings: [] };
	}
}
/* eslint-enable opencut/prefer-object-params */

export function Captions(){
 const host=useSyncExternalStore(subscribeVedTranscriptionHost,getVedTranscriptionHost,()=>null);
 if(host)return <TranscriptionModes host={host}/>;
 return <BrowserCaptions/>;
}
function TranscriptionModes({host}:{host:import("../../platform/transcription-host.js").VedTranscriptionHost}){
 const {i18n}=useTranslation();const en=(i18n.resolvedLanguage??i18n.language).startsWith('en');
 const [mode,setMode]=useState<'local'|'server'>(host.local?'local':'server');const [applying,setApplying]=useState(false);
 return <div className="flex h-full min-h-0 flex-col"><div className="flex shrink-0 gap-2 border-b p-3" aria-label={en?'Caption processing':'字幕の処理方法'}>
 {host.local&&<button type="button" className={`min-h-[44px] flex-1 rounded border px-3 text-sm focus-visible:ring-2 ${mode==='local'?'bg-accent font-semibold ring-1 ring-ring':''}`} aria-pressed={mode==='local'} disabled={applying} onClick={()=>setMode('local')}>{en?'On this device':'この端末'}</button>}
 <button type="button" className={`min-h-[44px] flex-1 rounded border px-3 text-sm focus-visible:ring-2 ${mode==='server'?'bg-accent font-semibold ring-1 ring-ring':''}`} aria-pressed={mode==='server'} disabled={applying} onClick={()=>setMode('server')}>{en?'Server':'サーバー'}</button></div>
 <div className="min-h-0 flex-1 overflow-y-auto">{mode==='local'&&host.local?<LocalTranscription host={host.local} onApplying={setApplying}/>:<HostedCaptions host={host}/>}</div></div>;
}
function HostedCaptions({host}:{host:import("../../platform/transcription-host.js").VedTranscriptionHost}){
 const {t}=useTranslation();const editor=useEditor();const input=useRef<HTMLInputElement>(null);const [error,setError]=useState<string|null>(null);const [warnings,setWarnings]=useState<string[]>([]);
 const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const importFile=async(file:File)=>{const projectId=editor.project.getActiveOrNull()?.metadata.id;const sceneId=editor.scenes.getActiveSceneOrNull()?.id;
  try{const text=await file.text();if(!mounted.current)return;if(editor.project.getActiveOrNull()?.metadata.id!==projectId || editor.scenes.getActiveSceneOrNull()?.id!==sceneId)throw new Error(t('プロジェクトまたはシーンが変わりました。目的のシーンで字幕ファイルを読み込み直してください。'));
   const parsed=parseSubtitleFile({fileName:file.name,input:text});if(!parsed.captions.length)throw new Error(t('有効な字幕が見つかりませんでした'));
   if(!insertCaptionChunksAsTextTrack({editor,captions:parsed.captions}))throw new Error(t('字幕を追加できませんでした'));
   setError(null);setWarnings([...(parsed.skippedCueCount?[t("字幕を{{count}}件読み込み、不正な字幕を{{skipped}}件スキップしました。",{count:parsed.captions.length,skipped:parsed.skippedCueCount})]:[]),...parsed.warnings]);
  }catch(e){if(mounted.current){setError(e instanceof Error?e.message:t('字幕の読み込みに失敗しました'));setWarnings([]);}}};
 return <><ServerTranscription host={host} importButton={<Button variant="outline" onClick={()=>input.current?.click()}>{t("読み込む")}</Button>}/><input ref={input} type="file" accept=".srt,.ass" className="hidden" onChange={event=>{const file=event.target.files?.[0];event.target.value="";if(file)void importFile(file);}}/>{error&&<p role="alert">{error}</p>}{warnings.map((warning,index)=><p key={index}>{warning}</p>)}</>;
}
function BrowserCaptions() {
	const [selectedLanguage, setSelectedLanguage] =
		useState<TranscriptionLanguage>("auto");
	const [processing, dispatch] = useReducer(processingReducer, IDLE_STATE);
	const containerRef = useRef<HTMLDivElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const editor = useEditor();
 const requestGeneration=useRef(0);
 const activeRequest=useRef<{generation:number;projectId:string;sceneId:string}|null>(null);
 const scopeKey=useEditor(e=>`${e.project.getActiveOrNull()?.metadata.id ?? ""}/${e.scenes.getActiveSceneOrNull()?.id ?? ""}`);
 useEffect(()=>{
  const request=activeRequest.current;
  if(!request || request.generation!==requestGeneration.current)return;
  const current=`${request.projectId}/${request.sceneId}`;
  if(current===scopeKey)return;
  requestGeneration.current++;activeRequest.current=null;transcriptionService.cancel();
  dispatch({type:"succeed",warnings:[]});
 },[scopeKey]);
 useEffect(()=>()=>{requestGeneration.current++;transcriptionService.cancel();},[]);
 const cancelTranscription=()=>{requestGeneration.current++;transcriptionService.cancel();dispatch({type:"fail",error:"Transcription cancelled"});};

	const isProcessing = processing.status === "processing";

	const activeDiagnostics = useEditor((e) =>
		e.diagnostics.getActive({ scope: TRANSCRIPTION_DIAGNOSTICS_SCOPE }),
	);

	const handleProgress = (progress: TranscriptionProgress) => {
		if (progress.status === "loading-model") {
			dispatch({
				type: "update_step",
				step: `Loading model ${Math.round(progress.progress)}%`,
			});
		} else if (progress.status === "transcribing") {
			dispatch({ type: "update_step", step: "Transcribing..." });
		}
	};

	const insertCaptions = ({
		captions,
	}: {
		captions: CaptionChunk[];
	}): boolean => {
		const trackId = insertCaptionChunksAsTextTrack({ editor, captions });
		return trackId !== null;
	};

	const handleGenerateTranscript = async () => {
        const generation=++requestGeneration.current;
        const projectId=editor.project.getActive().metadata.id;
        const sceneId=editor.scenes.getActiveScene().id;
        activeRequest.current={generation,projectId,sceneId};
        const live=()=>generation===requestGeneration.current && editor.project.getActiveOrNull()?.metadata.id===projectId && editor.scenes.getActiveSceneOrNull()?.id===sceneId;
		dispatch({ type: "start", step: "Extracting audio..." });
		try {
			const audioBlob = await extractTimelineAudio({
				tracks: editor.scenes.getActiveScene().tracks,
				mediaAssets: editor.media.getAssets(),
				totalDuration: editor.timeline.getTotalDuration(),
			});

            if(!live())return;
			dispatch({ type: "update_step", step: "Preparing audio..." });
			const { samples } = await decodeAudioToFloat32({
				audioBlob,
				sampleRate: DEFAULT_TRANSCRIPTION_SAMPLE_RATE,
			});

            if(!live())return;
			const result = await transcriptionService.transcribe({
				audioData: samples,
				language: selectedLanguage === "auto" ? undefined : selectedLanguage,
				onProgress:progress=>{if(live())handleProgress(progress);},
			});

            if(!live())return;
			dispatch({ type: "update_step", step: "Generating captions..." });
			const captionChunks = buildCaptionChunks({ segments: result.segments });

			if (!insertCaptions({ captions: captionChunks })) {
				dispatch({ type: "fail", error: "No captions were generated" });
				return;
			}

			dispatch({ type: "succeed", warnings: [] });
            activeRequest.current=null;
		} catch (error) {
            if(!live())return;
            activeRequest.current=null;
			console.error("Transcription failed:", error);
			dispatch({
				type: "fail",
				error:
					error instanceof Error
						? error.message
						: "An unexpected error occurred",
			});
		}
	};

	const handleImportClick = () => {
		fileInputRef.current?.click();
	};

	const handleImportFile = async ({ file }: { file: File }) => {
		dispatch({ type: "start", step: "Reading subtitle file..." });
		try {
			const input = await file.text();
			const result = parseSubtitleFile({
				fileName: file.name,
				input,
			});

			if (result.captions.length === 0) {
				dispatch({
					type: "fail",
					error: "No valid subtitle cues were found in the subtitle file",
				});
				return;
			}

			dispatch({ type: "update_step", step: "Importing subtitles..." });

			if (!insertCaptions({ captions: result.captions })) {
				dispatch({ type: "fail", error: "No captions were generated" });
				return;
			}

			const nextWarnings = [...result.warnings];
			if (result.skippedCueCount > 0) {
				nextWarnings.unshift(
					`Imported ${result.captions.length} subtitle cue(s) and skipped ${result.skippedCueCount} malformed cue(s).`,
				);
			}

			dispatch({ type: "succeed", warnings: nextWarnings });
		} catch (error) {
			console.error("Subtitle import failed:", error);
			dispatch({
				type: "fail",
				error:
					error instanceof Error
						? error.message
						: "An unexpected error occurred",
			});
		}
	};

	const handleFileChange = async ({
		event,
	}: {
		event: React.ChangeEvent<HTMLInputElement>;
	}) => {
		const file = event.target.files?.[0];
		if (event.target) {
			event.target.value = "";
		}
		if (!file) return;

		await handleImportFile({ file });
	};

	const handleLanguageChange = ({ value }: { value: string }) => {
		if (value === "auto") {
			setSelectedLanguage("auto");
			return;
		}

		const matchedLanguage = TRANSCRIPTION_LANGUAGES.find(
			(language) => language.code === value,
		);
		if (!matchedLanguage) return;
		setSelectedLanguage(matchedLanguage.code);
	};

	const error = processing.status === "idle" ? processing.error : null;
	const warnings = processing.status === "idle" ? processing.warnings : [];

	return (
		<PanelView
			title="Captions"
			contentClassName="px-0 flex flex-col h-full"
			actions={
				<TooltipProvider>
					<div className="flex items-center gap-1.5">
						{!isProcessing &&
							activeDiagnostics.map((diagnostic) => (
								<Tooltip key={diagnostic.id}>
									<TooltipTrigger asChild>
										<Button
											variant={DIAGNOSTIC_BUTTON_VARIANT[diagnostic.severity]}
											size="icon"
											aria-label={diagnostic.message}
										>
											<HugeiconsIcon icon={AlertCircleIcon} size={16} />
										</Button>
									</TooltipTrigger>
									<TooltipContent>{diagnostic.message}</TooltipContent>
								</Tooltip>
							))}
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={handleImportClick}
							disabled={isProcessing}
							className="items-center justify-center gap-1.5"
						>
							<HugeiconsIcon icon={CloudUploadIcon} />
							Import
						</Button>
					</div>
				</TooltipProvider>
			}
			ref={containerRef}
		>
			<input
				ref={fileInputRef}
				type="file"
				accept=".srt,.ass"
				className="hidden"
				onChange={(event) => void handleFileChange({ event })}
			/>
			<Section
				showTopBorder={false}
				showBottomBorder={false}
				className="flex-1"
			>
				<SectionContent className="flex flex-col gap-4 h-full pt-1">
					<SectionFields>
						<SectionField label="Language">
							<Select
								value={selectedLanguage}
								onValueChange={(value) => handleLanguageChange({ value })}
							>
								<SelectTrigger>
									<SelectValue placeholder="Select a language" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="auto">Auto detect</SelectItem>
									{TRANSCRIPTION_LANGUAGES.map((language) => (
										<SelectItem key={language.code} value={language.code}>
											{language.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</SectionField>
					</SectionFields>

					<Button
						type="button"
						className="mt-auto w-full"
						onClick={handleGenerateTranscript}
						disabled={isProcessing || activeDiagnostics.length > 0}
					>
						{isProcessing && <Spinner className="mr-1" />}
						{isProcessing ? processing.step : "Generate transcript"}
					</Button>
                    {isProcessing && <Button type="button" variant="outline" onClick={cancelTranscription}>Cancel transcription</Button>}
					{error && (
						<div className="bg-destructive/10 border-destructive/20 rounded-md border p-3">
							<p className="text-destructive text-sm">{error}</p>
						</div>
					)}
					{warnings.length > 0 && (
						<div className="rounded-md border border-amber-500/20 bg-amber-500/10 p-3">
							<ul className="space-y-1 text-sm text-amber-700">
								{warnings.map((warning) => (
									<li key={warning}>{warning}</li>
								))}
							</ul>
						</div>
					)}
				</SectionContent>
			</Section>
		</PanelView>
	);
}
