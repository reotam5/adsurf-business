import type {getDeserializeStream,getWorkflowRevivers} from '@workflow/core/serialization';
import type {SerializableSpecial} from '../../../node_modules/@workflow/core/dist/serialization/types.js';
type RequestShape=Parameters<NonNullable<Parameters<typeof getDeserializeStream>[0]['Request']>>[0];
type WorkflowRequest=Parameters<NonNullable<ReturnType<typeof getWorkflowRevivers>['Request']>>[0];
const wrong:RequestShape['duplex']='full';
