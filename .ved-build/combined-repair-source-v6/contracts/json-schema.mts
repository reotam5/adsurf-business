type Assert<T extends true> = T;
type Equal<A,B> = (<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2) ? true : false;
type IsAny<T> = 0 extends (1&T) ? true : false;
type Not<T extends boolean> = T extends true ? false : true;
import type {JSONSchema7,JSONSchema7Definition} from 'json-schema';
const schema:JSONSchema7={type:'object',properties:{name:{type:'string'}},required:['name']};
const definition:JSONSchema7Definition=schema;
void definition;
