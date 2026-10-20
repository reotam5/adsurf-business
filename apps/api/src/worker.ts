import "./env.js";
import { and, eq, sql } from "drizzle-orm";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import sharp from "sharp";
import { assemblies } from "./db/schema.js";
import { db } from "./db/index.js";
import { jobs, projects, notebooks, briefs, shots, assets, generations, creditLedger } from "./db/schema.js";

const roles=["マーケター／プランナー","クリエイティブディレクター","コピーライター／構成作家","ディレクター","出演者／クリエイター","カメラマン／撮影担当","スタイリスト／フードスタイリスト","動画編集者","モーショングラフィックス担当","会議コーディネーター"];
const env={key:process.env.KIE_API_KEY,chatModel:process.env.KIE_TEXT_MODEL??"gemini-3-8-flash",videoModel:process.env.KIE_VIDEO_MODEL??"gemini-omni-video",bucket:process.env.R2_BUCKET,usdToJpy:Number(process.env.USD_TO_JPY_RATE??180),creditYen:Number(process.env.APP_CREDIT_YEN??0.5),marginMultiplier:Number(process.env.COST_MARGIN_MULTIPLIER??2.5),kieCreditUsd:Number(process.env.KIE_CREDIT_USD??0.005),priceCardVersion:process.env.PRICE_CARD_VERSION??"2026-10-v1"};
let activeMeetingJob:any=null;
let activeMeetingProviderCredits=0;
const billedAppCredits=(credits:number)=>Math.ceil(credits*env.kieCreditUsd*env.usdToJpy/env.creditYen*env.marginMultiplier);
const s3=process.env.R2_ENDPOINT?new S3Client({region:"auto",endpoint:process.env.R2_ENDPOINT,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID!,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY!}}):null;
const nap=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function kieChat(prompt:string,imageParts:{mimeType:string;data:string}[]=[],retry=0,maxOutputTokens=2048){
 if(!env.key)throw new Error("KIE_API_KEY が設定されていません");
 let res:Response;try{res=await fetch(`https://api.kie.ai/gemini/v1/models/${env.chatModel}:streamGenerateContent`,{method:"POST",headers:{Authorization:`Bearer ${env.key}`,"Content-Type":"application/json"},body:JSON.stringify({stream:true,contents:[{role:"user",parts:[{text:prompt},...imageParts.map(x=>({inlineData:{mimeType:x.mimeType,data:x.data}}))]}],generationConfig:{temperature:0.65,maxOutputTokens}}),signal:AbortSignal.timeout(120000)});}catch(e){if(retry<3){await nap(1500*2**retry);return kieChat(prompt,imageParts,retry+1,maxOutputTokens)}throw e;}
 const raw=await res.text();let data:any;try{if(res.headers.get("content-type")?.includes("text/event-stream")){const events=raw.split(/\n\n+/).flatMap(e=>e.split(/\r?\n/).filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim())).filter(x=>x&&x!=="[DONE]").map(x=>JSON.parse(x));data={candidates:events.flatMap(e=>e.candidates??[]),code:events.find(e=>e.code)?.code,msg:events.find(e=>e.msg)?.msg,credits_consumed:events.reduce((n,e)=>n+Number(e.credits_consumed??0),0)};}else data=JSON.parse(raw)}catch{throw new Error("Kie API の応答を読み取れませんでした");}if(!res.ok||data.code&&data.code!==200){if((res.status>=500||Number(data.code)>=500)&&retry<3){await nap(1500*2**retry);return kieChat(prompt,imageParts,retry+1,maxOutputTokens)}throw new Error(`Kie API ${data.code??res.status}: ${data.msg??res.statusText}`);}
 if(activeMeetingJob&&Number(data.credits_consumed)>0){activeMeetingProviderCredits+=Number(data.credits_consumed);await db.update(jobs).set({payload:{...(activeMeetingJob.payload as any),providerCredits:activeMeetingProviderCredits}}).where(eq(jobs.id,activeMeetingJob.id));}
 return (data.candidates??[]).flatMap((c:any)=>c.content?.parts??[]).map((p:any)=>p.text??"").join("\n").trim();
}
function parseJsonObject(raw:string){const clean=raw.replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/ ,"");const start=clean.indexOf("{");const end=clean.lastIndexOf("}");if(start<0||end<start)throw new Error("AIの企画出力を読み取れませんでした");const source=clean.slice(start,end+1);let inString=false,escaped=false;let safe="";for(const char of source){if(inString){if(escaped){safe+=char;escaped=false;continue;}if(char==="\\"){safe+=char;escaped=true;continue;}if(char==='"'){inString=false;safe+=char;continue;}if(char==="\n"){safe+="\\n";continue;}if(char==="\r"){safe+="\\r";continue;}if(char==="\t"){safe+="\\t";continue;}safe+=char;}else{if(char==='"')inString=true;safe+=char;}}return JSON.parse(safe);}
const kieVideoDuration=(seconds:number)=>seconds<=4?4:seconds<=6?6:seconds<=8?8:10;
function japaneseVideoFailure(message:string){if(/credits insufficient/i.test(message))return "動画生成サービス側の利用残高が不足しています。管理者がKieの利用残高を追加した後、再生成してください。クレジットは返還しました。";if(/duration is not within the range|duration.*allowed options/i.test(message))return "シーンの尺が動画モデルの対応範囲外でした。シーン尺を修正してから再生成してください。クレジットは返還しました。";return "動画生成に失敗しました。クレジットを返還しました。時間をおいて再生成してください。";}
async function callJson(prompt:string){const raw=await kieChat(prompt,[],0,4096);let result:any;try{result=parseJsonObject(raw);}catch{const repaired=await kieChat(`以下の応答はJSON形式として壊れています。元の意味とすべての情報を保ったまま、指定されたJSONスキーマに合う有効なJSONオブジェクトだけに修復してください。文字列内の改行・引用符は正しくエスケープしてください。説明やコードフェンスは付けないでください。\n\n【修復対象】\n${raw}`,[],0,4096);result=parseJsonObject(repaired);}return normalizeJapanese(result);}
const japaneseText=(s:string)=>{const ja=(s.match(/[\u3040-\u30ff\u3400-\u9fff]/g)??[]).length;const latin=(s.match(/[A-Za-z]{2,}/g)??[]).join("").length;return ja>=Math.max(12,latin*0.25);};
async function ensureJapanese(s:string){if(!s.trim())return "追加なし";const jaCount=(s.match(/[\u3040-\u30ff\u3400-\u9fff]/g)??[]).length;const latinCount=(s.match(/[A-Za-z]{2,}/g)??[]).join("").length;if(japaneseText(s)||jaCount>=Math.max(8,latinCount*0.15))return s;const noText=/翻訳対象となる英文が|翻訳対象の英文|翻訳する文章を入力|英文を提供|翻訳をご希望/;const translate=`以下の文章そのものを日本語に翻訳してください。文章が短い場合も質問で返さず、英語以外の文字列も含め、意味を保った日本語にしてください。内容・指示・数値・固有名詞・全情報を落とさないでください。英語のAPI名、製品名、URL、コードだけ原文のまま維持してください。翻訳結果だけを返してください。\n\n<<<翻訳対象>>>\n${s}\n<<<翻訳対象ここまで>>>`;let translated=await kieChat(translate,[],0,4096);if(noText.test(translated)){if(jaCount>=5)return s;translated=await kieChat(`次の文自体を日本語に翻訳してください。質問や説明を返さず、原文の全情報を保った翻訳だけを返してください。\n\n原文：${JSON.stringify(s)}`,[],0,4096);}const translatedJa=(translated.match(/[\u3040-\u30ff\u3400-\u9fff]/g)??[]).length;if(noText.test(translated)||translatedJa<3)throw new Error("AI発言の日本語化に失敗したため、企画を安全に続行できませんでした");return translated;}
async function normalizeJapanese(v:any):Promise<any>{if(typeof v==="string")return ensureJapanese(v);if(Array.isArray(v))return Promise.all(v.map(normalizeJapanese));if(v&&typeof v==="object")return Object.fromEntries(await Promise.all(Object.entries(v).map(async([k,x])=>[k,await normalizeJapanese(x)])));return v;}
async function getContext(projectId:string,userId:string){
 const [p]=await db.select().from(projects).where(and(eq(projects.id,projectId),eq(projects.userId,userId)));if(!p)throw new Error("プロジェクトが見つかりません");
 const files=await db.select().from(assets).where(eq(assets.projectId,p.id));const assetLines:string[]=[];const imageUrls:string[]=[];const imageParts:{mimeType:string;data:string}[]=[];
 for(const a of files){let url="(非公開画像)";if(s3&&env.bucket){url=await getSignedUrl(s3,new GetObjectCommand({Bucket:env.bucket,Key:a.objectKey}),{expiresIn:21600});if(a.contentType.startsWith("image/")&&imageUrls.length<7){imageUrls.push(url);try{const obj=await s3.send(new GetObjectCommand({Bucket:env.bucket,Key:a.objectKey}));const input=Buffer.from(await obj.Body!.transformToByteArray());const compressed=await sharp(input).resize({width:1280,height:1280,fit:"inside",withoutEnlargement:true}).jpeg({quality:72}).toBuffer();imageParts.push({mimeType:"image/jpeg",data:compressed.toString("base64")});}catch(e){console.warn("reference image could not be prepared",a.id,e);}}}assetLines.push(`${a.fileName} (${a.contentType}) ${url}`)}
 return {p,files:assetLines.join("\n")||"画像なし",imageUrls,imageParts};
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
追加メモ：${p.notes||"なし"}
【厳守】全出力を自然な日本語で書く。ユーザーが提供していない店舗情報、商品性能、価格、口コミ、営業状況、実績、効果を事実として作らない。不明は未確認と記す。広告表現を誇張しない。すべての役割に上記すべての文脈を渡す。`;}
const roleGuide=(role:string)=>({"マーケター／プランナー":"対象視聴者、伝える価値、期待する反応、CTA、事実確認上の注意を提案する。","クリエイティブディレクター":"動画の着想・演出方針、最初の1〜2秒のフック、トーン、画づくりを具体化する。","コピーライター／構成作家":"全尺の日本語台詞、ナレーション、画面文字、シーンごとのタイミング案を作る。","ディレクター":"出演者と撮影チームが迷わない現場指示、動作、表情、段取りを作る。","出演者／クリエイター":"自然な人物像、演技、視線、話し方を提案する。存在しない実体験や推薦を捏造しない。","カメラマン／撮影担当":"A/Bロールを定義し、シーン・ショット・カメラ角度の変化ごとに分割し、画角・動き・光を提案する。","スタイリスト／フードスタイリスト":"衣装、小物、商品の見せ方、料理の整え方を提案する。","動画編集者":"カット、尺、テンポ、字幕、音楽、環境音、つなぎ方を提案する。","モーショングラフィックス担当":"字幕、図解、動く文字の内容と表示タイミングを提案する。","会議コーディネーター":"議論全体、全ユーザー情報、未解決点、決定事項を統合し、引継ぎ可能な完全ノートと一貫した動画プロンプトをまとめる。"} as Record<string,string>)[role]??"担当領域を補完する。";
async function runMeeting(job:any){
 activeMeetingJob=job;activeMeetingProviderCredits=Number((job.payload as any).providerCredits??0);
 const c=await getContext(job.projectId,job.userId);let context=fullContext(c,c.files);const entries:any[]=[];const questions:string[]=[];let latest:any=null;let quietRounds=0;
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
【出力JSONスキーマ】{"summary":"日本語要約","targetAudience":"","keyMessage":"","desiredReaction":"","cta":"","tone":"","factualUnknowns":[],"fixedRules":[],"meetingNotes":"全ロールの重要な決定と根拠を省略しない引継ぎノート","scenes":[{"title":"","shotType":"A-roll または B-roll","cameraAngle":"","duration":4,"dialogue":"日本語の台詞","onScreenText":"日本語","visualDirection":"","audioDirection":"","transition":""}],"assemblyNotes":"","openQuestions":[],"prompts":["各シーン別に共通文面を全く同じにして、冒頭のシーン指定だけを変える。各プロンプトには現場設定、出演者の台詞、全シーン計画、固定ルールを含める。"]}
シーンの尺合計は${c.p.targetDuration}秒にする。会話、画面文字は日本語。画面比率の指定がない場合は、TikTok・Instagram Reels・YouTube Shorts向けの縦型9:16を標準とする。シーンまたはショットまたはカメラ角度が変わるたびに必ずシーンを分け、異なるカットを一つのシーンにまとめない。議事録の確定タイムラインにあるカットはすべて同じ順番で scenes に1件ずつ含め、カットを削除・統合・複製しない。各シーンの尺は1秒以上10秒以下の整数とし、合計を必ず${c.p.targetDuration}秒に一致させる。10秒を超える場面は、意味のまとまりを保ったまま複数シーンに分割する。動画モデルの尺は4・6・8・10秒から選び、最終結合時に計画した尺にトリミングする。各シーンは独立生成するため、そのシーンだけを出力する指示とする。画像は参考素材として明記。JSONの例のスキーマ以外の文章を返さない。`;
 latest=await callJson(synthPrompt);
 let validScenes=Array.isArray(latest.scenes)?latest.scenes:[];if(!validScenes.length)throw new Error("シーン構成が空でした");
 const cutIds=[...String(latest.meetingNotes??"").matchAll(/\bC(\d+)\b/g)].map(m=>Number(m[1]));const requiredCuts=cutIds.length?Math.max(...cutIds):0;
 if(requiredCuts>validScenes.length||validScenes.some((s:any)=>Number(s.duration)>10)){
  const repaired=await callJson(`あなたは会議コーディネーターです。撮影直前の品質確認です。会議ノートの確定カットを削除・統合せず、カメラ角度またはショットが変わる箇所ごとに1 sceneを作り、各シーンを10秒以下に分割してJSON案を修正してください。全台詞、固定ルール、現場設定を保持し、全体尺は変えないでください。日本語のJSONオブジェクトのみ返してください。\n目標尺：${c.p.targetDuration}秒\n確定カット数の下限：${requiredCuts}\n会議ノート：${latest.meetingNotes}\n現在の全JSON案：${JSON.stringify(latest)}\n必須スキーマ：summary,targetAudience,keyMessage,desiredReaction,cta,tone,factualUnknowns,fixedRules,meetingNotes,scenes[{title,shotType,cameraAngle,duration,dialogue,onScreenText,visualDirection,audioDirection,transition}],assemblyNotes,openQuestions`);
  if(Array.isArray(repaired.scenes)&&repaired.scenes.length>=requiredCuts&&repaired.scenes.every((s:any)=>Number(s.duration)<=10))latest=repaired;else throw new Error(`会議ノートの確定カット数（${requiredCuts}）または対応可能なシーン尺を満たせないため、企画を保存できませんでした`);
  validScenes=latest.scenes;
 }
 const target=Number(c.p.targetDuration);if(validScenes.length>target)throw new Error("シーン数が動画尺を超えているため、企画を保存できませんでした");
 const weights=validScenes.map((s:any)=>Math.max(1,Number(s.duration)||1));const weightSum=weights.reduce((a:number,b:number)=>a+b,0);let remaining=target;
 for(let i=0;i<validScenes.length;i++){const left=validScenes.length-i-1;const duration=i===validScenes.length-1?remaining:Math.max(1,Math.min(remaining-left,Math.round(target*weights[i]/weightSum)));validScenes[i].duration=duration;remaining-=duration;}
 const briefBody={...latest,meetingEntries:entries,source:{projectId:c.p.id,assets:c.files}};
 const [previousBrief]=await db.select({version:briefs.version}).from(briefs).where(eq(briefs.projectId,c.p.id)).orderBy(sql`${briefs.version} DESC`).limit(1);const [brief]=await db.insert(briefs).values({projectId:c.p.id,version:(previousBrief?.version??0)+1,content:briefBody}).returning();
 const base=`【現場設定】\n${context}\n\n【企画概要】\nターゲット：${latest.targetAudience||"未設定"}\n伝える価値：${latest.keyMessage||"未設定"}\n期待する反応：${latest.desiredReaction||"未設定"}\nCTA：${latest.cta||"未設定"}\nトーン：${latest.tone||"未設定"}\n\n【固定ルール】\n${(latest.fixedRules??[]).map((x:string)=>`・${x}`).join("\n")}\n出演者、商品、場所、衣装、言語、事実・表現上の制約は全シーンで維持する。\n\n【全シーン計画・全台詞】\n${validScenes.map((s:any,i:number)=>`シーン${i+1} ${s.title} (${s.shotType}, ${s.cameraAngle}, ${s.duration}秒)\n台詞：${s.dialogue}\n画面文字：${s.onScreenText}\n画：${s.visualDirection}\n音：${s.audioDirection}`).join("\n\n")}\n\n【編集・接続】\n${latest.assemblyNotes||"順番どおりにつなぐ"}\n\n【共通制約】\n日本語音声・日本語文字。ユーザー提供の事実を正確に守り、未確認の主張を生成しない。画面比率の指定がない場合は縦型9:16（TikTok・Instagram Reels・YouTube Shorts向け）。ユーザーが別の比率を指定した場合はその指定を優先する。今回指定されたシーンのみ生成し、他シーンは参照として扱う。`;
 const shotRows=[];for(let i=0;i<validScenes.length;i++){const s=validScenes[i];const prompt=`【生成対象：シーン${i+1}のみ】\n${base}`;
  shotRows.push({projectId:c.p.id,briefId:brief.id,sequence:i+1,title:s.title||`シーン${i+1}`,shotType:s.shotType||"A-roll",cameraAngle:s.cameraAngle||"未指定",duration:Number(s.duration)||4,dialogue:s.dialogue||"",onScreenText:s.onScreenText||"",prompt});}
 await db.insert(shots).values(shotRows);
 const providerUsd=activeMeetingProviderCredits*env.kieCreditUsd;const meetingCharge=billedAppCredits(activeMeetingProviderCredits);await db.update(jobs).set({payload:{...(job.payload as any),providerCredits:activeMeetingProviderCredits,providerCostUsd:providerUsd,priceCardVersion:env.priceCardVersion}}).where(eq(jobs.id,job.id));await db.insert(creditLedger).values({userId:job.userId,projectId:job.projectId,amount:Number((job.payload as any).creditsReserved??1000)-meetingCharge,kind:"meeting_settlement",description:`AI企画の実費精算（Kie ${activeMeetingProviderCredits.toFixed(2)} credits）`,idempotencyKey:`meeting-settlement:${job.id}`}).onConflictDoNothing();activeMeetingJob=null;
 await db.update(notebooks).set({status:"complete",entries,summary:`${latest.summary||""}\n\n【完全な引継ぎノート】\n${latest.meetingNotes||""}`,openQuestions:latest.openQuestions??[],updatedAt:new Date()}).where(eq(notebooks.projectId,c.p.id));
 await db.update(projects).set({status:"planned",updatedAt:new Date()}).where(eq(projects.id,c.p.id));
}

async function runVideo(job:any){
 const generationId=(job.payload as any).generationId;const [g]=await db.select().from(generations).where(eq(generations.id,generationId));if(!g)return;
 const [s]=await db.select().from(shots).where(eq(shots.id,g.shotId));if(!s)throw new Error("ショットが見つかりません");if(!env.key)throw new Error("KIE_API_KEY が設定されていません");if(s.duration>10)throw new Error("シーン尺が動画モデルの上限10秒を超えています");
 const callback=process.env.API_URL?`${process.env.API_URL}/api/kie/video-callback`:undefined;
 const projectContext=await getContext(g.projectId,g.userId);let previousVideo:any[]=[];if(g.editNote&&s.activeGenerationId){const [previous]=await db.select().from(generations).where(eq(generations.id,s.activeGenerationId));if(previous?.outputKey&&s3&&env.bucket){const url=await getSignedUrl(s3,new GetObjectCommand({Bucket:env.bucket,Key:previous.outputKey}),{expiresIn:21600});previousVideo=[{url,start:0,ends:Math.max(4,Math.min(8,s.duration))}];}}
 let videoPrompt=s.prompt;if(g.editNote){const japaneseEdit=await ensureJapanese(g.editNote);videoPrompt=`${s.prompt}\n\n今回の変更指示（このショットのみ）：${japaneseEdit}`;await db.update(generations).set({prompt:videoPrompt,editNote:japaneseEdit,updatedAt:new Date()}).where(eq(generations.id,g.id));}
 const selectedImages=projectContext.imageUrls.slice(0,previousVideo.length?5:7);const res=await fetch("https://api.kie.ai/api/v1/jobs/createTask",{method:"POST",headers:{Authorization:`Bearer ${env.key}`,"Content-Type":"application/json"},body:JSON.stringify({model:g.model,callBackUrl:callback,input:{prompt:videoPrompt,duration:String(kieVideoDuration(s.duration)),aspect_ratio:"9:16",resolution:"720p",...(selectedImages.length?{image_urls:selectedImages}:{}),...(previousVideo.length?{video_list:previousVideo}:{})}}),signal:AbortSignal.timeout(45000)});
 const data:any=await res.json();if(!res.ok||data.code!==200||!data.data?.taskId)throw new Error(`Kie動画API: ${data.msg??res.statusText}`);
 await db.update(generations).set({state:"generating",providerTaskId:data.data.taskId,updatedAt:new Date()}).where(eq(generations.id,g.id));
 await db.update(shots).set({state:"generating",updatedAt:new Date()}).where(eq(shots.id,s.id));
}
async function reconcileVideos(){
 if(!env.key||!s3||!env.bucket)return;
 const active=await db.select().from(generations).where(eq(generations.state,"generating"));
 for(const g of active){if(!g.providerTaskId)continue;try{const res=await fetch(`https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(g.providerTaskId)}`,{headers:{Authorization:`Bearer ${env.key}`},signal:AbortSignal.timeout(15000)});const body:any=await res.json();if(!res.ok||body.code!==200)continue;const data=body.data;if(data?.state==="fail"){await db.update(generations).set({state:"failed",errorMessage:japaneseVideoFailure(String(data.failMsg??"")),updatedAt:new Date()}).where(eq(generations.id,g.id));await db.update(shots).set({state:"failed",updatedAt:new Date()}).where(eq(shots.id,g.shotId));await db.insert(creditLedger).values({userId:g.userId,projectId:g.projectId,generationId:g.id,amount:g.creditsReserved,kind:"generation_refund",description:"失敗した動画生成のクレジット返還",idempotencyKey:`refund:${g.id}`}).onConflictDoNothing();continue;}if(data?.state!=="success")continue;const result=typeof data.resultJson==="string"?JSON.parse(data.resultJson):data.resultJson;const url=result?.resultUrls?.[0];if(!url)continue;const video=await fetch(url,{signal:AbortSignal.timeout(120000)});if(!video.ok)continue;const bytes=Buffer.from(await video.arrayBuffer());const key=`generated/${g.userId}/${g.projectId}/${g.id}.mp4`;await s3.send(new PutObjectCommand({Bucket:env.bucket,Key:key,Body:bytes,ContentType:"video/mp4"}));const providerCredits=Number(data.creditsConsumed??0);const providerUsd=providerCredits*env.kieCreditUsd;const charge=billedAppCredits(providerCredits);await db.update(generations).set({state:"complete",outputKey:key,providerCostUsd:String(providerUsd),updatedAt:new Date()}).where(eq(generations.id,g.id));await db.insert(creditLedger).values({userId:g.userId,projectId:g.projectId,generationId:g.id,amount:g.creditsReserved-charge,kind:"generation_settlement",description:`動画生成の実費精算（Kie ${providerCredits.toFixed(2)} credits）`,idempotencyKey:`settle:${g.id}`}).onConflictDoNothing();await db.update(shots).set({state:"complete",activeGenerationId:g.id,updatedAt:new Date()}).where(eq(shots.id,g.shotId));}catch(e){console.warn("video status reconciliation deferred",g.id,e);}}
}
async function runAssembly(job:any){
 const assemblyId=(job.payload as any).assemblyId;const [a]=await db.select().from(assemblies).where(eq(assemblies.id,assemblyId));
 const list=await db.select().from(shots).where(eq(shots.projectId,job.projectId)).orderBy(shots.sequence);
 if(!a||!list.length||list.some(s=>s.state!=="complete"))throw new Error("すべてのシーンを生成してから最終動画をダウンロードしてください");
 if(!s3||!env.bucket)throw new Error("動画ストレージが設定されていません");
 const temp=await mkdtemp(join(tmpdir(),"adsurf-"));
 try{
  const manifest:string[]=[];
  for(let i=0;i<list.length;i++){
   const shot=list[i];if(!shot.activeGenerationId)throw new Error(`シーン${i+1}の動画がありません`);
   const [g]=await db.select().from(generations).where(eq(generations.id,shot.activeGenerationId));if(!g?.outputKey)throw new Error(`シーン${i+1}の動画がありません`);
   const object=await s3.send(new GetObjectCommand({Bucket:env.bucket,Key:g.outputKey}));const bytes=Buffer.from(await object.Body!.transformToByteArray());const source=`source-${String(i).padStart(3,"0")}.mp4`;const name=`clip-${String(i).padStart(3,"0")}.mp4`;await writeFile(join(temp,source),bytes);
   await new Promise<void>((resolve,reject)=>{const proc=spawn("ffmpeg",["-hide_banner","-loglevel","error","-y","-i",source,"-t",String(shot.duration),"-vf","scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,fps=30","-c:v","libx264","-preset","veryfast","-crf","24","-c:a","aac","-b:a","128k","-ar","48000","-ac","2","-movflags","+faststart",name],{cwd:temp});proc.on("error",reject);proc.on("exit",code=>code===0?resolve():reject(new Error(`シーン${i+1}の尺調整に失敗しました（ffmpeg ${code}）`)));});manifest.push(`file '${name}'`);
  }
  await writeFile(join(temp,"list.txt"),manifest.join("\n"));
  await new Promise<void>((resolve,reject)=>{const proc=spawn("ffmpeg",["-hide_banner","-loglevel","error","-y","-f","concat","-safe","0","-i","list.txt","-c","copy","-movflags","+faststart","final.mp4"],{cwd:temp});proc.on("error",reject);proc.on("exit",code=>code===0?resolve():reject(new Error(`ffmpeg 終了コード ${code}`)));});
  const video=await readFile(join(temp,"final.mp4"));const key=`exports/${job.userId}/${job.projectId}/${a.id}.mp4`;await s3.send(new PutObjectCommand({Bucket:env.bucket,Key:key,Body:video,ContentType:"video/mp4"}));await db.update(assemblies).set({state:"complete",outputKey:key,updatedAt:new Date()}).where(eq(assemblies.id,a.id));
 }catch(e:any){await db.update(assemblies).set({state:"failed",errorMessage:String(e.message??e).slice(0,400),updatedAt:new Date()}).where(eq(assemblies.id,a.id));throw e;}finally{await rm(temp,{recursive:true,force:true});}
}
async function processOne(){
 const [job]=await db.update(jobs).set({state:"running",lockedAt:new Date(),attempts:sql`${jobs.attempts}+1`,updatedAt:new Date()}).where(eq(jobs.id,sql`(select id from jobs where state='queued' order by created_at for update skip locked limit 1)`)).returning();if(!job)return false;
 try{if(job.type==="meeting")await runMeeting(job);else if(job.type==="video")await runVideo(job);else if(job.type==="assemble")await runAssembly(job);else throw new Error("不明なジョブです");await db.update(jobs).set({state:"complete",updatedAt:new Date()}).where(eq(jobs.id,job.id));}
  catch(e:any){console.error("job failed",job.id,e);const message=String(e.message??e);const deterministicVideoFailure=job.type==="video"&&/(credits insufficient|duration is not within the range|duration.*allowed options)/i.test(message);const retryLimit=job.type==="meeting"?4:2;const retrying=!deterministicVideoFailure&&job.attempts<retryLimit;if(retrying)await nap(Math.min(30000,2000*2**Math.max(0,job.attempts-1)));await db.update(jobs).set({state:retrying?"queued":"failed",lastError:message.slice(0,500),updatedAt:new Date()}).where(eq(jobs.id,job.id));if(job.type==="meeting"&&!retrying){await db.update(notebooks).set({status:"failed",updatedAt:new Date()}).where(eq(notebooks.projectId,job.projectId));await db.update(projects).set({status:"draft",updatedAt:new Date()}).where(eq(projects.id,job.projectId));const providerUsd=activeMeetingProviderCredits*env.kieCreditUsd;const charge=billedAppCredits(activeMeetingProviderCredits);await db.update(jobs).set({payload:{...(job.payload as any),providerCredits:activeMeetingProviderCredits,providerCostUsd:providerUsd,priceCardVersion:env.priceCardVersion}}).where(eq(jobs.id,job.id));await db.insert(creditLedger).values({userId:job.userId,projectId:job.projectId,amount:Number((job.payload as any).creditsReserved??1000)-charge,kind:"meeting_settlement",description:"失敗した企画ミーティングの実費精算",idempotencyKey:`meeting-settlement:${job.id}`}).onConflictDoNothing();activeMeetingJob=null;}if(job.type==="video"&&!retrying){const generationId=(job.payload as any).generationId;const [g]=await db.select().from(generations).where(eq(generations.id,generationId));if(g){await db.update(generations).set({state:"failed",errorMessage:japaneseVideoFailure(message),updatedAt:new Date()}).where(eq(generations.id,g.id));await db.update(shots).set({state:"failed",updatedAt:new Date()}).where(eq(shots.id,g.shotId));await db.insert(creditLedger).values({userId:g.userId,projectId:g.projectId,generationId:g.id,amount:g.creditsReserved,kind:"generation_refund",description:"失敗した動画生成のクレジット返還",idempotencyKey:`refund:${g.id}`}).onConflictDoNothing();}}}
 return true;
}
console.info(`AdSurf worker ready: text=${env.chatModel}, video=${env.videoModel}`);let lastReconcile=0;
while(true){if(Date.now()-lastReconcile>30000){lastReconcile=Date.now();await reconcileVideos().catch(console.error);}const did=await processOne().catch(e=>{console.error(e);return false});if(!did)await nap(1200);}
