import {useTranslation} from "react-i18next";
import {useEffect,useRef,useState} from "react";
import {Button} from "../../components/ui/button.js";
import {PanelView} from "../../components/editor/panels/assets/views/base-panel.js";
import {TRANSCRIPTION_LANGUAGES} from "../../transcription/supported-languages.js";
import type {VedTranscriptionHost} from "../../platform/transcription-host.js";
import type {VedTranscriptionJob,VedTranscriptionLanguage} from "../../platform/transcription-jobs.js";
const active=(job:VedTranscriptionJob)=>["queued","running","cancel_requested"].includes(job.status);
export function ServerTranscription({host,importButton}:{host:VedTranscriptionHost;importButton:React.ReactNode}){
 const {t}=useTranslation();
 const [language,setLanguage]=useState<VedTranscriptionLanguage>("auto");
 const [jobs,setJobs]=useState<VedTranscriptionJob[]>([]);
 const [error,setError]=useState<string|null>(null);
 const [busy,setBusy]=useState(false);
 const [refreshKey,setRefreshKey]=useState(0);
 const generation=useRef(0);
 useEffect(()=>{const current=++generation.current;let timer:ReturnType<typeof setTimeout>|undefined;
  const refresh=async()=>{try{const found=await host.list();if(current!==generation.current)return;setJobs(found);if(found.some(active))timer=setTimeout(()=>void refresh(),2000);}catch(e){if(current===generation.current)setError(e instanceof Error?e.message:t('字幕処理を読み込めませんでした'));}};
  void refresh();return()=>{generation.current++;clearTimeout(timer);};
 },[host,refreshKey]);
 const run=async(action:()=>Promise<unknown>)=>{const current=generation.current;setBusy(true);setError(null);try{await action();}catch(e){if(current===generation.current)setError(e instanceof Error?e.message:t('字幕生成に失敗しました'));}finally{if(current===generation.current){setBusy(false);setRefreshKey(key=>key+1);}}};
 return <PanelView title={t("字幕")} actions={importButton} contentClassName="flex flex-col gap-3 p-3">
  <label className="text-sm">{t('言語')}<select aria-label={t("字幕の言語")} className="mt-1 w-full rounded border bg-background p-2" value={language} onChange={event=>setLanguage(event.target.value as VedTranscriptionLanguage)} disabled={busy}>
   <option value="auto">{t('自動判別')}</option>{TRANSCRIPTION_LANGUAGES.map(item=><option value={item.code} key={item.code}>{item.name}</option>)}
  </select></label>
  <p className="text-xs text-muted-foreground">{t('保存したシーンから元の言語で字幕を生成します。生成後に編集すると、この結果は適用できません。字幕を生成し直し、古い結果を破棄してください。結果は適用または破棄するまで残ります。')}</p>
  <Button disabled={busy||jobs.some(active)} onClick={()=>void run(()=>host.start(language))}>{t('字幕を生成')}</Button>
  {error&&<p role="alert" className="rounded border border-destructive p-2 text-sm text-destructive">{error}</p>}
  <div className="flex flex-col gap-3" aria-live="polite">{jobs.map(job=><section key={job.jobId} className="rounded border p-2 text-sm">
   <p>{t(`字幕状態.${job.status}`)} · {job.requestedLanguage} · {t("保存版")} {job.inputVersion}</p>
   {job.errorMessage&&<p className="text-destructive">{job.errorMessage}</p>}
   {job.status==="succeeded"&&<><p className="my-2 max-h-32 overflow-y-auto whitespace-pre-wrap">{job.result?.text||t('音声が見つかりませんでした')}</p><Button disabled={busy||!job.result?.segments.length} onClick={()=>void run(()=>host.apply(job.jobId))}>{t('字幕を適用')}</Button></>}
   {active(job)?<Button variant="outline" disabled={busy||job.status==="cancel_requested"} onClick={()=>void run(()=>host.cancel(job.jobId))}>{job.status==="cancel_requested"?t("キャンセル待ち"):t("字幕生成をキャンセル")}</Button>:<Button variant="outline" disabled={busy} onClick={()=>void run(()=>host.discard(job.jobId))}>{t('結果を破棄')}</Button>}
  </section>)}</div>
 </PanelView>;
}
