import{current,getNode,staleReasons,type StudioDocument}from'./domain.js';
// Every individual prop/location resource in a scene's dependency graph needs
// an approved current spec sheet. A base photograph is evidence, not a sheet.
export function validateSceneSpecSheets(doc:StudioDocument,nodeId:string){
 const seen=new Set<string>();const resources=new Set<string>();
 const visit=(id:string)=>{if(seen.has(id))return;seen.add(id);const n=getNode(doc,id);if(n.kind==='prop'||n.kind==='location')resources.add(id);for(const dep of Object.keys(current(n).dependencies))visit(dep)};visit(nodeId);
 for(const id of resources){const n=getNode(doc,id);if(current(n).content.imageMode==='reference-sheet'&&current(n).content.assetId&&n.approvedVersion===n.currentVersion&&!staleReasons(doc,n).length)continue;
  const covered=doc.nodes.some(sheet=>seen.has(sheet.id)&&sheet.kind===n.kind&&current(sheet).content.imageMode==='reference-sheet'&&current(sheet).content.assetId&&sheet.approvedVersion===sheet.currentVersion&&!staleReasons(doc,sheet).length&&current(sheet).dependencies[id]===n.currentVersion);
  if(!covered)throw new Error(`Required individual ${n.kind} spec sheet is missing or unapproved: ${current(n).content.title}`);
 }
}
