export type Row = {number:number; [k:string]:unknown};
export interface Seed {records:Record<string,Row[]>;files?:Record<string,string>;trackedFiles?:string[];branches?:string[];assets?:Record<string,string>;assetErrors?:Record<string,{status:number;retryAfter?:number}>;issueFields?:{key:string;name:string;options:string[]}[];permission?:string}
export interface Command {path:string[];description:string;resource:string;operation:"create"|"view"|"list"|"update"|"delete";trigger?:string;fields:string[];output?:string;flags?:{name:string;short?:string;field?:string;help:string;type?:"string"|"integer"|"boolean";required?:boolean;choices?:string[];prompt?:string}[]}
export interface Behavior {version:1;commands:Command[];seed:Seed}
export interface Outcome {resource:string;operation:"create"|"update"|"delete";number?:number;fields:Record<string,string|number|boolean|null>;count?:number;route:string[];flags?:string[];printField?:string;uploads?:string[];exit?:number}
export function validateSeed(s:unknown):Seed;
export function validateBehavior(s:unknown):Behavior;
export function validateOutcome(s:unknown):Outcome;
