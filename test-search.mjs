import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const server=fs.readFileSync(new URL('./server.mjs',import.meta.url),'utf8');
const fn=(start,end)=>server.slice(server.indexOf(start),server.indexOf(end,server.indexOf(start)));
const calls=[];
const ctx=vm.createContext({solvedAcGet:async(path,params)=>{
 calls.push(params);
 return {problems:[
 {problemId:12852,level:12,tags:[{key:'dp'}]},
 {problemId:1,level:12,acceptedUserCount:99},
 {problemId:2,level:12,solvedUserCount:100},
 {problemId:3,level:10,acceptedUserCount:200},
 ]};
}});
vm.runInContext(fn('function normalizeProblem','async function solvedAcGet')+fn('function escapeHandle','// BOJ 페이지 유효성'),ctx);
const result=await ctx.searchProblems('godsuncircle','dp',11,15,100,2,'seed1');
assert.equal(calls[0].q,'*g5..g1 -@godsuncircle #dp s#100..');
assert.equal(calls[0].page,2);
assert.equal(calls[0].seed,'seed1');
assert.equal(JSON.stringify(result.problems.map(p=>p.problemId)), '[12852,2]');
const off=await ctx.searchProblems('godsuncircle','dp',11,15,0,1,'seed1');
assert(!calls[1].q.includes('s#'));
assert.equal(off.problems.length,3);
await ctx.searchProblems('godsuncircle','dp',11,15,0,1,'seed1','-#implementation | #graph');
assert.equal(calls[2].q,'*g5..g1 -@godsuncircle #dp (-#implementation | #graph)');
await ctx.searchProblems('godsuncircle','dp',1,30,0,1,'seed1');
assert.equal(calls[3].q,'*b5..r1 -@godsuncircle #dp');
await ctx.searchProblems('godsuncircle','dp',10,21,0,1,'seed1');
assert.equal(calls[4].q,'*s1..d5 -@godsuncircle #dp');

const main=fs.readFileSync(new URL('./src/main.js',import.meta.url),'utf8');
const tiers=vm.createContext({});
vm.runInContext(main.slice(main.indexOf('const tier ='),main.indexOf('const esc ='))+';globalThis.formatTier=tier;globalThis.options=tierOptions;',tiers);
assert.equal(tiers.formatTier(1),'Bronze V');
assert.equal(tiers.formatTier(15),'Gold I');
assert.equal(tiers.formatTier(16),'Platinum V');
assert.equal(tiers.formatTier(30),'Ruby I');
assert.equal((tiers.options(11).match(/<option/g)||[]).length,30);
assert.match(tiers.options(11), /value="11" selected>Gold V/);
const elements=new Map(), messages=[], pages=[];
let fail=true;
const state={min:11,max:15,minAcceptedCount:true,customQuery:'-#implementation s#100..',selectedTags:['dp'],tagRatios:{dp:1},pool:[],solved:new Set([1]),queue:[],history:[],connected:false};
const sandbox=vm.createContext({
 state, URLSearchParams, Date, Number, Math, Map, Set, JSON, String,
 $:sel=>{if(!elements.has(sel)) elements.set(sel,{});return elements.get(sel);},
 toast:msg=>messages.push(msg),saveState(){},pauseCurrentTimer(){},showTarget(){},renderQueue(){},
 fetch:async url=>{
  if(url==='/api/status')return {ok:true,json:async()=>({configured:true,handle:'godsuncircle'})};
  if(url.startsWith('/api/problem/validate')){
   const id=Number(new URLSearchParams(url.split('?')[1]).get('id'));
   // 확정 404는 건너뛰되, 타임아웃/서버 오류처럼 확인 불가(null)는
   // 정상 후보 추첨을 막지 않아야 한다.
   return {ok:true,json:async()=>({valid:id===100367?false:id===12852?null:true})};
  }
  const q=new URLSearchParams(url.split('?')[1]);const page=Number(q.get('page'));pages.push(page);
  assert.equal(q.get('query'),'-#implementation s#100..');
  if(fail){fail=false;return {ok:false,json:async()=>({error:'temporary failure'})};}
  if(page>1) assert.equal(q.get('seed'),'seed1');
  assert.equal(q.get('minAcceptedCount'),'100');
  const problems=page===1?[{problemId:1,level:12,tags:['dp']}]:page===2?[{problemId:100367,level:11,tags:['dp']}]:[{problemId:12852,level:12,tags:['dp']}];
  return {ok:true,json:async()=>({seed:'seed1',remainingTags:['dp'],problems})};
 }
});
vm.runInContext(main.slice(main.indexOf('let searchKey ='),main.indexOf('const TAG_OPTIONS=')),sandbox);
await sandbox.generate();
assert.equal(state.queue.length,0);
assert.equal(state.connected,false);
await sandbox.generate();
assert.equal(state.queue.length,1);
assert.equal(state.queue[0].problemId,12852);
assert.deepEqual(pages,[1,1,2,3]);
assert.equal(elements.get('#generate').disabled,false);
console.log('PASS: search query, count threshold, unknown count, failed API retry, pagination, persistent invalid-ID exclusion, and non-blocking validation timeout');
