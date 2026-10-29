import path from 'node:path';
import {existsSync} from 'node:fs';
export function sandboxCommand({root,temp,script,job,browserExecutable}){
 if(!existsSync('/usr/bin/bwrap'))throw new Error('Required renderer sandbox unavailable');
 if(!path.resolve(script).startsWith(path.resolve(root,'scripts')+path.sep)||!path.resolve(job).startsWith(path.resolve(temp)+path.sep))throw new Error('Invalid sandbox paths');
 const args=['--die-with-parent','--new-session','--unshare-all','--clearenv','--ro-bind','/usr','/usr','--ro-bind','/bin','/bin','--ro-bind','/lib','/lib','--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/home/node','--setenv','HOME','/home/node','--setenv','PATH','/usr/bin:/bin','--setenv','LANG','C.UTF-8'];
 if(existsSync('/lib64'))args.push('--ro-bind','/lib64','/lib64');
 for(const dir of ['/etc/fonts','/etc/alternatives'])if(existsSync(dir))args.push('--ro-bind',dir,dir);
 args.push('--ro-bind',path.join(root,'node_modules'),'/app/node_modules','--ro-bind',path.join(root,'scripts'),'/app/scripts','--ro-bind',path.join(root,'studio-render-bundle'),'/app/studio-render-bundle','--bind',temp,'/work','--chdir','/app');
 if(browserExecutable==='/usr/bin/google-chrome'&&existsSync('/opt/google/chrome'))args.push('--ro-bind','/opt/google/chrome','/opt/google/chrome');
 if(!browserExecutable.startsWith('/usr/'))throw new Error('Sandbox browser must be installed under /usr');
 args.push('/usr/bin/node','--max-old-space-size=768','/app/scripts/'+path.basename(script),'/work/'+path.basename(job));return {command:'/usr/bin/bwrap',args};
}
