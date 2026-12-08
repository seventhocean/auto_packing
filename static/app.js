/* DeepFlow Patch Studio — frontend logic */
/* ================================================================
   STATE
   ================================================================ */
let versionData=[],packageNameTemplate='',eventSource=null,currentSeries='v6',isBuilding=false;
let channelList=[],currentChannel='';
let existingFilesData=[],logExpanded=true,lastLogSeq=0,currentTaskId='',sseRetries=0;
let overviewTimer=null,overviewLoading=false;
let streamRetryTimer=null,taskRecoveryTimer=null,taskRecoveryController=null,taskRecoveryGeneration=0;
let activeView='create',selectedRunId='',lastActiveTasks=[],lastRecentTasks=[];
let currentArtifactFilter='all',currentLogFilter='all',autoFollowLog=true;
let newPackageName='',currentInspectedMeta=null;

const OVERVIEW_POLL_MS=5000;
const REQUEST_TIMEOUT_MS=10000;
const TASK_QUERY_KEY='task_id';
const DEFAULT_REGISTRY_HOST='hub.deepflow.yunshan.net';
const V7_SPLIT_RE=/[,，;；\n\r\s]+/;
const ICON_DOWNLOAD='<svg class="icon icon-sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M7.25 1h1.5v7.1l2.6-2.6 1.05 1.05L8 11.5 3.6 7.1 4.65 6.05l2.6 2.6V1ZM2 13h12v2H2v-2Z"/></svg>';
const ICON_COPY='<svg class="icon icon-sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2h8v2H4V2zm10 4v9H2V6h3V4h6v2h3zm-2 2H4v5h8V8z"/></svg>';
const BUILD_BTN_IDLE='<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.2v9.6L13 8 5 3.2Z"/></svg> 开始构建';

/* ================================================================
   UTILS
   ================================================================ */
function beforeUnloadHandler(e){e.preventDefault();e.returnValue='构建任务正在进行中，离开页面将丢失进度。';return e.returnValue}
function debounce(fn,d){let t=null;return function(...a){clearTimeout(t);t=setTimeout(()=>fn.apply(this,a),d)}}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}

async function fetchJsonWithTimeout(url,options={},timeout=REQUEST_TIMEOUT_MS,allowEmptyJson=false){
    const controller=new AbortController(),externalSignal=options.signal;
    const abort=()=>controller.abort();
    if(externalSignal){
        if(externalSignal.aborted)abort();
        else externalSignal.addEventListener('abort',abort,{once:true});
    }
    const timer=setTimeout(abort,timeout);
    try{
        const response=await fetch(url,{...options,signal:controller.signal});
        let data;
        try{
            data=await response.json();
        }catch(err){
            if(!allowEmptyJson||controller.signal.aborted)throw err;
            data={};
        }
        return {response,data};
    }finally{
        clearTimeout(timer);
        if(externalSignal)externalSignal.removeEventListener('abort',abort);
    }
}

function stripOssArtifactSuffix(name){
    return String(name||'').replace(/_[0-9a-f]{12}(?=\.tar\.gz$)/,'');
}

function setTaskInUrl(taskId){
    const url=new URL(location.href);
    if(taskId)url.searchParams.set(TASK_QUERY_KEY,taskId);
    else url.searchParams.delete(TASK_QUERY_KEY);
    history.replaceState(null,'',url.pathname+url.search+url.hash);
}

function showToast(message,type){
    const region=document.getElementById('toastRegion');
    if(!region||!message)return;
    const el=document.createElement('div');
    el.className='toast'+(type==='error'?' error':type==='success'?' success':'');
    el.textContent=message;
    region.appendChild(el);
    requestAnimationFrame(()=>el.classList.add('show'));
    setTimeout(()=>{el.classList.remove('show');setTimeout(()=>el.remove(),200)},4500);
}

/* ================================================================
   COLOR SCHEME TOGGLE (SYSTEM / LIGHT / DARK)
   ================================================================ */
function getStoredColorScheme(){
    try{
        const v=typeof localStorage!=='undefined'?localStorage.getItem('color-scheme'):null;
        return (v==='light'||v==='dark')?v:null;
    }catch(e){return null}
}

function getSystemColorScheme(){
    try{
        return (typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';
    }catch(e){return 'dark'}
}

function applyColorSchemeMeta(scheme){
    const meta=typeof document.querySelector==='function'?document.querySelector('meta[name="color-scheme"]'):null;
    if(meta)meta.content=(scheme==='light'||scheme==='dark')?scheme:'light dark';
}

function toggleColorScheme(){
    const stored=getStoredColorScheme();
    const system=getSystemColorScheme();
    const rendered=stored||system;
    const target=rendered==='dark'?'light':'dark';
    const nextStored=target===system?null:target;
    try{
        if(typeof localStorage!=='undefined'){
            if(nextStored)localStorage.setItem('color-scheme',nextStored);
            else localStorage.removeItem('color-scheme');
        }
    }catch(e){}
    applyColorSchemeMeta(nextStored);
}

function initThemeToggle(){
    const btn=document.getElementById('themeToggleBtn');
    if(btn)btn.addEventListener('click',toggleColorScheme);
    if(typeof window!=='undefined'&&typeof window.addEventListener==='function'){
        window.addEventListener('storage',e=>{
            if(e&&e.key==='color-scheme')applyColorSchemeMeta(getStoredColorScheme());
        });
    }
}

/* ================================================================
   INIT
   ================================================================ */
document.addEventListener('DOMContentLoaded',async()=>{
    const params=new URLSearchParams(location.search);
    const modeParam=params.get('mode')||params.get('series');
    if(modeParam==='v7'||modeParam==='custom')currentSeries='v7';
    else if(modeParam==='v6'||modeParam==='patch')currentSeries='v6';
    const viewParam=params.get('view');
    initThemeToggle();
    initVersionPickers();
    initEventListeners();
    setMode(currentSeries);
    await loadChannels(params.get('channel'));
    fetchExistingFiles();
    startTaskOverviewPolling();

    const taskId=params.get(TASK_QUERY_KEY);
    if(taskId){
        setActiveView('runs');
        resumeBuildTask(taskId);
    }else if(viewParam==='runs'||viewParam==='artifacts'){
        setActiveView(viewParam);
    }else{
        setActiveView('create');
    }
});

/* ================================================================
   STUDIO VIEW NAVIGATION
   ================================================================ */
function setActiveView(view){
    if(view!=='create'&&view!=='runs'&&view!=='artifacts')view='create';
    activeView=view;
    document.body.dataset.view=view;
    const views={create:'viewCreate',runs:'viewRuns',artifacts:'viewArtifacts'};
    Object.entries(views).forEach(([key,id])=>{
        const el=document.getElementById(id);
        if(el)el.classList.toggle('active',key===view);
    });
    document.querySelectorAll('.sidebar-nav .nav-item').forEach(btn=>{
        const match=btn.dataset.view===view;
        btn.classList.toggle('active',match);
        btn.setAttribute('aria-selected',match?'true':'false');
    });
    updateSidebarRunningCard();
    if(view==='runs'&&!selectedRunId&&!currentTaskId&&lastActiveTasks.length>0){
        const firstId=lastActiveTasks[0]&&lastActiveTasks[0].task_id;
        if(firstId)viewTaskFromOverview(firstId);
    }
}

function updateSidebarRunningCard(){
    const card=document.getElementById('sidebarRunningCard');
    if(!card)return;
    const primaryActive=lastActiveTasks.find(t=>t.task_id===currentTaskId)||lastActiveTasks[0]||null;
    if(!primaryActive||activeView==='runs'){
        card.hidden=true;
        return;
    }
    const isCustom=(primaryActive.mode==='custom'||primaryActive.task_type==='v7');
    card.hidden=false;
    card.classList.toggle('is-custom',isCustom);
    card.dataset.taskId=primaryActive.task_id||'';
    const shortId=shortTaskId(primaryActive.task_id);
    const titleEl=document.getElementById('sidebarRunningTitle');
    const rangeEl=document.getElementById('sidebarRunningRange');
    const metaEl=document.getElementById('sidebarRunningMeta');
    const barEl=document.getElementById('sidebarRunningBar');
    const pct=Math.max(0,Math.min(100,Number(primaryActive.percent)||0));
    if(titleEl)titleEl.textContent=`运行中 · #${shortId}`;
    if(rangeEl){
        const prefix=primaryActive.channel||((primaryActive.mode==='custom'||primaryActive.task_type==='v7')?'自定义':'');
        rangeEl.textContent=prefix?`${prefix} · ${taskLabel(primaryActive)}`:taskLabel(primaryActive);
    }
    if(metaEl)metaEl.textContent=`${primaryActive.message||'正在构建'} · ${pct}%`;
    if(barEl)barEl.style.width=`${pct}%`;
}

function shortTaskId(taskId){
    const s=String(taskId||'');
    if(s.length<=8)return s||'run';
    return s.slice(-6);
}

/* ================================================================
   MODE & CHANNEL (FLATTENED SOURCE BAR)
   ================================================================ */
function setMode(m){
    currentSeries=m;
    document.body.dataset.mode=m;
    document.querySelectorAll('#modeToggle input[name="buildMode"]').forEach(r=>{r.checked=r.value===m});
    const v6=document.getElementById('v6Workspace'),v7=document.getElementById('v7Workspace');
    if(v6)v6.classList.toggle('active',m==='v6');
    if(v7)v7.classList.toggle('active',m==='v7');
    renderSourceBarState();
    syncUrlParams();
    if(!isBuilding){checkBuildBtnStatus();updateStepperLabels(m);}
    updateV7Editor();
    updateSourceMetaText();
}

function renderSourceBarState(){
    document.querySelectorAll('#channelPills .source-pill').forEach(btn=>{
        btn.classList.toggle('active',currentSeries==='v6'&&btn.dataset.channel===currentChannel);
    });
    const customBtn=document.getElementById('btnCustomMode');
    if(customBtn)customBtn.classList.toggle('active',currentSeries==='v7');
}

function updateSourceMetaText(){
    const el=document.getElementById('sourceMetaText');
    if(!el)return;
    if(currentSeries==='v7'){
        el.textContent='';
    }else if(versionData.length>0){
        el.textContent=`共 ${versionData.length} 个 patch`;
    }else{
        el.textContent='';
    }
}

function syncUrlParams(){
    const url=new URL(location.href);
    const mode=currentSeries==='v7'?'custom':'patch';
    if(url.searchParams.get('mode')!==mode)url.searchParams.set('mode',mode);
    url.searchParams.delete('series');
    if(currentSeries==='v6'&&currentChannel){
        if(url.searchParams.get('channel')!==currentChannel)url.searchParams.set('channel',currentChannel);
    }else if(url.searchParams.has('channel')){
        url.searchParams.delete('channel');
    }
    history.replaceState(null,'',url.pathname+url.search+url.hash);
}

async function loadChannels(preferred){
    const sel=document.getElementById('channelSelect');
    try{
        const {response:r,data:d}=await fetchJsonWithTimeout('/channels',{cache:'no-store'});
        if(r.ok&&d.success&&Array.isArray(d.channels))channelList=d.channels;
    }catch(e){channelList=[]}
    if(!channelList.length){
        if(currentPicker)currentPicker.setOptions([],'版本线加载失败');
        updateSourceMetaText();
        return;
    }
    const want=(preferred&&channelList.some(c=>c.key===preferred))
        ? preferred
        : (channelList.find(c=>c.is_default)||channelList[0]).key;
    currentChannel=want;
    if(sel){
        sel.innerHTML=channelList.map(c=>`<option value="${escapeHtml(c.key)}">${escapeHtml(c.label)}</option>`).join('');
        sel.value=want;
    }
    renderChannelPills();
    syncUrlParams();
    fetchVersions(want);
}

function renderChannelPills(){
    const wrap=document.getElementById('channelPills');
    if(!wrap)return;
    // Display newest version lines first for quick access (7.1.9 -> 6.4.9)
    const ordered=channelList.slice().reverse();
    wrap.innerHTML=ordered.map(c=>{
        const active=(currentSeries==='v6'&&c.key===currentChannel)?' active':'';
        return `<button type="button" class="source-pill${active}" data-channel="${escapeHtml(c.key)}">${escapeHtml(c.label)}</button>`;
    }).join('');
    if(isBuilding)setModeLocked(true);
}

function selectChannel(chKey){
    if(isBuilding||!chKey)return;
    const switchedFromV7=(currentSeries!=='v6');
    if(switchedFromV7)setMode('v6');
    if(chKey===currentChannel){
        renderSourceBarState();
        if(versionData.length===0)fetchVersions(chKey);
        return;
    }
    currentChannel=chKey;
    const sel=document.getElementById('channelSelect');
    if(sel)sel.value=chKey;
    versionData=[];packageNameTemplate='';
    if(targetPicker){targetPicker.setOptions([],'请先选择当前版本');targetPicker.setDisabled(true)}
    renderSourceBarState();
    renderQuickShortcuts();
    updateV6Preview();
    checkBuildBtnStatus();
    syncUrlParams();
    fetchVersions(chKey);
}

function handleChannelChange(e){
    if(isBuilding){e.target.value=currentChannel;return}
    const v=e.target.value;
    if(!v||v===currentChannel)return;
    selectChannel(v);
}

function updateStepperLabels(m){
    const step1=document.querySelector('.step-item[data-step="1"] .step-title');
    if(step1)step1.textContent=m==='v7'?'1. 清单准备':'1. 差集计算';
}

function setModeLocked(locked){
    document.body.classList.toggle('is-building',!!locked);
    document.querySelectorAll('#modeToggle input[name="buildMode"]').forEach(i=>{i.disabled=!!locked});
    const channel=document.getElementById('channelSelect');
    if(channel)channel.disabled=!!locked;
    document.querySelectorAll('.source-pill').forEach(b=>{b.disabled=!!locked});
}

function handleModeChange(e){
    if(isBuilding)return;
    const m=e.target&&e.target.value;
    if(e.target.name!=='buildMode'||!m||m===currentSeries)return;
    setMode(m);
    if(m==='v6'&&versionData.length===0)fetchVersions(currentChannel);
}

/* ================================================================
   VERSIONS & 100+ SCALE SHORTCUTS
   ================================================================ */
let currentPicker=null,targetPicker=null;

function initVersionPickers(){
    currentPicker=createVersionPicker({
        inputId:'currentVersionInput',listId:'currentVersionList',comboId:'currentVersionCombo',
        placeholder:'搜索或选择起始版本...',onChange:handleCurrentVersionChange
    });
    targetPicker=createVersionPicker({
        inputId:'targetVersionInput',listId:'targetVersionList',comboId:'targetVersionCombo',
        placeholder:'请选择目标版本',onChange:handleTargetVersionChange
    });
    targetPicker.setDisabled(true);
}

function createVersionPicker(cfg){
    const input=document.getElementById(cfg.inputId);
    const list=document.getElementById(cfg.listId);
    const combo=document.getElementById(cfg.comboId);
    let options=[],selected=null,visible=[],activeIndex=-1,disabled=false;

    function setExpanded(v){list.hidden=!v;input.setAttribute('aria-expanded',v?'true':'false');if(!v)activeIndex=-1}
    function close(){setExpanded(false)}
    function choose(o){selected=o;input.value=o?o.display:'';close();if(cfg.onChange)cfg.onChange(o||null)}
    function updateActive(){
        const children=Array.from(list.children);
        children.forEach((el,i)=>el.classList.toggle('active',i===activeIndex));
        const el=children[activeIndex];
        if(el&&el.scrollIntoView)el.scrollIntoView({block:'nearest'});
    }
    function render(){
        if(disabled){close();return}
        const q=input.value.trim().toLowerCase();
        const filtering=!(selected&&input.value===selected.display);
        visible=(filtering&&q)?options.filter(o=>o.display.toLowerCase().includes(q)||o.value.toLowerCase().includes(q)):options.slice();
        list.innerHTML='';
        if(visible.length===0){
            const e=document.createElement('div');e.className='combo-empty';
            e.textContent=options.length?'无匹配版本':'暂无可选版本';list.appendChild(e);
        }else{
            visible.forEach(o=>{
                const el=document.createElement('div');
                el.className='combo-option'+((selected&&o.value===selected.value)?' selected':'');
                el.setAttribute('role','option');
                el.setAttribute('aria-selected',(selected&&o.value===selected.value)?'true':'false');
                el.textContent=o.display;
                el.addEventListener('mousedown',ev=>{ev.preventDefault();choose(o)});
                list.appendChild(el);
            });
        }
        activeIndex=-1;setExpanded(true);
    }

    input.addEventListener('focus',()=>{if(!disabled)render()});
    input.addEventListener('click',()=>{if(!disabled&&list.hidden)render()});
    input.addEventListener('input',()=>{
        if(disabled)return;
        selected=null;
        if(cfg.onChange)cfg.onChange(null);
        render();
    });
    input.addEventListener('keydown',ev=>{
        if(disabled)return;
        if(ev.key==='ArrowDown'||ev.key==='ArrowUp'){
            ev.preventDefault();
            if(list.hidden)render();
            if(visible.length===0)return;
            const delta=ev.key==='ArrowDown'?1:-1;
            activeIndex=(activeIndex+delta+visible.length)%visible.length;
            updateActive();
        }else if(ev.key==='Enter'){
            if(!list.hidden&&visible[activeIndex]){ev.preventDefault();choose(visible[activeIndex])}
        }else if(ev.key==='Escape'){
            close();
        }
    });
    input.addEventListener('blur',()=>{
        setTimeout(()=>{
            if(combo.contains(document.activeElement))return;
            if(selected){input.value=selected.display}
            else if(input.value.trim()){input.value='';if(cfg.onChange)cfg.onChange(null)}
            close();
        },0);
    });
    document.addEventListener('click',ev=>{if(!combo.contains(ev.target))close()});

    return {
        getValue(){return selected?selected.value:''},
        getSelected(){return selected},
        getOptions(){return options.slice()},
        chooseByValue(value){
            const hit=options.find(o=>o.value===value);
            if(!hit)return false;
            choose(hit);
            return true;
        },
        setOptions(opts,placeholder){
            options=Array.isArray(opts)?opts:[];
            selected=null;input.value='';
            if(placeholder)input.placeholder=placeholder;
            close();
        },
        setDisabled(v){
            disabled=!!v;input.disabled=disabled;combo.classList.toggle('disabled',disabled);
            if(disabled){selected=null;input.value='';close()}
        }
    };
}

function versionShortCode(opt){
    if(!opt)return '';
    return String(opt.value||'').split('-')[0]||String(opt.seq_num||'');
}

function versionShortDate(opt){
    if(!opt)return '';
    const m=String(opt.display||opt.value||'').match(/(\d{4})-?(\d{2})-?(\d{2})/);
    return m?`${m[2]}-${m[3]}`:'';
}

async function fetchVersions(channel){
    if(!channel)return;
    if(currentPicker)currentPicker.setOptions([], '加载中...');
    updateSourceMetaText();
    try{
        const {response:r,data:d}=await fetchJsonWithTimeout(`/versions?channel=${encodeURIComponent(channel)}`,{cache:'no-store'});
        if(currentChannel!==channel)return;
        if(r.ok&&d.success&&d.versions){versionData=d.versions;packageNameTemplate=d.package_name_template||'';renderVersionOptions()}
        else{versionData=[];renderVersionOptions(true)}
    }catch(e){if(currentChannel!==channel)return;versionData=[];renderVersionOptions(true)}
}

function renderVersionOptions(isError){
    if(!currentPicker)return;
    // Show newest versions first in the dropdown so 100+ patch lines are immediately accessible
    const sorted=isError?[]:versionData.slice().sort((a,b)=>Number(b.seq_num)-Number(a.seq_num));
    currentPicker.setOptions(sorted,isError?'版本加载失败':'搜索或选择起始版本...');
    updateSourceMetaText();
    renderQuickShortcuts();
    handleCurrentVersionChange(null);
}

function handleCurrentVersionChange(option){
    const latestBtn=document.getElementById('btnSelectLatestTarget');
    if(!option){
        targetPicker.setOptions([], '请先选择当前版本');
        targetPicker.setDisabled(true);
        if(latestBtn)latestBtn.disabled=true;
    }else{
        const currentSeq=Number(option.seq_num);
        const newer=versionData
            .filter(v=>Number(v.seq_num)>currentSeq)
            .sort((a,b)=>Number(b.seq_num)-Number(a.seq_num));
        targetPicker.setOptions(newer,newer.length?'请选择目标版本':'暂无更新版本');
        targetPicker.setDisabled(newer.length===0);
        if(latestBtn)latestBtn.disabled=newer.length===0;
    }
    renderQuickShortcuts();
    updateV6Preview();
    checkBuildBtnStatus();
}

function handleTargetVersionChange(){
    renderQuickShortcuts();
    updateV6Preview();
    checkBuildBtnStatus();
}

function selectLatestTarget(){
    if(!targetPicker)return;
    const opts=targetPicker.getOptions();
    if(!opts.length)return;
    const latest=opts.reduce((best,item)=>Number(item.seq_num)>Number(best.seq_num)?item:best,opts[0]);
    targetPicker.chooseByValue(latest.value);
}

function renderQuickShortcuts(){
    const bar=document.getElementById('v6QuickBar');
    const buildsEl=document.getElementById('quickRecentBuilds');
    if(!bar||!buildsEl)return;
    const seen=new Set(),pairs=[];
    lastActiveTasks.concat(lastRecentTasks).forEach(t=>{
        if(t.task_type!=='v6'||t.channel!==currentChannel||!t.current_version||!t.target_version)return;
        const key=`${t.current_version}|${t.target_version}`;
        if(seen.has(key))return;
        const hasCur=versionData.some(v=>v.value===t.current_version);
        const hasTgt=versionData.some(v=>v.value===t.target_version);
        if(!hasCur||!hasTgt)return;
        seen.add(key);
        pairs.push({
            cur:t.current_version,
            tgt:t.target_version,
            label:`${String(t.current_version).split('-')[0]} → ${String(t.target_version).split('-')[0]}`
        });
    });
    const shown=pairs.slice(0,3);
    bar.hidden=shown.length===0;
    const curVal=currentPicker?currentPicker.getValue():'';
    const tgtVal=targetPicker?targetPicker.getValue():'';
    buildsEl.innerHTML=shown.map(p=>{
        const active=(p.cur===curVal&&p.tgt===tgtVal)?' active':'';
        return `<button type="button" class="quick-chip${active}" data-quick-cur="${escapeHtml(p.cur)}" data-quick-tgt="${escapeHtml(p.tgt)}">${escapeHtml(p.label)}</button>`;
    }).join('');
}

function updateV6Preview(){
    const el=document.getElementById('v6Preview');
    const cur=currentPicker?currentPicker.getSelected():null;
    const tgt=targetPicker?targetPicker.getSelected():null;

    // Range track
    const trackEmpty=document.getElementById('rangeTrackEmpty');
    const trackActive=document.getElementById('rangeTrackActive');
    const specSpan=document.getElementById('v6SpecSpan');
    const specPkg=document.getElementById('v6SpecPkg');

    if(el)el.innerHTML='';
    if(!cur||!tgt){
        if(el)el.textContent='选择已发布的起始版本与目标版本，系统将自动对比并计算差集镜像清单';
        if(trackEmpty)trackEmpty.hidden=false;
        if(trackActive)trackActive.hidden=true;
        if(specSpan)specSpan.textContent='未选定';
        if(specPkg)specPkg.textContent='-';
        renderV6MatchCard(null,'');
        return;
    }

    const span=Number(tgt.seq_num)-Number(cur.seq_num);
    const from=versionShortCode(cur);
    const to=versionShortCode(tgt);
    const fromDate=versionShortDate(cur);
    const toDate=versionShortDate(tgt);
    const expected=packageNameTemplate
        ? packageNameTemplate.replace('{current}',from).replace('{target}',to)
        : '';
    const existing=expected
        ? (existingFilesData||[]).find(f=>stripOssArtifactSuffix(f.name)===expected)
        : null;

    if(trackEmpty)trackEmpty.hidden=true;
    if(trackActive)trackActive.hidden=false;
    const startLbl=document.getElementById('trackStartLabel');
    const spanLbl=document.getElementById('trackSpanLabel');
    const endLbl=document.getElementById('trackEndLabel');
    if(startLbl)startLbl.textContent=`起点 ${from}${fromDate?` (${fromDate})`:''}`;
    if(spanLbl)spanLbl.textContent=`跨越 ${span} 个 patch`;
    if(endLbl)endLbl.textContent=`终点 ${to}${toDate?` (${toDate})`:''}`;

    if(specSpan)specSpan.textContent=`${span} 个 patch (${from} → ${to})`;
    if(specPkg)specPkg.textContent=expected||'-';

    if(el){
        const info=document.createElement('span');
        info.textContent=`已选定跨越 ${span} 个 patch 版本（${cur.display||cur.value} → ${tgt.display||tgt.value}）`;
        el.appendChild(info);
        if(existing){
            const link=document.createElement('a');
            link.href=`/download-existing/${encodeURIComponent(existing.name)}`;
            link.textContent='已有同名升级包，可直接下载';
            link.addEventListener('click',ev=>checkExistingFileDownload(ev,link));
            el.appendChild(link);
        }
    }
    renderV6MatchCard(existing,expected);
}

function renderV6MatchCard(exactFile){
    const body=document.getElementById('v6MatchBody');
    if(!body)return;
    if(exactFile){
        const {label,code}=formatPackageDisplay(exactFile);
        const mb=(exactFile.size/1048576).toFixed(1);
        const mtimeText=exactFile.mtime?formatClock(exactFile.mtime):'';
        const meta=[code,label,`${mb} MB`,mtimeText&&mtimeText!=='-'?mtimeText:''].filter(Boolean).join(' · ');
        body.innerHTML=`<div class="match-hit-box">`
            +`<div class="match-hit-title">✓ 已命中同名历史包</div>`
            +`<div class="match-hit-meta">${escapeHtml(meta)}</div>`
            +`</div>`
            +`<div class="match-actions">`
            +`<a class="btn-action-wide" href="/download-existing/${encodeURIComponent(exactFile.name)}" data-download="1">${ICON_DOWNLOAD} 直接下载</a>`
            +`<button type="button" class="btn-action-wide" data-copy-cmd="${escapeHtml(exactFile.name)}">${ICON_COPY} 复制 curl</button>`
            +`</div>`;
        return;
    }
    const ch=channelList.find(c=>c.key===currentChannel);
    const chCode=ch?`v${ch.code}`:'';
    const nearby=chCode
        ? (existingFilesData||[]).filter(f=>formatPackageDisplay(f).code===chCode).slice(0,2)
        : [];
    if(nearby.length){
        body.innerHTML=`<div class="nearby-list">`+nearby.map(f=>{
            const {label,code}=formatPackageDisplay(f);
            const mb=(f.size/1048576).toFixed(1);
            const t=f.mtime?formatClock(f.mtime):'';
            return `<div class="nearby-item">`
                +`<div class="nearby-info">`
                +`<div class="nearby-name">${escapeHtml(code)} · ${escapeHtml(label)}</div>`
                +`<div class="nearby-meta">${mb} MB${t&&t!=='-'?' · '+escapeHtml(t):''}</div>`
                +`</div>`
                +`<div class="nearby-actions">`
                +`<button type="button" class="pkg-action-btn" data-copy-cmd="${escapeHtml(f.name)}" title="复制 curl">${ICON_COPY}</button>`
                +`<a class="pkg-action-btn" href="/download-existing/${encodeURIComponent(f.name)}" data-download="1">${ICON_DOWNLOAD} 下载</a>`
                +`</div></div>`;
        }).join('')+`</div>`;
        return;
    }
    body.innerHTML='<div class="match-empty">当前版本线暂无已缓存的历史升级包，确认参数后可直接构建</div>';
}

/* ================================================================
   BUILD BUTTON
   ================================================================ */
function checkBuildBtnStatus(){
    const b6=document.getElementById('v6BuildBtn'),b7=document.getElementById('v7BuildBtn');
    if(isBuilding){if(b6)b6.disabled=true;if(b7)b7.disabled=true;return}
    if(currentSeries==='v7'){
        if(b6)b6.disabled=true;
        const parsed=parseV7Images(document.getElementById('v7ImageList').value);
        if(b7)b7.disabled=parsed.valid.length===0||parsed.invalid.length>0;
    }else{
        if(b7)b7.disabled=true;
        const cv=currentPicker?currentPicker.getValue():'';
        const tv=targetPicker?targetPicker.getValue():'';
        if(b6)b6.disabled=!(cv&&tv);
    }
}

/* ================================================================
   BUILD PROCESS & RUN INSPECTOR
   ================================================================ */
function showCancelButton(show,enabled){
    const btn=document.getElementById('btnCancelBuild');
    if(!btn)return;
    btn.style.display=show?'inline-block':'none';
    btn.disabled=!enabled;
    if(!show)btn.textContent='取消构建';
}

function handleCancelBuild(){
    if(!currentTaskId)return;
    const btn=document.getElementById('btnCancelBuild');
    btn.disabled=true;btn.textContent='取消中...';
    fetchJsonWithTimeout(`/build/${encodeURIComponent(currentTaskId)}/cancel`,{method:'POST'},REQUEST_TIMEOUT_MS,true)
        .then(({response:r,data:d})=>{
            if(!r.ok||!d.success){
                const msg=d.message||'取消请求失败';
                addLog(msg,'error');
                btn.disabled=false;btn.textContent='取消构建';
                showToast(msg,'error');
            }
        })
        .catch(()=>{
            addLog('取消请求失败，请检查网络','error');
            btn.disabled=false;btn.textContent='取消构建';
            showToast('取消请求失败，请检查网络','error');
        });
}

function setBuildButtonsBusy(){
    const busy='<span class="spinner"></span> 构建中...';
    const b6=document.getElementById('v6BuildBtn'),b7=document.getElementById('v7BuildBtn');
    if(b6){b6.innerHTML=busy;b6.disabled=true}
    if(b7){b7.innerHTML=busy;b7.disabled=true}
}

function resetBuildButtons(){
    const b6=document.getElementById('v6BuildBtn'),b7=document.getElementById('v7BuildBtn');
    if(b6)b6.innerHTML=BUILD_BTN_IDLE;
    if(b7)b7.innerHTML=BUILD_BTN_IDLE;
}

function setLogExpanded(v){
    logExpanded=!!v;
    const el=document.getElementById('buildLog');
    const container=document.getElementById('terminalContainer');
    if(container)container.classList.toggle('expanded',true);
    if(el)el.classList.toggle('expanded',true);
    const btn=document.getElementById('btnToggleLog');
    if(btn)btn.textContent=logExpanded?'收起日志':'展开日志';
    if(logExpanded&&el)requestAnimationFrame(()=>{el.scrollTop=el.scrollHeight});
}

function fallbackCopy(text,successMessage){
    const ta=document.createElement('textarea');
    ta.value=text;ta.setAttribute('readonly','');
    ta.style.position='fixed';ta.style.top='-1000px';ta.style.opacity='0';
    document.body.appendChild(ta);
    ta.select();ta.setSelectionRange(0,ta.value.length);
    let ok=false;
    try{ok=document.execCommand('copy')}catch(e){}
    ta.remove();
    if(ok)showToast(successMessage,'success');
    else showToast('复制失败，请手动选择文本','error');
}

function copyTextToClipboard(text,successMessage){
    if(window.isSecureContext&&navigator.clipboard&&navigator.clipboard.writeText){
        navigator.clipboard.writeText(text)
            .then(()=>showToast(successMessage,'success'))
            .catch(()=>fallbackCopy(text,successMessage));
    }else{
        fallbackCopy(text,successMessage);
    }
}

function copyLogsToClipboard(){
    const el=document.getElementById('buildLog');
    if(!el||!el.textContent.trim()){
        showToast('暂无日志可复制','error');
        return;
    }
    const entries=Array.from(el.querySelectorAll('.log-entry')).map(e=>e.textContent).join('\n');
    copyTextToClipboard(entries||el.textContent,'控制台日志已复制到剪贴板');
}

function clearLogScreen(){
    const el=document.getElementById('buildLog');
    if(el)el.innerHTML='';
    showToast('控制台日志已清屏');
}

function notifyBuildComplete(title,body){
    if(!window.isSecureContext||!('Notification' in window))return;
    if(Notification.permission==='granted'){
        try{new Notification(title,{body,icon:'static/favicon.ico'})}catch(e){}
    }
}

function requestNotificationPermission(){
    if(!window.isSecureContext||!('Notification' in window))return;
    if(Notification.permission==='default'){
        Notification.requestPermission();
    }
}

function copyCurlCommand(fileName){
    // 优先用 OSS 公开直链：不过期、不含签名凭据，内网地址外界访问不到
    const entry=(existingFilesData||[]).find(f=>f.name===fileName);
    const url=(entry&&entry.https_url)
        ? entry.https_url
        : `${window.location.origin}/download-existing/${encodeURIComponent(fileName)}`;
    const cmd=`curl -fLO "${url}"`;
    copyTextToClipboard(cmd,'已复制 curl 下载命令');
}

function currentProgressPercent(){
    const b=document.getElementById('progressBar');
    const w=b?parseFloat(b.style.width):0;
    return Number.isFinite(w)?w:0;
}

function finishBuild(){
    stopBuildObservation();
    isBuilding=false;setModeLocked(false);
    window.removeEventListener('beforeunload',beforeUnloadHandler);
    resetBuildButtons();
    setTaskInUrl('');
    currentTaskId='';
    checkBuildBtnStatus();
    refreshTaskOverview();
}

function updateInspectorHeader(d){
    const titleEl=document.getElementById('inspectorTitle');
    const idEl=document.getElementById('inspectorTaskId');
    const pillEl=document.getElementById('taskStatePill');
    const pctEl=document.getElementById('taskPercentText');
    if(titleEl&&d){
        const prefix=d.channel||((d.mode==='custom'||d.task_type==='v7')?'自定义':'');
        const lbl=taskLabel(d);
        titleEl.textContent=prefix?`${prefix}  ${lbl}`:lbl;
    }
    if(idEl&&d&&d.task_id){
        idEl.textContent=`#${shortTaskId(d.task_id)}`;
    }
    if(pillEl){
        pillEl.classList.remove('complete','error');
        if(d&&d.status==='complete')pillEl.classList.add('complete');
        else if(d&&d.status==='error')pillEl.classList.add('error');
    }
    if(pctEl){
        const pct=Math.max(0,Math.min(100,Number(d&&d.percent)||0));
        pctEl.textContent=(d&&(d.status==='progress'||d.status==='queued'))?` · ${pct}%`:'';
    }
}

function startBuildProcess(e){
    if(e)e.preventDefault();if(isBuilding)return;
    const cv=currentPicker?currentPicker.getValue():'',tv=targetPicker?targetPicker.getValue():'';
    const vi=document.getElementById('v7ImageList').value;
    if(currentSeries==='v6'&&(!cv||!tv))return;

    let payload,previewMeta;
    if(currentSeries==='v7'){
        const parsed=parseV7Images(vi);
        if(parsed.invalid.length){
            updateV7Editor();
            showToast(`有 ${parsed.invalid.length} 行镜像格式无效，请修正后再构建`,'error');
            return;
        }
        if(parsed.valid.length===0){showToast('请输入至少一个镜像名称','error');return}
        payload={mode:'custom',images:parsed.valid};
        previewMeta={task_type:'v7',mode:'custom',image_count:parsed.valid.length,status:'queued',percent:0};
    }else{
        payload={mode:'patch',channel:currentChannel,current:cv,target:tv};
        previewMeta={task_type:'v6',mode:'patch',channel:currentChannel,current_version:cv,target_version:tv,status:'queued',percent:0};
    }

    stopBuildObservation();
    isBuilding=true;sseRetries=0;updateStepperLabels(currentSeries);setModeLocked(true);window.addEventListener('beforeunload',beforeUnloadHandler);
    requestNotificationPermission();
    currentTaskId='';selectedRunId='';currentInspectedMeta=previewMeta;
    showCancelButton(true,false);setBuildButtonsBusy();hideCompletionActions();
    setActiveView('runs');

    const bc=document.getElementById('buildCard'),bl=document.getElementById('buildLog');
    bc.classList.add('active');bl.innerHTML='';setLogExpanded(true);lastLogSeq=0;
    const termTitle=document.getElementById('terminalTitle');
    if(termTitle)termTitle.textContent='console · worker-output [queued]';
    document.getElementById('taskStateText').textContent='排队中';
    document.getElementById('taskMessageText').textContent='正在提交构建任务...';
    updateInspectorHeader(previewMeta);
    updateProgressBar(0,'');updatePipelineStepper('queued',0,'排队中，等待 Worker 分配');checkBuildBtnStatus();
    if(eventSource){eventSource.close();eventSource=null}

    fetchJsonWithTimeout('/build',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)},REQUEST_TIMEOUT_MS,true)
        .then(({response:r,data:d})=>{
            if(!r.ok||!d.success||!d.task_id){
                throw new Error(d.message||`提交构建任务失败（HTTP ${r.status}）`);
            }
            return d;
        })
        .then(d=>{
            if(!isBuilding)return;
            currentTaskId=d.task_id;
            selectedRunId=d.task_id;
            currentInspectedMeta={...previewMeta,task_id:d.task_id};
            updateInspectorHeader(currentInspectedMeta);
            setTaskInUrl(d.task_id);
            if(termTitle)termTitle.textContent=`console · build-task-${d.task_id}`;
            showCancelButton(true,true);
            connectBuildStream(`/build?task_id=${encodeURIComponent(d.task_id)}`);
            refreshTaskOverview();
        })
        .catch(err=>{
            const message=err&&err.name==='AbortError'
                ?'提交构建任务超时，请检查网络后重试'
                :(err&&err.message?err.message:'提交构建任务失败，请检查网络');
            resetBuildState();
            showToast(message,'error');
        });
}

function resumeBuildTask(taskId){
    stopBuildObservation();
    currentTaskId=taskId;selectedRunId=taskId;isBuilding=true;sseRetries=0;setModeLocked(true);
    window.addEventListener('beforeunload',beforeUnloadHandler);
    setBuildButtonsBusy();showCancelButton(true,false);hideCompletionActions();
    const cached=lastActiveTasks.concat(lastRecentTasks).find(t=>t.task_id===taskId);
    currentInspectedMeta=cached||{task_id:taskId,status:'queued',percent:0};
    updateInspectorHeader(currentInspectedMeta);
    const bc=document.getElementById('buildCard'),bl=document.getElementById('buildLog');
    bc.classList.add('active');bl.innerHTML='';setLogExpanded(true);lastLogSeq=0;
    const termTitle=document.getElementById('terminalTitle');
    if(termTitle)termTitle.textContent=`console · build-task-${taskId}`;
    document.getElementById('taskStateText').textContent='恢复任务中';
    document.getElementById('taskMessageText').textContent='';
    updateProgressBar(0,'');updatePipelineStepper('queued',0,'正在恢复任务状态...');checkBuildBtnStatus();
    highlightSelectedRunCard();
    connectBuildStream(`/build?task_id=${encodeURIComponent(taskId)}`);
}

function connectBuildStream(url){
    stopTaskRecovery();
    clearTimeout(streamRetryTimer);streamRetryTimer=null;
    if(eventSource){eventSource.close();eventSource=null}
    const sep=url.includes('?')?'&':'?';
    const watchedTaskId=currentTaskId;
    const source=new EventSource(url+sep+'since='+encodeURIComponent(lastLogSeq));
    eventSource=source;
    source.onmessage=function(ev){
        if(eventSource!==source||!isBuilding||currentTaskId!==watchedTaskId)return;
        sseRetries=0;
        try{
            const status=JSON.parse(ev.data);
            if(status.status==='error'&&!status.complete){
                source.close();eventSource=null;handleStreamLost();return;
            }
            handleBuildStatus(status);
        }catch(e){}
    };
    source.onerror=function(){
        if(eventSource!==source||currentTaskId!==watchedTaskId)return;
        source.close();eventSource=null;
        if(!isBuilding)return;
        if(sseRetries<3){
            sseRetries++;
            streamRetryTimer=setTimeout(()=>{
                if(isBuilding&&currentTaskId===watchedTaskId)connectBuildStream(url);
            },Math.min(1000*Math.pow(2,sseRetries),8000));
        }else{
            handleStreamLost();
        }
    };
}

function handleStreamLost(){
    if(!currentTaskId||!isBuilding)return;
    isBuilding=true;setModeLocked(true);setBuildButtonsBusy();
    document.getElementById('taskStateText').textContent='恢复任务中';
    document.getElementById('taskMessageText').textContent='暂时无法确认任务状态，任务可能仍在运行，正在重试';
    hideCompletionActions();
    showToast('连接中断，正在恢复当前任务状态','error');
    stopTaskRecovery();
    recoverTaskStatus(currentTaskId,taskRecoveryGeneration);
}

function stopTaskRecovery(){
    taskRecoveryGeneration++;
    clearTimeout(taskRecoveryTimer);taskRecoveryTimer=null;
    if(taskRecoveryController){taskRecoveryController.abort();taskRecoveryController=null}
}

function stopBuildObservation(){
    clearTimeout(streamRetryTimer);streamRetryTimer=null;
    stopTaskRecovery();
    if(eventSource){eventSource.close();eventSource=null}
}

async function recoverTaskStatus(taskId,generation){
    if(generation!==taskRecoveryGeneration||!isBuilding||currentTaskId!==taskId)return;
    const controller=new AbortController();
    taskRecoveryController=controller;
    try{
        const {response,data}=await fetchJsonWithTimeout(
            `/task-status/${encodeURIComponent(taskId)}?since=${encodeURIComponent(lastLogSeq)}`,
            {cache:'no-store',signal:controller.signal}
        );
        if(generation!==taskRecoveryGeneration||!isBuilding||currentTaskId!==taskId)return;
        if(response.status===404){
            handleBuildStatus({status:'error',task_type:currentSeries,complete:true,error:true,message:data.message||'任务不存在或已过期，请从任务中心确认'});
            return;
        }
        if(!response.ok||!data.success||!data.status)throw new Error('恢复任务失败');
        handleBuildStatus(data.status);
    }catch(e){
        if(generation!==taskRecoveryGeneration||!isBuilding||currentTaskId!==taskId)return;
        document.getElementById('taskStateText').textContent='恢复任务中';
        document.getElementById('taskMessageText').textContent='暂时无法确认任务状态，任务可能仍在运行，正在重试';
    }finally{
        if(taskRecoveryController===controller)taskRecoveryController=null;
        if(generation===taskRecoveryGeneration&&isBuilding&&currentTaskId===taskId){
            taskRecoveryTimer=setTimeout(()=>recoverTaskStatus(taskId,generation),OVERVIEW_POLL_MS);
        }
    }
}

function resetBuildState(){
    stopBuildObservation();
    resetBuildButtons();
    isBuilding=false;setModeLocked(false);window.removeEventListener('beforeunload',beforeUnloadHandler);
    lastLogSeq=0;sseRetries=0;currentTaskId='';selectedRunId='';showCancelButton(false);
    if(eventSource){eventSource.close();eventSource=null}
    document.getElementById('buildCard').classList.remove('active');
    setTaskInUrl('');
    hideCompletionActions();
    checkBuildBtnStatus();
    refreshTaskOverview();
}

function handleBuildStatus(d){
    const st=document.getElementById('taskStateText');
    const mt=document.getElementById('taskMessageText'),logs=Array.isArray(d.logs)?d.logs:[];
    const taskMode=(d.mode==='custom'||(!d.mode&&d.task_type==='v7'))?'v7':'v6';
    if(taskMode==='v6'&&d.channel&&d.channel!==currentChannel){
        currentChannel=d.channel;
        const sel=document.getElementById('channelSelect');
        if(sel)sel.value=d.channel;
        renderSourceBarState();
        fetchVersions(d.channel);
    }
    updateStepperLabels(taskMode);
    if(taskMode!==currentSeries)setMode(taskMode);
    if(d.task_id){
        currentTaskId=d.task_id;
        selectedRunId=d.task_id;
        if(isBuilding){
            setTaskInUrl(d.task_id);
            if(d.status!=='complete'&&d.status!=='error')showCancelButton(true,true);
        }
    }
    currentInspectedMeta={...(currentInspectedMeta||{}),...d};
    updateInspectorHeader(currentInspectedMeta);

    logs.forEach(l=>{
        if(l&&l.content)addLog(l.content,mapLogLevel(l.level),l.timestamp);
        if(l&&Number.isInteger(l.seq)&&l.seq>lastLogSeq)lastLogSeq=l.seq;
    });
    if(Number.isInteger(d.log_seq)&&d.log_seq>lastLogSeq)lastLogSeq=d.log_seq;
    updatePipelineStepper(d.status, d.percent, d.message);

    switch(d.status){
        case'queued':st.textContent='排队中';updateProgressBar(d.percent||0,'');mt.textContent=d.message||'';break;
        case'progress':st.textContent='构建中';updateProgressBar(d.percent,'');mt.textContent=d.message||'';break;
        case'complete':
            st.textContent='已完成';updateProgressBar(100,'success');mt.textContent='构建完成，升级包已生成';
            newPackageName=deliveredPackageName(d);
            showCancelButton(false);
            finishBuild();
            setCompletionActions(newPackageName,currentInspectedMeta);
            fetchExistingFiles();
            notifyBuildComplete('DeepFlow 升级包构建完成', d.package_name ? `升级包 ${d.package_name} 已就绪` : '升级包构建成功，已可下载');
            break;
        case'error':{
            st.textContent=d.cancelled?'已取消':'失败';
            updateProgressBar(currentProgressPercent(),'error');
            mt.textContent=d.message||'';
            const logEl=document.getElementById('buildLog'),last=logEl.lastElementChild;
            if(d.message&&(!last||!last.textContent.includes(d.message)))addLog(d.message,'error');
            showCancelButton(false);
            finishBuild();
            setCompletionActions('',currentInspectedMeta);
            showToast(d.cancelled?'构建已取消':(d.message||'构建失败'),'error');
            notifyBuildComplete('DeepFlow 升级包构建失败', d.cancelled ? '构建任务已取消' : (d.message || '构建失败'));
            break;
        }
    }
}

/* ================================================================
   PROGRESS & LOG
   ================================================================ */
function updatePipelineStepper(status, percent){
    const stepper=document.getElementById('pipelineStepper');
    if(!stepper)return;
    const p=Number(percent)||0;

    let activeStep=1;
    if(status==='complete'||p>=100)activeStep=4;
    else if(p>=70)activeStep=3;
    else if(p>=30)activeStep=2;
    else activeStep=1;

    const isComplete=(status==='complete'||p>=100);
    const isError=(status==='error');

    for(let i=1;i<=4;i++){
        const item=stepper.querySelector(`[data-step="${i}"]`);
        if(!item)continue;
        item.classList.remove('waiting','active','completed','error');
        if(isComplete||i<activeStep)item.classList.add('completed');
        else if(i===activeStep)item.classList.add(isError?'error':'active');
        else item.classList.add('waiting');
    }

    const connectors=stepper.querySelectorAll('.step-connector');
    connectors.forEach((conn,idx)=>{
        conn.classList.remove('completed','error');
        if(isComplete||activeStep>idx+1)conn.classList.add('completed');
        else if(isError&&activeStep===idx+1)conn.classList.add('error');
    });
}

function updateProgressBar(pct,modifier){
    const b=document.getElementById('progressBar');
    if(!b)return;
    const p=Math.max(0,Math.min(100,pct||0));
    b.style.width=p+'%';b.classList.remove('error','success');
    if(modifier==='error')b.classList.add('error');
    if(modifier==='success')b.classList.add('success');
}

function addLog(msg,type,timestamp){
    const c=String(msg).trim();if(!c)return;
    const el=document.getElementById('buildLog');
    const nearBottom=el.scrollHeight-el.scrollTop-el.clientHeight<36;
    const d=document.createElement('div');
    d.className='log-entry';
    d.dataset.level=type||'info';
    const matched=String(timestamp||'').match(/(\d{2}:\d{2}:\d{2})/);
    const ts=matched?matched[1]:new Date().toTimeString().slice(0,8);
    const cls=type==='error'?'log-error':type==='success'?'log-success':type==='warning'?'log-warning':'log-info';
    const time=document.createElement('span');time.className='log-time';time.textContent=`[${ts}]`;
    const text=document.createElement('span');text.className=cls;text.textContent=c;
    d.append(time,' ',text);el.appendChild(d);
    if(autoFollowLog&&nearBottom)el.scrollTop=el.scrollHeight;
}

function mapLogLevel(l){return l==='ERROR'?'error':(l==='WARNING'||l==='WARN')?'warning':'info'}

function setLogFilter(level){
    currentLogFilter=level||'all';
    const el=document.getElementById('buildLog');
    if(el){
        el.classList.toggle('filter-warn',currentLogFilter==='warn');
        el.classList.toggle('filter-error',currentLogFilter==='error');
    }
    document.querySelectorAll('#logFilters .log-filter-btn').forEach(b=>{
        b.classList.toggle('active',b.dataset.level===currentLogFilter);
    });
}

/* ================================================================
   TASK CENTER (RUNS LIST)
   ================================================================ */
function startTaskOverviewPolling(){
    refreshTaskOverview();
    if(overviewTimer)clearInterval(overviewTimer);
    overviewTimer=setInterval(()=>{if(!document.hidden)refreshTaskOverview()},OVERVIEW_POLL_MS);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshTaskOverview()});
}

async function refreshTaskOverview(){
    if(overviewLoading)return;
    overviewLoading=true;
    try{
        const {response:r,data:d}=await fetchJsonWithTimeout('/tasks/overview',{cache:'no-store'});
        if(!r.ok||!d.success)throw new Error(d.message||'获取任务状态失败');
        renderTaskOverview(d);
    }catch(e){
        const err=document.getElementById('taskOverviewError');
        if(err)err.hidden=false;
    }finally{
        overviewLoading=false;
    }
}

function renderTaskOverview(d){
    const active=Array.isArray(d.active)?d.active:[];
    const recent=Array.isArray(d.recent)?d.recent:[];
    const sys=d.system||{};
    const serverTime=Number(sys.server_time)||Math.floor(Date.now()/1000);
    lastActiveTasks=active;
    lastRecentTasks=recent;

    document.getElementById('taskOverviewError').hidden=true;
    document.getElementById('activeTaskCount').textContent=active.length;
    const navBadge=document.getElementById('navActiveCount');
    if(navBadge)navBadge.textContent=active.length;
    document.getElementById('activeTaskEmpty').hidden=active.length>0;
    document.getElementById('activeTaskList').innerHTML=active.map(t=>taskRowHtml(t,true,serverTime)).join('');
    document.getElementById('recentTaskEmpty').hidden=recent.length>0;
    document.getElementById('recentTaskList').innerHTML=recent.map(t=>taskRowHtml(t,false,serverTime)).join('');

    const online=!!sys.worker_online;
    const dot=document.getElementById('workerDot');
    dot.classList.toggle('online',online);
    dot.classList.toggle('offline',!online);
    document.getElementById('workerText').textContent=online?'Worker 在线':'Worker 离线';

    const queue=Number(sys.queue_length);
    document.getElementById('queueLength').textContent=Number.isFinite(queue)?queue:'-';
    const slots=Number(sys.active_slots);
    document.getElementById('activeSlots').textContent=Number.isFinite(slots)?slots:'-';
    const maxSlots=Number(sys.max_concurrent_tasks);
    document.getElementById('maxSlots').textContent=Number.isFinite(maxSlots)?maxSlots:'-';

    const free=Number(sys.disk_free);
    const total=Number(sys.disk_total);
    const diskEl=document.getElementById('diskFree');
    diskEl.textContent=free>0?formatGB(free):'-';
    if(diskEl.parentElement)diskEl.parentElement.title=free>0&&total>0?`剩余 ${formatGB(free)} / 共 ${formatGB(total)}`:'';

    updateSidebarRunningCard();
    renderQuickShortcuts();
    renderV7RecentPresets();
}

function highlightSelectedRunCard(){
    document.querySelectorAll('.task-item').forEach(el=>{
        el.classList.toggle('selected',el.dataset.taskId===selectedRunId);
    });
}

function taskRowHtml(t,isActive,serverTime){
    const id=escapeHtml(t.task_id||'');
    const label=escapeHtml(taskLabel(t));
    const status=taskStatusInfo(t);
    const percent=Math.max(0,Math.min(100,Number(t.percent)||0));
    const created=Number(t.created_at)||0;
    const updated=Number(t.updated_at)||0;
    const duration=created?formatDuration((isActive?serverTime:updated)-created):'';
    const isCustom=(t.mode==='custom'||t.task_type==='v7');
    const chipText=t.channel||(isCustom?'自定义':'');
    const chipVariant=isCustom?' is-custom':' is-patch';
    const chip=chipText?`<span class="task-channel${chipVariant}">${escapeHtml(chipText)}</span>`:'';
    const selected=(t.task_id&&t.task_id===selectedRunId)?' selected':'';

    const customCls=isCustom?' is-custom':'';
    if(isActive){
        const statusText=t.status==='progress'?`构建中 · ${percent}%`:status.text;
        return `<div class="task-item${customCls}${selected}" data-task-id="${id}" data-action="view">`
            +`<div class="task-top-row">`
            +`<div class="task-title-wrap">${chip}<span class="task-label" title="${label}">${label}</span></div>`
            +`<span class="task-status ${status.cls}">${statusText}</span>`
            +`</div>`
            +`<div class="task-sub-row">`
            +`<span class="task-sub-left">#${escapeHtml(shortTaskId(t.task_id))}${duration?' · '+duration:''}</span>`
            +`<span class="task-card-actions"><button type="button" class="btn-mini danger" data-action="cancel" data-task-id="${id}">取消</button></span>`
            +`</div>`
            +`<div class="task-progress" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><i style="width:${percent}%"></i></div>`
            +`</div>`;
    }

    const actions=[];
    if(t.package_name&&!t.error&&!t.upload_failed){
        actions.push(`<a class="btn-mini" href="/download-existing/${encodeURIComponent(deliveredPackageName(t))}" data-download="1">下载</a>`);
    }
    if(!t.cancelled){
        const retryLabel=t.upload_retry_available?'重试上传':'重试';
        const retryCls=t.upload_retry_available?'task-retry-chip':'btn-mini';
        actions.push(`<button type="button" class="${retryCls}" data-action="retry" data-task-id="${id}" title="${t.upload_retry_available?'重试上传已生成的升级包':'用相同参数再构建一次'}">${retryLabel}</button>`);
    }
    const timeText=formatClock(updated);
    return `<div class="task-item${customCls}${selected}" data-task-id="${id}" data-action="view">`
        +`<div class="task-top-row">`
        +`<div class="task-title-wrap">${chip}<span class="task-label" title="${label}">${label}</span></div>`
        +`<span class="task-status ${status.cls}">${status.text}</span>`
        +`</div>`
        +`<div class="task-sub-row">`
        +`<span class="task-sub-left">${escapeHtml(timeText)}${duration?' · '+duration:''}</span>`
        +`<span class="task-card-actions">${actions.join('')}</span>`
        +`</div>`
        +`</div>`;
}

function taskLabel(t){
    if(t.task_type==='v6'){
        const current=t.current_version?String(t.current_version).split('-')[0]:'';
        const target=t.target_version?String(t.target_version).split('-')[0]:'';
        if(current||target)return `${current||'?'} → ${target||'?'}`;
    }
    if(t.task_type==='v7')return `${Number(t.image_count)||0} 个镜像`;
    return t.task_id||'构建任务';
}

function taskStatusInfo(t){
    if(t.status==='queued')return{text:'排队中',cls:''};
    if(t.status==='progress')return{text:'构建中',cls:'progress'};
    if(t.cancelled)return{text:'已取消',cls:'error'};
    if(t.error)return{text:t.upload_failed?'上传失败':'失败',cls:'error'};
    if(t.complete)return{text:'已完成',cls:'complete'};
    return{text:t.status||'未知',cls:''};
}

function formatDuration(seconds){
    let sec=Math.max(0,Math.floor(Number(seconds)||0));
    const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=Math.floor(sec%60);
    if(h)return `${h}h ${String(m).padStart(2,'0')}m`;
    return `${m}:${String(s).padStart(2,'0')}`;
}

function formatClock(ts){
    const n=Number(ts);
    if(!n)return '-';
    const d=new Date(n*1000),pad=x=>String(x).padStart(2,'0');
    return `${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatGB(bytes){
    const value=Number(bytes);
    if(!Number.isFinite(value)||value<=0)return '-';
    const gb=value/1073741824;
    return gb>=10?`${gb.toFixed(1)} GB`:`${gb.toFixed(2)} GB`;
}

function handleActiveTaskClick(e){
    const cancelBtn=e.target.closest('[data-action="cancel"]');
    if(cancelBtn){
        e.stopPropagation();
        cancelTaskFromOverview(cancelBtn.dataset.taskId,cancelBtn);
        return;
    }
    const card=e.target.closest('[data-task-id]');
    if(card)viewTaskFromOverview(card.dataset.taskId);
}

function handleRecentTaskClick(e){
    const link=e.target.closest('[data-download]');
    if(link){
        e.stopPropagation();
        checkExistingFileDownload(e,link);
        return;
    }
    const retryBtn=e.target.closest('[data-action="retry"]');
    if(retryBtn){
        e.stopPropagation();
        retryTaskFromOverview(retryBtn.dataset.taskId);
        return;
    }
    const card=e.target.closest('[data-task-id]');
    if(card)viewTaskFromOverview(card.dataset.taskId);
}

async function retryTaskFromOverview(taskId){
    if(!taskId)return;
    if(isBuilding){showToast('当前任务仍在运行，请等待任务结束后重试','error');return}
    try{
        const {response:r,data:d}=await fetchJsonWithTimeout(`/task-status/${encodeURIComponent(taskId)}`,{cache:'no-store'});
        if(!r.ok||!d.success||!d.status)throw new Error(d.message||'任务信息已过期，无法重试');
        if(isBuilding)throw new Error('当前任务仍在运行，请等待任务结束后重试');
        const s=d.status;
        if(s.upload_failed&&s.upload_retry_available){
            const {response:retry,data:result}=await fetchJsonWithTimeout(
                `/build/${encodeURIComponent(taskId)}/retry-upload`,{method:'POST'}
            );
            if(!retry.ok||!result.success)throw new Error(result.message||'重试上传失败，请重新构建');
            if(isBuilding){
                refreshTaskOverview();showToast('上传重试已提交，可在构建记录查看');return;
            }
            setActiveView('runs');
            resumeBuildTask(result.task_id||taskId);
            showToast('正在重试上传已生成的升级包');
            return;
        }
        const isCustom=(s.mode==='custom'||(!s.mode&&s.task_type==='v7'));
        if(isCustom){
            const images=Array.isArray(s.images)?s.images:[];
            if(!images.length)throw new Error('该任务没有记录镜像清单，无法自动重试');
            setMode('v7');
            applyV7Images(images);
        }else{
            setMode('v6');
            if(s.channel&&s.channel!==currentChannel){
                currentChannel=s.channel;
                const sel=document.getElementById('channelSelect');
                if(sel)sel.value=s.channel;
                renderSourceBarState();
                await fetchVersions(s.channel);
            }
            if(!selectVersionsByValue(s.current_version,s.target_version)){
                throw new Error('版本列表已变化，找不到原版本，请手动选择');
            }
        }
        setActiveView('create');
        showToast('已回填上次构建参数，确认后点“开始构建”','success');
    }catch(err){
        showToast(err.message||'重试失败','error');
    }
}

function applyV7Images(images){
    const ta=document.getElementById('v7ImageList');
    if(!ta)return;
    const unique=[];
    (images||[]).forEach(t=>{
        const v=String(t||'').trim();
        if(v&&!unique.includes(v))unique.push(v);
    });
    ta.value=unique.join('\n');
    updateV7Editor();
}

function selectVersionsByValue(currentValue,targetValue){
    if(!currentPicker||!currentValue)return false;
    if(!currentPicker.chooseByValue(currentValue))return false;
    if(targetValue&&targetPicker)targetPicker.chooseByValue(targetValue);
    return true;
}

function viewTaskFromOverview(taskId){
    if(!taskId)return;
    selectedRunId=taskId;
    setActiveView('runs');
    setTaskInUrl(taskId);
    resumeBuildTask(taskId);
}

async function cancelTaskFromOverview(taskId,btn){
    if(!taskId)return;
    const original=btn.textContent;
    btn.disabled=true;btn.textContent='取消中...';
    try{
        const {response:r,data:d}=await fetchJsonWithTimeout(`/build/${encodeURIComponent(taskId)}/cancel`,{method:'POST'},REQUEST_TIMEOUT_MS,true);
        if(!r.ok||!d.success)throw new Error(d.message||'取消请求失败');
        showToast('取消请求已提交');
        refreshTaskOverview();
    }catch(err){
        showToast(err.message||'取消请求失败','error');
        btn.disabled=false;btn.textContent=original;
    }
}

function deliveredPackageName(task){
    return (task.oss_uri && task.oss_object_name) || task.package_name || '';
}

function setCompletionActions(packageName,meta){
    const download=document.getElementById('btnDownloadPackage');
    const retryBtn=document.getElementById('btnRetryInspector');
    const back=document.getElementById('btnBackToTasks');
    if(download){
        if(packageName){
            download.href=`/download-existing/${encodeURIComponent(packageName)}`;
            download.style.display='inline-block';
        }else{
            download.style.display='none';
            download.removeAttribute('href');
        }
    }
    if(retryBtn){
        if(meta&&meta.task_id&&!meta.cancelled){
            retryBtn.dataset.taskId=meta.task_id;
            retryBtn.textContent=meta.upload_retry_available?'重试上传':'重新构建';
            retryBtn.style.display='inline-block';
        }else{
            retryBtn.style.display='none';
        }
    }
    if(back)back.style.display='inline-block';
}

function hideCompletionActions(){
    const download=document.getElementById('btnDownloadPackage');
    const retryBtn=document.getElementById('btnRetryInspector');
    const back=document.getElementById('btnBackToTasks');
    if(download){download.style.display='none';download.removeAttribute('href')}
    if(retryBtn)retryBtn.style.display='none';
    if(back)back.style.display='none';
}

function showTaskCenter(){
    if(isBuilding)return;
    setActiveView('runs');
    refreshTaskOverview();
}

/* ================================================================
   ARTIFACTS REPOSITORY (FULL-WIDTH TABLE)
   ================================================================ */
async function fetchExistingFiles(){
    const fl=document.getElementById('filesLoading'),nf=document.getElementById('noFilesMessage'),fs=document.getElementById('filesList');
    if(fl)fl.style.display='flex';
    if(nf)nf.style.display='none';
    if(fs)fs.innerHTML='';
    try{
        const {response:r,data:d}=await fetchJsonWithTimeout('/existing-packages',{cache:'no-store'});
        if(fl)fl.style.display='none';
        if(r.ok&&d.success&&d.files&&d.files.length>0){
            existingFilesData=d.files;
            renderArtifactFilterTabs();
            filterExistingFiles();
            updateFilesSummary(d.files);
            newPackageName='';
        }else{
            existingFilesData=[];
            renderArtifactFilterTabs();
            if(nf)nf.style.display='block';
            updateFilesSummary([]);
            newPackageName='';
        }
        updateV6Preview();
    }catch(e){
        if(fl)fl.style.display='none';
        existingFilesData=[];
        renderArtifactFilterTabs();
        if(nf)nf.style.display='block';
        updateFilesSummary([]);
        updateV6Preview();
    }
}

function channelLabelFromVersionCode(code){
// 历史包名里的版本码可能只有 1~2 位（如 v7 / v71），按长度补全，避免拼出 undefined
const digits=String(code||'');
if(digits.length>=3)return `${digits[0]}.${digits[1]}.${digits.slice(2)}`;
if(digits.length===2)return `${digits[0]}.${digits[1]}`;
return digits?`V${digits} 全量`:'other';
}

function formatPackageDisplay(f){
    const displayName=stripOssArtifactSuffix(f.name);
    const m=displayName.match(/deepflow_patch_v(\d+)_(.+)_(.+)\.tar\.gz/);
    const custom=displayName.match(/deepflow_patch_custom_(.+)\.tar\.gz/);
    let label;
    if(m)label=m[2]+' → '+m[3].replace(/_/g,'-');
    else if(custom)label='自定义镜像包'+(f.mtime?'':customTimeLabel(custom[1]));
    else label=displayName.replace('deepflow_patch_','').replace('.tar.gz','');
    const code=m?'v'+m[1]:(custom?'custom':'');
    const channelLabel=m?channelLabelFromVersionCode(m[1]):(custom?'custom':'other');
    return {label,code,channelLabel,friendlyName:displayName,isCustom:!!custom};
}

function renderArtifactFilterTabs(){
    const wrap=document.getElementById('artifactFilterTabs');
    if(!wrap)return;
    const counts=new Map();
    (existingFilesData||[]).forEach(f=>{
        const key=formatPackageDisplay(f).channelLabel;
        counts.set(key,(counts.get(key)||0)+1);
    });
    const keys=Array.from(counts.keys()).sort((a,b)=>{
        if(a==='custom')return 1;
        if(b==='custom')return -1;
        return b.localeCompare(a,undefined,{numeric:true});
    });
    if(currentArtifactFilter!=='all'&&!counts.has(currentArtifactFilter))currentArtifactFilter='all';
    const pills=[`<button type="button" class="filter-pill${currentArtifactFilter==='all'?' active':''}" data-filter="all">全部 (${existingFilesData.length})</button>`];
    keys.forEach(k=>{
        const active=currentArtifactFilter===k?' active':'';
        if(k==='custom'){
            pills.push(`<button type="button" class="filter-pill${active}" data-filter="custom"><span class="dot-amber"></span>自定义 (${counts.get(k)})</button>`);
        }else{
            pills.push(`<button type="button" class="filter-pill${active}" data-filter="${escapeHtml(k)}">${escapeHtml(k)} (${counts.get(k)})</button>`);
        }
    });
    wrap.innerHTML=pills.join('');
}

function renderExistingFiles(files){
    const fl=document.getElementById('filesList'),nf=document.getElementById('noFilesMessage');
    if(!fl)return;
    if(!files||files.length===0){
        if(nf)nf.style.display='block';
        fl.innerHTML='';
        return;
    }
    if(nf)nf.style.display='none';
    fl.innerHTML=files.map(f=>{
        const {label:d,code,friendlyName,isCustom}=formatPackageDisplay(f);
        const codeChip=code?`<span class="pkg-code${isCustom?' is-custom':''}">${escapeHtml(code)}</span>`:'';
        const mb=(f.size/1048576).toFixed(1);
        const mtimeText=f.mtime?formatClock(f.mtime):'-';
        const badge=(f.name===newPackageName)?'<span class="pkg-new">NEW</span>':'';
        const modeText=isCustom?'自定义清单':'版本差集';
        return `<div class="pkg-row">`
            +`<div class="pkg-primary">${codeChip}<div class="pkg-text">`
            +`<div class="pkg-title-line" title="${escapeHtml(f.name)}">${escapeHtml(d)}${badge}</div>`
            +`<div class="pkg-sub-filename" title="${escapeHtml(friendlyName)}">${escapeHtml(friendlyName)}</div>`
            +`</div></div>`
            +`<div class="pkg-cell-mode">${modeText}</div>`
            +`<div class="pkg-cell-size">${mb} MB</div>`
            +`<div class="pkg-cell-time">${escapeHtml(mtimeText)}</div>`
            +`<div class="pkg-actions">`
            +`<button type="button" class="pkg-action-btn" title="复制 curl 下载命令" data-copy-cmd="${escapeHtml(f.name)}">${ICON_COPY} 复制 curl</button>`
            +`<a class="pkg-action-btn" href="/download-existing/${encodeURIComponent(f.name)}" data-download="1">${ICON_DOWNLOAD} 下载</a>`
            +`</div></div>`;
    }).join('');
}

function customTimeLabel(taskId){
    const hit=String(taskId||'').match(/_(\d{12,13})_/);
    if(!hit)return '';
    const raw=hit[1];
    const seconds=raw.length>=13?Number(raw)/1000:Number(raw);
    const label=formatClock(seconds);
    return label&&label!=='-'?` · ${label}`:'';
}

function updateFilesSummary(filesOrCount){
    const files=Array.isArray(filesOrCount)?filesOrCount:[];
    const n=Array.isArray(filesOrCount)?files.length:Number(filesOrCount)||0;
    const totalBytes=files.reduce((sum,f)=>sum+(Number(f.size)||0),0);
    const s=document.getElementById('filesSummary');
    if(s)s.textContent=totalBytes>0?`共 ${n} 个升级包 · ${formatGB(totalBytes)}`:`共 ${n} 个升级包`;
    const hb=document.getElementById('headerPackagesCount');
    if(hb)hb.textContent=n;
}

function filterExistingFiles(){
    const input=document.getElementById('fileSearchInput');
    const q=input?input.value.trim().toLowerCase():'';
    const filtered=(existingFilesData||[]).filter(f=>{
        const info=formatPackageDisplay(f);
        if(currentArtifactFilter!=='all'&&info.channelLabel!==currentArtifactFilter)return false;
        if(!q)return true;
        return f.name.toLowerCase().includes(q)
            ||info.label.toLowerCase().includes(q)
            ||info.code.toLowerCase().includes(q)
            ||info.channelLabel.toLowerCase().includes(q);
    });
    renderExistingFiles(filtered);
}

function checkExistingFileDownload(e,el){
    if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.button>0)return true;
    e.preventDefault();
    window.location.href=el.href;
    return false;
}

/* ================================================================
   V7 IMAGE VALIDATION & UNIFIED CODE EDITOR
   ================================================================ */
const IMAGE_PATH_COMPONENT='[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const IMAGE_PATH_RE=new RegExp(`^${IMAGE_PATH_COMPONENT}(?:/${IMAGE_PATH_COMPONENT})*$`);

function isExternalRegistryImage(value){
    if(typeof value!=='string')return false;
    const colon=value.lastIndexOf(':');
    const name=colon>0?value.slice(0,colon):value;
    const slash=name.indexOf('/');
    if(slash<=0)return false;
    const first=name.slice(0,slash);
    const isRegistry=first.includes('.')||first.includes(':')||first==='localhost';
    if(!isRegistry)return false;
    return first.toLowerCase()!==DEFAULT_REGISTRY_HOST;
}

function isValidImageReference(value){
    if(typeof value!=='string'||/\s|@/.test(value))return false;
    const colon=value.lastIndexOf(':');
    if(colon<1)return false;
    const name=value.slice(0,colon),tag=value.slice(colon+1);
    if(!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag))return false;
    const slash=name.indexOf('/'),first=slash<0?name:name.slice(0,slash);
    const isRegistry=slash>0&&(first.includes('.')||first.includes(':')||first==='localhost');
    let imagePath=name;
    if(isRegistry){
        const parts=first.split(':');
        if(parts.length>2||!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(parts[0]))return false;
        if(parts.length===2&&(!/^[0-9]+$/.test(parts[1])||Number(parts[1])<1||Number(parts[1])>65535))return false;
        imagePath=name.slice(slash+1);
    }
    const fullName=isRegistry?name:`${DEFAULT_REGISTRY_HOST}/dev/${name}`;
    return fullName.length<=255&&IMAGE_PATH_RE.test(imagePath);
}

function parseV7Images(raw){
    const tokens=String(raw||'').split(V7_SPLIT_RE).map(s=>s.trim()).filter(Boolean);
    const valid=[],invalid=[],external=[],seen=new Set();let duplicates=0;
    tokens.forEach(t=>{
        if(!isValidImageReference(t)){invalid.push(t);return}
        if(seen.has(t)){duplicates++;return}
        seen.add(t);
        valid.push(t);
        if(isExternalRegistryImage(t))external.push(t);
    });
    return {valid,invalid,external,duplicates};
}

function updateV7Editor(){
    const ta=document.getElementById('v7ImageList');
    if(!ta)return;
    const raw=ta.value;
    const lines=raw.split('\n');
    const lineCount=Math.max(lines.length,5);

    const gutter=document.getElementById('v7LineNumbers');
    if(gutter){
        const nums=[];
        for(let i=1;i<=lineCount;i++)nums.push(String(i));
        gutter.textContent=nums.join('\n');
        gutter.scrollTop=ta.scrollTop;
    }

    const badgesEl=document.getElementById('v7LineBadges');
    if(badgesEl){
        const seen=new Set();
        badgesEl.innerHTML=lines.map(line=>{
            const trimmed=line.trim();
            if(!trimmed)return '<div class="line-badge-row"></div>';
            const toks=trimmed.split(V7_SPLIT_RE).filter(Boolean);
            let bad=false,ext=false,allDup=true;
            toks.forEach(tok=>{
                if(!isValidImageReference(tok)){bad=true;allDup=false;return}
                if(!seen.has(tok)){seen.add(tok);allDup=false}
                if(isExternalRegistryImage(tok))ext=true;
            });
            if(bad)return '<div class="line-badge-row"><span class="line-badge err">✕ 格式无效</span></div>';
            if(allDup)return '<div class="line-badge-row"><span class="line-badge dup">重复</span></div>';
            if(ext)return '<div class="line-badge-row"><span class="line-badge ext">⚠ 外部仓库</span></div>';
            return '<div class="line-badge-row"><span class="line-badge ok">✓ 默认仓库</span></div>';
        }).join('');
        badgesEl.scrollTop=ta.scrollTop;
    }

    const parsed=parseV7Images(raw);
    const badgeEl=document.getElementById('v7TagCountBadge');
    const clearBtn=document.getElementById('btnClearAllTags');
    const specCount=document.getElementById('v7SpecCount');
    const specSource=document.getElementById('v7SpecSource');
    const preview=document.getElementById('v7Preview');

    if(badgeEl)badgeEl.textContent=`${parsed.valid.length} 个有效镜像`;
    if(clearBtn)clearBtn.style.display=raw.trim()?'inline-flex':'none';
    if(specCount)specCount.textContent=`${parsed.valid.length} 个（去重 ${parsed.duplicates} · 异常 ${parsed.invalid.length}）`;
    if(specSource){
        if(parsed.external.length>0){
            specSource.textContent=`含 ${parsed.external.length} 个外部仓库（入队前可能拦截）`;
            specSource.classList.add('warn');
        }else{
            specSource.textContent='默认内网仓库';
            specSource.classList.remove('warn');
        }
    }
    if(preview){
        preview.classList.toggle('has-error',parsed.invalid.length>0);
        if(parsed.invalid.length>0){
            const shown=parsed.invalid.slice(0,2).join('、')+(parsed.invalid.length>2?' 等':'');
            preview.textContent=`${parsed.invalid.length} 项格式无效：${shown}（需符合 name:tag）`;
        }else if(parsed.external.length>0){
            preview.textContent=`检测到 ${parsed.external.length} 个非默认仓库镜像，若无外部仓库放行策略将在提交时被拦截`;
        }else{
            preview.textContent='默认仓库 hub.deepflow.yunshan.net/dev/';
        }
    }
    checkBuildBtnStatus();
}

function updateV7Preview(){updateV7Editor()}

function formatAndDedupeV7(){
    const ta=document.getElementById('v7ImageList');
    if(!ta)return;
    const tokens=String(ta.value||'').split(V7_SPLIT_RE).map(s=>s.trim()).filter(Boolean);
    const unique=[];
    tokens.forEach(t=>{if(!unique.includes(t))unique.push(t)});
    const removed=tokens.length-unique.length;
    ta.value=unique.join('\n');
    updateV7Editor();
    showToast(removed>0?`已整理为 ${unique.length} 行，去除 ${removed} 项重复`:`已整理为 ${unique.length} 行`,'success');
}

function renderV7RecentPresets(){
    const wrap=document.getElementById('v7RecentPresets');
    if(!wrap)return;
    const customs=lastRecentTasks.filter(t=>(t.mode==='custom'||t.task_type==='v7')&&t.task_id).slice(0,3);
    if(!customs.length){
        wrap.innerHTML='<div class="match-empty">暂无历史自定义构建记录，构建后将自动保留便于复用</div>';
        return;
    }
    wrap.innerHTML=customs.map(t=>{
        const count=Number(t.image_count)||0;
        const when=formatClock(t.updated_at||t.created_at);
        const names=Array.isArray(t.images)&&t.images.length
            ? t.images.slice(0,2).map(x=>String(x).split(':')[0]).join(', ')+(t.images.length>2?'…':'')
            : `#${shortTaskId(t.task_id)}`;
        return `<div class="preset-item">`
            +`<div class="preset-meta"><strong>${count} 个镜像</strong> · ${escapeHtml(names)} · ${escapeHtml(when)}</div>`
            +`<button type="button" class="btn-ghost" data-load-preset="${escapeHtml(t.task_id)}">回填清单</button>`
            +`</div>`;
    }).join('');
}

async function loadV7PresetFromTask(taskId){
    if(!taskId)return;
    try{
        const {response:r,data:d}=await fetchJsonWithTimeout(`/task-status/${encodeURIComponent(taskId)}`,{cache:'no-store'});
        if(!r.ok||!d.success||!d.status)throw new Error(d.message||'任务记录已过期');
        const images=Array.isArray(d.status.images)?d.status.images:[];
        if(!images.length)throw new Error('该任务未记录镜像清单');
        applyV7Images(images);
        showToast(`已回填 ${images.length} 个历史镜像`,'success');
    }catch(err){
        showToast(err.message||'回填失败','error');
    }
}

/* ================================================================
   EVENT LISTENERS
   ================================================================ */
function initEventListeners(){
    // Sidebar navigation
    document.querySelectorAll('.sidebar-nav .nav-item').forEach(btn=>{
        btn.addEventListener('click',()=>setActiveView(btn.dataset.view));
    });
    const sidebarRunCard=document.getElementById('sidebarRunningCard');
    if(sidebarRunCard){
        sidebarRunCard.addEventListener('click',()=>{
            const tid=sidebarRunCard.dataset.taskId;
            if(tid)viewTaskFromOverview(tid);
            else setActiveView('runs');
        });
    }

    // Flattened source selector bar
    const channelPills=document.getElementById('channelPills');
    if(channelPills){
        channelPills.addEventListener('click',e=>{
            const btn=e.target.closest('[data-channel]');
            if(btn)selectChannel(btn.dataset.channel);
        });
    }
    const btnCustom=document.getElementById('btnCustomMode');
    if(btnCustom){
        btnCustom.addEventListener('click',()=>{
            if(isBuilding)return;
            setMode('v7');
        });
    }

    // Compatibility hidden listeners
    document.getElementById('modeToggle').addEventListener('change',handleModeChange);
    const channelSelect=document.getElementById('channelSelect');
    if(channelSelect)channelSelect.addEventListener('change',handleChannelChange);

    // Version range shortcuts
    const btnLatest=document.getElementById('btnSelectLatestTarget');
    if(btnLatest)btnLatest.addEventListener('click',selectLatestTarget);

    const quickBar=document.getElementById('v6QuickBar');
    if(quickBar){
        quickBar.addEventListener('click',e=>{
            const pairBtn=e.target.closest('[data-quick-cur]');
            if(pairBtn){
                selectVersionsByValue(pairBtn.dataset.quickCur,pairBtn.dataset.quickTgt);
            }
        });
    }

    // V6 Match card download / copy delegation
    const v6MatchBody=document.getElementById('v6MatchBody');
    if(v6MatchBody){
        v6MatchBody.addEventListener('click',e=>{
            const link=e.target.closest('[data-download]');
            if(link){checkExistingFileDownload(e,link);return}
            const copyBtn=e.target.closest('[data-copy-cmd]');
            if(copyBtn){e.preventDefault();copyCurlCommand(copyBtn.dataset.copyCmd)}
        });
    }

    // Build forms
    document.getElementById('buildForm').addEventListener('submit',startBuildProcess);
    document.getElementById('v7BuildBtn').addEventListener('click',startBuildProcess);

    // V7 Unified Editor
    const v7Ta=document.getElementById('v7ImageList');
    if(v7Ta){
        v7Ta.addEventListener('input',updateV7Editor);
        v7Ta.addEventListener('scroll',()=>{
            const g=document.getElementById('v7LineNumbers');
            const b=document.getElementById('v7LineBadges');
            if(g)g.scrollTop=v7Ta.scrollTop;
            if(b)b.scrollTop=v7Ta.scrollTop;
        });
    }
    const btnFillSample=document.getElementById('btnFillSampleV7');
    if(btnFillSample){
        btnFillSample.addEventListener('click',()=>{
            applyV7Images(['deepflow-server:v7.1.9102','deepflow-agent:v7.1.9088','pcap:v7.1.220','deepflow-ctl:v7.1.9091']);
        });
    }
    const btnFormat=document.getElementById('btnFormatV7');
    if(btnFormat)btnFormat.addEventListener('click',formatAndDedupeV7);
    const btnClearAll=document.getElementById('btnClearAllTags');
    if(btnClearAll)btnClearAll.addEventListener('click',()=>{applyV7Images([])});

    const v7Presets=document.getElementById('v7RecentPresets');
    if(v7Presets){
        v7Presets.addEventListener('click',e=>{
            const btn=e.target.closest('[data-load-preset]');
            if(btn)loadV7PresetFromTask(btn.dataset.loadPreset);
        });
    }

    // Runs view & terminal controls
    document.getElementById('btnRefreshOverview').addEventListener('click',refreshTaskOverview);
    document.getElementById('activeTaskList').addEventListener('click',handleActiveTaskClick);
    document.getElementById('recentTaskList').addEventListener('click',handleRecentTaskClick);
    document.getElementById('btnCancelBuild').addEventListener('click',handleCancelBuild);
    document.getElementById('btnDownloadPackage').addEventListener('click',e=>checkExistingFileDownload(e,e.currentTarget));
    const btnRetryInspector=document.getElementById('btnRetryInspector');
    if(btnRetryInspector){
        btnRetryInspector.addEventListener('click',()=>{
            if(btnRetryInspector.dataset.taskId)retryTaskFromOverview(btnRetryInspector.dataset.taskId);
        });
    }
    const btnCopyLog=document.getElementById('btnCopyLog');
    if(btnCopyLog)btnCopyLog.addEventListener('click',copyLogsToClipboard);
    const btnClearLog=document.getElementById('btnClearLog');
    if(btnClearLog)btnClearLog.addEventListener('click',clearLogScreen);

    const logFilters=document.getElementById('logFilters');
    if(logFilters){
        logFilters.addEventListener('click',e=>{
            const btn=e.target.closest('[data-level]');
            if(btn)setLogFilter(btn.dataset.level);
        });
    }
    const chkFollow=document.getElementById('chkAutoFollow');
    if(chkFollow){
        chkFollow.addEventListener('change',()=>{autoFollowLog=chkFollow.checked});
    }

    // Artifacts repository
    const btnRefreshArtifacts=document.getElementById('btnRefreshArtifacts');
    if(btnRefreshArtifacts)btnRefreshArtifacts.addEventListener('click',fetchExistingFiles);
    const filterTabs=document.getElementById('artifactFilterTabs');
    if(filterTabs){
        filterTabs.addEventListener('click',e=>{
            const btn=e.target.closest('[data-filter]');
            if(!btn)return;
            currentArtifactFilter=btn.dataset.filter;
            renderArtifactFilterTabs();
            filterExistingFiles();
        });
    }
    document.getElementById('fileSearchInput').addEventListener('input',debounce(filterExistingFiles,180));
    const filesList=document.getElementById('filesList');
    if(filesList){
        filesList.addEventListener('click',e=>{
            const link=e.target.closest('[data-download]');
            if(link){checkExistingFileDownload(e,link);return}
            const btn=e.target.closest('[data-copy-cmd]');
            if(btn){e.preventDefault();copyCurlCommand(btn.dataset.copyCmd)}
        });
    }

    updateV7Editor();
}
