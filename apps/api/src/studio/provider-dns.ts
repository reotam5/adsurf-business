// The caller resolves and validates all destinations before creating this pinned
// callback. Do not re-resolve the hostname at the network boundary.
export function pinnedLookup(chosen:{address:string;family:number}){return(_hostname:any,options:any,callback:any)=>options?.all?callback(null,[chosen]):callback(null,chosen.address,chosen.family)}
