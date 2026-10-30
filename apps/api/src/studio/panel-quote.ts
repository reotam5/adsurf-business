import{randomUUID,createHash}from'node:crypto';
import{signQuote,verifyQuote,quoteCredits,type PriceCard,type Quote}from'./pricing.js';
import{panelManifestHash,type PanelExecutionScope}from'./panel-execution.js';
import type{PanelManifest}from'./panel-repair.js';
export type PanelQuoteRequest={projectId:string;userId:string;nodeId:string;requestId:string;revision:number;slotId:string;viewInstructions:string;manifest:PanelManifest};
function binding(r:PanelQuoteRequest){return createHash('sha256').update(JSON.stringify({purpose:'single-panel-repair-v1',manifestHash:panelManifestHash(r.manifest),slotId:r.slotId,viewInstructions:r.viewInstructions,maxRepairs:1})).digest('hex')}
export function quotePanelRepair(r:PanelQuoteRequest,card:PriceCard,secret:string){
 if(!r.viewInstructions?.trim()||r.viewInstructions.length>16000)throw Error('Panel instructions missing');
 const slot=r.manifest.slots.find(s=>s.id===r.slotId);if(!slot||slot.state!=='failed'||!slot.issues.length||slot.submission||r.manifest.maxRepairs!==1||slot.attempts>=1)throw Error('Panel not eligible for bounded repair');
 const costs=quoteCredits(card,'image');if(!costs.assetQuality)throw Error('Panel review pricing not configured');
 // Reuse conservative existing image-quality ceiling; settlement charges actual
 // author + one image + one review, never more than this accepted maximum.
 const quote:Quote={version:1,projectId:r.projectId,userId:r.userId,nodeId:r.nodeId,requestId:r.requestId,revision:r.revision,kind:'image',messageHash:binding(r),...costs,priceCardVersion:card.version,expiresAt:new Date(Date.now()+5*60000).toISOString(),nonce:randomUUID()};
 return{quote,quoteToken:signQuote(quote,secret)};
}
export function verifyPanelRepairQuote(r:PanelQuoteRequest,token:string,card:PriceCard,secret:string):{quote:Quote;scope:PanelExecutionScope}{
 const quote=verifyQuote(token,secret,{projectId:r.projectId,userId:r.userId,nodeId:r.nodeId,requestId:r.requestId,revision:r.revision,kind:'image',messageHash:binding(r)},card);
 if(!quote.assetQuality)throw Error('Panel review scope missing');
 return{quote,scope:{manifestHash:panelManifestHash(r.manifest),slotId:r.slotId,requestId:r.requestId,maxRepairs:1,maxProviderCredits:quote.providerCreditCap}};
}
