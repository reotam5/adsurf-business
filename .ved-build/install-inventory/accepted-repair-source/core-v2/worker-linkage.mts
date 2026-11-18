// TYPECHECK ONLY. Never execute: factory/call expressions would load models.
// Stage at /tmp/product/.qualification/mgpstr/worker-linkage.mts.
import {pipeline, type AutomaticSpeechRecognitionPipeline,
 type AutomaticSpeechRecognitionOutput} from '@huggingface/transformers';
import {DEFAULT_CHUNK_LENGTH_SECONDS,DEFAULT_STRIDE_SECONDS} from '../../packages/opencut-core/src/transcription/audio.js';
import type {WorkerResponse} from '../../packages/opencut-core/src/services/transcription/worker.js';
import type {TranscriptionSegment} from '../../packages/opencut-core/src/transcription/types.js';
type Assert<T extends true> = T;
type IsAny<T> = 0 extends (1 & T) ? true : false;
type Not<T extends boolean> = T extends true ? false : true;
type Extends<A,B> = [A] extends [B] ? true : false;
let lastReportedProgress=-1;
const fileBytes=new Map<string,{loaded:number;total:number}>();
async function createActualWorkerPipeline(modelId:string){
 return await pipeline("automatic-speech-recognition", modelId, {
			dtype: "q4",
			device: "auto",
			progress_callback: (progressInfo: {
				status?: string;
				file?: string;
				loaded?: number;
				total?: number;
			}) => {
				const file = progressInfo.file;
				if (!file) return;

				const loaded = progressInfo.loaded ?? 0;
				const total = progressInfo.total ?? 0;

				if (progressInfo.status === "progress" && total > 0) {
					fileBytes.set(file, { loaded, total });
				} else if (progressInfo.status === "done") {
					const existing = fileBytes.get(file);
					if (existing) {
						fileBytes.set(file, {
							loaded: existing.total,
							total: existing.total,
						});
					}
				}

				// sum all bytes
				let totalLoaded = 0;
				let totalSize = 0;
				for (const { loaded, total } of fileBytes.values()) {
					totalLoaded += loaded;
					totalSize += total;
				}

				if (totalSize === 0) return;

				const overallProgress = (totalLoaded / totalSize) * 100;
				const roundedProgress = Math.floor(overallProgress);

				if (roundedProgress !== lastReportedProgress) {
					lastReportedProgress = roundedProgress;
					self.postMessage({
						type: "init-progress",
						progress: roundedProgress,
					} satisfies WorkerResponse);
				}
			},
		});
}

type FactoryReturn = Awaited<ReturnType<typeof createActualWorkerPipeline>>;
type FactoryNotAny = Assert<Not<IsAny<FactoryReturn>>>;
type FactoryIsAsr = Assert<Extends<FactoryReturn,AutomaticSpeechRecognitionPipeline>>;
async function workerTranscribe(audio:Float32Array,language:string,modelId:string){
 // Infer directly from the actual factory, no separately declared ASR value/cast.
 const transcriber=await createActualWorkerPipeline(modelId);
 const typedAssignment:AutomaticSpeechRecognitionPipeline=transcriber;
 const rawResult = await transcriber(audio, {
			chunk_length_s: DEFAULT_CHUNK_LENGTH_SECONDS,
			stride_length_s: DEFAULT_STRIDE_SECONDS,
            task: "transcribe", // Original-language text, never silent translation.
			language: language === "auto" ? undefined : language,
			return_timestamps: true,
		});


		type RawResultNotAny=Assert<Not<IsAny<typeof rawResult>>>;
        type RawResultAsr=Assert<Extends<typeof rawResult,AutomaticSpeechRecognitionOutput|AutomaticSpeechRecognitionOutput[]>>;
        const result: AutomaticSpeechRecognitionOutput = Array.isArray(rawResult)
			? rawResult[0]
			: rawResult;

		const segments: TranscriptionSegment[] = [];

		if (result.chunks) {
			for (const chunk of result.chunks) {
				if (chunk.timestamp && chunk.timestamp.length >= 2) {
					segments.push({
						text: chunk.text,
						start: chunk.timestamp[0] ?? 0,
						end: chunk.timestamp[1] ?? chunk.timestamp[0] ?? 0,
					});
				}
			}
		}

 return {text:result.text,segments};
}
type ActualWorkerOutput=Awaited<ReturnType<typeof workerTranscribe>>;
type TextNotAny=Assert<Not<IsAny<ActualWorkerOutput['text']>>>;
type SegmentsTyped=Assert<Extends<ActualWorkerOutput['segments'],TranscriptionSegment[]>>;
