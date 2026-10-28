import { ArrowRight, Check, Sparkles } from "lucide-react";
import { t } from "./i18n";

export type PlanCardModel={key:string;name:string;price:string;credits:string;generations:number;desc:string;features:string[];featured?:boolean;available?:boolean};

export function PlanCards({plans,busy,subscribed,currentPlanKey,pendingPlanKey,onSelectPlan}:{plans:PlanCardModel[];busy:boolean;subscribed:boolean;currentPlanKey?:string;pendingPlanKey?:string;onSelectPlan:(key:string)=>void}){
 return <div className="plan-grid">{plans.map(plan=><div className={`plan-card ${plan.featured?"featured":""}`} key={plan.key}>{plan.featured&&<div className="popular-tag">{t("app.598545db")}</div>}<h3>{plan.name}</h3><p>{plan.desc}</p><div className="plan-price">¥{plan.price}<span>{t("app.0a1deb38")}</span></div><div className="plan-credit"><Sparkles size={14}/>{plan.credits} {t("app.b8570e99")}</div><button className={plan.featured?"primary-button":"secondary-button"} disabled={busy||(subscribed&&(currentPlanKey===plan.key||pendingPlanKey===plan.key))||!plan.available} onClick={()=>onSelectPlan(plan.key)}>{subscribed&&pendingPlanKey===plan.key?t("app.billing.planChange.scheduledCard"):subscribed&&currentPlanKey===plan.key?t("app.616bb672"):subscribed?t("app.billing.planChange.cta"):t("app.36739c14")} <ArrowRight size={14}/></button><div className="plan-divider"/>{[...plan.features,t("app.pricing.videoEstimate",{v0:plan.generations})].map(feature=><span className="plan-feature" key={feature}><Check size={14}/>{feature}</span>)}</div>)}</div>;
}
