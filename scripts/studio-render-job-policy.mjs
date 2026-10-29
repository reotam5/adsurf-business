// Host supervisor input is an opaque job ID, never arbitrary Docker arguments.
import path from 'node:path';
export function renderJobArguments({jobId,root,image='adsurf-studio-render-job:4.0.539',timeoutSeconds=600}){
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(jobId)||root!=='/var/lib/adsurf-render/jobs'||image!=='adsurf-studio-render-job:4.0.539'||timeoutSeconds<1||timeoutSeconds>600)throw new Error('Invalid isolated render job');
 const directory=path.join(root,jobId);
 return ['run','--rm','--name',`adsurf-render-${jobId}`,'--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','2g','--cpus','1.5','--pids-limit','256','--user','1000:1000','--tmpfs','/tmp:rw,nosuid,nodev,size=512m','--mount',`type=bind,src=${directory},dst=/work,rw`,image];
}
