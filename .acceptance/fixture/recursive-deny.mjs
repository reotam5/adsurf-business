// Test-only nested mock mutation denial. Mutate shared leaves so fresh wrappers
// returned by the mock factory cannot recover the original methods.
export function protectMethods(root,allow,deny){
 const seen=new WeakSet();
 function visit(value,path=[]){
  if(!value||typeof value!=='object'||seen.has(value))return;seen.add(value);
  for(const key of Object.keys(value)){
   const next=[...path,key];
   if(typeof value[key]==='function')value[key]=allow(next)??(async()=>deny(next));
   else visit(value[key],next);
  }
 }
 visit(root);
}
