import '../apps/api/dist/node-studio/providers/registry.js';
import {registerProvider} from '../apps/api/dist/node-studio/providers/provider.js';
import {mockKieProvider} from '../apps/api/dist/node-studio/providers/mock.js';
import {kieChatCompletion} from '../apps/api/dist/node-studio/providers/kie.js';
if(process.env.NODE_ENV!=='development'||process.env.STUDIO_MOCK_PROVIDER_LOCAL!=='1'||!process.env.DATABASE_URL?.includes('@rcv-current-db:5432/rcvproof'))throw Error('isolated harness gate refused');
registerProvider({...mockKieProvider,chatCompletion:(_endpoint,id,prompt,images)=>kieChatCompletion('http://rcv-current-http:3131',id,prompt,images)});
if(process.argv[2]==='api'){const {app}=await import('../apps/api/dist/node-studio-server.js');await app.listen({port:3100,host:'0.0.0.0'});}else await import('../apps/api/dist/worker.js');
