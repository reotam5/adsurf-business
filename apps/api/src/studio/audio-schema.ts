import {z} from 'zod';
export const audioLayerSchema=z.object({id:z.string().max(100),assetId:z.string().max(100),start:z.number().min(0),duration:z.number().positive().max(600),trimStart:z.number().min(0).default(0),volume:z.number().min(0).max(1),fadeIn:z.number().min(0).max(30).default(0),fadeOut:z.number().min(0).max(30).default(0),rightsConfirmed:z.boolean()}).strict();
