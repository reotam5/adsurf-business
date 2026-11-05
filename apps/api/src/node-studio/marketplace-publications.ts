import{createHash}from"node:crypto";
import{and,eq}from"drizzle-orm";import{db}from"../db/index.js";
import{studioAssets,studioWorkflows,studioMarketplacePublications}from"../db/node-studio-schema.js";
import type{WorkflowRow}from"./access.js";
export function publicationFingerprint(row:Pick<WorkflowRow,"graph"|"name"|"priceJpy"|"creatorDisplayName">):string{return createHash("sha256").update(JSON.stringify({graph:row.graph,name:row.name,priceJpy:row.priceJpy,creatorDisplayName:row.creatorDisplayName})).digest("hex");}
export async function getMarketplaceListing(workflowId:string){const rows=await db.select({p:studioMarketplacePublications}).from(studioWorkflows).innerJoin(studioMarketplacePublications,eq(studioMarketplacePublications.id,studioWorkflows.marketplaceListingId)).where(and(eq(studioWorkflows.id,workflowId),eq(studioWorkflows.visibility,"public"),eq(studioWorkflows.status,"active"))).limit(1);const p=rows[0]?.p;return p?{listingId:p.id,priceJpy:p.priceJpy,publishedVersion:p.publishedVersion,publishedAt:p.publishedAt,publishedFingerprint:p.publishedFingerprint}:null;}
// Public readers see only the explicit publication, never the seller's draft.
export async function publishedWorkflow(row:WorkflowRow):Promise<WorkflowRow|null>{
 if(row.visibility!=="public"||!row.marketplaceListingId)return null;
 const[p]=await db.select().from(studioMarketplacePublications).where(and(eq(studioMarketplacePublications.id,row.marketplaceListingId),eq(studioMarketplacePublications.workflowId,row.id))).limit(1);
 if(!p||(p.priceJpy==null&&row.priceCredits>0))return null;
 return{...row,graph:p.graph,name:p.name,priceJpy:p.priceJpy,priceCredits:0,creatorDisplayName:p.creatorDisplayName,version:p.publishedVersion,publishedAt:p.publishedAt};
}

// Billing supplies its transaction: revocation must commit with seller debit and entitlement removal.
export async function revokeBuyerCopies(tx:any,buyerId:string,workflowId:string):Promise<number>{
 await tx.update(studioAssets).set({expiresAt:new Date(),stale:true}).where(and(eq(studioAssets.userId,buyerId),eq(studioAssets.entitlementWorkflowId,workflowId)));
 const rows=await tx.update(studioWorkflows).set({status:"suspended",updatedAt:new Date()}).where(and(eq(studioWorkflows.ownerId,buyerId),eq(studioWorkflows.entitlementWorkflowId,workflowId))).returning({id:studioWorkflows.id});
 return rows.length;
}
