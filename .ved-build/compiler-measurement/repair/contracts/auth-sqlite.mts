/// <reference types="bun-types/sqlite.d.ts" />
type Assert<T extends true> = T;
type Equal<A,B> = (<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2) ? true : false;
type IsAny<T> = 0 extends (1&T) ? true : false;
type Not<T extends boolean> = T extends true ? false : true;
import type {Database,SQLQueryBindings} from 'bun:sqlite';
import type {BetterAuthOptions} from '@better-auth/core';
declare const database:Database;
const accepted:BetterAuthOptions['database']=database;
const binding:SQLQueryBindings='bound';
void accepted;void binding;
