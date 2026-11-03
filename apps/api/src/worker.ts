import "./env.js";
import { and, eq, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import sharp from "sharp";
import { assemblies } from "./db/schema.js";
import { db } from "./db/index.js";
import { jobs, projects, notebooks, briefs, shots, assets, generations, creditLedger, workflowGenerations, workflowScenes } from "./db/schema.js";
import { getManagedSecret } from "./admin-secrets.js";
import { settleReservedCredits } from "./credit-reservations.js";
import { comfyHistory, comfyCreditReceipts, comfyOutputFiles, comfyDownloadFile } from "./comfy-client.js";
import { audioScriptForScene, estimateJapaneseMora, estimateSpeechMoraRate, recordSpeechCalibration, speechPaceBucket, speechTextFromScenes, speechVoiceCohort, spokenTextForTts, stripAudioTags } from "./speech-budget.js";

const roles=["マーケター／プランナー","クリエイティブディレクター","コピーライター／構成作家","ディレクター","出演者／クリエイター","カメラマン／撮影担当","スタイリスト／フードスタイリスト","動画編集者","モーショングラフィックス担当","会議コーディネーター"];
const configuredVideoModel=()=>String(process.env.KIE_VIDEO_MODEL??"bytedance/seedance-2-5")==="bytedance/seedance-2-mini"?"bytedance/seedance-2-5":String(process.env.KIE_VIDEO_MODEL??"bytedance/seedance-2-5");
const env={key:process.env.KIE_API_KEY,chatModel:process.env.KIE_TEXT_MODEL??"deepseek-v4-1-flash",videoModel:configuredVideoModel(),ttsModel:process.env.KIE_TTS_MODEL??"elevenlabs/text-to-speech-multilingual-v2",ttsVoiceName:process.env.KIE_TTS_VOICE_NAME??"Fenrir",bucket:process.env.R2_BUCKET,usdToJpy:Number(process.env.USD_TO_JPY_RATE??180),creditYen:Number(process.env.APP_CREDIT_YEN??0.5),marginMultiplier:Number(process.env.COST_MARGIN_MULTIPLIER??2.5),kieCreditUsd:Number(process.env.KIE_CREDIT_USD??0.005),priceCardVersion:process.env.PRICE_CARD_VERSION??"2026-10-v1"};
let activeMeetingJob:any=null;
let activeMeetingProviderCredits=0;
const billedAppCredits=(credits:number)=>Math.ceil(credits*env.kieCreditUsd*env.usdToJpy/env.creditYen*env.marginMultiplier-1e-9);
const s3=process.env.R2_ENDPOINT?new S3Client({region:"auto",endpoint:process.env.R2_ENDPOINT,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID!,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY!}}):null;
const nap=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const kieApiKey=()=>getManagedSecret("kie-api-key");
async function kieChat(prompt:string,imageParts:{mimeType:string;data:string}[]=[],onCredits?:(credits:number)=>Promise<void>|void){
 const key=await kieApiKey();if(!key)throw new Error("KIE_API_KEY が設定されていません");
 const res=await fetch("https://api.kie.ai/openai/v1/responses",{method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},body:JSON.stringify({model:env.chatModel,instructions:"あなたは日本語で動画制作の専門家チームを進行します。全ての出力は日本語で、入力情報と制約を忠実に反映してください。指定された出力形式に従ってください。",stream:true,input:[{role:"user",content:[{type:"input_text",text:prompt},...imageParts.map(x=>({type:"input_image",image_url:`data:${x.mimeType};base64,${x.data}`}))]}],reasoning:{effort:"high"}})});
 const raw=await res.text();let events:any[]=[];try{if(res.headers.get("content-type")?.includes("text/event-stream")){events=raw.split(/\r?\n\r?\n/).flatMap(e=>e.split(/\r?\n/).filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim())).filter(x=>x&&x!=="[DONE]").map(x=>JSON.parse(x));}else{const body=JSON.parse(raw);if(!res.ok||body.code&&body.code!==200)throw new Error(`Kie API ${body.code??res.status}: ${body.msg??res.statusText}`);events=[{type:"response.completed",response:body}];}}catch(e){if(e instanceof Error&&e.message.startsWith("Kie API"))throw e;throw new Error("Kie API の応答を読み取れませんでした");}const failure=events.find(e=>e.type==="error"||e.error);if(!res.ok||failure)throw new Error(`Kie API ${res.status}: ${failure?.error?.message??failure?.message??res.statusText}`);const completed=events.find(e=>e.type==="response.completed")?.response;const text=events.filter(e=>e.type==="response.output_text.delta").map(e=>e.delta??"").join("")||((completed?.output??[]).flatMap((item:any)=>item.content??[]).filter((x:any)=>x.type==="output_text").map((x:any)=>x.text).join(""));const credits=Number(completed?.credits_consumed??0);if(!text.trim())throw new Error("Kie API からテキスト応答がありませんでした");
 if(credits>0){if(onCredits)await onCredits(credits);else if(activeMeetingJob){activeMeetingProviderCredits+=credits;await db.update(jobs).set({payload:{...(activeMeetingJob.payload as any),providerCredits:activeMeetingProviderCredits}}).where(eq(jobs.id,activeMeetingJob.id));}}
 return text.trim();
}
function parseJsonObject(raw:string){const clean=raw.replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/ ,"");const start=clean.indexOf("{");const end=clean.lastIndexOf("}");if(start<0||end<start)throw new Error("AIの企画出力を読み取れませんでした");const source=clean.slice(start,end+1);let inString=false,escaped=false;let safe="";for(const char of source){if(inString){if(escaped){safe+=char;escaped=false;continue;}if(char==="\\"){safe+=char;escaped=true;continue;}if(char==='"'){inString=false;safe+=char;continue;}if(char==="\n"){safe+="\\n";continue;}if(char==="\r"){safe+="\\r";continue;}if(char==="\t"){safe+="\\t";continue;}safe+=char;}else{if(char==='"')inString=true;safe+=char;}}return JSON.parse(safe);}
const hasRomaji=(value:any)=>{const text=stripAudioTags(value);return !!text&&/[A-Za-z]/.test(text)&&!/[\u3040-\u30ff\u3400-\u9fff]/.test(text);};
async function romanizeJapaneseLines(lines:{id:string;text:string}[],onCredits?:(credits:number)=>Promise<void>|void){
 const prompt=`次の日本語セリフを、Kling 4.0が日本語として発音するためのヘボン式ローマ字に変換してください。翻訳せず、語句の省略・追加・言い換えをしません。漢字(カタカナ)形式の注記があれば、括弧内のカタカナを読みとして使い、出力から括弧と日本語文字を除きます。複数語の外来語は単語ごとにスペースで区切り、結合しません(例:「ライト　グレー」→「Raito guree」)。助詞や語尾も含めて全文を発音どおりに書きます。日本語として発音する商品名もローマ字にし、意図的に英語として話す固有名詞だけ原綴りを維持します。出力は入力と同じidを持つlines配列のJSONオブジェクトのみとし、各要素は{id,romaji}です。例:「これ、軽いのに見た目がすごくいい。」→「Kore, karui noni mitame ga sugoku ii.」。

入力:
${JSON.stringify(lines)}`;
 const parsed=parseJsonObject(await kieChat(prompt,[],onCredits));if(!Array.isArray(parsed.lines))throw new Error("ローマ字変換の結果を読み取れませんでした");const result=new Map<string,string>();for(const item of parsed.lines){const value=String(item?.romaji??"").trim();if(typeof item?.id!=="string"||!hasRomaji(value))throw new Error("ローマ字変換に日本語文字が残っています");result.set(item.id,value);}for(const line of lines)if(!result.has(line.id))throw new Error("ローマ字変換の一部が不足しています");return result;
}


function japaneseVideoFailure(message:string){if(/prompt cannot exceed 3072 characters|prompt.{0,20}(too long|exceed|length)/i.test(message))return "動画モデルの文字数上限を超えました。企画を短くして再生成してください。クレジットは返還しました。";if(/credits insufficient/i.test(message))return "動画生成サービス側の利用残高が不足しています。管理者がKieの利用残高を追加した後、再生成してください。クレジットは返還しました。";if(/duration is not within the range|duration.*allowed options/i.test(message))return "動画の尺がモデルの対応範囲外でした。企画を修正してから再生成してください。クレジットは返還しました。";return "動画生成に失敗しました。クレジットを返還しました。";}
async function callJson(prompt:string){const raw=await kieChat(prompt,[]);let result:any;try{result=parseJsonObject(raw);}catch{const repaired=await kieChat(`以下の応答はJSON形式として壊れています。元の意味とすべての情報を保ったまま、指定されたJSONスキーマに合う有効なJSONオブジェクトだけに修復してください。文字列内の改行・引用符は正しくエスケープしてください。説明やコードフェンスは付けないでください。\n\n【修復対象】\n${raw}`,[]);result=parseJsonObject(repaired);}return normalizeJapanese(result);}
const japaneseText=(s:string)=>{const ja=(s.match(/[\u3040-\u30ff\u3400-\u9fff]/g)??[]).length;const latin=(s.match(/[A-Za-z]{2,}/g)??[]).join("").length;return ja>=Math.max(12,latin*0.25);};
async function ensureJapanese(s:string){if(!s.trim())return "追加なし";const jaCount=(s.match(/[\u3040-\u30ff\u3400-\u9fff]/g)??[]).length;const latinCount=(s.match(/[A-Za-z]{2,}/g)??[]).join("").length;if(japaneseText(s)||jaCount>=Math.max(8,latinCount*0.15))return s;const noText=/翻訳対象となる英文が|翻訳対象の英文|翻訳する文章を入力|英文を提供|翻訳をご希望/;const translate=`以下の文章そのものを日本語に翻訳してください。文章が短い場合も質問で返さず、英語以外の文字列も含め、意味を保った日本語にしてください。内容・指示・数値・固有名詞・全情報を落とさないでください。英語のAPI名、製品名、URL、コードだけ原文のまま維持してください。翻訳結果だけを返してください。\n\n<<<翻訳対象>>>\n${s}\n<<<翻訳対象ここまで>>>`;let translated=await kieChat(translate,[]);if(noText.test(translated)){if(jaCount>=5)return s;translated=await kieChat(`次の文自体を日本語に翻訳してください。質問や説明を返さず、原文の全情報を保った翻訳だけを返してください。\n\n原文：${JSON.stringify(s)}`,[]);}const translatedJa=(translated.match(/[\u3040-\u30ff\u3400-\u9fff]/g)??[]).length;if(noText.test(translated)||translatedJa<3)throw new Error("AI発言の日本語化に失敗したため、企画を安全に続行できませんでした");return translated;}
async function normalizeJapanese(v:any):Promise<any>{if(typeof v==="string")return ensureJapanese(v);if(Array.isArray(v))return Promise.all(v.map(normalizeJapanese));if(v&&typeof v==="object")return Object.fromEntries(await Promise.all(Object.entries(v).map(async([k,x])=>[k,await normalizeJapanese(x)])));return v;}
async function getContext(projectId:string,userId:string){
 const [p]=await db.select().from(projects).where(and(eq(projects.id,projectId),eq(projects.userId,userId)));if(!p)throw new Error("プロジェクトが見つかりません");
 const files=await db.select().from(assets).where(eq(assets.projectId,p.id));const [notebook]=await db.select().from(notebooks).where(eq(notebooks.projectId,p.id));const assetLines:string[]=[];const imageUrls:string[]=[];const imageAssetUrls:any[]=[];const audioAssetUrls:any[]=[];const imageParts:{mimeType:string;data:string}[]=[];
 for(const a of files){let url="(非公開画像)";if(s3&&env.bucket){url=await getSignedUrl(s3,new GetObjectCommand({Bucket:env.bucket,Key:a.objectKey}),{expiresIn:21600});if(a.contentType.startsWith("audio/")){audioAssetUrls.push({id:a.id,url,fileName:a.fileName,contentType:a.contentType,sizeBytes:a.sizeBytes});}if(a.contentType.startsWith("image/")){imageAssetUrls.push({id:a.id,url,fileName:a.fileName,contentType:a.contentType,sizeBytes:a.sizeBytes,createdAt:a.createdAt});if(imageUrls.length<7){imageUrls.push(url);try{const obj=await s3.send(new GetObjectCommand({Bucket:env.bucket,Key:a.objectKey}));const input=Buffer.from(await obj.Body!.transformToByteArray());const compressed=await sharp(input).resize({width:1280,height:1280,fit:"inside",withoutEnlargement:true}).jpeg({quality:72}).toBuffer();imageParts.push({mimeType:"image/jpeg",data:compressed.toString("base64")});}catch(e){console.warn("reference image could not be prepared",a.id,e);}}}}assetLines.push(`アセットID=${a.id} / ${a.fileName} (${a.contentType}) ${url}`)}
 return {p,files:assetLines.join("\n")||"画像なし",imageUrls,imageAssetUrls,audioAssetUrls,imageParts,projectContext:notebook?.projectContext??{},chatMessages:notebook?.chatMessages??[]};
}
const videoReferenceRoles={product:"商品本体",creator:"出演者の顔・雰囲気",product_demo:"商品の使用・持ち方",style:"画づくり・背景"} as const;
const videoReferenceSelectorModel="deepseek-v4-1-flash";
type VideoReferenceRole=keyof typeof videoReferenceRoles;
type SelectedVideoReference={assetId:string;role:VideoReferenceRole;reason:string};
async function persistVideoReferenceSelection(g:any,briefId:string,projectContext:any,references:SelectedVideoReference[],candidateCount:number){
 const map:any={...(projectContext.videoReferenceSelectionsByGeneration??{}),[String(g.id)]:{briefId,selectedAt:new Date().toISOString(),model:videoReferenceSelectorModel,status:references.length?"selected":"none",candidateCount,references}};
 const keys=Object.keys(map).sort((a,b)=>String(map[a]?.selectedAt??"").localeCompare(String(map[b]?.selectedAt??"")));
 for(const key of keys.slice(0,Math.max(0,keys.length-12)))delete map[key];
 projectContext.videoReferenceSelectionsByGeneration=map;
 await db.update(notebooks).set({projectContext,updatedAt:new Date()}).where(eq(notebooks.projectId,g.projectId));
}
function fullContext(c:any,files:string){const p=c.p;return `【ユーザーが入力した事実・希望（省略禁止）】
プロジェクト名：${p.name}
事業・商品説明：${p.productDescription||"未入力（推測しない）"}
ウェブサイトURL：${p.businessUrl||"なし"}
GoogleマップURL：${p.mapsUrl||"なし"}
参考画像：\n${files}
選択スタイル：${p.style}
動画フォーマット：${p.format}
全体尺：${p.targetDuration}秒
画面比率：${(c.projectContext as any)?.aspectRatio||"未指定（ユーザー確認後、9:16または16:9を選択）"}
追加メモ：${p.notes||"なし"}
【チャットで決定した制作コンテキスト（全項目を保持）】
${JSON.stringify(c.projectContext??{})}
【ユーザーとアシスタントの会話履歴（決定・修正の根拠として参照）】
${JSON.stringify(c.chatMessages??[])}
【厳守】全出力を自然な日本語で書く。ユーザーが提供していない店舗情報、商品性能、価格、口コミ、営業状況、実績、効果を事実として作らない。不明は未確認と記す。広告表現を誇張しない。すべての役割に上記すべての文脈を渡す。`;}
const roleGuide=(role:string)=>({"マーケター／プランナー":"対象視聴者、伝える価値、期待する反応、CTA、事実確認上の注意を提案する。","クリエイティブディレクター":"動画の着想・演出方針、最初の1〜2秒のフック、トーン、画づくりを具体化する。","コピーライター／構成作家":"全尺の日本語台詞とナレーションを作る。画面文字・字幕はユーザーが明示的に依頼した場合のみ扱い、それ以外は追加しない。","ディレクター":"出演者と撮影チームが迷わない現場指示、動作、表情、段取りを作る。","出演者／クリエイター":"自然な人物像、演技、視線、話し方を提案する。存在しない実体験や推薦を捏造しない。","カメラマン／撮影担当":"A/Bロールを定義し、シーン・ショット・カメラ角度の変化ごとに分割し、画角・動き・光を提案する。","スタイリスト／フードスタイリスト":"衣装、小物、商品の見せ方、料理の整え方を提案する。","動画編集者":"カット、尺、テンポ、音楽、環境音、つなぎ方を提案する。字幕・テロップはユーザーが明示した場合のみ提案する。","モーショングラフィックス担当":"ユーザーが明示的に希望した場合だけ、字幕・図解・動く文字の内容と表示タイミングを提案する。","会議コーディネーター":"議論全体、全ユーザー情報、未解決点、決定事項を統合し、引継ぎ可能な完全ノートと一貫した動画プロンプトをまとめる。"} as Record<string,string>)[role]??"担当領域を補完する。";
async function runMeeting(job:any){
 activeMeetingJob=job;activeMeetingProviderCredits=Number((job.payload as any).providerCredits??0);
 const c=await getContext(job.projectId,job.userId);let context=fullContext(c,c.files);const speechPace=speechPaceBucket((c.projectContext as any)?.narrationPace);const speechCohort=speechVoiceCohort((c.projectContext as any)?.selectedCreator);const legacySpeechBudget=env.videoModel==="bytedance/seedance-2-mini"?await estimateSpeechMoraRate(speechPace,speechCohort):null;const legacySpeechSeconds=Math.max(2,Number(c.p.targetDuration)-Math.min(0.6,Number(c.p.targetDuration)*0.06));const legacyTargetMora=legacySpeechBudget?Math.round(legacySpeechBudget.rate*legacySpeechSeconds*0.92):0;const legacyMinMora=Math.round(legacyTargetMora*0.82);const legacyMaxMora=Math.round(legacyTargetMora*1.06);if(legacySpeechBudget)context+=`\n【音声尺の企画予算】Seedance 2 Miniの音声はElevenLabs v4で別生成します。過去の実測${legacySpeechBudget.samples}件（話速=${speechPace}、出演者区分=${speechCohort}、${legacySpeechBudget.rate.toFixed(2)}モーラ/秒）から、全台詞の目標は約${legacyTargetMora}モーラ、許容範囲は${legacyMinMora}〜${legacyMaxMora}モーラです。各シーンのdialogue/onCameraLine/voLineを重複なく合算します。台詞をこの範囲に企画段階で合わせ、後から音声生成で書き換えません。`;const entries:any[]=[];const questions:string[]=[];let latest:any=null;let quietRounds=0;
 if(c.imageParts.length){try{const visual=await kieChat(`以下はユーザーが動画制作の参考として提供した店舗・商品画像です。日本語で、画像から直接確認できるものだけを簡潔に記述してください。商品・店内・色・素材・構図・照明・雰囲気を述べ、読めない文字や画像に写っていない機能・価格・事実は推測しないこと。画像ごとに「参考画像1」などと番号を付ける。`,c.imageParts);context+=`\n【参考画像を実際に視認して得た説明（全ロールに共有）】\n${visual}`;entries.push({round:0,role:"会議コーディネーター（参考画像の確認）",text:visual});}catch(e){console.warn("reference image review unavailable; filenames remain in shared context",e);}}
 await db.update(notebooks).set({status:"running",entries,updatedAt:new Date()}).where(eq(notebooks.projectId,c.p.id));
 // No low round cap. A high runaway safeguard ends at 1,000 rounds; two fully quiet rounds establish convergence.
 for(let round=1;round<=1000;round++){
  let active=0;
  for(const role of roles){
   const roundInstruction=round===1
    ?`【初回提案】議論の出発点をつくるターンです。あなたの担当領域から、ユーザーの入力と画像説明に沿った具体的な初期案を3〜6項目で提示してください。事実を捏造せず、創作上の提案は「提案」と分かるようにします。判断に必須の情報が欠ける場合だけ、担当ロールを指定して質問してください。質問がなければ「追加なし」だけで終わらず、必ず担当領域の初期案を出してください。`
    :`【継続ラウンド】初回案と過去の全発言を確認し、あなた宛ての未回答の質問、まだ解消されていない重大な矛盾、事実・安全上の問題だけに返答してください。確定済み方針の言い換えや新しい細部の追加で議論を引き延ばさず、該当がなければ正確に「追加なし」とだけ回答してください。`;
   const prompt=`あなたは日本向け広告動画制作チームの「${role}」です。${roleGuide(role)}
${context}
【議論ノート（全発言）】
${JSON.stringify(entries)}
【未解決の質問】${JSON.stringify(questions)}
【ラウンド】${round}
${roundInstruction}
回答と議論は日本語のみです。継続ラウンドでは、他ロールの発言にあなたへの明確な質問（「？」または「でしょうか」等）がある場合だけ回答し、既に解決した質問は繰り返さないでください。`;
   const rawText=await kieChat(prompt);let text=await ensureJapanese(rawText);if(/^(追加なし|特にありません|特になし|新しい提案はありません|これ以上ありません)$/i.test(text.replace(/\s/g,"")))text="追加なし";if(text&&text!=="追加なし"&&text!=="追加なし。"){entries.push({round,role,text});active++;if(/[?？]|でしょうか|教えてください/.test(text))questions.push(`${role}：${text}`)}
   await db.update(notebooks).set({entries,status:"running",openQuestions:questions,updatedAt:new Date()}).where(eq(notebooks.projectId,c.p.id));
  }
  quietRounds=active===0?quietRounds+1:0;if(quietRounds>=2)break;
  if(round===1000)entries.push({round,role:"会議コーディネーター",text:"安全上限に達したため、現在の議論を統合します。未解決事項を明示します。"});
 }
const synthPrompt=`会議コーディネーターとして、以下の全情報と日本語会議記録を一つの撮影制作仕様書に統合してください。必ずJSONだけで返す。
${context}
【全会議記録】${JSON.stringify(entries)}
【出力JSONスキーマ】{"summary":"日本語要約","targetAudience":"","keyMessage":"","desiredReaction":"","cta":"","tone":"","factualUnknowns":[],"fixedRules":[],"meetingNotes":"全ロールの重要な決定と根拠を省略しない引継ぎノート","scenes":[{"title":"","shotType":"A-roll または B-roll","cameraAngle":"","duration":4,"dialogue":"日本語の台詞","onScreenText":"ユーザーが画面文字を明示した場合だけ指定文言。それ以外は空文字","visualDirection":"","audioDirection":"","transition":"","referenceAssetIds":[],"referenceImagePlan":"既存画像で十分な理由、または追加の参考画像が必要な場合の内容と連続性の方針"}],"assemblyNotes":"","openQuestions":[],"prompts":["各シーン別に共通文面を全く同じにして、冒頭のシーン指定だけを変える。各プロンプトには現場設定、出演者の台詞、全シーン計画、固定ルールを含める。"]}
シーンの尺合計は${c.p.targetDuration}秒にする。会話は日本語。画面テキスト・字幕・テロップはユーザーが明示的に希望した場合だけ指定し、それ以外は必ず空欄にする。台詞やCTAを自動で字幕・画面文字にしない。動画の画面比率はユーザーが選んだ${(c.projectContext as any)?.aspectRatio||"9:16"}を必ず使い、全シーンで統一する。シーンまたはショットまたはカメラ角度が変わるたびに必ずシーンを分け、異なるカットを一つのシーンにまとめない。議事録の確定タイムラインにあるカットはすべて同じ順番で scenes に1件ずつ含め、カットを削除・統合・複製しない。各シーンの尺は1秒以上10秒以下の整数とし、合計を必ず${c.p.targetDuration}秒に一致させる。10秒を超える場面は、意味のまとまりを保ったまま複数シーンに分割する。動画モデルの尺は4・6・8・10秒から選び、最終結合時に計画した尺にトリミングする。各シーンは独立生成するため、そのシーンだけを出力する指示とする。参考画像は、全プロジェクト参考画像一覧の実在するアセットIDだけを referenceAssetIds に設定する。シーンごとに必要な画像のみを割り当て、商品・出演者・店内の連続性が必要なら同じ基準画像を継続使用する。使う画像が無ければ空配列とし、referenceImagePlan に追加画像が必要か、その目的を簡潔に記す。シーンごとの画像は計画しない。広告全体で人物・商品・実演を理解する追加画像が必要な場合だけ、rootのreferenceImagePromptに一枚分を記載する。UGCで人物と商品が別々の参照しかない場合は、同一人物が実物商品を持つ一枚を指定する。既存画像で十分なら空欄にする。JSONの例のスキーマ以外の文章を返さない。${legacySpeechBudget?`発話台詞は文字数/秒の固定値で増やさず、全sceneのdialogue/onCameraLine/voLineを重複なく合算して${legacyTargetMora}モーラ前後（許容${legacyMinMora}〜${legacyMaxMora}）にする。`:""}`;
 latest=await callJson(`${synthPrompt}\n\n【台詞の読み方・最優先】小学2年生までに習わない漢字を含む語や、読みが難しい語は『漢字（カタカナ）』にしません。漢字を残さず、語全体をカタカナの読みだけで書き、その前後に半角スペースを入れます（例：美容 →  ビヨウ  、商品 →  ショウヒン  ）。難しい語の漢字は台詞に残さず、読みを一度だけ書いてください。`);
 if(legacySpeechBudget){const countSpeech=(value:any)=>Array.isArray(value)?value.reduce((sum:number,scene:any)=>sum+estimateJapaneseMora(scene.onCameraLine||scene.voLine||scene.dialogue||""),0):0;let spokenMora=countSpeech(latest.scenes);if(spokenMora>legacyMaxMora||spokenMora>0&&spokenMora<legacyMinMora){const corrected=await callJson(`あなたは撮影企画の台本担当です。保存前の尺確認で、承認用企画の全台詞がElevenLabs実測に対する範囲を外れています。映像・構成・商品事実・フック・CTAは維持し、dialogue/onCameraLine/voLineの台詞だけを修正して目標${legacyTargetMora}モーラ、許容${legacyMinMora}〜${legacyMaxMora}モーラに合わせてください。括弧内のカタカナ読みは発話時に読みとして使います。短すぎる場合だけ確認済み情報を補い、長すぎる場合は重複や補足を簡潔にします。各シーンの台詞は、商品や業界を知らない人にも初めて聞いて意味が伝わる普段の会話にしてください。専門用語・業界用語・略語は読み方を添えるだけで残さず、身近な言葉に言い換えるか短く意味を説明し、長くなるなら省いてください。商品名や成分名を残す場合も、確認済みの情報で意味を平易に補ってください。発音補助や音声台本など他フィールドは、言い換え後の台詞と一致させてください。企画全体の有効なJSONだけを返してください。\n目標尺：${c.p.targetDuration}秒\n実測予算：${JSON.stringify({target:legacyTargetMora,min:legacyMinMora,max:legacyMaxMora,rate:legacySpeechBudget.rate,pace:speechPace,cohort:speechCohort})}\n現在の台詞モーラ数：${spokenMora}\n現在の企画：${JSON.stringify(latest)}`);const revisedMora=countSpeech(corrected.scenes);if(Array.isArray(corrected.scenes)&&revisedMora<=legacyMaxMora&&(revisedMora===0||revisedMora>=legacyMinMora)){latest=corrected;spokenMora=revisedMora;}else throw new Error(`企画の台詞がElevenLabs実測の尺予算に収まりません（${spokenMora}/${legacyMinMora}-${legacyMaxMora}モーラ）。`);}}
 let validScenes=Array.isArray(latest.scenes)?latest.scenes:[];if(!validScenes.length)throw new Error("シーン構成が空でした");
 const cutIds=[...String(latest.meetingNotes??"").matchAll(/\bC(\d+)\b/g)].map(m=>Number(m[1]));const requiredCuts=cutIds.length?Math.max(...cutIds):0;
 if(requiredCuts>validScenes.length||validScenes.some((s:any)=>Number(s.duration)>10)){
  const repaired=await callJson(`あなたは会議コーディネーターです。撮影直前の品質確認です。会議ノートの確定カットを削除・統合せず、カメラ角度またはショットが変わる箇所ごとに1 sceneを作り、各シーンを10秒以下に分割してJSON案を修正してください。全台詞、固定ルール、現場設定を保持し、全体尺は変えないでください。日本語のJSONオブジェクトのみ返してください。\n目標尺：${c.p.targetDuration}秒\n確定カット数の下限：${requiredCuts}\n会議ノート：${latest.meetingNotes}\n現在の全JSON案：${JSON.stringify(latest)}\n必須スキーマ：summary,targetAudience,keyMessage,desiredReaction,cta,tone,factualUnknowns,fixedRules,meetingNotes,scenes[{title,shotType,cameraAngle,duration,dialogue,onScreenText,visualDirection,audioDirection,transition}],assemblyNotes,openQuestions`);
  if(Array.isArray(repaired.scenes)&&repaired.scenes.length>=requiredCuts&&repaired.scenes.every((s:any)=>Number(s.duration)<=10))latest=repaired;else throw new Error(`会議ノートの確定カット数（${requiredCuts}）または対応可能なシーン尺を満たせないため、企画を保存できませんでした`);
  validScenes=latest.scenes;
 }
 const speechFields=["dialogue","onCameraLine","voLine","audioScript"];for(const scene of validScenes)for(const field of speechFields)if(typeof scene[field]==="string")scene[field]=spokenTextForTts(scene[field]).trim();
 const validAssetIds=new Set((await db.select({id:assets.id}).from(assets).where(eq(assets.projectId,c.p.id))).map((x:any)=>x.id));for(const scene of validScenes){scene.referenceAssetIds=Array.isArray(scene.referenceAssetIds)?scene.referenceAssetIds.map(String).filter((id:string)=>validAssetIds.has(id)).slice(0,4):[];}const target=Number(c.p.targetDuration);if(validScenes.length>target)throw new Error("シーン数が動画尺を超えているため、企画を保存できませんでした");
 const weights=validScenes.map((s:any)=>Math.max(1,Number(s.duration)||1));const weightSum=weights.reduce((a:number,b:number)=>a+b,0);let remaining=target;
 for(let i=0;i<validScenes.length;i++){const left=validScenes.length-i-1;const duration=i===validScenes.length-1?remaining:Math.max(1,Math.min(remaining-left,Math.round(target*weights[i]/weightSum)));validScenes[i].duration=duration;remaining-=duration;}
 const briefBody={...latest,meetingEntries:entries,source:{projectId:c.p.id,assets:c.files}};const notebookContext:any=c.projectContext??{};notebookContext.sceneReferenceAssetIds=Object.fromEntries(validScenes.map((scene:any,i:number)=>[String(i+1),scene.referenceAssetIds??[]]));
 const [previousBrief]=await db.select({version:briefs.version}).from(briefs).where(eq(briefs.projectId,c.p.id)).orderBy(sql`${briefs.version} DESC`).limit(1);const [brief]=await db.insert(briefs).values({projectId:c.p.id,version:(previousBrief?.version??0)+1,content:briefBody}).returning();
 const aspectRatio=(["9:16","16:9"].includes(String((c.projectContext as any)?.aspectRatio??""))?String((c.projectContext as any).aspectRatio):"9:16");
 const base=`【現場設定】\n${context}\n\n【企画概要】\nターゲット：${latest.targetAudience||"未設定"}\n伝える価値：${latest.keyMessage||"未設定"}\n期待する反応：${latest.desiredReaction||"未設定"}\nCTA：${latest.cta||"未設定"}\nトーン：${latest.tone||"未設定"}\n画面比率：${aspectRatio}\n\n【固定ルール】\n${(latest.fixedRules??[]).map((x:string)=>`・${x}`).join("\n")}\n出演者、商品、場所、衣装、言語、事実・表現上の制約は全シーンで維持する。\n\n【全シーン計画・全台詞】\n${validScenes.map((s:any,i:number)=>`シーン${i+1} ${s.title} (${s.shotType}, ${s.cameraAngle}, ${s.duration}秒)\n台詞：${s.dialogue}\n画面文字：${s.onScreenText}\n画：${s.visualDirection}\n音：${s.audioDirection}`).join("\n\n")}\n\n【編集・接続】\n${latest.assemblyNotes||"順番どおりにつなぐ"}\n\n【共通制約】\n日本語音声・日本語文字。ユーザー提供の事実を正確に守り、未確認の主張を生成しない。全シーンで画面比率${aspectRatio}を維持する。今回指定されたシーンのみ生成し、他シーンは参照として扱う。`;
 const shotRows=[];for(let i=0;i<validScenes.length;i++){const s=validScenes[i];const prompt=`【生成対象：シーン${i+1}のみ】\n${base}`;
  shotRows.push({projectId:c.p.id,briefId:brief.id,sequence:i+1,title:s.title||`シーン${i+1}`,shotType:s.shotType||"A-roll",cameraAngle:s.cameraAngle||"未指定",duration:Number(s.duration)||4,dialogue:s.dialogue||"",onScreenText:s.onScreenText||"",prompt});}
 await db.insert(shots).values(shotRows);
 const providerUsd=activeMeetingProviderCredits*env.kieCreditUsd;const meetingCharge=billedAppCredits(activeMeetingProviderCredits);await db.update(jobs).set({payload:{...(job.payload as any),providerCredits:activeMeetingProviderCredits,providerCostUsd:providerUsd,priceCardVersion:env.priceCardVersion}}).where(eq(jobs.id,job.id));await db.insert(creditLedger).values({userId:job.userId,projectId:job.projectId,amount:Number((job.payload as any).creditsReserved??1000)-meetingCharge,kind:"meeting_settlement",creditBucket:"pack",description:`AI企画の実費精算（Kie ${activeMeetingProviderCredits.toFixed(2)} credits）`,idempotencyKey:`meeting-settlement:${job.id}`}).onConflictDoNothing();activeMeetingJob=null;
 await db.update(notebooks).set({status:"complete",projectContext:notebookContext,entries,summary:`${latest.summary||""}\n\n【完全な引継ぎノート】\n${latest.meetingNotes||""}`,openQuestions:latest.openQuestions??[],updatedAt:new Date()}).where(eq(notebooks.projectId,c.p.id));
 await db.update(projects).set({status:"planned",updatedAt:new Date()}).where(eq(projects.id,c.p.id));
}

async function kieTask(model:string,input:any){
 if(model==="kling-4.0/reference-to-video"||model==="grok-imagine-video-1-5-preview"){
  const grok=model==="grok-imagine-video-1-5-preview";
  const declared=new Set<string>([
   ...((input.image_urls??[]).map((_:string,index:number)=>grok?`image${index+1}`:`image_${index+1}`)),
   ...(grok?[]:((input.video_urls??[]).map((_:string,index:number)=>`video_${index+1}`))),
   ...(grok?[]:((input.elements??[]).map((element:any)=>String(element.name??"")))),
   ...(grok?[]:((input.voices??[]).map((voice:any)=>String(voice.name??"")))),
  ].filter(Boolean).map((name:string)=>name.toLocaleLowerCase()));
  const unknown=new Set<string>();
  input.prompt=String(input.prompt??"").replace(/@([\p{L}\p{N}_]+)/gu,(tag:string,name:string)=>{
   if(declared.has(name.toLocaleLowerCase()))return tag;
   unknown.add(name);
   return name;
  });
  if(unknown.size)console.warn(`Removed undeclared ${grok?"Grok":"Kling"} reference tags: ${[...unknown].join(", ")}`);
 }
 const key=await kieApiKey();if(!key)throw new Error("KIE_API_KEY が設定されていません");const response=await fetch("https://api.kie.ai/api/v1/jobs/createTask",{method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},body:JSON.stringify({model,input}),signal:AbortSignal.timeout(45000)});
 const body:any=await response.json();if(!response.ok||body.code!==200||!body.data?.taskId)throw new Error(`Kie ${model}: ${body.msg??response.statusText}`);return String(body.data.taskId);
}
async function kieTaskInfo(taskId:string){const key=await kieApiKey();if(!key)throw new Error("KIE_API_KEY が設定されていません");const response=await fetch(`https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(20000)});const body:any=await response.json();if(!response.ok||body.code!==200)throw new Error(`Kie task status: ${body.msg??response.statusText}`);return body.data??{};}
function kieOutputUrl(data:any){const result=typeof data.resultJson==="string"?JSON.parse(data.resultJson):data.resultJson??{};const clip=result.response?.data?.[0]??result.data?.[0]??data.response?.data?.[0]??data.data?.[0]??{};return result.resultUrls?.[0]??result.audioUrl??result.audio_url??result.videoUrl??result.video_url??clip.audio_url??clip.stream_audio_url??clip.video_url??null;}
function ttsInput(text:string,voiceId?:string,speed=1){if(env.ttsModel==="google/gemini-2-5-pro-tts")return{temperature:1,scene:"自然な日本語の広告台本を、書かれた内容どおりに明るく親しみやすい会話調で読み上げる。",speakers:[{speaker_id:"Speaker 1",voice_name:env.ttsVoiceName,audio_profile:"自然な日本語を話す人物。親しみやすく落ち着いた声。"}],dialogue_turns:[{speaker_id:"Speaker 1",text}]};return{text,voice:voiceId||process.env.KIE_TTS_VOICE_ID||"EkK5I93UQWFDigLMpZcX",stability:0.5,similarity_boost:0.75,style:0,speed,timestamps:false,previous_text:"",next_text:"",language_code:""};}
function ttsMedia(){return env.ttsModel==="google/gemini-2-5-pro-tts"?{extension:"wav",contentType:"audio/wav"}:{extension:"mp3",contentType:"audio/mpeg"};}
async function fetchKieOutput(url:string){const response=await fetch(url,{signal:AbortSignal.timeout(120000)});if(!response.ok)throw new Error("Kieの生成ファイルを取得できませんでした");return Buffer.from(await response.arrayBuffer());}
async function saveKieOutput(url:string,key:string,contentType:string){if(!s3||!env.bucket)throw new Error("動画ストレージが設定されていません");const bytes=await fetchKieOutput(url);await s3.send(new PutObjectCommand({Bucket:env.bucket,Key:key,Body:bytes,ContentType:contentType}));return bytes;}
async function uploadForKie(key:string,contentType:string,fileName:string){
 if(!s3||!env.bucket)throw new Error("動画ストレージが設定されていません");const object=await s3.send(new GetObjectCommand({Bucket:env.bucket,Key:key}));const bytes=Buffer.from(await object.Body!.transformToByteArray());const form=new FormData();form.append("file",new Blob([bytes],{type:contentType}),fileName);form.append("uploadPath","adsurf/pipeline");form.append("fileName",`${randomUUID()}-${fileName}`);
 const apiKey=await kieApiKey();if(!apiKey)throw new Error("KIE_API_KEY が設定されていません");const response=await fetch("https://kieai.redpandaai.co/api/file-stream-upload",{method:"POST",headers:{Authorization:`Bearer ${apiKey}`},body:form,signal:AbortSignal.timeout(90000)});const body:any=await response.json();if(!response.ok||body.code!==200||!body.data?.downloadUrl)throw new Error(`Kie media upload: ${body.msg??response.statusText}`);return String(body.data.downloadUrl);
}
async function settleGeneration(g:any){
 const totalUsd=Number(g.providerCostUsd??0);const providerCredits=totalUsd/env.kieCreditUsd;const charge=billedAppCredits(providerCredits);const completedAt=new Date();
 await db.transaction(async tx=>{await tx.update(generations).set({state:"complete",providerState:"success",progress:100,outputKey:g.outputKey??g.visualOutputKey,providerCostUsd:String(totalUsd),updatedAt:completedAt}).where(eq(generations.id,g.id));const [notebook]=await tx.select().from(notebooks).where(eq(notebooks.projectId,g.projectId)).limit(1);if(notebook){const chatMessages=Array.isArray(notebook.chatMessages)?notebook.chatMessages as any[]:[];if(!chatMessages.some(message=>message.videoReviewForGenerationId===g.id)){chatMessages.push({role:"assistant",text:"動画をご確認ください。気になる点や修正したいところがあれば、チャットで教えてください。",createdAt:completedAt.toISOString(),videoReviewForGenerationId:g.id});await tx.update(notebooks).set({chatMessages,updatedAt:completedAt}).where(eq(notebooks.projectId,g.projectId));}}});
 await settleReservedCredits({userId:g.userId,projectId:g.projectId,generationId:g.id,reservationKey:`reserve:${g.id}`,chargeAmount:charge,kind:"generation_settlement",description:`広告動画生成の実費精算（Kie ${providerCredits.toFixed(2)} credits）`,idempotencyKey:`settle:${g.id}`});
 await db.update(shots).set({state:"complete",activeGenerationId:g.id,updatedAt:new Date()}).where(eq(shots.id,g.shotId));
}
async function runVideo(job:any){
 const generationId=(job.payload as any).generationId;let [g]=await db.select().from(generations).where(eq(generations.id,generationId));if(!g)return;
 const [shot]=await db.select().from(shots).where(eq(shots.id,g.shotId));if(!shot)throw new Error("広告ショットが見つかりません");if(!await kieApiKey())throw new Error("KIE_API_KEY が設定されていません");
 if(["bytedance/seedance-2","bytedance/seedance-2-fast","bytedance/seedance-2-mini","bytedance/seedance-2-5","kling-4.0/reference-to-video","grok-imagine-video-1-5-preview","wan/3-0-video","wan/2-7-r2v","kling-3.0-omni/reference-to-video","vidu-q4/reference-to-video"].includes(g.model)){
   const context=await getContext(g.projectId,g.userId);const sceneList=await db.select().from(shots).where(eq(shots.briefId,shot.briefId)).orderBy(sql`${shots.sequence} asc`);const [brief]=await db.select().from(briefs).where(eq(briefs.id,shot.briefId));const plan:any=brief?.content??{};const projectContext:any=context.projectContext??{};const allowOnScreenText=projectContext.onScreenTextRequested===true;const plannedDuration=Number(context.p.targetDuration);if(!Number.isInteger(plannedDuration)||plannedDuration<4||plannedDuration>15)throw new Error("動画の尺は4〜15秒で指定してください");const isSeedance25=g.model==="bytedance/seedance-2-5"||g.model==="bytedance/seedance-2-mini";const generationModel=isSeedance25?"bytedance/seedance-2-5":g.model;let duration=plannedDuration;
  const planScenes=Array.isArray(plan.scenes)?plan.scenes:[];
  const romanizationNeeds:{id:string;text:string;shotIndex:number;field:"onCameraReading"|"voReading"}[]=[];
  for(let index=0;index<sceneList.length;index++){
   const scene:any={...sceneList[index],...(planScenes[index]??{})};const onCameraLine=String(scene.onCameraLine??"").trim();const voLine=String(scene.voLine??"").trim();
   if(onCameraLine&&!hasRomaji(scene.onCameraReading))romanizationNeeds.push({id:`${index}:onCameraReading`,text:stripAudioTags(onCameraLine),shotIndex:index,field:"onCameraReading"});
   if(voLine&&!hasRomaji(scene.voReading))romanizationNeeds.push({id:`${index}:voReading`,text:stripAudioTags(voLine),shotIndex:index,field:"voReading"});
   if(!onCameraLine&&!voLine&&String(scene.dialogue??"").trim()&&!hasRomaji(scene.dialogueReading)){const isOnCamera=/a[- ]?roll|talking.?head|selfie|interview|出演者.*話|口元.*映/i.test(`${scene.shotType??""} ${scene.visualDirection??""}`);romanizationNeeds.push({id:`${index}:${isOnCamera?"onCameraReading":"voReading"}`,text:stripAudioTags(scene.dialogue),shotIndex:index,field:isOnCamera?"onCameraReading":"voReading"});}
  }
  if(romanizationNeeds.length){
   let romanizationCredits=0;let trackedProviderCostUsd=Number(g.providerCostUsd??0);const romanized=await romanizeJapaneseLines(romanizationNeeds.map(({id,text})=>({id,text})),async credits=>{romanizationCredits+=credits;trackedProviderCostUsd=Number(g.providerCostUsd??0)+romanizationCredits*env.kieCreditUsd;await db.update(generations).set({providerCostUsd:String(trackedProviderCostUsd),updatedAt:new Date()}).where(eq(generations.id,g.id));});
   for(const need of romanizationNeeds){const value=romanized.get(need.id)!;const scene:any=planScenes[need.shotIndex]??{...sceneList[need.shotIndex]};scene[need.field]=value;scene.dialogueReading=value;planScenes[need.shotIndex]=scene;await db.update(shots).set({[need.field]:value,updatedAt:new Date()}).where(eq(shots.id,sceneList[need.shotIndex].id));}
   if(brief){plan.scenes=planScenes;await db.update(briefs).set({content:plan}).where(eq(briefs.id,brief.id));}
  }
  let elapsed=0;const beats=sceneList.map((item:any,index:number)=>{const scene:any={...item,...(planScenes[index]??{})};const start=elapsed;elapsed+=Number(item.duration)||0;const dialogue=String(scene.onCameraLine||scene.voLine||scene.dialogue||"").trim();const spokenRomaji=String(scene.onCameraReading||scene.voReading||scene.dialogueReading||dialogue).trim();const audioScript=audioScriptForScene(scene);const cameraMove=String(scene.cameraMove??"").trim();const contrastDirection=String(scene.contrastDirection??"").trim();const delivery=scene.voLine?"ナレーション":"出演者がカメラに向かって話す";return [`${start}〜${elapsed}秒｜${String(scene.title||`展開${index+1}`)}`,String(scene.shotType||"").trim(),String(scene.cameraAngle||"").trim(),cameraMove?`カメラ移動：${cameraMove}`:"",contrastDirection?`視覚的な対比と狙い：${contrastDirection}`:"",String(scene.visualDirection||scene.prompt||"").trim(),scene.rollPlan?`補助映像：${scene.rollPlan}`:"",audioScript?(dialogue?`${delivery}（角括弧タグ付き音声台本）：${audioScript}\n発音補助（同じ台詞のローマ字・発話しない）：${spokenRomaji}`:`音声・効果音の指示：${audioScript}`):"",allowOnScreenText&&scene.onScreenText?`画面文字の希望：「${scene.onScreenText}」`:"",scene.transition?`次の展開へのつなぎ：${scene.transition}`:"",String(scene.audioDirection||"").trim()].filter(Boolean).join("\n");}).join("\n\n");
  const isKling4=g.model==="kling-4.0/reference-to-video";const isKling3Omni=g.model==="kling-3.0-omni/reference-to-video";const isGrok=g.model==="grok-imagine-video-1-5-preview";const isWan3=g.model==="wan/3-0-video";const isWan27R2v=g.model==="wan/2-7-r2v";const isViduQ4=g.model==="vidu-q4/reference-to-video";
  const assetsById=new Map<string,any>((context.imageAssetUrls??[]).map((x:any)=>[String(x.id),x]));
  const plannedReferences:any[]=Array.isArray(plan.videoReferenceSelection?.references)?plan.videoReferenceSelection.references:[];
  const selectedReferences=plannedReferences.filter((item:any)=>assetsById.has(String(item.assetId))&&Object.prototype.hasOwnProperty.call(videoReferenceRoles,String(item.role))).map((item:any)=>({assetId:String(item.assetId),role:String(item.role) as VideoReferenceRole,reason:String(item.reason??"")}));
  if(!selectedReferences.length)throw new Error("この企画には動画用の参考画像が保存されていません。制作チャットで企画を更新し、参考画像を選んでから生成してください。");
  await db.update(generations).set({providerState:"preparing_video",progress:2,updatedAt:new Date()}).where(eq(generations.id,g.id));
  await persistVideoReferenceSelection(g,String(brief?.id??shot.briefId),projectContext,selectedReferences,Number(plan.videoReferenceSelection?.candidateCount??0));
  const ordered=selectedReferences.map(item=>item.assetId);
  const activeKeyframeIds=ordered;
  const products=new Set(selectedReferences.filter(item=>item.role==="product"||item.role==="product_demo").map(item=>item.assetId));
  const creators=new Set(selectedReferences.filter(item=>item.role==="creator").map(item=>item.assetId));
  const grokImageIds=isGrok?ordered:[];
  const grokImageUrls=grokImageIds.map((id:string)=>String(assetsById.get(id).url));
  const referenceImages=ordered.map((id:string)=>String(assetsById.get(id).url));
  const selectedCreator=projectContext.selectedCreator;
  const grokVoiceId=String(selectedCreator?.grokVoiceId??({mio:"carina",hina:"iris",ren:"castor"} as Record<string,string>)[String(selectedCreator?.id??"")]??"").toLowerCase();
  const grokVoiceReferenceId=isGrok&&["carina","iris","castor"].includes(grokVoiceId)?grokVoiceId:null;
  const klingElements:any[]=[];
  const klingImageIds=isKling4?ordered:[];
  const klingImageUrls=klingImageIds.map((id:string)=>String(assetsById.get(id).url));
  const describeImage=(id:string)=>{const asset=assetsById.get(id);const selection=selectedReferences.find(item=>item.assetId===id);const role=selection?videoReferenceRoles[selection.role]:"制作参考画像";return `${role}（${selection?.reason||String(asset?.fileName??"参考画像")}）`;};
  const referenceNotes=isKling4
   ?[...klingElements.map((element:any)=>"@"+element.name+"："+(element.name==="Product"?"実物商品の形・色・ロゴを保つ商品要素":"出演者の顔・髪・服装を保つ人物要素")),...klingImageIds.map((id:string,index:number)=>"@image_"+(index+1)+"："+describeImage(id))].join("\n")
   :isGrok?grokImageIds.map((id:string,index:number)=>"@image"+(index+1)+" "+describeImage(id)).join("\n")
   :isKling3Omni?ordered.map((id:string,index:number)=>`Image ${index+1}：${describeImage(id)}`).join("\n")
   :ordered.map((id:string,index:number)=>`${isWan3?"Image":isWan27R2v?"Image ":isViduQ4?"reference image ":"@Image"}${index+1}：${describeImage(id)}`).join("\n");
   const voiceIds=Array.isArray(projectContext.creatorVoiceReferenceAssetIds)?projectContext.creatorVoiceReferenceAssetIds.map(String):[];
  const audioAssetsById=new Map<string,any>((context.audioAssetUrls??[]).map((x:any)=>[String(x.id),x]));
   const referenceAudios=isSeedance25?[]:voiceIds.map((id:string)=>audioAssetsById.get(id)).filter((x:any)=>x?.url&&x.contentType.startsWith("audio/")).slice(0,isKling3Omni?0:isWan27R2v?1:3).map((x:any)=>String(x.url));
  const klingVoices=referenceAudios.map((audio_url:string,index:number)=>({name:index===0?"Narrator":"Voice"+(index+1),audio_url}));
  const supportedRatios=isKling4?["9:16","16:9","1:1","21:9"]:isGrok?["9:16","16:9","1:1","2:3","3:2"]:["9:16","16:9","1:1","4:3","3:4"];
  const ratio=supportedRatios.includes(String(projectContext.aspectRatio??""))?String(projectContext.aspectRatio):"9:16";
   const audioReferenceNote=isGrok&&grokVoiceReferenceId?`出演者は <AUDIO_0>（Grok音声プリセット ${grokVoiceReferenceId}）の声で、指定された台詞を話す。`:referenceAudios.length?(isKling4?"声の参照は"+klingVoices.map((voice:any)=>"@"+voice.name).join("、")+"。選択された出演者の声色・話し方だけを参考にし、音声内容は転写せず、指定台詞を話す。":isWan27R2v?"reference_voiceは選択された出演者の声色と話し方だけを参考にし、音声内容は転写せず、指定された日本語台詞を話す。":isGrok?"":`${isWan3?"音声":isViduQ4?"reference audio ":"添付音声"}は順に`+referenceAudios.map((url:string,index:number)=>`${isWan3?"Audio":isViduQ4?"reference audio ":"@Audio"}${index+1}`).join("、")+"。選択された出演者の声色・話し方だけを参考にし、音声内容をそのまま転写せず、指定台詞を話す。"):"";
  const klingReferenceTags=[...klingElements.map((element:any)=>"@"+element.name),...klingImageIds.map((_:string,index:number)=>"@image_"+(index+1)),...klingVoices.map((voice:any)=>"@"+voice.name)];
  const grokReferenceTags=grokImageIds.map((_:string,index:number)=>"@image"+(index+1));
  const referenceInstruction=isKling4
   ?(klingReferenceTags.length?"利用可能な参照素材タグは次のとおりです："+klingReferenceTags.join("、")+"。素材を参照する場合は、この一覧にあるタグだけを使ってください。":"参照素材はありません。参照タグを作らず、企画内容だけに基づいて生成してください。")
   :isGrok?(grokReferenceTags.length?"画像の参照タグは上記の各項目に記載したものだけを使い、各タグの後に半角スペースを置いて対応する画像を指定してください。":"画像参照はありません。参照タグを作らずに生成してください。")
   :isKling3Omni?`Image 1〜Image ${referenceImages.length}はimage_urlsの順に添付した参考画像です。各画像が示す商品・出演者・キーフレームの内容を保ってください。`:isWan27R2v?`Image 1〜Image ${referenceImages.length}は上記に列挙した参考画像の順を示します。対応する画像がある番号だけを使い、参照しない素材の番号を作らないでください。音声参照はreference_voiceとして別途添付されています。`:isWan3?"Image番号とAudio番号は、それぞれ上記に列挙した順の参照素材を指します。プロンプト内で参照するときはImage1、Audio1のように表記し、@は付けません。"
   :isViduQ4?"reference image番号とreference audio番号は、それぞれ上記に列挙した順の素材を指します。プロンプト内ではreference image 1、reference audio 1のように番号で指定してください。"
   :"各@Image番号は添付順に対応します。";
  let videoPrompt=[
   String(plan.summary??"").trim(),
   String(plan.hook??"").trim()?`冒頭：${String(plan.hook).trim()}`:"",
   beats,
   selectedCreator?`出演者：${String(selectedCreator.label??"選択されたクリエイター")}${selectedCreator.description?`。${String(selectedCreator.description)}`:""}`:"",
   referenceNotes?`参照画像\n${referenceNotes}\n${referenceInstruction}`:"",
   `${String(projectContext.narrationPace??"").trim()}。各ビートの音声台本にある角括弧タグは、記載箇所に適用する声の感情・話し方または効果音の指示です。タグ自体は読み上げず画面文字にも表示しません。タグ以外の日本語は指定された台詞どおりに自然に話してください。読みが必要な語は台詞内にカタカナだけで示し、その語を一度だけ発話します。漢字と読みを続けて二度読んだり、読みを繰り返したりしません。${audioReferenceNote}${String(plan.musicPrompt??"").trim()?`\nBGM：${String(plan.musicPrompt).trim()}`:""}`,
   "画面テキスト・字幕・テロップはユーザーが明示的に希望し、該当ビートに文言が指定されている場合だけ表示する。指定のないビートには文字を追加しない。商品本体に印刷された実物の文字やロゴは参照画像に合わせる。"
  ].filter(Boolean).join("\n\n");if(g.editNote){const japaneseEdit=await ensureJapanese(g.editNote);videoPrompt+=`\n\n今回の修正希望：${japaneseEdit}`;}await db.update(generations).set({prompt:videoPrompt,updatedAt:new Date()}).where(eq(generations.id,g.id));
  const klingInput=isKling4?{prompt:videoPrompt,duration,aspect_ratio:ratio,resolution:"720p",...(klingImageUrls.length?{image_urls:klingImageUrls}:{}),...(klingElements.length?{elements:klingElements}:{}),...(klingVoices.length?{voices:klingVoices}:{})}:null;const kling3OmniInput=isKling3Omni?{prompt:videoPrompt,duration,aspect_ratio:ratio,resolution:"720p",image_urls:referenceImages,audio:true}:null;
  const grokInput=isGrok?{prompt:videoPrompt,duration,aspect_ratio:ratio,resolution:"480p",...(grokImageUrls.length?{image_urls:grokImageUrls}:{}),...(grokVoiceReferenceId?{reference_audios:[{voice_id:grokVoiceReferenceId}]}:{})}:null;
  if(isViduQ4&&!referenceImages.length)throw new Error("Vidu Q4には商品・出演者・キーフレームのいずれかの参考画像が1枚以上必要です。参考画像を追加してから再生成してください。");if(isWan27R2v&&!referenceImages.length)throw new Error("Wan 2.7 R2Vには商品・出演者・キーフレームのいずれかの参考画像が1枚以上必要です。参考画像を追加してから再生成してください。");if(isKling3Omni&&!referenceImages.length)throw new Error("Kling 3.0 Omni R2Vには商品・出演者・キーフレームのいずれかの参考画像が1枚以上必要です。参考画像を追加してから再生成してください。");
  const wanInput=isWan3?{prompt:videoPrompt,duration,aspect_ratio:ratio,resolution:"480P",audio:true,...(referenceImages.length?{reference_image_urls:referenceImages}:{}),...(referenceAudios.length?{reference_audio_urls:referenceAudios}:{})}:null;const wan27Input=isWan27R2v?{prompt:videoPrompt,duration,aspect_ratio:ratio,resolution:"720p",reference_image:referenceImages,...(referenceAudios[0]?{reference_voice:referenceAudios[0]}:{})}:null;
  const viduInput=isViduQ4?{prompt:videoPrompt,duration,aspect_ratio:ratio,resolution:"720p",audio:true,reference_image_urls:referenceImages,...(referenceAudios.length?{reference_audio_urls:referenceAudios}:{})}:null;
   const generationResolution=["480p","720p","1080p"].includes(String(g.resolution??""))?String(g.resolution):"480p";
   const seedanceInput={prompt:videoPrompt,duration,aspect_ratio:ratio,resolution:isSeedance25?generationResolution:"480p",generate_audio:true,...(isSeedance25?{draft:generationResolution==="480p"}:{}),...(referenceImages.length?{reference_image_urls:referenceImages}:{})};
  const taskId=await kieTask(generationModel,klingInput??kling3OmniInput??grokInput??wan27Input??wanInput??viduInput??seedanceInput);await db.update(generations).set({state:"generating",providerState:"video_generating",progress:0,providerTaskId:taskId,updatedAt:new Date()}).where(eq(generations.id,g.id));await db.update(shots).set({state:"generating",updatedAt:new Date()}).where(eq(shots.id,shot.id));return;
 }
 if(shot.duration<2||shot.duration>30)throw new Error("ショット尺は2〜30秒で指定してください");
 const projectContext:any=await getContext(g.projectId,g.userId);let videoPrompt=shot.prompt;if(g.editNote){const japaneseEdit=await ensureJapanese(g.editNote);videoPrompt=`${shot.prompt}\n\n【今回の修正希望】\n${japaneseEdit}\nこのショットだけに修正を反映してください。広告全体との出演者・商品・衣装・場所の連続性は保ちます。`;await db.update(generations).set({prompt:videoPrompt,editNote:japaneseEdit,updatedAt:new Date()}).where(eq(generations.id,g.id));}
 const [legacyBrief]=await db.select().from(briefs).where(eq(briefs.id,shot.briefId));const legacyPlan:any=legacyBrief?.content??{};const legacyContext:any=projectContext.projectContext??{};const assetsById=new Map<string,any>((projectContext.imageAssetUrls??[]).map((x:any)=>[String(x.id),x]));const plannedLegacyReferences=Array.isArray(legacyPlan.videoReferenceSelection?.references)?legacyPlan.videoReferenceSelection.references:[];const legacyReferences=plannedLegacyReferences.filter((item:any)=>assetsById.has(String(item.assetId))&&Object.prototype.hasOwnProperty.call(videoReferenceRoles,String(item.role))).map((item:any)=>({assetId:String(item.assetId),role:String(item.role) as VideoReferenceRole,reason:String(item.reason??"")}));if(!legacyReferences.length)throw new Error("この企画には動画用の参考画像が保存されていません。制作チャットで企画を更新し、参考画像を選んでから生成してください。");await db.update(generations).set({providerState:"preparing_video",progress:2,updatedAt:new Date()}).where(eq(generations.id,g.id));await persistVideoReferenceSelection(g,String(legacyBrief?.id??shot.briefId),legacyContext,legacyReferences,Number(legacyPlan.videoReferenceSelection?.candidateCount??0));const selectedImages=legacyReferences.map((item:any)=>String(assetsById.get(item.assetId)?.url??"")).filter(Boolean);
 if(selectedImages.length)videoPrompt+=`\n\n【企画に合う既存参考画像】\n${legacyReferences.map((item:any,index:number)=>`Image ${index+1}：${videoReferenceRoles[item.role as VideoReferenceRole]}。${item.reason}`).join("\n")}`;
 await db.update(generations).set({prompt:videoPrompt,updatedAt:new Date()}).where(eq(generations.id,g.id));
 // Legacy Wan generation path for tasks queued before the continuous Seedance flow.
 const taskId=await kieTask(g.model,{prompt:videoPrompt,duration:5,aspect_ratio:( ["9:16","16:9"].includes(String(projectContext.projectContext?.aspectRatio??""))?String(projectContext.projectContext.aspectRatio):"9:16"),resolution:"480p",audio:false,...(selectedImages.length?{reference_image_urls:selectedImages}:{})});
 await db.update(generations).set({state:"generating",providerState:"video_generating",progress:0,providerTaskId:taskId,updatedAt:new Date()}).where(eq(generations.id,g.id));await db.update(shots).set({state:"generating",updatedAt:new Date()}).where(eq(shots.id,shot.id));
}
async function failGeneration(g:any,message:string){
 const totalUsd=Number(g.providerCostUsd??0);const incurred=billedAppCredits(totalUsd/env.kieCreditUsd);
 await db.update(generations).set({state:"failed",providerState:"fail",errorMessage:japaneseVideoFailure(message),updatedAt:new Date()}).where(eq(generations.id,g.id));await db.update(shots).set({state:"failed",updatedAt:new Date()}).where(eq(shots.id,g.shotId));
 await settleReservedCredits({userId:g.userId,projectId:g.projectId,generationId:g.id,reservationKey:`reserve:${g.id}`,chargeAmount:incurred,kind:"generation_refund",description:"失敗したショット生成の未使用クレジット返還",idempotencyKey:`refund:${g.id}`});
}
// Poll asset-producing workflow generations (character sheet / prop sheet /
// video scene). No reservations are held (user direction 2026-11-02): the
// actual provider creditsConsumed are charged on completion, and only the
// LLM cost already consumed is charged on failure. The ad pipeline itself is
// untouched.
async function pollComfyWorkflowGeneration(wg:any,cfg:any,reservationKey:string){
 const promptId=String(wg.providerTaskId).slice(6);
 const entry=await comfyHistory(promptId);
 if(!entry)return; // still queued or running
 const statusStr=String(entry?.status?.status_str??"");
 const done=entry?.status?.completed===true;
 if(!done&&statusStr!=="error")return;
 const receipts=comfyCreditReceipts(entry);
 const reported=receipts.filter((r)=>!r.estimated).reduce((a,r)=>a+r.spent,0);
 const estimatedSpent=receipts.filter((r)=>r.estimated).reduce((a,r)=>a+r.spent,0);
 if(estimatedSpent>0){
  // Balance-delta estimates are never settled silently; flag for reconciliation.
  await db.insert(creditLedger).values({userId:wg.userId,projectId:wg.projectId,amount:0,kind:"generation_reconciliation_pending",creditBucket:"pack",reservationKey:reservationKey?reservationKey+":recon-est":null,description:JSON.stringify({generationId:wg.id,reason:"comfy estimated-only credit receipt",estimatedProviderCredits:estimatedSpent}),idempotencyKey:"wf-recon-est:"+wg.id}).onConflictDoNothing().catch((e)=>console.error("WORKFLOW RECONCILIATION MARKER FAILED",{generationId:wg.id,err:String(e)}));
  console.error("WORKFLOW COMFY ESTIMATED-ONLY CREDITS - manual reconciliation",{generationId:wg.id,estimatedSpent});
  await db.update(workflowGenerations).set({config:sql`coalesce(config,'{}'::jsonb)||${JSON.stringify({reconciliationPending:true,estimatedProviderCredits:estimatedSpent})}::jsonb`,updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id)).catch((e)=>console.error("workflow recon flag update failed",wg.id,e));
 }
 if(statusStr==="error"){
  if(reservationKey&&reported>0){await settleReservedCredits({userId:wg.userId,projectId:wg.projectId,reservationKey:reservationKey+":task",chargeAmount:billedAppCredits(reported),kind:"generation_settlement",description:`失敗したワークフロー生成の実費（Kie ${reported.toFixed(2)} credits）`,idempotencyKey:"wf-settle:"+reservationKey+":task"});}
  await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey,"wf-settle-pending:"+reservationKey)).catch(()=>{});
  const msgs=JSON.stringify(entry?.status?.messages??[]).slice(0,400);
  await db.update(workflowGenerations).set({state:"failed",errorMessage:("ComfyUI実行エラー: "+msgs).slice(0,500),updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id));
  if(wg.type==="video_scene"&&cfg.sceneId)await db.update(workflowScenes).set({state:"failed",updatedAt:new Date()}).where(eq(workflowScenes.id,String(cfg.sceneId))).catch(()=>{});
  return;
 }
 if(reservationKey&&reported>0){await settleReservedCredits({userId:wg.userId,projectId:wg.projectId,reservationKey:reservationKey+":task",chargeAmount:billedAppCredits(reported),kind:"generation_settlement",description:`ワークフロー生成の実費（Kie ${reported.toFixed(2)} credits）`,idempotencyKey:"wf-settle:"+reservationKey+":task"});}
 await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey,"wf-settle-pending:"+reservationKey)).catch(()=>{});
 const isVideo=wg.type==="video_scene";
 const files=comfyOutputFiles(entry).filter((f)=>f.type==="output"||f.type==="temp");
 const pick=isVideo?files.find((f)=>/\.(mp4|mov)$/i.test(f.filename))??files[0]:files.find((f)=>/\.(png|jpe?g|webp)$/i.test(f.filename))??files[0];
 if(!pick)throw new Error("ComfyUIの生成結果ファイルがありません");
 let assetId=wg.outputAssetId as string|null;
 if(!assetId){
  const [existingAsset]=await db.select().from(assets).where(eq(assets.sourceWorkflowGenerationId,wg.id));
  if(existingAsset){assetId=existingAsset.id;}
  else{
   const bytes=await comfyDownloadFile(pick);
   const lower=pick.filename.toLowerCase();
   const ext=isVideo?(lower.endsWith(".mov")?"mov":"mp4"):(lower.endsWith(".jpg")||lower.endsWith(".jpeg")?"jpg":lower.endsWith(".webp")?"webp":"png");
   const key=`generated/${wg.userId}/${wg.projectId}/workflow-${wg.id}.${ext}`;
   const contentType=isVideo?(ext==="mov"?"video/quicktime":"video/mp4"):("image/"+(ext==="jpg"?"jpeg":ext));
   await s3!.send(new PutObjectCommand({Bucket:env.bucket!,Key:key,Body:bytes,ContentType:contentType}));
   const label=wg.type==="character_sheet"?"キャラクターシート":wg.type==="prop_sheet"?"プロップシート":"動画シーン";
   const [asset]=await db.insert(assets).values({userId:wg.userId,projectId:wg.projectId,objectKey:key,fileName:`${label}_${new Date().toISOString().slice(0,10)}.${ext}`,contentType,sizeBytes:bytes.length,kind:"generated",sourceWorkflowGenerationId:wg.id} as any).returning();
   assetId=asset.id;
  }
  await db.update(workflowGenerations).set({outputAssetId:assetId,updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id));
 }
 await db.update(workflowGenerations).set({state:"complete",progress:100,outputAssetId:assetId,providerCostUsd:String(reported*env.kieCreditUsd),updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id));
 if(wg.type==="video_scene"&&cfg.sceneId)await db.update(workflowScenes).set({state:"complete",updatedAt:new Date()}).where(eq(workflowScenes.id,String(cfg.sceneId)));
}

async function pollWorkflowGenerations(){
 if(!s3||!env.bucket)return;
 let active:any[]=[];
 try{active=await db.select().from(workflowGenerations).where(eq(workflowGenerations.state,"generating"));}catch(e){console.warn("workflow generation poll failed",e);return;}
 for(const wg of active){
  const cfg:any=wg.config??{};
  const reservationKey=String(cfg.reservationKey??"");
  if(!wg.providerTaskId){
   // Provider acceptance is UNKNOWN for this row: createTask's response (or the
   // route itself) was lost before the taskId was recorded. It is not free
   // usage and not releasable: after a grace window, flag the row as needing
   // manual reconciliation and stop polling it.
   const ageMs=Date.now()-new Date(wg.createdAt).getTime();
   if(ageMs>15*60*1000){
    // Conditional update: only flag if the route has not meanwhile recorded a
    // taskId (a slow-but-alive createTask must reattach, not be orphaned).
    const flagged=await db.update(workflowGenerations).set({state:"failed",errorMessage:"生成開始の結果を確認できませんでした。プロバイダ側で受理された可能性があるため、照合が必要です。",config:{...cfg,needsReconciliation:true},updatedAt:new Date()}).where(and(eq(workflowGenerations.id,wg.id),isNull(workflowGenerations.providerTaskId),eq(workflowGenerations.state,"generating"))).returning({id:workflowGenerations.id}).catch((e)=>{console.warn("workflow reconciliation flag failed",wg.id,e);return [];});
    if(flagged.length){
     // The route already settled the known LLM cost under wf-settle:<key>; any
     // provider-side TASK charge cannot be confirmed without the taskId and
     // stays a durable obligation in the reconciliation marker below. A late
     // taskId attach revives the row and the task settles under
     // wf-settle:<key>:task, so no stage can skip another.
     const llmCredits=Number(cfg.llmProviderCredits??0);
     // NOTE: no generationId column here - credit_ledger.generation_id references
     // the legacy generations table, not workflow_generations; the workflow
     // generation id travels in the description JSON. The reservationKey gets a
     // :recon suffix so this 0-amount marker can never satisfy a settlement
     // idempotency pre-check. Both caught by evidence runs.
     await db.insert(creditLedger).values({userId:wg.userId,projectId:wg.projectId,amount:0,kind:"generation_reconciliation_pending",creditBucket:"pack",reservationKey:reservationKey?reservationKey+":recon":null,description:JSON.stringify({generationId:wg.id,reason:"provider task acceptance unknown - taskId lost",knownLlmProviderCredits:llmCredits}),idempotencyKey:"wf-recon:"+wg.id}).onConflictDoNothing().catch((e)=>console.error("WORKFLOW RECONCILIATION MARKER FAILED",{generationId:wg.id,err:String(e)}));
     if(wg.type==="video_scene"&&cfg.sceneId)await db.update(workflowScenes).set({state:"failed",updatedAt:new Date()}).where(eq(workflowScenes.id,String(cfg.sceneId))).catch(()=>{});
     console.error("WORKFLOW START UNRECONCILED - provider may have accepted a task whose id was lost; durable marker wf-recon:" + wg.id,{generationId:wg.id,reservationKey});
    }
   }
   continue;
  }
  if(wg.providerTaskId.startsWith("comfy:")){try{await pollComfyWorkflowGeneration(wg,cfg,reservationKey);}catch(e){console.error("comfy workflow poll failed (will retry)",wg.id,e);}continue;}
  try{
   const data=await kieTaskInfo(wg.providerTaskId);
   const state=String(data.state??"").toLowerCase();
   const llmCredits=Number(cfg.llmProviderCredits??0);
   if(state==="fail"){
    // Charge ACTUAL consumption on failure too: LLM cost already consumed plus
    // whatever the provider metered for the failed task (may be 0). Settle
    // BEFORE marking the row terminal - a settle failure keeps the row
    // 'generating' so the next poll retries (idempotent via wf-settle:<key>).
    const taskCredits=Number(data.creditsConsumed??0);
    if(reservationKey&&taskCredits>0){
     await settleReservedCredits({userId:wg.userId,projectId:wg.projectId,reservationKey:reservationKey+":task",chargeAmount:billedAppCredits(taskCredits),kind:"generation_settlement",description:`失敗したワークフロー生成の実費（Kie ${taskCredits.toFixed(2)} credits）`,idempotencyKey:"wf-settle:"+reservationKey+":task"});
    }
    await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey,"wf-settle-pending:"+reservationKey)).catch(()=>{});
    await db.update(workflowGenerations).set({state:"failed",errorMessage:String(data.failMsg??"generation failed").slice(0,500),updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id));
    if(wg.type==="video_scene"&&cfg.sceneId)await db.update(workflowScenes).set({state:"failed",updatedAt:new Date()}).where(eq(workflowScenes.id,String(cfg.sceneId)));
    continue;
   }
   if(state!=="success"){
    const reported=Number(data.progress);if(Number.isFinite(reported)){const progress=Math.max(Number(wg.progress??0),Math.min(99,Math.max(0,Math.round(reported))));if(progress!==Number(wg.progress??0))await db.update(workflowGenerations).set({progress,updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id));}
    continue;
   }
   const isVideo=wg.type==="video_scene";
   const taskCredits=Number(data.creditsConsumed??0);
   const providerCredits=llmCredits+taskCredits;
   // Settle the ACTUAL provider TASK cost as soon as it is known, BEFORE the
   // output download/upload (the route already settled the LLM stage under
   // wf-settle:<key>). The task stage uses a distinct :task key so a prior
   // LLM-only settlement can never cause it to be skipped. Idempotent.
   if(reservationKey&&taskCredits>0){
    await settleReservedCredits({userId:wg.userId,projectId:wg.projectId,reservationKey:reservationKey+":task",chargeAmount:billedAppCredits(taskCredits),kind:"generation_settlement",description:`ワークフロー生成の実費精算（Kie ${taskCredits.toFixed(2)} credits）`,idempotencyKey:"wf-settle:"+reservationKey+":task"});
   }
   await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey,"wf-settle-pending:"+reservationKey)).catch(()=>{});
   const url=kieOutputUrl(data);if(!url)throw new Error("Kieの生成結果URLがありません");
   // Idempotent output upload: if a previous poll died after uploading but
   // before settling, the stored outputAssetId is reused instead of inserting
   // a duplicate asset row.
   let assetId=wg.outputAssetId as string|null;
   if(!assetId){
    // Crash-safe idempotency: even if a previous poll died after inserting the
    // asset but before storing its id, the per-generation asset row is found
    // and reused instead of duplicated.
    const [existingAsset]=await db.select().from(assets).where(eq(assets.sourceWorkflowGenerationId,wg.id));
    if(existingAsset){
     assetId=existingAsset.id;
    }else{
     const bytes=await fetchKieOutput(url);
     const key=`generated/${wg.userId}/${wg.projectId}/workflow-${wg.id}.${isVideo?"mp4":"png"}`;
     const contentType=isVideo?"video/mp4":"image/png";
     await s3.send(new PutObjectCommand({Bucket:env.bucket!,Key:key,Body:bytes,ContentType:contentType}));
     const label=wg.type==="character_sheet"?"キャラクターシート":wg.type==="prop_sheet"?"プロップシート":"動画シーン";
     const [asset]=await db.insert(assets).values({userId:wg.userId,projectId:wg.projectId,objectKey:key,fileName:`${label}_${new Date().toISOString().slice(0,10)}.${isVideo?"mp4":"png"}`,contentType,sizeBytes:bytes.length,kind:"generated",sourceWorkflowGenerationId:wg.id} as any).returning();
     assetId=asset.id;
    }
    await db.update(workflowGenerations).set({outputAssetId:assetId,updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id));
   }
   await db.update(workflowGenerations).set({state:"complete",progress:100,outputAssetId:assetId,providerCostUsd:String(providerCredits*env.kieCreditUsd),updatedAt:new Date()}).where(eq(workflowGenerations.id,wg.id));
   if(wg.type==="video_scene"&&cfg.sceneId)await db.update(workflowScenes).set({state:"complete",updatedAt:new Date()}).where(eq(workflowScenes.id,String(cfg.sceneId)));
  }catch(e){console.error("workflow generation processing failed (will retry)",wg.id,e);}
 }
}

// Retry pending workflow settlements recorded by the routes (durable
// generation_settlement_pending markers). Markers with a known charge amount
// are retried until the idempotent settle lands; markers with an unknown
// amount (crash between provider billing and settle) are alerted for manual
// reconciliation, never silently dropped.
let lastReconAlertCount=-1;
async function sweepWorkflowPendingSettlements(){
 // Operational visibility: unreconciled provider-acceptance rows are a live
 // queue, not a silent ledger state. Alert whenever the count changes.
 try{
  const recon=await db.select({id:creditLedger.id}).from(creditLedger).where(eq(creditLedger.kind,"generation_reconciliation_pending"));
  if(recon.length!==lastReconAlertCount){lastReconAlertCount=recon.length;if(recon.length>0)console.error("WORKFLOW RECONCILIATION QUEUE - manual usage reconciliation needed",{openMarkers:recon.length});}
 }catch(e){console.warn("workflow reconciliation count failed",e);}
 let markers:any[]=[];
 try{markers=await db.select().from(creditLedger).where(eq(creditLedger.kind,"generation_settlement_pending"));}catch(e){console.warn("workflow settlement sweep failed",e);return;}
 for(const m of markers){
  let pending:any=null;
  try{pending=JSON.parse(String(m.description??"{}"));}catch{}
  const chargeAmount=Number(pending?.chargeAmount);
  const chargeKey=String(pending?.chargeKey??m.reservationKey??"");
  if(!chargeKey){console.error("WORKFLOW SETTLEMENT MARKER UNPARSEABLE - manual reconciliation",{ledgerId:m.id});continue;}
  if(Number.isFinite(chargeAmount)&&chargeAmount>0){
   try{
    await settleReservedCredits({userId:m.userId,projectId:m.projectId,reservationKey:chargeKey,chargeAmount,kind:"generation_settlement",description:String(pending.description??"ワークフロー生成の実費精算"),idempotencyKey:"wf-settle:"+chargeKey});
    await db.delete(creditLedger).where(eq(creditLedger.id,m.id)).catch(()=>{});
   }catch(e){console.error("WORKFLOW SETTLE RETRY FAILED - will retry; reconciliation needed if this persists",{ledgerId:m.id,chargeKey,chargeAmount,err:String(e)});}
  }else{
   const ageMs=Date.now()-new Date(m.createdAt).getTime();
   if(ageMs>60*60*1000)console.error("WORKFLOW SETTLEMENT UNKNOWN AMOUNT - provider may have billed an unrecorded call; manual reconciliation",{ledgerId:m.id,chargeKey});
  }
 }
}

async function reconcileVideos(){
 await pollWorkflowGenerations();
 await sweepWorkflowPendingSettlements();
 if(!await kieApiKey()||!s3||!env.bucket)return;const active=await db.select().from(generations).where(eq(generations.state,"generating"));
 for(let g of active){try{
  if(g.providerState==="video_generating"&&g.providerTaskId){const data=await kieTaskInfo(g.providerTaskId);const state=String(data.state??"").toLowerCase();if(state==="fail"){await failGeneration(g,String(data.failMsg??"video generation failed"));continue;}const reportedProgress=Number(data.progress);if(Number.isFinite(reportedProgress)){const progress=Math.max(Number(g.progress??0),Math.min(99,Math.max(0,Math.round(reportedProgress))));if(progress!==Number(g.progress??0)){await db.update(generations).set({progress,updatedAt:new Date()}).where(eq(generations.id,g.id));g={...g,progress};}}if(state!=="success")continue;const url=kieOutputUrl(data);if(!url)throw new Error("Kieの生成動画URLがありません");const spend=Number(data.creditsConsumed??0)*env.kieCreditUsd;if(["bytedance/seedance-2","bytedance/seedance-2-fast","bytedance/seedance-2-mini","bytedance/seedance-2-5","kling-4.0/reference-to-video","grok-imagine-video-1-5-preview","wan/3-0-video","wan/2-7-r2v","kling-3.0-omni/reference-to-video","vidu-q4/reference-to-video"].includes(g.model)){const outputKey=`generated/${g.userId}/${g.projectId}/${g.id}.mp4`;await db.update(generations).set({providerState:"saving",progress:95,updatedAt:new Date()}).where(eq(generations.id,g.id));const rawVideo=await fetchKieOutput(url);await s3!.send(new PutObjectCommand({Bucket:env.bucket!,Key:outputKey,Body:rawVideo,ContentType:"video/mp4"}));g={...g,outputKey,providerCostUsd:String(Number(g.providerCostUsd??0)+spend)};await db.update(generations).set({outputKey,providerCostUsd:g.providerCostUsd,providerState:"success",updatedAt:new Date()}).where(eq(generations.id,g.id));await settleGeneration(g);continue;}const visualKey=`generated/${g.userId}/${g.projectId}/${g.id}-visual.mp4`;await saveKieOutput(url,visualKey,"video/mp4");const [shot]=await db.select().from(shots).where(eq(shots.id,g.shotId));const preferReading=env.ttsModel!=="google/gemini-2-5-pro-tts";const voText=String((preferReading?shot?.voReading:shot?.voLine)||shot?.voReading||shot?.voLine||"").trim();const onCameraText=String((preferReading?shot?.onCameraReading:shot?.onCameraLine)||shot?.onCameraReading||shot?.onCameraLine||"").trim();let voTaskId:string|null=null,onCameraTaskId:string|null=null;
   if(voText)voTaskId=await kieTask(env.ttsModel,ttsInput(voText));if(onCameraText)onCameraTaskId=await kieTask(env.ttsModel,ttsInput(onCameraText));
   await db.update(generations).set({visualOutputKey:visualKey,providerCostUsd:String(Number(g.providerCostUsd??0)+spend),voTaskId,onCameraTaskId,providerState:voTaskId||onCameraTaskId?"audio_generating":"success",progress:voTaskId||onCameraTaskId?92:100,updatedAt:new Date()}).where(eq(generations.id,g.id));
   if(!voTaskId&&!onCameraTaskId){g={...g,visualOutputKey:visualKey,outputKey:visualKey,providerCostUsd:String(Number(g.providerCostUsd??0)+spend)};await settleGeneration(g);}continue;
  }
  if(g.providerState==="audio_generating"){
   let updates:any={};let spend=0;const media=ttsMedia();for(const [taskField,keyField] of [["voTaskId","voOutputKey"],["onCameraTaskId","onCameraAudioKey"]] as const){const taskId=(g as any)[taskField],outputKey=(g as any)[keyField];if(!taskId||outputKey)continue;const data=await kieTaskInfo(String(taskId));const state=String(data.state??"").toLowerCase();if(state==="fail"){await failGeneration(g,String(data.failMsg??"TTS generation failed"));updates=null;break;}if(state!=="success")continue;const url=kieOutputUrl(data);if(!url)throw new Error("TTSの音声URLがありません");const key=`generated/${g.userId}/${g.projectId}/${g.id}-${keyField}.${media.extension}`;await saveKieOutput(url,key,media.contentType);updates[keyField]=key;updates[taskField]=null;spend+=Number(data.creditsConsumed??0)*env.kieCreditUsd;}
   if(updates===null)continue;if(Object.keys(updates).length){g={...g,...updates,providerCostUsd:String(Number(g.providerCostUsd??0)+spend)};await db.update(generations).set({...updates,providerCostUsd:g.providerCostUsd,updatedAt:new Date()}).where(eq(generations.id,g.id));}
   if(g.voTaskId||g.onCameraTaskId)continue;
   const [shot]=await db.select().from(shots).where(eq(shots.id,g.shotId));if(shot?.onCameraLine&&g.onCameraAudioKey){const videoUrl=await uploadForKie(g.visualOutputKey!,"video/mp4",`${g.id}-visual.mp4`);const audioType=g.onCameraAudioKey.endsWith(".wav")?"audio/wav":"audio/mpeg";const audioUrl=await uploadForKie(g.onCameraAudioKey,audioType,`${g.id}-on-camera.${g.onCameraAudioKey.endsWith(".wav")?"wav":"mp3"}`);const taskId=await kieTask("volcengine/video-to-video-lip-sync",{mode:"lite",video_url:videoUrl,audio_url:audioUrl,separate_vocal:false,open_scenedet:false,align_audio:true,align_audio_reverse:false,templ_start_seconds:0});await db.update(generations).set({lipSyncTaskId:taskId,providerTaskId:taskId,providerState:"lip_sync_generating",progress:96,updatedAt:new Date()}).where(eq(generations.id,g.id));continue;}
   g={...g,outputKey:g.visualOutputKey};await settleGeneration(g);continue;
  }
  if(g.providerState==="lip_sync_generating"&&g.lipSyncTaskId){const data=await kieTaskInfo(g.lipSyncTaskId);const state=String(data.state??"").toLowerCase();if(state==="fail"){await failGeneration(g,String(data.failMsg??"lip sync failed"));continue;}if(state!=="success")continue;const url=kieOutputUrl(data);if(!url)throw new Error("リップシンク後の動画URLがありません");const finalKey=`generated/${g.userId}/${g.projectId}/${g.id}.mp4`;await saveKieOutput(url,finalKey,"video/mp4");g={...g,outputKey:finalKey,providerCostUsd:String(Number(g.providerCostUsd??0)+Number(data.creditsConsumed??0)*env.kieCreditUsd)};await db.update(generations).set({outputKey:finalKey,providerCostUsd:g.providerCostUsd,providerState:"success",updatedAt:new Date()}).where(eq(generations.id,g.id));await settleGeneration(g);}
 }catch(e){console.warn("video pipeline reconciliation deferred",g.id,e);}}
}
function xmlEscape(text:string){return text.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");}
function wrapJapanese(text:string,max=24){const chars=[...text.trim()];const lines:string[]=[];for(let i=0;i<chars.length;i+=max)lines.push(chars.slice(i,i+max).join(""));return lines.slice(0,3);}
async function runAssembly(job:any){
 const payload:any=job.payload??{};const assemblyId=payload.assemblyId;const [assembly]=await db.select().from(assemblies).where(eq(assemblies.id,assemblyId));const [latestBrief]=payload.briefId?await db.select().from(briefs).where(eq(briefs.id,payload.briefId)).limit(1):await db.select().from(briefs).where(eq(briefs.projectId,job.projectId)).orderBy(sql`${briefs.version} desc`).limit(1);const list=latestBrief?await db.select().from(shots).where(and(eq(shots.projectId,job.projectId),eq(shots.briefId,latestBrief.id))).orderBy(shots.sequence):[];
 if(!assembly||!list.length||list.some(s=>s.state!=="complete"))throw new Error("すべてのショット動画を生成してから最終動画を作成してください");if(!s3||!env.bucket)throw new Error("動画ストレージが設定されていません");
  const [notebook]=await db.select().from(notebooks).where(eq(notebooks.projectId,job.projectId));const plan:any=latestBrief?.content??{};const allowOnScreenText=(notebook?.projectContext as any)?.onScreenTextRequested===true;const aspectRatio=(notebook?.projectContext as any)?.aspectRatio==="16:9"?"16:9":"9:16";const width=aspectRatio==="16:9"?1280:720,height=aspectRatio==="16:9"?720:1280;const temp=await mkdtemp(join(tmpdir(),"adsurf-"));
 try{
  let soundTasks:any[]=Array.isArray(assembly.audioTasks)?assembly.audioTasks:[];
  if(!soundTasks.length){const specs:any[]=[];if(String(plan.musicPrompt??"").trim())specs.push({kind:"music",prompt:`Instrumental background music only, no vocals, no lyrics. ${String(plan.musicPrompt).trim()}`,offset:0});let soundOffset=0;for(const shot of list){if(String(shot.sfxPrompt??"").trim())specs.push({kind:"sfx",prompt:String(shot.sfxPrompt).trim(),offset:soundOffset,shotSequence:shot.sequence});soundOffset+=shot.duration;}if(specs.length){soundTasks=specs.map(x=>({...x,taskId:null,key:null,credits:0}));await db.update(assemblies).set({state:"generating_audio",audioTasks:soundTasks,updatedAt:new Date()}).where(eq(assemblies.id,assembly.id));}}
  for(let i=0;i<soundTasks.length;i++){const item=soundTasks[i];if(item.key||item.taskId)continue;const taskId=await kieTask("ai-music-api/sounds",{prompt:item.prompt,model:"V6",sound_loop:item.kind==="music",sound_tempo:110,grab_lyrics:false});soundTasks[i]={...item,taskId};await db.update(assemblies).set({state:"generating_audio",audioTasks:soundTasks,updatedAt:new Date()}).where(eq(assemblies.id,assembly.id));}
  let audioPending=false;for(let i=0;i<soundTasks.length;i++){const item=soundTasks[i];if(item.key||!item.taskId)continue;const data=await kieTaskInfo(String(item.taskId));const state=String(data.state??"").toLowerCase();if(state==="fail")throw new Error(`ASSEMBLY_AUDIO_FAILED:${String(data.failMsg??"KIE sound generation failed")}`);if(state!=="success"){audioPending=true;continue;}const url=kieOutputUrl(data);if(!url)throw new Error("KIE sound generation returned no audio URL");const key=`exports/${job.userId}/${job.projectId}/${assembly.id}-${item.kind}-${i}.mp3`;await saveKieOutput(url,key,"audio/mpeg");soundTasks[i]={...item,key,credits:Number(data.creditsConsumed??0)};await db.update(assemblies).set({audioTasks:soundTasks,updatedAt:new Date()}).where(eq(assemblies.id,assembly.id));}
  if(audioPending)throw new Error("ASSEMBLY_AUDIO_PENDING");
  if(soundTasks.length){const spend=soundTasks.reduce((sum,x)=>sum+Number(x.credits??0),0)*env.kieCreditUsd;await db.update(assemblies).set({providerCostUsd:String(spend),state:"assembling",updatedAt:new Date()}).where(eq(assemblies.id,assembly.id));}
  const manifest:string[]=[];const voiceovers:{key:string;offset:number}[]=[];let offset=0;
  for(let i=0;i<list.length;i++){
   const shot=list[i];if(!shot.activeGenerationId)throw new Error(`ショット${i+1}の動画がありません`);const [g]=await db.select().from(generations).where(eq(generations.id,shot.activeGenerationId));if(!g?.outputKey)throw new Error(`ショット${i+1}の動画がありません`);
   const object=await s3.send(new GetObjectCommand({Bucket:env.bucket,Key:g.outputKey}));const sourceBytes=Buffer.from(await object.Body!.transformToByteArray());const source=`source-${String(i).padStart(3,"0")}.mp4`;const name=`clip-${String(i).padStart(3,"0")}.mp4`;await writeFile(join(temp,source),sourceBytes);
   const hasAudio=await new Promise<boolean>((resolve)=>{const proc=spawn("ffprobe",["-v","error","-select_streams","a:0","-show_entries","stream=codec_type","-of","csv=p=0",source],{cwd:temp});let output="";proc.stdout.on("data",x=>output+=x);proc.on("error",()=>resolve(false));proc.on("exit",()=>resolve(output.trim().length>0));});
   const captionText=allowOnScreenText?String(shot.onScreenText??"").trim():"";const captionLines=wrapJapanese(captionText);let captionInput:number;let silenceInput:number|undefined;
   const args=["-hide_banner","-loglevel","error","-y","-i",source];
   if(!hasAudio){args.push("-f","lavfi","-i","anullsrc=channel_layout=stereo:sample_rate=48000");silenceInput=1;}
   const captionPath=`caption-${String(i).padStart(3,"0")}.png`;
   if(captionLines.length){const y0=height-90-captionLines.length*48;const tspans=captionLines.map((line,j)=>`<text x="${width/2}" y="${y0+j*46}" text-anchor="middle" font-family="Noto Sans CJK JP, sans-serif" font-size="34" font-weight="600" fill="white" stroke="#241f1d" stroke-width="5" paint-order="stroke">${xmlEscape(line)}</text>`).join("");const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="48" y="${y0-34}" width="${width-96}" height="${captionLines.length*46+42}" rx="17" fill="#171615" fill-opacity=".64"/>${tspans}</svg>`;const image=await sharp(Buffer.from(svg)).png().toBuffer();await writeFile(join(temp,captionPath),image);args.push("-i",captionPath);captionInput=silenceInput===undefined?1:2;}else captionInput=-1;
   const filters=[`[0:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=30[base]`];let videoMap="[base]";if(captionInput>=0){filters.push(`[${captionInput}:v]format=rgba[caption]`);filters.push("[base][caption]overlay=0:0:shortest=1[captioned]");videoMap="[captioned]";}filters.push(`${videoMap}tpad=stop_mode=clone:stop_duration=${shot.duration},trim=duration=${shot.duration}[vout]`);if(hasAudio)filters.push(`[0:a:0]apad=whole_dur=${shot.duration},atrim=duration=${shot.duration}[aout]`);
   args.push("-filter_complex",filters.join(";"),"-map","[vout]");if(hasAudio)args.push("-map","[aout]");else args.push("-map",`${silenceInput}:a:0`);args.push("-t",String(shot.duration),"-c:v","libx264","-preset","veryfast","-crf","23","-c:a","aac","-b:a","160k","-ar","48000","-ac","2","-movflags","+faststart",name);
   await new Promise<void>((resolve,reject)=>{const proc=spawn("ffmpeg",args,{cwd:temp});proc.on("error",reject);proc.on("exit",code=>code===0?resolve():reject(new Error(`ショット${i+1}の映像・字幕を合成できませんでした（ffmpeg ${code}）`)));});manifest.push(`file '${name}'`);
   if(g.voOutputKey)voiceovers.push({key:g.voOutputKey,offset:offset*1000});offset+=shot.duration;
  }
  await writeFile(join(temp,"list.txt"),manifest.join("\n"));await new Promise<void>((resolve,reject)=>{const proc=spawn("ffmpeg",["-hide_banner","-loglevel","error","-y","-f","concat","-safe","0","-i","list.txt","-c","copy","-movflags","+faststart","picture.mp4"],{cwd:temp});proc.on("error",reject);proc.on("exit",code=>code===0?resolve():reject(new Error(`ショットの結合に失敗しました（ffmpeg ${code}）`)));});
  const audioInputs:any[]=[];for(const voice of voiceovers)audioInputs.push({...voice,kind:"voice",gain:1.15});for(const sound of soundTasks)audioInputs.push({key:sound.key,offset:Number(sound.offset??0)*1000,kind:sound.kind,gain:sound.kind==="music"?0.16:0.48});
  if(audioInputs.length){const args=["-hide_banner","-loglevel","error","-y","-i","picture.mp4"];for(let i=0;i<audioInputs.length;i++){const item=audioInputs[i];const object=await s3.send(new GetObjectCommand({Bucket:env.bucket,Key:item.key}));const bytes=Buffer.from(await object.Body!.transformToByteArray());const file=`audio-${String(i).padStart(3,"0")}.${item.key.endsWith(".wav")?"wav":"mp3"}`;await writeFile(join(temp,file),bytes);args.push(...(item.kind==="music"?["-stream_loop","-1"]:[]),"-i",file);}
   const filters:string[]=["[0:a]volume=0.72[base]"];const labels=audioInputs.map((item,i)=>{const input=i+1;const label=`a${i}`;const durationLimit=item.kind==="music"?`atrim=duration=${offset},`:"";filters.push(`[${input}:a]${durationLimit}adelay=${Number(item.offset??0)}:all=1,volume=${item.gain}[${label}]`);return`[${label}]`;});filters.push(`[base]${labels.join("")}amix=inputs=${labels.length+1}:duration=first:normalize=0,alimiter=limit=0.95[mix]`);args.push("-filter_complex",filters.join(";"),"-map","0:v:0","-map","[mix]","-c:v","copy","-c:a","aac","-b:a","192k","-movflags","+faststart","final.mp4");
   await new Promise<void>((resolve,reject)=>{const proc=spawn("ffmpeg",args,{cwd:temp});proc.on("error",reject);proc.on("exit",code=>code===0?resolve():reject(new Error(`ナレーションを合成できませんでした（ffmpeg ${code}）`)));});
  }else await new Promise<void>((resolve,reject)=>{const proc=spawn("ffmpeg",["-hide_banner","-loglevel","error","-y","-i","picture.mp4","-c","copy","-movflags","+faststart","final.mp4"],{cwd:temp});proc.on("error",reject);proc.on("exit",code=>code===0?resolve():reject(new Error(`最終動画を書き出せませんでした（ffmpeg ${code}）`)));});
  const video=await readFile(join(temp,"final.mp4"));const key=`exports/${job.userId}/${job.projectId}/${assembly.id}.mp4`;await s3.send(new PutObjectCommand({Bucket:env.bucket,Key:key,Body:video,ContentType:"video/mp4"}));await db.update(assemblies).set({state:"complete",outputKey:key,updatedAt:new Date()}).where(eq(assemblies.id,assembly.id));const used=soundTasks.reduce((sum,x)=>sum+Number(x.credits??0),0);const charge=billedAppCredits(used);await settleReservedCredits({userId:job.userId,projectId:job.projectId,reservationKey:`assembly-reserve:${assembly.id}`,chargeAmount:charge,kind:"assembly_audio_settlement",description:`広告音声の実費精算（Kie ${used.toFixed(2)} credits）`,idempotencyKey:`assembly-settlement:${assembly.id}`});
 }catch(e:any){const msg=String(e.message??e);if(msg!=="ASSEMBLY_AUDIO_PENDING")await db.update(assemblies).set({state:"failed",errorMessage:msg.slice(0,400),updatedAt:new Date()}).where(eq(assemblies.id,assembly.id));throw e;}finally{await rm(temp,{recursive:true,force:true});}
}
async function processOne(){
 const [job]=await db.update(jobs).set({state:"running",lockedAt:new Date(),attempts:sql`${jobs.attempts}+1`,updatedAt:new Date()}).where(eq(jobs.id,sql`(select id from jobs where state='queued' order by updated_at, created_at for update skip locked limit 1)`)).returning();if(!job)return false;
 try{if(job.type==="meeting")throw new Error("旧形式のシーン分割ミーティングは終了しました。制作チャットから広告全体の企画を作成してください。");else if(job.type==="video")await runVideo(job);else if(job.type==="reference_image")throw new Error("LEGACY_REFERENCE_IMAGE_GENERATION_DISABLED");else if(job.type==="assemble")await runAssembly(job);else throw new Error("不明なジョブです");await db.update(jobs).set({state:"complete",updatedAt:new Date()}).where(eq(jobs.id,job.id));}
  catch(e:any){console.error("job failed",job.id,e);const message=String(e.message??e);const deterministicVideoFailure=job.type==="video"&&/(credits insufficient|duration is not within the range|duration.*allowed options|動画に使える参考画像がありません|^ELEVENLABS_(?:INVALID_API_KEY|VOICE_NOT_FOUND|UNSUPPORTED_MODEL_OPTION|HTTP_4\d\d)$)/i.test(message);const providerImageFailure=false;const providerImageError=message;const retryLimit=job.type==="meeting"||job.type==="reference_image"?0:job.type==="assemble"?5:2;const waitingForImage=false;const waitingForAudio=job.type==="assemble"&&message==="ASSEMBLY_AUDIO_PENDING";let promptRetryQueued=false;const retryPayload:any=job.payload??{};const retrying=waitingForAudio||(!deterministicVideoFailure&&job.type!=="meeting"&&job.type!=="reference_image"&&job.attempts<retryLimit);if(retrying&&!waitingForAudio)await nap(waitingForAudio?10000:Math.min(30000,2000*2**Math.max(0,job.attempts-1)));await db.update(jobs).set({state:retrying?"queued":"failed",lastError:message.slice(0,500),updatedAt:new Date()}).where(eq(jobs.id,job.id));if(job.type==="meeting"&&!retrying){await db.update(notebooks).set({status:"failed",updatedAt:new Date()}).where(eq(notebooks.projectId,job.projectId));await db.update(projects).set({status:"draft",updatedAt:new Date()}).where(eq(projects.id,job.projectId));const providerUsd=activeMeetingProviderCredits*env.kieCreditUsd;const charge=billedAppCredits(activeMeetingProviderCredits);await db.update(jobs).set({payload:{...(job.payload as any),providerCredits:activeMeetingProviderCredits,providerCostUsd:providerUsd,priceCardVersion:env.priceCardVersion}}).where(eq(jobs.id,job.id));await db.insert(creditLedger).values({userId:job.userId,projectId:job.projectId,amount:Number((job.payload as any).creditsReserved??1000)-charge,kind:"meeting_settlement",creditBucket:"pack",description:"旧形式の企画ジョブの利用額精算",idempotencyKey:`meeting-settlement:${job.id}`}).onConflictDoNothing();activeMeetingJob=null;}if(job.type==="reference_image"&&!retrying){const payload:any=job.payload??{};await db.insert(creditLedger).values({userId:job.userId,projectId:job.projectId,amount:Number(payload.creditsReserved??500),kind:"reference_image_refund",creditBucket:"pack",description:"失敗した広告動画の参考画像生成のクレジット返還",idempotencyKey:`reference-image-refund:${job.id}`}).onConflictDoNothing();const [n]=await db.select().from(notebooks).where(eq(notebooks.projectId,job.projectId));if(n){const ctx:any=n.projectContext??{};ctx.pendingReferenceImages=(ctx.pendingReferenceImages??[]).filter((x:any)=>x.jobId!==job.id);const sequence=Number(payload.shotSequence);const sceneFrame=Number.isInteger(sequence)&&sequence>0;const activeKey=sceneFrame?String(sequence):"global";if(String(ctx.activeKeyframeJobIds?.[activeKey]??"")===String(job.id)){ctx.activeKeyframeJobIds={...(ctx.activeKeyframeJobIds??{}),[activeKey]:null};if(ctx.referenceImagesPreparingForBriefId===payload.briefId)delete ctx.referenceImagesPreparingForBriefId;const [latestBrief]=await db.select().from(briefs).where(eq(briefs.projectId,job.projectId)).orderBy(sql`${briefs.version} desc`).limit(1);if(latestBrief){const content:any=latestBrief.content??{};if(sceneFrame){const scenes=Array.isArray(content.scenes)?[...content.scenes]:[];if(scenes[sequence-1]){scenes[sequence-1]={...scenes[sequence-1],referenceImagePlan:providerImageFailure?`参考画像の生成に失敗しました（${providerImageError.slice(0,300)}）。`:"参考画像の生成に失敗しました。"};await db.update(briefs).set({content:{...content,scenes}}).where(eq(briefs.id,latestBrief.id));}}else{content.referenceImageAssetId=null;content.referenceImagePlan=providerImageFailure?`基準画像の生成に失敗しました（${providerImageError.slice(0,300)}）。`:`基準画像の生成に失敗しました。`;await db.update(briefs).set({content}).where(eq(briefs.id,latestBrief.id));}}}await db.update(notebooks).set({projectContext:ctx,updatedAt:new Date()}).where(eq(notebooks.projectId,job.projectId));}}if(job.type==="assemble"&&!retrying){const assemblyId=(job.payload as any).assemblyId;const [a]=await db.select().from(assemblies).where(eq(assemblies.id,assemblyId));if(a){await settleReservedCredits({userId:job.userId,projectId:job.projectId,reservationKey:`assembly-reserve:${a.id}`,chargeAmount:0,kind:"assembly_audio_refund",description:"失敗したBGM・効果音生成の未使用クレジット返還",idempotencyKey:`assembly-refund:${a.id}`});await db.update(assemblies).set({state:"failed",errorMessage:message.replace(/^ASSEMBLY_AUDIO_FAILED:/,"音声生成に失敗しました: ").slice(0,400),updatedAt:new Date()}).where(eq(assemblies.id,a.id));}}if(job.type==="video"&&!retrying){const generationId=(job.payload as any).generationId;const [g]=await db.select().from(generations).where(eq(generations.id,generationId));if(g){if(Number(g.providerCostUsd??0)>0)await failGeneration(g,message);else{await db.update(generations).set({state:"failed",providerState:"fail",errorMessage:japaneseVideoFailure(message),updatedAt:new Date()}).where(eq(generations.id,g.id));await db.update(shots).set({state:"failed",updatedAt:new Date()}).where(eq(shots.id,g.shotId));await settleReservedCredits({userId:g.userId,projectId:g.projectId,generationId:g.id,reservationKey:`reserve:${g.id}`,chargeAmount:0,kind:"generation_refund",description:"失敗した動画生成のクレジット返還",idempotencyKey:`refund:${g.id}`});}}}}
 return true;
}
console.info(`AdSurf worker ready: text=${env.chatModel}, video=${env.videoModel}`);let lastReconcile=0;
while(true){if(Date.now()-lastReconcile>10000){lastReconcile=Date.now();await reconcileVideos().catch(console.error);}const did=await processOne().catch(e=>{console.error(e);return false});await nap(did?1000:1200);}
