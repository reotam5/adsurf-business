import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { t } from "./i18n";
import { PlanCards, type PlanCardModel } from "./plan-cards";
import { PlanChangeDialog } from "./plan-change-dialog";
import { openStripeCheckout } from "./stripe-checkout";

const billingApi=async(path:string,body?:unknown)=>{const response=await fetch(`/api${path}`,{method:body?"POST":"GET",credentials:"include",cache:"no-store",...(body?{headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{})});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error??t("app.73093b3e"));return data};
export function PlanUpgradeDialog({reason,onClose}:{reason:string;onClose:()=>void}){
 const [catalog,setCatalog]=useState<any>(null);const [error,setError]=useState("");const [busy,setBusy]=useState(false);const [preview,setPreview]=useState<any>(null);
 useEffect(()=>{if(!reason)return;let alive=true;setCatalog(null);setError("");setPreview(null);void billingApi("/billing/plans").then(data=>{if(alive)setCatalog(data)}).catch((failure:any)=>{if(alive)setError(failure.message??t("chat.plan.loadError"))});return()=>{alive=false}},[reason]);
 useEffect(()=>{if(!reason||preview)return;const closeOnEscape=(event:KeyboardEvent)=>{if(event.key==="Escape"&&!busy)onClose()};window.addEventListener("keydown",closeOnEscape);return()=>window.removeEventListener("keydown",closeOnEscape)},[reason,preview,busy,onClose]);
 const subscribed=!!catalog?.currentPlan?.hasAccess;
 const hasExistingPlan=!!catalog?.currentPlan&&catalog.currentPlan.status!=="trialing";
 const plans=useMemo<PlanCardModel[]>(()=>[
  {key:"starter",name:t("app.7872ce76"),desc:t("app.f043877f"),features:[t("app.pricing.feature.projects3"),t("app.pricing.feature.influencers1"),t("app.pricing.feature.verticalOnly")]},
  {key:"growth",name:t("app.b63928b3"),desc:t("app.4a4e3133"),features:[t("app.pricing.feature.projects30"),t("app.pricing.feature.influencers4"),t("app.pricing.feature.bothRatios")],featured:true},
  {key:"studio",name:t("app.fc8540ea"),desc:t("app.162c8d6a"),features:[t("app.pricing.feature.projectsUnlimited"),t("app.pricing.feature.influencers7"),t("app.pricing.feature.bothRatios")]}
  ].map(plan=>{const live=catalog?.plans?.find((item:any)=>item.key===plan.key);return{...plan,price:Number(live?.price??(plan.key==="starter"?3980:plan.key==="growth"?9980:24800)).toLocaleString(),credits:Number(live?.credits??(plan.key==="starter"?8000:plan.key==="growth"?22000:56000)).toLocaleString(),generations:Number(live?.estimatedVideos10s??(plan.key==="starter"?6:plan.key==="growth"?17:44)),available:!!live?.available}}),[catalog]);
 if(!reason)return null;
 const selectPlan=async(key:string)=>{setBusy(true);setError("");try{if(!hasExistingPlan){const checkout=await billingApi("/billing/checkout",{key,returnPath:`${window.location.pathname}${window.location.search}`});openStripeCheckout(checkout);if(!checkout.url)setBusy(false);return}const change=await billingApi("/billing/plan-change-preview",{key});setPreview(change)}catch(failure:any){setError(failure.message??t("app.73093b3e"))}finally{setBusy(false)}};
 const confirmPlanChange=async()=>{if(!preview)return;setBusy(true);setError("");try{const result=await billingApi("/billing/plan-change",{key:preview.targetPlan.key,prorationDate:preview.prorationDate});if(result.url){window.location.href=result.url;return}window.location.reload()}catch(failure:any){setError(failure.message??t("app.73093b3e"));setBusy(false)}};
 if(preview)return <PlanChangeDialog preview={preview} busy={busy} error={error} onClose={()=>{if(!busy){setPreview(null);setError("")}}} onConfirm={()=>void confirmPlanChange()}/>;
 const close=()=>{if(!busy)onClose()};
 return <div className="plan-change-scrim" onMouseDown={event=>{if(event.target===event.currentTarget)close()}}><section className="plan-change-dialog plan-upgrade-dialog" role="dialog" aria-modal="true" aria-labelledby="plan-upgrade-title"><button type="button" className="project-action-close" aria-label={t("chat.3da5c185")} onClick={close} disabled={busy}><X size={18}/></button><div className="project-action-eyebrow">{t("chat.plan.upgradeEyebrow")}</div><h2 id="plan-upgrade-title">{subscribed?t("chat.plan.upgradeTitle"):t("chat.plan.subscriptionTitle")}</h2><p>{reason}</p><p>{subscribed?t("chat.plan.upgradeDescription"):t("chat.plan.subscriptionDescription")}</p>{catalog?<PlanCards plans={plans} busy={busy} subscribed={hasExistingPlan} currentPlanKey={catalog.currentPlan?.key} pendingPlanKey={catalog.currentPlan?.pendingPlan?.key} onSelectPlan={selectPlan}/>:!error&&<div className="plan-upgrade-loading" role="status">{t("chat.plan.loading")}</div>}{error&&<div className="error-msg" role="alert">{error}</div>}<div className="project-action-buttons plan-upgrade-footer"><button type="button" className="secondary-button" onClick={close} disabled={busy}>{t("chat.plan.close")}</button></div></section></div>;
}
