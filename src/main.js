import './style.css';

const $ = (s) => document.querySelector(s);
const STORAGE_KEY = 'gold-defense-state-v1';
function readLegacyState(){
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') || {};
    return {
      ...saved,
      solved: saved.solved || JSON.parse(localStorage.getItem('gd-solved') || '[]'),
      history: saved.history || JSON.parse(localStorage.getItem('gd-history') || '[]'),
      excluded: saved.excluded || JSON.parse(localStorage.getItem('gd-excluded') || '[]'),
      showTier: saved.showTier ?? (localStorage.getItem('gd-show-tier') !== 'false')
    };
  } catch { return {}; }
}
const state = {
  handle: 'godsuncircle', min: 11, max: 15,
  pool: [], solved: new Set(), queue: [], current: null, history: [], excluded: new Set(),
  showTier: true, minAcceptedCount: false, customQuery: '', selectedTags: ['dp','greedy'], tagRatios: {dp:1,greedy:1}, connected: false, syncError: null, view: 'board'
};
let saveChain = Promise.resolve();
function applySavedState(saved = {}){
  state.handle = saved.handle || 'godsuncircle';
  state.min = saved.min ?? 11;
  state.max = saved.max ?? 15;
  state.solved = new Set(saved.solved || []);
  state.queue = Array.isArray(saved.queue) ? saved.queue : [];
  state.current = saved.current || null;
  if (state.current) {
    const qi = state.queue.findIndex(x=>Number(x.problemId)===Number(state.current.problemId));
    if(qi>=0){state.queue[qi]={...state.queue[qi],...state.current};state.current=state.queue[qi];}
    if (!Number.isFinite(state.current.elapsedMs)) state.current.elapsedMs=0;
    if (!state.current.startedAt) state.current.startedAt = Date.now();
  }
  state.queue=state.queue.map(x=>({...x,elapsedMs:Number(x.elapsedMs)||0}));
  state.history = Array.isArray(saved.history) ? saved.history : [];
  // Skip 기능을 제거했습니다. 과거에 건너뛴 문제는 미해결 큐 항목으로 옮깁니다.
  state.excluded = new Set();
  const latestStatus = new Map();
  for (const item of (Array.isArray(state.history) ? state.history : [])) {
    if (!item || item.problemId == null) continue;
    const key = Number(item.problemId);
    const previous = latestStatus.get(key);
    const itemTime = Number(item.at || item.finishedAt || item.restoredAt || 0);
    const previousTime = Number(previous?.at || previous?.finishedAt || previous?.restoredAt || 0);
    if (!previous || itemTime >= previousTime) latestStatus.set(key, item);
  }
  const queuedIds = new Set(state.queue.map(x => Number(x.problemId)));
  for (const [problemId, item] of latestStatus) {
    if (item.status === 'skip' && !state.solved.has(problemId) && !queuedIds.has(problemId)) {
      const restored = {...item, elapsedMs:Number(item.elapsedMs)||0, startedAt:null};
      delete restored.status; delete restored.at; delete restored.finishedAt; delete restored.restoredAt; delete restored.durationMs;
      state.queue.push(restored); queuedIds.add(problemId);
    }
  }
  state.history = state.history.filter(item => item.status === 'solved');
  state.showTier = saved.showTier ?? true;
  state.minAcceptedCount = saved.minAcceptedCount ?? false;
  state.customQuery = typeof saved.customQuery === 'string' ? saved.customQuery.slice(0, 500) : '';
  state.selectedTags = Array.isArray(saved.selectedTags) && saved.selectedTags.length ? [...new Set(saved.selectedTags.map(String))] : ['dp','greedy'];
  state.selectedTags = ['dp','greedy'].filter(t=>state.selectedTags.includes(t)).concat(state.selectedTags.filter(t=>!['dp','greedy'].includes(t)));
  state.tagRatios = {...Object.fromEntries(state.selectedTags.map(t=>[t,1])), ...(saved.tagRatios||{})};
}
function stateSnapshot(){
  return {handle:state.handle,min:state.min,max:state.max,queue:state.queue,current:state.current,history:state.history,solved:[...state.solved],excluded:[...state.excluded],showTier:state.showTier,minAcceptedCount:state.minAcceptedCount,customQuery:state.customQuery,selectedTags:state.selectedTags,tagRatios:state.tagRatios};
}
function saveState(){
  const snapshot = stateSnapshot();
  saveChain = saveChain.then(async()=>{
    const response = await fetch('/api/state', {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:snapshot}),keepalive:true});
    if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||`DB 저장 실패 (${response.status})`);}
  }).catch(err=>{console.error('Random Defense DB 저장 실패:',err);toast('DB 저장에 실패했습니다. 서버 상태를 확인하세요.');});
  return saveChain;
}
async function loadState(){
  const response = await fetch('/api/state');
  if(!response.ok) throw new Error(`DB 불러오기 실패 (${response.status})`);
  const data = await response.json();
  if(data.state){
    applySavedState(data.state);
  } else {
    // One-time migration from the previous localStorage-based version.
    const legacy = readLegacyState();
    applySavedState(legacy);
    await saveState();
  }
}

const tier = n => Number.isInteger(Number(n)) && Number(n) >= 1 && Number(n) <= 30
  ? `${['Bronze','Silver','Gold','Platinum','Diamond','Ruby'][Math.floor((Number(n)-1)/5)]} ${['V','IV','III','II','I'][(Number(n)-1)%5]}`
  : (Number(n) === 0 ? 'Unrated' : `Level ${n}`);
const tierOptions = selected => Array.from({length:30},(_,index)=>index+1)
  .map(level=>`<option value="${level}" ${Number(selected)===level?'selected':''}>${tier(level)}</option>`).join('');
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function render(){
 $('#app').innerHTML = `
 <div class="shell">
  <aside class="sidebar">
   <div class="brand"><div class="brand-mark">RD</div><div><b>RANDOM DEFENSE</b><small>PROBLEM TRAINING</small></div></div>
   <div class="side-label">WORKSPACE</div>
   <button class="nav active"><span>▦</span> 디펜스 보드</button>
   <button class="nav" id="history-nav"><span>◷</span> 풀이 기록</button>
   <div class="side-bottom"><div class="profile"><div class="avatar">G</div><div><b>godsuncircle</b><small>BOJ · solved.ac</small></div><span class="online"></span></div><div class="api-state"><i></i><span id="api-label">API 연결 확인 중</span></div></div>
  </aside>
  <main class="main">
   <header class="topbar"><div class="crumb">WORKSPACE <span>/</span> RANDOM DEFENSE</div><div class="top-actions"><span class="date">SEASON · 2026</span><button class="icon-btn" id="settings">⚙</button></div></header>
   <div id="board-view">
   <section class="welcome"><div><div class="eyebrow"><span class="pulse"></span> PERSONAL TRAINING ARENA</div><h1>오늘의 <em>Random Defense.</em></h1><p>원하는 난이도의 미해결 문제를 랜덤으로 공략하세요.</p></div><div class="hero-stat"><span>YOUR HANDLE</span><b>@godsuncircle</b><small>BAEKJOON ONLINE JUDGE</small></div></section>
   <section class="stats-grid">
    <article class="stat-card"><div class="stat-head">TODAY SOLVED <span>↗</span></div><strong id="today-count">${state.history.filter(x=>x.status==='solved'&&localDateKey(x.at||x.finishedAt||0)===localDateKey(Date.now())).length}<small>문제</small></strong><div class="stat-foot">이번 세션 해결</div></article>
    <article class="stat-card"><div class="stat-head">DEFENSE QUEUE <span>◈</span></div><strong id="queue-count">${state.queue.length}<small>문제</small></strong><div class="stat-foot">현재 대기열</div></article>
   </section>
   <section class="content-grid">
    <div class="panel generator">
     <div class="panel-title"><div><div class="eyebrow">01 / CONFIGURATION</div><h2>디펜스 설정</h2></div><span class="tag">CUSTOM</span></div>
     <div class="field-label">문제 난이도 <span>BRONZE — RUBY</span></div>
     <div class="tier-row"><label>FROM<select id="min-tier">${tierOptions(state.min)}</select></label><span class="range-dash">—</span><label>TO<select id="max-tier">${tierOptions(state.max)}</select></label></div>
     <div class="accepted-filter-row"><span>문제 조건</span><button type="button" id="accepted-100-toggle" class="filter-toggle ${state.minAcceptedCount?'active':''}" aria-pressed="${state.minAcceptedCount}">✓ 푼 사람 100명 이상</button></div>
     <label class="query-filter" for="custom-query"><span class="field-label">solved.ac 검색어 <span>선택 사항</span></span><input id="custom-query" type="text" maxlength="500" value="${esc(state.customQuery)}" placeholder="예: -#implementation s#100.." autocomplete="off"><small>기존 난이도 · 태그 · 미해결 조건에 추가로 적용됩니다.</small></label>
     <div class="field-label">출제 태그 <span>복수 선택 가능</span></div>
     <div id="tag-picker" class="tag-picker"></div>
     <div class="field-label ratio-heading">태그별 출제 비율 <span>기본값 1 : 1 : … : 1</span></div>
     <div id="tag-ratios" class="tag-ratios"></div>
     <p class="micro">각 태그의 누적 출제 수 ÷ 설정 비율을 비교해 비율이 부족한 태그를 우선 추첨합니다. DP와 Greedy가 항상 목록 앞에 표시됩니다.</p>
     <button class="primary" id="generate"><span>문제 추첨하기</span><b>↗</b></button>
     <p class="micro" id="sync-note">solved.ac에서 실제 미해결 문제를 불러옵니다.</p>
    </div>
    <div class="panel featured">
     <div class="panel-title"><div><div class="eyebrow">02 / NEXT TARGET</div><h2>다음 공략 문제</h2></div><span class="live"><i></i> READY</span></div>
     <div id="target-empty" class="empty-target"><div class="target-icon">?</div><b>아직 선택된 문제가 없습니다.</b><span>설정을 확인하고 문제를 추첨해 보세요.</span><button id="empty-generate">첫 문제 추첨하기 ↗</button></div>
     <div id="target-card" class="target-card hidden"></div>
    </div>
   </section>
   <section class="panel queue-panel"><div class="panel-title"><div><div class="eyebrow">03 / SESSION</div><h2>이번 디펜스</h2></div><span class="queue-meta" id="queue-meta">0 SELECTED</span></div><div id="queue-list" class="queue-list"><div class="queue-empty">추첨한 문제가 여기에 쌓입니다.</div></div></section>
   <footer>Random Defense <span>·</span> Independent training tool · Not affiliated with solved.ac or BOJ</footer>
   </div>
   <section id="history-view" class="history-view hidden">
    <div class="history-heading"><div><div class="eyebrow">04 / PERFORMANCE</div><h1>풀이 <em>기록.</em></h1><p>날짜별 해결량과 풀이 성과를 확인하세요.</p></div></div>
    <div class="stats-grid history-stats">
     <article class="stat-card"><div class="stat-head">TOTAL SOLVED</div><strong id="history-total">0<small>문제</small></strong><div class="stat-foot">누적 해결 문제</div></article>
     <article class="stat-card"><div class="stat-head">AVERAGE TIER</div><strong id="history-tier">—</strong><div class="stat-foot">해결 문제의 평균 난이도</div></article>
     <article class="stat-card"><div class="stat-head">AVERAGE SOLVE TIME</div><strong id="history-time">—</strong><div class="stat-foot">풀이 시간 기록이 있는 문제 기준</div></article>
    </div>
    <section class="panel history-chart-panel"><div class="panel-title"><div><div class="eyebrow">DAILY ACTIVITY</div><h2>날짜별 해결 문제 수</h2></div><span class="tag">최근 14일</span></div><div id="daily-chart" class="daily-chart"></div></section>
    <section class="panel solved-history-panel"><div class="panel-title"><div><div class="eyebrow">SOLVED LOG</div><h2>해결 기록</h2></div></div><div id="solved-history-list" class="history-list"></div></section>
   </section>
  </main>
 </div>
 <div class="modal-backdrop hidden" id="modal"><div class="modal"><button class="close" id="close-modal">×</button><div class="eyebrow">SETTINGS</div><h2>디펜스 설정</h2><label class="setting-toggle"><span><b>문제 티어 표시</b><small>문제 카드와 대기열에서 난이도 표시 여부를 설정합니다.</small></span><input type="checkbox" id="show-tier-toggle" ${state.showTier?'checked':''}></label><div class="divider"></div><div class="eyebrow">API CONNECTION</div><p>개발자 앱의 Client ID와 Client Secret은 서버의 <code>.env</code> 파일에 입력합니다. 브라우저 코드에는 인증 정보를 넣지 않습니다.</p><div class="modal-info"><b>현재 계정</b><span>godsuncircle</span><b>API</b><span>solved.ac API v4</span><b>상태</b><span id="modal-status">연결 설정 대기 중</span></div><a href="https://backstage.solved.ac/developer/apps" target="_blank" rel="noreferrer">개발자 앱 등록 페이지 열기 ↗</a><small>API 연결 상태와 마지막 동기화 결과는 디펜스 보드에서 확인할 수 있습니다.</small></div></div>
 <div class="toast" id="toast"></div>`;
 bind(); renderQueue(); if(state.current) showTarget(state.current);
}
function bind(){
 document.querySelector('.nav:not(#history-nav)').onclick=()=>showBoard();
 $('#settings').onclick=()=>$('#modal').classList.remove('hidden'); $('#close-modal').onclick=()=>$('#modal').classList.add('hidden'); $('#modal').onclick=e=>{if(e.target.id==='modal')$('#modal').classList.add('hidden')};
 $('#show-tier-toggle').onchange=e=>{state.showTier=e.target.checked;saveState();if(state.current)showTarget(state.current);renderQueue();if(state.view==='history')renderHistory();};
 $('#min-tier').onchange=e=>{state.min=Number(e.target.value);saveState();markSearchDirty();};
 $('#max-tier').onchange=e=>{state.max=Number(e.target.value);saveState();markSearchDirty();};
 $('#accepted-100-toggle').onclick=async()=>{state.minAcceptedCount=!state.minAcceptedCount;saveState();$('#accepted-100-toggle').classList.toggle('active',state.minAcceptedCount);$('#accepted-100-toggle').setAttribute('aria-pressed',String(state.minAcceptedCount));markSearchDirty();toast(state.minAcceptedCount?'푼 사람 100명 이상인 문제만 추첨합니다.':'푼 사람 수 필터를 해제했습니다.');};
 $('#custom-query').oninput=e=>{state.customQuery=e.target.value;saveState();markSearchDirty();};
 document.querySelectorAll('.mode').forEach(b=>b.onclick=()=>{});
 $('#generate').onclick=generate; $('#empty-generate').onclick=generate;
 renderTagControls();
 $('#history-nav').onclick=()=>showHistory();
}
let searchKey = '', nextPage = 1, pagingSeed = '', remainingTags = [];
let pendingSync = null, generating = false;
// 서버 DB에 영구 보관되는 제외 목록과 별개로, 현재 화면에서 이미 무효로
// 확인된 후보를 즉시 다시 고르지 않기 위한 짧은 수명 캐시입니다.
const invalidIds = new Set();
function currentSearchKey(){
 return JSON.stringify([state.min,state.max,state.minAcceptedCount,state.customQuery||'',[...state.selectedTags].sort()]);
}
function markSearchDirty(){
 searchKey='';state.pool=[];state.connected=false;
 $('#sync-note').textContent='조건이 변경되었습니다. 다음 추첨 시 새 후보를 조회합니다.';
}
async function syncFromApi({silent=false, append=false}={}){
 if(pendingSync) {
  await pendingSync;
  if(!append && searchKey===currentSearchKey() && state.connected) return true;
 }
 const key=currentSearchKey();
 const task=async()=>{
  try{
   if(!state.selectedTags.length) throw new Error('출제 태그를 하나 이상 선택하세요.');
   if(!append || searchKey!==key){
    state.pool=[];nextPage=1;pagingSeed='';remainingTags=[...state.selectedTags];searchKey=key;
   }
   if(!remainingTags.length) return true;
   const statusRes=await fetch('/api/status');
   const status=await statusRes.json();
   if(!statusRes.ok || !status.configured) throw new Error('서버 .env에 SOLVEDAC_CLIENT_ID와 SOLVEDAC_CLIENT_SECRET을 설정한 뒤 서버를 재시작하세요.');
   const lo=Math.min(state.min,state.max),hi=Math.max(state.min,state.max);
   const params=new URLSearchParams({handle:status.handle||'godsuncircle',minLevel:lo,maxLevel:hi,tags:remainingTags.join(','),minAcceptedCount:state.minAcceptedCount?100:0,page:nextPage});
   if(state.customQuery?.trim()) params.set('query',state.customQuery.trim());
   if(pagingSeed) params.set('seed',pagingSeed);
   const res=await fetch('/api/problems?'+params);
   const data=await res.json();
   if(!res.ok) throw new Error(data.error||'문제 목록을 불러오지 못했습니다.');
   if(key!==currentSearchKey()) return false;
   if(!Array.isArray(data.problems)||!Array.isArray(data.remainingTags)||!data.seed) throw new Error('서버 코드가 최신 버전인지 확인해 주세요.');
   state.handle=status.handle||'godsuncircle';
   const byId=new Map(state.pool.map(p=>[Number(p.problemId),p]));
   for(const p of data.problems){
    const id=Number(p.problemId);
    if(invalidIds.has(id)) continue;
    const old=byId.get(id);
    byId.set(id,old?{...old,...p,tags:[...new Set([...old.tags,...p.tags])]}:p);
   }
   state.pool=[...byId.values()];
   pagingSeed=data.seed;nextPage++;remainingTags=data.remainingTags;
   state.connected=true;state.syncError=null;
   $('#api-label').textContent='SOLVED.AC 연결됨';
   $('#modal-status').textContent=`연결됨 · ${state.pool.length.toLocaleString()}개 후보`;
   $('#sync-note').textContent=`현재 조건의 후보 ${state.pool.length.toLocaleString()}개 조회 · ${nextPage-1}페이지까지 확인`;
   $('.hero-stat b').textContent='@'+state.handle;
   $('.profile b').textContent=state.handle;
   if(!silent) toast('solved.ac 문제 목록 동기화 완료');
   return true;
  }catch(err){
   state.connected=false;state.syncError=err.message;
   $('#api-label').textContent='API 연결 확인 필요';
   $('#modal-status').textContent='조회 실패 · 재시도 가능';
   $('#sync-note').textContent=err.message;
   if(!silent) toast(err.message);
   return false;
  }
 };
 const promise=task();pendingSync=promise;
 try{return await promise;}finally{if(pendingSync===promise)pendingSync=null;}
}
function pick(list){return list[Math.floor(Math.random()*list.length)];}
async function generate(){
 if(generating)return;
 if(!state.selectedTags.length){toast('출제할 태그를 하나 이상 선택하세요.');return;}
 generating=true;
 const buttons=[$('#generate'),$('#empty-generate')];
 buttons.forEach(b=>b.disabled=true);
 const key=currentSearchKey();
 try{
  if(pendingSync) await pendingSync;
  if(key!==currentSearchKey()){toast('조건이 변경되었습니다. 다시 추첨해 주세요.');return;}
  if(searchKey!==key || !state.connected){
   const ok=await syncFromApi({silent:true,append:searchKey===key});
   if(!ok){toast(state.syncError||'조건이 변경되었습니다. 다시 추첨해 주세요.');return;}
  }
  const lo=Math.min(state.min,state.max),hi=Math.max(state.min,state.max);
  const buildCandidates=()=>{
   const already=new Set([...state.solved,...state.queue.map(x=>x.problemId),...state.history.filter(x=>x.status==='solved').map(x=>x.problemId)].map(Number));
   return state.selectedTags.map(tag=>({tag,items:state.pool.filter(p=>p.level>=lo&&p.level<=hi&&p.tags.includes(tag)&&!already.has(Number(p.problemId))&&!invalidIds.has(Number(p.problemId)))}));
  };
  // 한 번에 너무 많은 API 호출을 하지 않고, 다음 클릭에서 이어서 조회합니다.
  let fetched=0;
  for(let attempt=0;attempt<40;attempt++){
   if(key!==currentSearchKey()){toast('조건이 변경되었습니다. 다시 추첨해 주세요.');return;}
   const groups=buildCandidates();
   const available=groups.filter(g=>g.items.length);
   // 아직 페이지가 남은 태그의 후보도 보충해 출제 비율을 유지합니다.
   const needsMore=remainingTags.some(tag=>!groups.find(g=>g.tag===tag)?.items.length);
   if((!available.length||needsMore)&&remainingTags.length&&fetched<8){
    $('#sync-note').textContent=`새 후보 검색 중 · ${nextPage}페이지`;
    fetched++;
    if(!await syncFromApi({silent:true,append:true})){toast(state.syncError||'다시 추첨해 주세요.');return;}
    continue;
   }
   if(!available.length){
    if(remainingTags.length) toast('후보 검색 중입니다. 추첨 버튼을 다시 누르면 다음 페이지부터 이어집니다.');
    else {toast('현재 조건에서 모든 검색 페이지를 확인했지만 새 미해결 후보가 없습니다. 다시 누르면 새로 조회합니다.');markSearchDirty();}
    return;
   }
   const drawn=[...state.queue,...state.history.filter(x=>x.status==='solved')];
   const counts=new Map(state.selectedTags.map(tag=>[tag,drawn.filter(x=>(x.assignedTag||x.defenseType)===tag).length]));
   const minRatio=Math.min(...available.map(g=>(counts.get(g.tag)||0)/(Number(state.tagRatios[g.tag])||1)));
   const chosen=pick(available.filter(g=>Math.abs((counts.get(g.tag)||0)/(Number(state.tagRatios[g.tag])||1)-minRatio)<1e-9));
   const candidate=pick(chosen.items);
   try{
    const check=await fetch('/api/problem/validate?id='+encodeURIComponent(candidate.problemId));
    const result=await check.json();
    if(check.ok && result.valid===false){
     invalidIds.add(Number(candidate.problemId));continue;
    }
   }catch{/* 일시적 검증 실패는 추첨을 막지 않습니다. */}
   if(key!==currentSearchKey()){toast('조건이 변경되었습니다. 다시 추첨해 주세요.');return;}
   // 검증 요청 중 해결/불러오기 상태가 변경되었을 수 있습니다.
   if(!buildCandidates().some(g=>g.items.some(p=>p.problemId===candidate.problemId))) continue;
   pauseCurrentTimer();
   const p={...candidate,assignedTag:chosen.tag,startedAt:Date.now(),elapsedMs:0};
   delete p.defenseType;
   state.current=p;state.queue.push(p);saveState();showTarget(p);renderQueue();
   return;
  }
  toast('후보 확인을 계속하려면 추첨 버튼을 다시 누르세요.');
 }finally{
  generating=false;buttons.forEach(b=>b.disabled=false);
 }
}

const TAG_OPTIONS=[
 ['dp','다이나믹 프로그래밍'],['greedy','그리디 알고리즘'],
 ['implementation','구현'],['math','수학'],['graph_traversal','그래프 탐색'],['bfs','너비 우선 탐색'],['dfs','깊이 우선 탐색'],['binary_search','이분 탐색'],['data_structures','자료 구조'],['sorting','정렬'],['prefix_sum','누적 합'],['two_pointer','투 포인터'],['dijkstra','데이크스트라'],['backtracking','백트래킹'],['string','문자열'],['number_theory','정수론'],['combinatorics','조합론'],['geometry','기하학'],['tree','트리'],['disjoint_set','분리 집합'],['topological_sorting','위상 정렬'],['simulation','시뮬레이션'],['recursion','재귀'],['bruteforcing','브루트포스']
];
function orderedTags(tags){return ['dp','greedy'].filter(t=>tags.includes(t)).concat(tags.filter(t=>!['dp','greedy'].includes(t)));}
function renderTagControls(){
 const picker=$('#tag-picker'),ratios=$('#tag-ratios');if(!picker||!ratios)return;
 const tags=orderedTags(state.selectedTags);
 picker.innerHTML=TAG_OPTIONS.map(([key,label])=>`<label class="tag-choice ${tags.includes(key)?'selected':''}"><input type="checkbox" data-tag="${key}" ${tags.includes(key)?'checked':''}><span>${label}</span></label>`).join('');
 ratios.innerHTML=tags.length?tags.map(tag=>`<label class="ratio-item"><span>${tag==='dp'?'DP':tag==='greedy'?'Greedy':(TAG_OPTIONS.find(x=>x[0]===tag)?.[1]||tag)}</span><input type="number" min="1" max="99" step="1" data-ratio="${tag}" value="${Math.max(1,Number(state.tagRatios[tag])||1)}"></label>`).join(''):'<span class="micro">태그를 선택하면 비율을 설정할 수 있습니다.</span>';
 picker.querySelectorAll('[data-tag]').forEach(input=>input.onchange=()=>{
  const tag=input.dataset.tag;
  if(input.checked&&state.selectedTags.length>=6){input.checked=false;toast('solved.ac 검색 제한으로 태그는 최대 6개까지 선택할 수 있습니다.');return;}
  state.selectedTags=input.checked?orderedTags([...state.selectedTags,tag]):state.selectedTags.filter(t=>t!==tag);
  state.tagRatios[tag]=Math.max(1,Number(state.tagRatios[tag])||1);saveState();renderTagControls();
  markSearchDirty();
 });
 ratios.querySelectorAll('[data-ratio]').forEach(input=>input.onchange=()=>{state.tagRatios[input.dataset.ratio]=Math.max(1,Math.min(99,Number(input.value)||1));input.value=state.tagRatios[input.dataset.ratio];saveState();});
}

function showTarget(p){
 $('#target-empty').classList.add('hidden');$('#target-card').classList.remove('hidden');
 $('#target-card').innerHTML=`<div class="target-top"><span class="problem-number">BOJ #${p.problemId}</span>${state.showTier?`<span class="tier">${tier(p.level)}</span>`:''}</div><h3>${esc(p.title||'문제 제목')}</h3><div class="solve-timer">풀이 시간 <strong id="solve-elapsed">00:00</strong></div><a class="solve-link" href="${p.url||`https://www.acmicpc.net/problem/${p.problemId}`}" target="_blank" rel="noreferrer">문제 풀러 가기 <b>↗</b></a><div class="result-actions"><button class="solved-btn" id="mark-solved">✓ 해결 완료</button><button class="return-queue-btn" id="return-to-queue">큐로 돌려놓기</button></div>`;
 $('#mark-solved').onclick=()=>finish(p);
 $('#return-to-queue').onclick=()=>returnCurrentToQueue();
 updateTimer();
}
function finish(p){
 const finishedAt=Date.now();
 const durationMs=Math.max(0,Number(p.elapsedMs)||0)+(p.startedAt?Math.max(0,finishedAt-p.startedAt):0);
 state.history.push({...p,status:'solved',at:finishedAt,finishedAt,durationMs});
 state.solved.add(Number(p.problemId));
 state.queue=state.queue.filter(x=>Number(x.problemId)!==Number(p.problemId));
 state.current=null;saveState();$('#target-card').classList.add('hidden');$('#target-empty').classList.remove('hidden');
 $('#target-empty b').textContent='문제 해결 완료!';$('#target-empty span').textContent='다음 문제를 추첨하거나 큐에서 다른 문제를 불러오세요.';
 $('#today-count').innerHTML=`${state.history.filter(x=>x.status==='solved'&&localDateKey(x.at||x.finishedAt||0)===localDateKey(Date.now())).length}<small>문제</small>`;renderQueue();if(state.view==='history')renderHistory();
 toast('해결 기록을 저장했습니다.');
}
function fmtDuration(ms){
 if(!Number.isFinite(ms)||ms<0)return '—';
 const total=Math.floor(ms/1000),h=Math.floor(total/3600),m=Math.floor((total%3600)/60),sec=total%60;
 return h?`${h}시간 ${m}분`:`${m}분 ${String(sec).padStart(2,'0')}초`;
}
function pauseCurrentTimer(){
 if(!state.current)return;
 if(state.current.startedAt){state.current.elapsedMs=(Number(state.current.elapsedMs)||0)+Math.max(0,Date.now()-state.current.startedAt);state.current.startedAt=null;}
 const queued=state.queue.find(x=>Number(x.problemId)===Number(state.current.problemId));
 if(queued){queued.elapsedMs=state.current.elapsedMs;queued.startedAt=null;}
}
function returnCurrentToQueue(){
 if(!state.current){toast('현재 진행 중인 문제가 없습니다.');return;}
 const returnedId=Number(state.current.problemId);
 pauseCurrentTimer();
 const queued=state.queue.find(x=>Number(x.problemId)===returnedId);
 if(queued){queued.elapsedMs=Number(state.current.elapsedMs)||0;queued.startedAt=null;}
 state.current=null;
 saveState();
 $('#target-card').classList.add('hidden');
 $('#target-empty').classList.remove('hidden');
 $('#target-empty b').textContent='문제를 큐로 돌려놓았습니다.';
 $('#target-empty span').textContent='미해결 문제 목록에서 다시 불러와 이어서 풀 수 있습니다.';
 renderQueue();
 toast('문제를 큐로 돌려놓았습니다.');
}
function loadQueueProblem(problemId){
 const p=state.queue.find(x=>Number(x.problemId)===Number(problemId));
 if(!p){toast('큐에서 해당 문제를 찾지 못했습니다.');return;}
 if(Number(state.current?.problemId)!==Number(problemId))pauseCurrentTimer();
 const now=Date.now();
 p.elapsedMs=Number(p.elapsedMs)||0;
 p.startedAt=now;
 state.current=p;
 saveState();showTarget(p);renderQueue();toast('큐에서 문제를 불러왔습니다. 이어서 풀어보세요.');
}
function updateTimer(){
 const el=$('#solve-elapsed');
 if(!el||!state.current)return;
 const elapsed=(Number(state.current.elapsedMs)||0)+(state.current.startedAt?Math.max(0,Date.now()-state.current.startedAt):0);
 el.textContent=fmtDuration(elapsed);
}
function showHistory(){
 state.view='history';$('#board-view').classList.add('hidden');$('#history-view').classList.remove('hidden');
 $('#history-nav').classList.add('active');document.querySelector('.nav:not(#history-nav)').classList.remove('active');renderHistory();
}
function showBoard(){
 state.view='board';$('#history-view').classList.add('hidden');$('#board-view').classList.remove('hidden');
 $('#history-nav').classList.remove('active');document.querySelector('.nav:not(#history-nav)').classList.add('active');
}
function renderHistory(){
 const solved=state.history.filter(x=>x.status==='solved');
 $('#history-total').innerHTML=`${solved.length}<small>문제</small>`;
 if(!state.showTier) $('#history-tier').textContent='숨김';
 else if(solved.length){
  const avgLevel=solved.reduce((a,x)=>a+(Number(x.level)||0),0)/solved.length;
  const nearest=Math.round(avgLevel);
  $('#history-tier').textContent=`${tier(nearest)} (${avgLevel.toFixed(1)})`;
 }else $('#history-tier').textContent='—';
 const timed=solved.filter(x=>Number.isFinite(x.durationMs)&&x.durationMs>=0);
 $('#history-time').textContent=timed.length?fmtDuration(timed.reduce((a,x)=>a+x.durationMs,0)/timed.length):'—';
 const now=new Date();const days=[];
 for(let i=13;i>=0;i--){const d=new Date(now);d.setHours(0,0,0,0);d.setDate(d.getDate()-i);const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;days.push({key,label:`${d.getMonth()+1}/${d.getDate()}`,count:solved.filter(x=>{const t=new Date(x.at||x.finishedAt||0);return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,'0')}-${String(t.getDate()).padStart(2,'0')}`===key;}).length});}
 const max=Math.max(1,...days.map(x=>x.count));
 $('#daily-chart').innerHTML=days.map(d=>`<div class="chart-day"><div class="bar-wrap"><span class="bar-value">${d.count||''}</span><i style="height:${d.count?Math.max(5,d.count/max*100):2}%"></i></div><small>${d.label}</small></div>`).join('');
 $('#solved-history-list').innerHTML=solved.length?solved.slice().reverse().map(p=>`<div class="history-row"><div><b>${esc(p.title||`문제 ${p.problemId}`)}</b><small>#${p.problemId} · ${new Date(p.at).toLocaleString('ko-KR')}</small></div>${state.showTier?`<span class="queue-tier">${tier(p.level)}</span>`:''}<span class="history-duration">${fmtDuration(p.durationMs)}</span><a href="${p.url||`https://www.acmicpc.net/problem/${p.problemId}`}" target="_blank" rel="noreferrer">↗</a></div>`).join(''):'<div class="queue-empty">아직 해결한 문제가 없습니다.</div>';
}
function localDateKey(value){
 const d=new Date(value);
 return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function renderQueue(){
 const todayKey=localDateKey(Date.now());
 const solvedToday=state.history.filter(x=>x.status==='solved'&&localDateKey(x.at||x.finishedAt||0)===todayKey).slice().reverse();
 const unsolved=state.queue.filter(p=>!state.solved.has(Number(p.problemId)));
 $('#queue-count').innerHTML=`${unsolved.length}<small>문제</small>`;
 $('#queue-meta').textContent=`${solvedToday.length} SOLVED · ${unsolved.length} UNSOLVED`;
 const solvedHtml=solvedToday.length?solvedToday.map((p,i)=>`<div class="queue-item queue-solved"><span class="queue-index">${String(i+1).padStart(2,'0')}</span><b>${esc(p.title||`문제 ${p.problemId}`)}</b><span class="queue-id">#${p.problemId}</span>${state.showTier?`<span class="queue-tier">${tier(p.level)}</span>`:''}<span class="queue-status">✓ 해결</span><a href="${p.url||`https://www.acmicpc.net/problem/${p.problemId}`}" target="_blank" rel="noreferrer">↗</a></div>`).join(''):'<div class="queue-empty">오늘 해결한 문제가 아직 없습니다.</div>';
 const unsolvedHtml=unsolved.length?unsolved.map((p,i)=>`<div class="queue-item ${Number(state.current?.problemId)===Number(p.problemId)?'queue-current':''}"><span class="queue-index">${String(i+1).padStart(2,'0')}</span><b>${esc(p.title)}</b><span class="queue-id">#${p.problemId}</span>${state.showTier?`<span class="queue-tier">${tier(p.level)}</span>`:''}<button class="queue-load" data-load-queue="${p.problemId}" ${Number(state.current?.problemId)===Number(p.problemId)?'disabled':''}>${Number(state.current?.problemId)===Number(p.problemId)?'현재 문제':'불러오기'}</button><a href="${p.url||`https://www.acmicpc.net/problem/${p.problemId}`}" target="_blank" rel="noreferrer">↗</a></div>`).join(''):'<div class="queue-empty">아직 추첨했지만 해결하지 않은 문제가 없습니다.</div>';
 $('#queue-list').innerHTML=`<section class="queue-group"><div class="queue-group-title"><b>오늘 푼 문제</b><span>${solvedToday.length}문제</span></div>${solvedHtml}</section><section class="queue-group"><div class="queue-group-title"><b>뽑았는데 아직 못 푼 문제</b><span>${unsolved.length}문제</span></div>${unsolvedHtml}</section>`;
 document.querySelectorAll('[data-load-queue]').forEach(btn=>btn.onclick=()=>loadQueueProblem(Number(btn.dataset.loadQueue)));
}
let toastTimer;function toast(msg){const t=$('#toast');t.textContent=msg;t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),2600);}
async function init(){
 try{
  await loadState();
 }catch(err){
  console.error(err);
  toast('DB에서 진행 상황을 불러오지 못했습니다: '+err.message);
  applySavedState(readLegacyState());
 }
 render();
 syncFromApi();
}
init();
setInterval(updateTimer,1000);
