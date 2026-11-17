import {useTranslation} from "react-i18next";
import {type BillingCatalog} from "./api";
export const PLAN_LABELS:Record<string,string>={plan_intro:"STARTER",plan_mid:"PRO",plan_pro:"MAX"};
export const RECOMMENDED_PLAN="plan_mid";
const gb=(bytes:number)=>Math.round(bytes/2**30);
export function PlanCard({plan:p,interval="month",current=false,recommended=false,busy=false,processing=false,available=true,ctaLabel,onSelect}:{plan:BillingCatalog["plans"][number];interval?:"month"|"year";current?:boolean;recommended?:boolean;selected?:boolean;busy?:boolean;processing?:boolean;available?:boolean;ctaLabel?:string;onSelect:(e:React.MouseEvent<HTMLButtonElement>)=>void}){
const {t}=useTranslation(),sale=p.intervals?.[interval],usd=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:n%100?2:0}).format(n/100);
if(p.currency==='usd'){
 const compare=sale?.compareMonthlyMinor,discount=sale&&compare&&compare>sale.monthlyEquivalentMinor?Math.floor((compare-sale.monthlyEquivalentMinor)*100/compare):0;
 const month=p.intervals?.month,savings=sale&&interval==='year'&&month?Math.max(0,month.amountMinor*12-sale.amountMinor):0;
 return <div id={`plan-${p.key}`} className={`card plan-card val-usd-card ${recommended?'recommended':''}`}>
 {recommended&&<span className="plan-badge">{t('おすすめ')}</span>}{current&&<span className="plan-current">{t('加入中')}</span>}
 <span className="plan-name">{PLAN_LABELS[p.key]}</span><span className="val-plan-line">{t(`val.tag.${p.key}`)}</span>
 {sale?<><div className={`val-price-area${savings>0?" has-savings":""}`}>{discount>0&&<span className="val-percent">{discount}% OFF</span>}<s className={`val-compare${discount?'':' val-compare-empty'}`}>{discount?usd(compare!):'$0'}</s><div className="val-price-row"><span className="plan-price">{usd(sale.monthlyEquivalentMinor)}</span><span className="per">{t(' / 月')}</span></div><p className="val-billnote">{interval==='year'?t('val.annualBill',{amount:usd(sale.amountMinor)}):t('月払い')} · {t('val.tax')}</p></div>
 <button className={`btn plan-cta ${recommended?'btn-primary':''}`} disabled={busy||current||!available||!sale?.available} onClick={onSelect}>{processing?t('処理中…'):current?t('加入中'):available&&sale?.available?(ctaLabel??t('このプランを選択')):t('準備中')}</button></>:<p role="status">{t('準備中')}</p>}
 <ul className="val-benefits">
 {sale&&<li><span className="val-benefit-mark" aria-hidden="true"/><div><b>{t('{{credits}} クレジット / 月',{credits:sale.monthlyCredits.toLocaleString()})}</b><p>{t('最大 {{count}} 枚の画像 · {{model}} ({{settings}})',{count:sale.imageExample.count.toLocaleString(),model:sale.imageExample.model,settings:sale.imageExample.settings})}<br/>{t('または最大 {{count}} 本の動画 · {{model}} ({{settings}})',{count:sale.videoExample.count.toLocaleString(),model:sale.videoExample.model,settings:sale.videoExample.settings})}</p></div></li>}
 {(p.freeImageModels?.length??0)>0&&<li><span className="val-benefit-mark" aria-hidden="true"/><div><b>{t('val.unlimitedBenefit')}</b><p>{t('val.selectedModels')}: {p.freeImageModels!.map(m=>m.label).join(', ')}</p></div></li>}
 <li><span className="val-benefit-mark" aria-hidden="true"/><div><b>{t('val.seedanceAccess')}</b></div></li>
 <li><span className="val-benefit-mark" aria-hidden="true"/><div><b>{gb(p.storageQuotaBytes)} GB {t('val.storage')}</b><p>{t('val.storageDescription')}</p></div></li>
 <li className={p.mcpAccess?'':'val-benefit-unavailable'}><span className={p.mcpAccess?'val-benefit-mark':'val-benefit-cross'} aria-hidden="true">{p.mcpAccess?'':'×'}</span><div><b>{p.mcpAccess?t('val.mcp'):<><span className="sr-only">{t('val.notIncluded')}: </span><s>{t('val.mcp')}</s></>}</b><p>{t('val.mcpDescription')}</p></div></li>
 <li className={p.maxPreview?'':'val-benefit-unavailable'}><span className={p.maxPreview?'val-benefit-mark':'val-benefit-cross'} aria-hidden="true">{p.maxPreview?'':'×'}</span><div><b>{p.maxPreview?t('val.advancedAccess'):<><span className="sr-only">{t('val.notIncluded')}: </span><s>{t('val.advancedAccess')}</s></>}</b></div></li>
 </ul>
 </div>;
}
return null;
}
