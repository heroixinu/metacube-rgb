/* MetaCube Control Center - no third-party dependencies, no external requests. */
'use strict';
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const labels = {breath:'呼吸',steady:'常亮',spin:'旋转',off:'关闭'};
const oemNames = {system_mode:'主机性能模式',button_brightness:'按键灯亮度',fans_rpm:'CPU / GPU 风扇',gpu_mode:'GPU 模式',fn_lock:'Fn Lock',touchpad_lock:'触摸板锁定',keyboard_mode:'键盘 RGB 模式',keyboard_brightness:'键盘 RGB 亮度',ac_type:'供电接口',cpu_temperature_raw:'原厂温度读数'};
const oemCmds = {system_mode:'0x08',button_brightness:'0x19',fans_rpm:'0x14',gpu_mode:'0x07',fn_lock:'0x05',touchpad_lock:'0x09',keyboard_mode:'0x10',keyboard_brightness:'0x12',ac_type:'0x13',cpu_temperature_raw:'0x16'};
const THERMAL_COLORS = ['#ff8b52','#52d8eb','#46dba5','#a78bfa','#f5b952','#f472b6','#60a5fa','#34d399','#fb7185','#c084fc','#2dd4bf','#facc15'];
const THERMAL_REFS = {
  all:{name:'综合硬件参考',idealMin:30,idealMax:55,warn:75},
  core:{name:'CPU / 核显核心',idealMin:35,idealMax:65,warn:85},
  storage:{name:'NVMe 固态硬盘',idealMin:30,idealMax:55,warn:70},
  memory:{name:'DDR5 内存模块',idealMin:30,idealMax:50,warn:65},
  network:{name:'有线网卡 PHY',idealMin:35,idealMax:60,warn:75},
  other:{name:'其他硬件参考',idealMin:30,idealMax:55,warn:75},
};
const M = {
  token:sessionStorage.getItem('metacube-token')||'',
  live:null,draft:null,dirty:false,templates:[],presets:Array(5).fill(null),
  tab:'dashboard',oem:null,settings:null,history:[],busy:false,online:false,demo:false,
  baselineRaw:null,undoAvailable:false,presetView:'system',events:[],
  thermal:{startedAt:null,paused:false,timestamps:[],sensors:{},order:[],selected:new Set(),initialized:false,refMode:'auto',fixedY:false,hoverIdx:null,highlightId:null,filter:'all',maxPoints:360},
};
function advancedRgbLocked(){return Boolean(M.live&&!M.live.speed_customization_enabled);}
function draftRequiresExperimental(s){return Boolean(s&&s.speed!==2);}
function editingDraft(state){
  const draft=cleanLighting(state);
  // Keep the actual firmware value when it is within the OEM 0..10 range.
  // Old out-of-range firmware values are staged as 2, never auto-written.
  if(!Number.isInteger(draft.speed)||draft.speed<0||draft.speed>10||advancedRgbLocked())draft.speed=2;
  return draft;
}

async function api(path, method='GET', payload=null){
  const headers={'Authorization':`Bearer ${M.token}`};
  if(method!=='GET') headers['Content-Type']='application/json';
  const opts={method,headers,cache:'no-store'};
  if(method!=='GET') opts.body=JSON.stringify(payload);
  const resp=await fetch(path,opts);
  let data;
  try{ data=await resp.json(); }catch{ throw new Error(`服务器返回异常 (${resp.status})`); }
  if(resp.status===401){ showLogin('令牌无效，请重新登录'); throw new Error('访问令牌无效'); }
  if(!resp.ok) throw new Error(data.error||`请求失败 (${resp.status})`);
  return data;
}
function showLogin(error=''){$('#loginError').textContent=error;const dialog=$('#loginDialog'); if(!dialog.open)dialog.showModal();}
function hideLogin(){if($('#loginDialog').open)$('#loginDialog').close();}
let toastTimer;
function toast(message, isError=false){const el=$('#toast');el.textContent=message;el.classList.toggle('error',isError);el.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('visible'),4400);}
async function copyText(text, okMsg='已复制到剪贴板'){
  try{
    if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);toast(okMsg);return;}
  }catch(_){}
  const area=document.createElement('textarea');area.value=text;area.style.position='fixed';area.style.opacity='0';
  document.body.append(area);area.select();
  try{document.execCommand('copy');toast(okMsg);}catch(_){toast('复制失败，请手动选中复制',true);}
  area.remove();
}
function fmtSize(bytes){if(bytes===null||bytes===undefined)return '—';const unit=bytes>=2**30?'GB':'MB';return (bytes/(unit==='GB'?2**30:2**20)).toFixed(1)+' '+unit;}
function setRangeFill(el){
  if(!el)return;
  const min=Number(el.min||0), max=Number(el.max||100), val=Number(el.value||0);
  const pct=max>min?Math.max(0,Math.min(100,((val-min)/(max-min))*100)):0;
  el.style.setProperty('--slider-pct',pct.toFixed(1)+'%');
}
function updateAllRangeFills(){$$('input[type="range"]').forEach(setRangeFill);}
function setDot(ok){
  M.online=ok;$('#deviceDot').classList.toggle('online',ok);$('#deviceStatus').textContent=ok?'WMI 已连接':'硬件未连接';
  $('#dashConnection').textContent=ok?'已连接':'连接断开';
  $('#dashLinkState').textContent=ok?'已连接':'离线';
  $('#dashWmiStatus').textContent=ok?'已连接':'未连接';
}
function logActivity(description){
  M.events.unshift({at:new Date(),description});M.events=M.events.slice(0,6);
  const list=$('#dashboardEvents');list.replaceChildren();
  for(const event of M.events){
    const row=document.createElement('li');
    const bullet=document.createElement('span');bullet.className='event-bullet';
    const msg=document.createElement('span');msg.textContent=event.description;
    const time=document.createElement('time');time.textContent=event.at.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    row.append(bullet,msg,time);list.append(row);
  }
}
function lightingMatches(a,b){
  if(!a||!b)return false;
  return a.mode===b.mode && a.brightness===b.brightness && a.speed===b.speed &&
    a.direction===b.direction && a.cycle===b.cycle && a.transition===b.transition &&
    a.colors?.length===b.colors?.length && a.colors.every((c,i)=>c===b.colors[i]);
}
function draftDiffSummary(){
  if(!M.draft||!M.live)return [];
  const changes=[];
  if(M.draft.mode!==M.live.mode)changes.push('模式');
  if(M.draft.brightness!==M.live.brightness)changes.push('亮度');
  if(M.draft.speed!==M.live.speed)changes.push('速度');
  if(M.draft.direction!==M.live.direction)changes.push('方向');
  if(M.draft.cycle!==M.live.cycle)changes.push('循环');
  if(Boolean(M.draft.transition)!==Boolean(M.live.transition))changes.push('渐变');
  if(JSON.stringify(M.draft.colors)!==JSON.stringify(M.live.colors))changes.push('配色');
  return changes;
}
function setSideRing(state){
  const el=$('#sideDeviceRing');if(!el||!state)return;
  const palette=state.mode==='off'?'conic-gradient(from -90deg, #1d2432 0deg 360deg)':ringGradientFor(state.colors,Boolean(state.transition));
  const intensity=state.mode==='off'?0.28:Math.max(0.35,Math.min(1,state.brightness/255));
  el.style.setProperty('--ring-palette',palette);
  el.style.setProperty('--ring-intensity',String(intensity));
}
function setDashboardRing(state){
  const ring=$('#dashboardRing'),stage=$('#dashboardRingStage');
  if(!ring||!stage||!state)return;
  const intensity=Math.max(0,Math.min(1,state.brightness/255));
  const speed=Number.isFinite(Number(state.speed))?Number(state.speed):2;
  stage.dataset.mode=state.mode;
  ring.style.setProperty('--ring-palette',ringGradientFor(state.colors,Boolean(state.transition)));
  ring.style.setProperty('--ring-intensity',String(intensity));
  ring.style.setProperty('--ring-period',`${(1+((10-Math.max(0,Math.min(10,speed)))/10)*7).toFixed(2)}s`);
  ring.style.setProperty('--ring-direction',state.direction===1?'reverse':'normal');
  ring.setAttribute('aria-label',`${labels[state.mode]||'未知'} · ${state.colors.length} 色 RGB 圆环`);
}
function renderDashboardPalette(){
  const strip=$('#dashPaletteStrip');
  const wbStrip=$('#paletteGradientStrip');
  const grad=M.draft?gradientFor(M.draft.colors,Boolean(M.draft.transition)):'#1a2333';
  if(strip)strip.style.background=grad;
  if(wbStrip)wbStrip.style.background=grad;
  const list=$('#dashPaletteList');list.replaceChildren();
  if(!M.draft)return;
  M.draft.colors.forEach((color,i)=>{
    const item=document.createElement('button');item.type='button';item.className='dashboard-color-item';
    item.title=`点击复制 #${color}`;
    const swatch=document.createElement('span');swatch.className='dashboard-color-swatch';swatch.style.background='#'+color;
    const name=document.createElement('small');name.textContent=`C${i+1}`;
    const hex=document.createElement('b');hex.textContent=color;
    item.append(swatch,name,hex);
    item.addEventListener('click',()=>copyText('#'+color,`已复制颜色 #${color}`));
    list.append(item);
  });
}
function renderDashboardPresets(){
  const root=$('#dashboardPresetCards');root.replaceChildren();
  $$('[data-dashboard-presets]').forEach(button=>button.classList.toggle('active',button.dataset.dashboardPresets===M.presetView));
  const systems=M.presetView==='system';
  const items=systems?M.templates:M.presets.map((preset,i)=>preset?{...preset,slot:i+1}:null);
  if(!items.length||items.every(x=>!x)){
    const empty=document.createElement('div');empty.className='dashboard-presets-empty';empty.textContent=systems?'系统模板暂不可用':'暂无已保存的用户预设，可在光效工作室保存';root.append(empty);return;
  }
  for(let i=0;i<items.length;i++){
    const item=items[i];if(!item)continue;
    const lighting=item.lighting;
    const card=document.createElement('button');card.type='button';card.className='dashboard-preset-tile';
    if(lightingMatches(M.draft,lighting))card.classList.add('active');
    const ring=document.createElement('span');ring.className='system-template-ring';ring.style.setProperty('--template-palette',ringGradientFor(lighting.colors,Boolean(lighting.transition)));
    const title=document.createElement('strong');title.textContent=item.name||`用户预设 ${i+1}`;
    const meta=document.createElement('small');meta.textContent=`${labels[lighting.mode]||'光效'} · ${lighting.colors.length} 色`;
    card.append(ring,title,meta);
    card.title='点击预览到草稿，不会写入硬件';
    card.addEventListener('click',()=>{
      M.draft=editingDraft(lighting);M.dirty=M.live? !lightingMatches(M.draft,M.live):true;
      createColorEditor();refreshDraft();
      toast(`已预览「${item.name||`预设 ${i+1}`}」，点击应用到设备后生效`);
    });
    root.append(card);
  }
}

function selectTab(name){
  if(!['dashboard','lighting','system','thermal','diagnostics','settings'].includes(name))return;
  M.tab=name;
  $$('.nav-item').forEach(btn=>btn.classList.toggle('selected',btn.dataset.view===name));
  $$('.view').forEach(el=>el.classList.toggle('active',el.id==='view-'+name));
  $('#pageBreadcrumb').textContent={dashboard:'控制总览',lighting:'RGB 光效',system:'性能与散热',thermal:'温度监控',diagnostics:'硬件诊断',settings:'系统配置'}[name];
  if(name==='system'){loadSystem();loadOemBasic();loadProfileStatus();loadFans();}
  if(name==='thermal'){requestAnimationFrame(()=>renderThermalView());loadSystem();}
  if(name==='dashboard'){loadSystem();loadProfileStatus();loadFans();}
  if(name==='settings'){loadSettings();loadHistory();}
}
function validateColor(candidate){return /^[A-Fa-f0-9]{6}$/.test(candidate)?candidate.toUpperCase():null;}
function rgbToHsv(hex){
  const rgb=[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255);
  const [r,g,b]=rgb, max=Math.max(...rgb), min=Math.min(...rgb), d=max-min;
  let h=0;
  if(d){
    if(max===r)h=((g-b)/d)%6;
    else if(max===g)h=(b-r)/d+2;
    else h=(r-g)/d+4;
    h=((h*60)%360+360)%360;
  }
  const sat=max===0?0:d/max;
  return [Math.round(h),Math.round(sat*100),Math.round(max*100)];
}
function hsvToRgb(h,s,v){
  s/=100;v/=100;
  const c=v*s, x=c*(1-Math.abs((h/60)%2-1)),m=v-c;
  let rgb;
  if(h<60)rgb=[c,x,0];else if(h<120)rgb=[x,c,0];
  else if(h<180)rgb=[0,c,x];else if(h<240)rgb=[0,x,c];
  else if(h<300)rgb=[x,0,c];else rgb=[c,0,x];
  return rgb.map(n=>Math.round((n+m)*255).toString(16).padStart(2,'0').toUpperCase()).join('');
}
function gradientFor(colors, smooth=true){
  const hex=colors.length?colors:['20232C'];
  if(hex.length===1)return '#'+hex[0];
  if(smooth)return `linear-gradient(90deg,${hex.map(x=>'#'+x).join(',')})`;
  return `linear-gradient(90deg,${hex.map((x,i)=>`#${x} ${100*i/hex.length}% ${100*(i+1)/hex.length}%`).join(',')})`;
}
function ringGradientFor(colors, smooth=true){
  const palette=colors?.length?colors:['000000'];
  if(palette.length===1)return `conic-gradient(from -90deg, #${palette[0]} 0deg 360deg)`;
  const step=360/palette.length;
  if(smooth){
    const stops=palette.map((hex,i)=>`#${hex} ${(i*step).toFixed(3)}deg`);
    stops.push(`#${palette[0]} 360deg`);
    return `conic-gradient(from -90deg, ${stops.join(', ')})`;
  }
  return `conic-gradient(from -90deg, ${palette.map((hex,i)=>
    `#${hex} ${(i*step).toFixed(3)}deg ${((i+1)*step).toFixed(3)}deg`).join(', ')})`;
}
function applyHeroColor(state){
  if(!state)return;
  document.documentElement.style.setProperty('--glow','#'+(state.colors?.[0]||'50DCFA'));
}
function previewLighting(state){
  const colors=state.colors?.length?state.colors:['000000'];
  const ring=$('#previewRing');
  const stage=$('#previewStage');
  const intensity=Math.max(0,Math.min(1,state.brightness/255));
  const speed=Number.isFinite(Number(state.speed))?Number(state.speed):2;
  stage.dataset.mode=state.mode;
  ring.style.setProperty('--ring-palette',ringGradientFor(colors,Boolean(state.transition)));
  ring.style.setProperty('--ring-intensity',String(intensity));
  ring.style.setProperty('--ring-period',`${(1+((10-Math.max(0,Math.min(10,speed)))/10)*7).toFixed(2)}s`);
  ring.style.setProperty('--ring-direction',state.direction===1?'reverse':'normal');
  document.documentElement.style.setProperty('--led','#'+colors[0]);
  ring.setAttribute('aria-label',`${labels[state.mode]||'未知'} · ${colors.length} 色 · 亮度 ${state.brightness}/255`);
}
function cleanLighting(state){
  return {mode:state.mode, colors:[...state.colors],brightness:state.brightness,
    speed:state.speed,direction:state.direction,cycle:state.cycle,transition:state.transition};
}
function discardDraft(){
  if(!M.live)return;
  M.draft=editingDraft(M.live);
  M.baselineRaw=M.live.raw;
  M.dirty=M.draft.speed!==M.live.speed;
  createColorEditor();refreshDraft();
}
function refreshDraft(){
  if(!M.draft)return;
  $$('.mode-tile').forEach(el=>el.classList.toggle('active',el.dataset.mode===M.draft.mode));
  for(const key of ['speed','cycle']){
    $(`#${key}Input`).value=M.draft[key];
    $(`#${key}Value`).textContent=key==='cycle'?`${M.draft[key]} / 11`:`${M.draft[key]} / 10`;
  }
  const level=M.draft.brightness===0?0:Math.min(10,Math.ceil(M.draft.brightness/26));
  $('#brightnessInput').value=level;
  $('#brightnessValue').textContent=`${level}/10 · 实际 ${M.draft.brightness}/255`;
  $('#transitionInput').checked=Boolean(M.draft.transition);
  $$('[data-direction]').forEach(el=>el.classList.toggle('active',Number(el.dataset.direction)===M.draft.direction));
  $('#previewModeText').textContent=(labels[M.draft.mode]||'未知')+'模式';
  $('#previewSummaryMode').textContent=labels[M.draft.mode]||'未知';
  $('#previewSummaryCount').textContent=M.draft.colors.length+' 色';
  $('#previewSummaryBrightness').textContent=Math.round(M.draft.brightness/255*100)+'%';
  $('#previewSummarySpeed').textContent=String(M.draft.speed)+' / 10';
  $('#previewColorText').textContent='#'+(M.draft.colors?.[0]||'000000') + (M.draft.colors.length>1?` +${M.draft.colors.length-1}`:'');
  const conflict=M.dirty && M.live?.raw!==M.baselineRaw;
  const locked=advancedRgbLocked();
  const unsafeDraft=locked&&draftRequiresExperimental(M.draft);
  const diffCols=draftDiffSummary();
  const diffLabel=diffCols.length?`待写入改动：${diffCols.join(' · ')}`:'存在尚未写入固件的改动';
  $('#rgbSafetyNotice').hidden=!(locked || M.draft.speed!==2);
  $('#rgbSafetyNotice').textContent=locked ? '管理员已锁定自定义速度；仅允许速度 2。' : '原厂速度范围 0–10；仅速度 2 已实机验证。其他档位可能导致灯光停止输出，必要时需完整断电恢复。';
  $('#speedInput').disabled=locked;
  const hint=conflict?'设备已被其他操作修改，请放弃草稿后重新编辑':
    (unsafeDraft?'当前速度不是 2，默认锁定自定义速度；请恢复为速度 2 后再应用':
    (M.dirty?diffLabel:'当前草稿与设备同步'));
  $('#unsavedHint').textContent=M.dirty&&!conflict&&!unsafeDraft?'存在未应用改动 · 点击上方按钮写入主板':hint;
  $('#unsavedHint').classList.toggle('dirty',M.dirty || conflict);
  $('#draftStateLabel').textContent=hint;
  $('#draftStateLabel').classList.toggle('dirty',Boolean(M.dirty&&!conflict));
  $('#draftStateLabel').classList.toggle('conflict',Boolean(conflict));
  $('#applyLightingButton').disabled=!M.online||!M.live?.writable||M.busy||!M.dirty||conflict||unsafeDraft;
  $('#undoLightingButton').disabled=!M.online||!M.live?.writable||M.busy||!M.undoAvailable||M.dirty;
  $('#discardDraftButton').disabled=!M.dirty||M.busy;
  $('#inspectPacketButton').disabled=!M.online||M.busy||conflict;
  $('#addColorButton').disabled=M.draft.colors.length>=6||M.busy;
  if($('#reverseColorsButton'))$('#reverseColorsButton').disabled=M.draft.colors.length<2||M.busy;
  previewLighting(M.draft);
  setDashboardRing(M.draft);
  setSideRing(M.draft);
  renderDashboardPalette();
  const levelLabel=M.draft.brightness===0?0:Math.min(10,Math.ceil(M.draft.brightness/26));
  $('#dashBrightnessInput').value=levelLabel;
  $('#dashBrightnessValue').textContent=`${levelLabel}/10`;
  $('#dashSpeedLabel').textContent=M.live?.speed_customization_enabled?`${M.draft.speed} / 10 · 可调整`:`${M.draft.speed} / 10 · 管理员锁定`;
  $('#dashCycleLabel').textContent=`${M.draft.cycle} / 11`;
  $('#dashTransitionInput').checked=Boolean(M.draft.transition);
  $('#dashPaletteCount').textContent=`${M.draft.colors.length} 色`;
  $('#heroColors').textContent=`${M.draft.colors.length} 色`;
  $('#dashModeSummary').textContent=(labels[M.draft.mode]||M.draft.mode)+'模式';
  $('#dashboardDraftText').textContent=conflict?'设备状态已变更 · 请放弃草稿':unsafeDraft?'速度配置已锁定':M.dirty?`待应用 (${diffCols.length||'已修改'})`:'已同步';
  $('#dashboardDraftText').classList.toggle('pending',M.dirty||conflict);
  $('#dashboardApplyButton').disabled=$('#applyLightingButton').disabled;
  if($('#dashboardDiscardButton'))$('#dashboardDiscardButton').hidden=!(M.dirty||conflict)||M.busy;
  $('#dashBrightnessInput').disabled=!M.online||M.busy;
  $('#dashTransitionInput').disabled=!M.online||M.busy;
  if($('#dashCycleNextButton'))$('#dashCycleNextButton').disabled=!M.online||M.busy;
  updateAllRangeFills();
  renderDashboardPresets();
  renderSystemTemplates();
}
function createColorEditor(){
  const list=$('#colorEditor');list.replaceChildren();
  if(!M.draft)return;
  M.draft.colors.forEach((hex,index)=>{
    const card=document.createElement('div');card.className='color-stop-card';
    const row=document.createElement('div');row.className='color-row';
    const pick=document.createElement('input');pick.type='color';pick.value='#'+hex;pick.setAttribute('aria-label',`颜色 ${index+1}`);
    const code=document.createElement('input');code.type='text';code.value=hex;code.maxLength=7;code.autocomplete='off';code.spellcheck=false;
    code.setAttribute('aria-label',`颜色 ${index+1} 十六进制`);
    const label=document.createElement('span');label.className='color-label';label.textContent=`颜色 ${index+1}`;
    const spacer=document.createElement('span');spacer.className='spacer';
    const up=document.createElement('button');up.type='button';up.className='icon-button';up.textContent='↑';up.title='前移颜色';up.disabled=index===0;
    const down=document.createElement('button');down.type='button';down.className='icon-button';down.textContent='↓';down.title='后移颜色';down.disabled=index===M.draft.colors.length-1;
    const remove=document.createElement('button');remove.type='button';remove.className='icon-button';remove.textContent='×';remove.title='移除颜色';remove.disabled=M.draft.colors.length===1;
    const move=(shift)=>{const next=index+shift;[M.draft.colors[index],M.draft.colors[next]]=[M.draft.colors[next],M.draft.colors[index]];M.dirty=true;createColorEditor();refreshDraft();};
    up.addEventListener('click',()=>move(-1));down.addEventListener('click',()=>move(1));
    remove.addEventListener('click',()=>{M.draft.colors.splice(index,1);M.dirty=true;createColorEditor();refreshDraft();});
    row.append(pick,label,code,spacer,up,down,remove);

    const details=document.createElement('details');details.className='hsv-panel';
    const summary=document.createElement('summary');summary.textContent=`颜色 ${index+1} · RGB / HSV 数值微调`;
    details.append(summary);
    const cols=document.createElement('div');cols.className='hsv-columns';
    const groups={};
    function updateColor(newHex, source){
      M.draft.colors[index]=newHex;
      pick.value='#'+newHex;
      code.value=newHex;
      const rgb=[0,2,4].map(i=>parseInt(newHex.slice(i,i+2),16));
      const hsv=rgbToHsv(newHex);
      for(const kind of ['rgb','hsv']){
        if(kind===source)continue;
        groups[kind].forEach((pair,i)=>{pair.range.value=(kind==='rgb'?rgb:hsv)[i];pair.number.value=pair.range.value;setRangeFill(pair.range);});
      }
      M.dirty=true;refreshDraft();
    }
    for(const [kind,names,limits,values] of [
      ['rgb',['R 红','G 绿','B 蓝'],[255,255,255],[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16))],
      ['hsv',['H 色相','S 饱和度','V 明度'],[360,100,100],rgbToHsv(hex)]]){
      const col=document.createElement('div');
      const title=document.createElement('div');title.className='color-channel-title';title.textContent=kind.toUpperCase()+' 数值编辑';col.append(title);
      groups[kind]=[];
      names.forEach((name,channel)=>{
        const group=document.createElement('div');group.className='hsv-channel';
        const labelEl=document.createElement('label');labelEl.textContent=name;
        const range=document.createElement('input');range.type='range';range.min='0';range.max=String(limits[channel]);range.step='1';range.value=values[channel];
        range.setAttribute('aria-label',`颜色 ${index+1} ${name} 滑块`);
        setRangeFill(range);
        const num=document.createElement('input');num.type='number';num.min='0';num.max=String(limits[channel]);num.step='1';num.value=values[channel];
        num.setAttribute('aria-label',`颜色 ${index+1} ${name} 数值`);
        groups[kind].push({range,number:num});
        const process=(newValue)=>{
          const n=Number(newValue);
          if(!Number.isInteger(n)||n<0||n>limits[channel]){
            toast(`${name} 只能输入 0–${limits[channel]} 的整数`,true);num.value=range.value;return;
          }
          range.value=String(n);num.value=String(n);setRangeFill(range);
          const channelVals=groups[kind].map(x=>Number(x.range.value));
          const newHex=kind==='rgb'?channelVals.map(x=>x.toString(16).padStart(2,'0').toUpperCase()).join(''):hsvToRgb(...channelVals);
          updateColor(newHex,kind);
        };
        range.addEventListener('input',()=>process(range.value));
        num.addEventListener('change',()=>process(num.value));
        group.append(labelEl,range,num);col.append(group);
      });
      cols.append(col);
    }
    details.append(cols);
    pick.addEventListener('input',()=>updateColor(pick.value.slice(1).toUpperCase(),null));
    code.addEventListener('change',()=>{
      const c=validateColor(code.value.replace(/^#/,''));
      if(!c){toast('请输入 6 位 RGB 十六进制颜色',true);code.value=M.draft.colors[index];return;}
      updateColor(c,null);
    });
    card.append(row,details);
    list.append(card);
  });
}

function displayStatus(state){
  M.live=state;setDot(true);
  applyHeroColor(state);
  if(!M.dirty){
    M.draft=editingDraft(state);
    M.baselineRaw=state.raw;
    M.dirty=M.draft.speed!==state.speed;
    createColorEditor();
  }
  refreshDraft();
  $('#heroMode').textContent=labels[state.mode]||state.mode;
  $('#heroBrightness').textContent=Math.round(state.brightness/255*100)+'%';
  $('#heroColors').textContent=String(state.color_count)+' 色';
  $('#dashBrightnessBar').style.width=(state.brightness/255*100).toFixed(1)+'%';
  $('#dashUpdated').textContent='同步 '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  $('#platformBadge').textContent=state.platform_writable?'控制可用':M.demo?'演示只读':'固件只读';
  $('#platformBadge').classList.toggle('unlocked',state.platform_writable);
  $$('[data-button-level]').forEach(btn=>btn.disabled=!state.platform_writable);
  if(!state.platform_writable)$$('[data-profile]').forEach(btn=>btn.disabled=true);
}
async function loadStatus(){
  try{const data=await api('/api/status');hideLogin();M.demo=Boolean(data.demo);M.undoAvailable=Boolean(data.undo_available);displayStatus(data.lighting);if(data.demo){$('#versionChip').textContent='v'+data.version+' · DEMO';}else{$('#versionChip').textContent='v'+data.version;}$('#dashWebVersion').textContent='v'+data.version;}
  catch(e){setDot(false);if(M.draft)refreshDraft();if(M.token && !$('#loginDialog').open)toast(e.message,true);}
}
function renderPresets(){
  const list=$('#presetList');list.replaceChildren();
  M.presets.forEach((item,i)=>{
    const slot=i+1;
    const el=document.createElement('div');el.className='preset-item';
    if(item && lightingMatches(M.draft,item.lighting))el.classList.add('active');
    const summary=document.createElement('div');summary.className='preset-summary';
    if(item?.lighting?.colors?.length){
      const ring=document.createElement('i');ring.className='system-template-ring mini';
      ring.style.setProperty('--template-palette',ringGradientFor(item.lighting.colors,Boolean(item.lighting.transition)));
      summary.append(ring);
    }else{
      const dot=document.createElement('i');dot.className='preset-dot';summary.append(dot);
    }
    const title=document.createElement('div');title.className='preset-text';
    const strong=document.createElement('strong');strong.textContent=item?.name||`空预设 ${slot}`;
    const sub=document.createElement('small');sub.textContent=item?`${labels[item.lighting.mode]||'光效'} · ${item.lighting.colors.length} 色 · 亮度 ${Math.round(item.lighting.brightness/255*100)}%`:'尚未保存';
    title.append(strong,sub);summary.append(title);
    const controls=document.createElement('div');controls.className='preset-buttons';
    function btn(label,disabled,fn){const b=document.createElement('button');b.type='button';b.textContent=label;b.disabled=disabled;b.addEventListener('click',fn);controls.append(b);}
    btn('保存草稿',!M.draft,()=>savePreset(slot));
    btn('载入编辑器',!item,()=>loadPreset(slot));
    btn('立即应用',!item||!M.live?.writable,()=>applyPreset(slot));
    btn('删除',!item,()=>deletePreset(slot));
    el.append(summary,controls);list.append(el);
  });
  renderDashboardPresets();
}
function renderSystemTemplates(){
  const list=$('#systemTemplateList');if(!list)return;
  list.replaceChildren();
  if(!M.templates.length){list.textContent='系统模板暂不可用';return;}
  for(const tpl of M.templates){
    const el=document.createElement('div');el.className='preset-item system-template-item';
    if(lightingMatches(M.draft,tpl.lighting))el.classList.add('active');
    const summary=document.createElement('div');summary.className='preset-summary';
    const icon=document.createElement('i');icon.className='system-template-ring';
    icon.style.setProperty('--template-palette',ringGradientFor(tpl.lighting.colors,Boolean(tpl.lighting.transition)));
    const title=document.createElement('div');title.className='preset-text';
    const name=document.createElement('strong');name.textContent=tpl.name;
    const pct=Math.round(tpl.lighting.brightness/255*100);
    const meta=document.createElement('small');meta.textContent=`${labels[tpl.lighting.mode]} · ${tpl.lighting.colors.length} 色 · ${pct}%`;
    title.append(name,meta);summary.append(icon,title);
    const controls=document.createElement('div');controls.className='preset-buttons';
    const load=document.createElement('button');load.type='button';load.textContent='载入编辑器';
    load.addEventListener('click',()=>{
      if(M.dirty&&!confirm('覆盖当前未应用的草稿？不会修改硬件。'))return;
      M.draft=editingDraft(tpl.lighting);M.dirty=true;
      createColorEditor();refreshDraft();selectTab('lighting');
      toast(`已载入系统模板「${tpl.name}」，暂未写入硬件`);
    });
    const apply=document.createElement('button');apply.type='button';apply.textContent='立即应用';
    apply.disabled=!M.live?.writable;
    apply.addEventListener('click',()=>applySystemTemplate(tpl));
    controls.append(load,apply);el.append(summary,controls);list.append(el);
  }
}
async function loadSystemTemplates(){
  try{M.templates=(await api('/api/templates')).templates;renderSystemTemplates();renderDashboardPresets();}
  catch(e){$('#systemTemplateList').textContent='系统模板加载失败';toast(e.message,true);}
}
async function applySystemTemplate(tpl){
  if(M.busy||!M.live)return;
  if(M.dirty&&!confirm('当前编辑器有未保存的修改，直接应用系统模板将覆盖设备灯光。继续吗？'))return;
  if(!confirm(`将系统模板「${tpl.name}」应用到主板？它不会修改你的用户预设。`))return;
  if(!confirmSpeedChange(tpl.lighting))return;
  M.busy=true;refreshDraft();
  try{
    const result=await api('/api/templates/apply','POST',{id:tpl.id,expected_raw:M.live.raw});
    M.dirty=false;M.undoAvailable=result.undo_available;
    displayStatus(result.lighting);logActivity(`应用系统模板「${tpl.name}」· 固件回读通过`);toast(`系统模板「${tpl.name}」已写入（固件回读通过）`);
  }catch(e){toast('应用模板失败：'+e.message,true);}finally{M.busy=false;refreshDraft();}
}
async function loadPresets(){try{M.presets=(await api('/api/presets')).slots;renderPresets();}catch(e){toast(e.message,true);}}
async function savePreset(slot){
  if(!M.draft)return;
  const name=prompt(`保存编辑器中的 RGB 参数到预设 ${slot}（不会写入设备）：`,M.presets[slot-1]?.name||`我的预设 ${slot}`);
  if(name===null)return;
  try{M.presets=(await api('/api/presets/save','POST',{slot,name:name.slice(0,36),lighting:cleanLighting(M.draft)})).slots;renderPresets();toast(`预设 ${slot} 已保存（未改动设备）`);}catch(e){toast(e.message,true);}
}
function loadPreset(slot){
  if(M.dirty && !confirm('覆盖尚未应用的草稿内容？此操作不会写入设备。'))return;
  M.draft=editingDraft(M.presets[slot-1].lighting);
  M.dirty=true;
  createColorEditor();refreshDraft();
  selectTab('lighting');
  toast(`预设 ${slot} 已载入编辑器，请确认后点击应用到设备`);
}
async function applyPreset(slot){
  if(M.dirty && !confirm('当前还有未应用的编辑内容。将预设直接写入固件会覆盖这些设置，继续吗？'))return;
  if(!confirm(`将预设 ${slot} 立即写入 MetaCube 固件？`))return;
  if(!confirmSpeedChange(M.presets[slot-1].lighting))return;
  M.busy=true;refreshDraft();
  try{
    const result=await api('/api/presets/apply','POST',{slot,expected_raw:M.live.raw});
    M.dirty=false;M.undoAvailable=result.undo_available;
    displayStatus(result.lighting);logActivity(`应用用户预设 ${slot} · 固件回读通过`);toast(`预设 ${slot} 已应用到主板（回读验证成功）`);
  }catch(e){toast(e.message,true);}finally{M.busy=false;refreshDraft();}
}
async function deletePreset(slot){
  if(!confirm(`确定删除预设 ${slot} 吗？`))return;
  try{M.presets=(await api('/api/presets/delete','POST',{slot})).slots;renderPresets();toast(`预设 ${slot} 已删除`);}catch(e){toast(e.message,true);}
}
async function exportPresets(){
  try{
    const data=await api('/api/presets/export');
    const payload=new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'});
    const url=URL.createObjectURL(payload);
    const a=document.createElement('a');a.href=url;a.download='metacube-rgb-presets.json';
    a.click();URL.revokeObjectURL(url);toast('5 个 RGB 预设已导出');
  }catch(e){toast(e.message,true);}
}
async function importPresets(file){
  if(!file)return;
  if(file.size>4096){toast('预设 JSON 文件最大 4 KB',true);return;}
  if(!confirm('导入会替换本机全部 5 个预设（不会写入灯光），继续吗？'))return;
  try{
    const json=JSON.parse(await file.text());
    M.presets=(await api('/api/presets/import','POST',json)).slots;
    renderPresets();toast('预设导入成功，灯光保持原状');
  }catch(e){toast('导入失败：'+e.message,true);}
}
function confirmSpeedChange(target){
  if(!M.live || Number(target.speed)===Number(M.live.speed))return true;
  if(sessionStorage.getItem('metacube-speed-risk-accepted')==='1')return true;
  const ok=confirm('首次修改 RGB 动效速度：Windows 原厂允许 0–10 整数档，但当前机器只有速度 2 已实机验证。此前灯光曾停止发光，需要完全断电恢复。\n\n本次应用前会自动备份当前配置。确认继续吗？');
  if(ok)sessionStorage.setItem('metacube-speed-risk-accepted','1');
  return ok;
}
async function applyLighting(){
  if(!M.draft || M.busy || !M.dirty)return;
  if(!confirmSpeedChange(M.draft))return;
  M.busy=true;refreshDraft();
  try{
    if(advancedRgbLocked()&&draftRequiresExperimental(M.draft))throw new Error('动效速度自定义已锁定，请恢复为速度 2');
    const result=await api('/api/lighting','POST',{...cleanLighting(M.draft),expected_raw:M.baselineRaw});
    M.dirty=false;M.undoAvailable=result.undo_available;displayStatus(result.lighting);
    logActivity(`应用 RGB 草稿：${labels[result.lighting.mode]||result.lighting.mode} · ${result.lighting.colors.length} 色`);
    toast('光效设置成功 · 固件回读验证通过');
  }catch(e){toast('写入未完成：'+e.message,true);}
  finally{M.busy=false;refreshDraft();}
}
async function undoLighting(){
  if(M.dirty||!M.undoAvailable)return;
  if(!confirm('恢复本次 Web 会话中上一次已应用的 RGB 配置？'))return;
  M.busy=true;refreshDraft();
  try{
    const result=await api('/api/lighting/undo','POST',{});
    M.dirty=false;M.undoAvailable=false;displayStatus(result.lighting);
    logActivity('撤销上一次 RGB 设备配置');
    toast('已恢复上一次设备灯光配置');
  }catch(e){toast('撤销失败：'+e.message,true);}
  finally{M.busy=false;refreshDraft();}
}
async function inspectPacket(){
  if(!M.draft)return;
  try{
    const result=await api('/api/lighting/plan','POST',{...cleanLighting(M.draft),expected_raw:M.baselineRaw});
    const rows=['WMI SET / 32 字节 / 仅预检',result.set_packet.toUpperCase(),'',`变更项目：${Object.keys(result.changes).join(', ')||'无'}`,`固件写入许可：${result.can_apply?'允许':'已锁定'}`,`高级参数：${result.experimental_reasons.join(', ')||'无'}`];
    $('#packetText').textContent=rows.join('\n');$('#packetCard').hidden=false;
    $('#packetCard').scrollIntoView({block:'nearest',behavior:'smooth'});
  }catch(e){toast('数据包预检失败：'+e.message,true);}
}

function dialColorFor(percent){
  if(!Number.isFinite(percent))return 'var(--cyan)';
  if(percent>=85)return 'var(--danger)';
  if(percent>=70)return 'var(--amber)';
  return 'var(--cyan)';
}
function tempTier(celsius){
  if(!Number.isFinite(celsius))return 'cool';
  if(celsius>=75)return 'hot';
  if(celsius>=60)return 'warm';
  if(celsius>=45)return 'normal';
  return 'cool';
}
function setGauge(name, percent, detail){
  const num=$(`#${name}Metric`), bar=$(`#${name}Bar`), desc=$(`#${name}Detail`);
  if(!num || !bar || !desc)return;
  num.textContent=Number.isFinite(percent)?String(Math.round(percent*10)/10):'—';
  bar.style.width=Number.isFinite(percent)?`${Math.max(0,Math.min(100,percent))}%`:'0%';
  desc.textContent=detail;
}
function thermalRefProfile(){
  const t=M.thermal;
  if(t.refMode==='off')return null;
  if(t.refMode!=='auto')return THERMAL_REFS[t.refMode]||THERMAL_REFS.all;
  const activeCats=[...t.selected].map(id=>t.sensors[id]?.category||'other').filter((v,i,a)=>a.indexOf(v)===i);
  if(activeCats.length===1 && THERMAL_REFS[activeCats[0]])return THERMAL_REFS[activeCats[0]];
  return THERMAL_REFS.all;
}
function thermalSensorStatus(celsius, category){
  const ref=THERMAL_REFS[category]||THERMAL_REFS.all;
  if(!Number.isFinite(celsius))return {cls:'ideal',text:'—'};
  if(celsius>=ref.warn)return {cls:'hot',text:'预警'};
  if(celsius>ref.idealMax)return {cls:'warm',text:'偏高'};
  return {cls:'ideal',text:'理想'};
}
function recordThermalSnapshot(data){
  const t=M.thermal;
  if(t.paused || !Array.isArray(data?.temperatures) || !data.temperatures.length)return;
  const now=Date.now();
  if(!t.startedAt)t.startedAt=now;
  t.timestamps.push(now);
  if(t.timestamps.length>t.maxPoints){
    t.timestamps.shift();
    for(const id of t.order){if(t.sensors[id])t.sensors[id].values.shift();}
  }
  const len=t.timestamps.length;
  for(const id of t.order){if(t.sensors[id])t.sensors[id].values.push(null);}
  const seen={};
  for(const item of data.temperatures){
    if(!Number.isFinite(item?.celsius))continue;
    const base=[item.source||'hwmon',item.pci||'',item.sensor_key||'',item.label||item.name||'temp'].join('::');
    const occ=(seen[base]=(seen[base]||0)+1);
    const id=occ>1?`${base}#${occ}`:base;
    let entry=t.sensors[id];
    if(!entry){
      const idx=t.order.length;
      entry={
        id,
        label:item.label||item.name||'硬件温度',
        detail:item.detail||item.source||item.name||'Linux hwmon',
        category:item.category||'other',
        color:THERMAL_COLORS[idx%THERMAL_COLORS.length],
        values:Array(Math.max(0,len-1)).fill(null),
        last:item.celsius,
      };
      t.sensors[id]=entry;
      t.order.push(id);
      t.selected.add(id);
    }
    entry.label=item.label||entry.label;
    entry.detail=item.detail||entry.detail;
    entry.category=item.category||entry.category;
    entry.last=item.celsius;
    entry.values[len-1]=item.celsius;
  }
  t.initialized=true;
}
function fmtClock(ms){
  return new Date(ms).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
}
function renderThermalSensors(){
  const list=$('#thermalSensorList');if(!list)return;
  const t=M.thermal;
  list.replaceChildren();
  if(!t.order.length){
    const empty=document.createElement('div');empty.className='empty-diag';empty.textContent='当前宿主机尚未返回硬件温度传感器';
    list.append(empty);return;
  }
  for(const id of t.order){
    const s=t.sensors[id];if(!s)continue;
    const checked=t.selected.has(id);
    const valid=s.values.filter(Number.isFinite);
    const minV=valid.length?Math.min(...valid):null;
    const maxV=valid.length?Math.max(...valid):null;
    const avgV=valid.length?(valid.reduce((a,b)=>a+b,0)/valid.length):null;
    const status=thermalSensorStatus(s.last,s.category);
    const ref=THERMAL_REFS[s.category]||THERMAL_REFS.all;

    const row=document.createElement('label');row.className='thermal-sensor-row'+(checked?'':' muted');
    row.title=`${s.detail}\n最佳工作上限：≤ ${ref.idealMax}°C · 预警：${ref.warn}°C`;
    const cb=document.createElement('input');cb.type='checkbox';cb.checked=checked;
    cb.setAttribute('aria-label',`显示或隐藏 ${s.label}`);
    cb.addEventListener('change',()=>{
      if(cb.checked)t.selected.add(id); else t.selected.delete(id);
      t.filter='';$$('[data-thermal-filter]').forEach(b=>b.classList.remove('active'));
      renderThermalView();
    });
    const sw=document.createElement('span');sw.className='thermal-swatch';sw.style.background=s.color;sw.style.color=s.color;
    const meta=document.createElement('div');meta.className='thermal-sensor-meta';
    const title=document.createElement('strong');title.textContent=s.label;
    const stats=document.createElement('small');
    stats.textContent=valid.length?`均值 ${avgV.toFixed(1)}° · 区间 ${minV.toFixed(1)}–${maxV.toFixed(1)}°C`:s.detail;
    meta.append(title,stats);
    const right=document.createElement('div');right.className='thermal-sensor-readout';
    const val=document.createElement('strong');val.textContent=Number.isFinite(s.last)?`${s.last.toFixed(1)} °C`:'—';
    const pill=document.createElement('span');pill.className=`thermal-status-pill ${status.cls}`;
    pill.textContent=`${status.text} ≤${ref.idealMax}°`;
    right.append(val,pill);
    row.append(cb,sw,meta,right);
    row.addEventListener('mouseenter',()=>{if(t.selected.has(id)){t.highlightId=id;renderThermalChart();}});
    row.addEventListener('mouseleave',()=>{if(t.highlightId===id){t.highlightId=null;renderThermalChart();}});
    list.append(row);
  }
}
function hideThermalTooltip(){
  const tip=$('#thermalTooltip');if(tip)tip.hidden=true;
}
function updateThermalTooltip(idx,px,py,width,height){
  const tip=$('#thermalTooltip');const t=M.thermal;
  if(!tip||idx===null||idx<0||idx>=t.timestamps.length){hideThermalTooltip();return;}
  const visible=t.order.map(id=>t.sensors[id]).filter(s=>s&&t.selected.has(s.id)&&Number.isFinite(s.values[idx]));
  if(!visible.length){hideThermalTooltip();return;}
  visible.sort((a,b)=>b.values[idx]-a.values[idx]);
  const ref=thermalRefProfile();
  tip.replaceChildren();
  const head=document.createElement('div');head.className='thermal-tooltip-head';
  const ts=document.createElement('span');ts.textContent=fmtClock(t.timestamps[idx]);
  const cnt=document.createElement('small');cnt.textContent=`#${idx+1}/${t.timestamps.length}`;
  head.append(ts,cnt);tip.append(head);
  for(const s of visible.slice(0,10)){
    const row=document.createElement('div');row.className='thermal-tooltip-row';
    const dot=document.createElement('i');dot.style.background=s.color;
    const name=document.createElement('span');name.textContent=s.label;
    const val=document.createElement('b');val.textContent=s.values[idx].toFixed(1)+'°C';
    row.append(dot,name,val);
    const targetMax=(ref&&t.refMode!=='auto')?ref.idealMax:(THERMAL_REFS[s.category]||THERMAL_REFS.all).idealMax;
    const diff=s.values[idx]-targetMax;
    const delta=document.createElement('em');
    delta.textContent=`(${diff>=0?'+':''}${diff.toFixed(1)}°)`;
    delta.style.color=diff>0?'#ffd089':'#82e5c3';
    row.append(delta);
    tip.append(row);
  }
  tip.hidden=false;
  const tw=tip.offsetWidth||215, th=tip.offsetHeight||120;
  const left=(px+16+tw>width)?Math.max(8,px-tw-14):(px+14);
  const top=Math.max(8,Math.min(height-th-8,py-Math.round(th/2)));
  tip.style.left=left+'px';tip.style.top=top+'px';
}
function renderThermalChart(){
  const stage=$('#thermalChartStage'), svg=$('#thermalChartSvg'), empty=$('#thermalChartEmpty');
  if(!stage||!svg)return;
  if(stage.clientWidth<24||stage.clientHeight<24)return;
  const t=M.thermal;
  const W=Math.round(stage.clientWidth), H=Math.round(stage.clientHeight);
  svg.setAttribute('viewBox',`0 0 ${W} ${H}`);
  svg.replaceChildren();
  const ns='http://www.w3.org/2000/svg';
  const make=(tag,attrs={},textContent='')=>{
    const el=document.createElementNS(ns,tag);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));
    if(textContent)el.textContent=textContent;
    return el;
  };
  const activeSensors=t.order.map(id=>t.sensors[id]).filter(s=>s&&t.selected.has(s.id));
  const n=t.timestamps.length;
  if(!n||!activeSensors.length){
    if(empty){
      empty.hidden=false;
      empty.textContent=!n?'正在等待实时温度样本…':'请在右侧「全部温度选项」中勾选要绘制的温度通道';
    }
    hideThermalTooltip();
    return;
  }
  if(empty)empty.hidden=true;

  const padL=44, padR=18, padT=16, padB=28;
  const plotW=Math.max(40,W-padL-padR), plotH=Math.max(40,H-padT-padB);
  const ref=thermalRefProfile();

  let vals=[];
  for(const s of activeSensors){for(const v of s.values){if(Number.isFinite(v))vals.push(v);}}
  const dMin=vals.length?Math.min(...vals):35, dMax=vals.length?Math.max(...vals):55;
  let yMin=20, yMax=95;
  if(!t.fixedY){
    const loRef=ref?Math.min(dMin,ref.idealMin):dMin;
    const hiRef=ref?Math.max(dMax,ref.idealMax+6,ref.warn<=80?ref.warn+4:ref.idealMax+8):dMax;
    yMin=Math.max(0,Math.floor((loRef-4)/5)*5);
    yMax=Math.min(115,Math.ceil((hiRef+4)/5)*5);
    if(yMax-yMin<20)yMax=yMin+20;
  }
  const yFor=(v)=>padT+plotH-((v-yMin)/(yMax-yMin))*plotH;
  const xFor=(i)=>n===1?(padL+plotW*0.5):(padL+(i/(n-1))*plotW);

  svg._chartGeom={padL,padR,padT,padB,plotW,plotH,W,H,n};

  // Horizontal grid + Y labels
  const steps=5;
  for(let k=0;k<=steps;k++){
    const tempVal=yMin+((yMax-yMin)*k)/steps;
    const y=yFor(tempVal);
    svg.append(make('line',{x1:padL,y1:y.toFixed(1),x2:W-padR,y2:y.toFixed(1),stroke:'rgba(255,255,255,0.06)','stroke-dasharray':'3 4'}));
    svg.append(make('text',{x:padL-7,y:(y+3.5).toFixed(1),'text-anchor':'end',fill:'#7c8ba0','font-size':'10.5'},`${Math.round(tempVal)}°`));
  }

  // Optimal band + reference lines
  if(ref){
    const bandTop=yFor(Math.min(yMax,ref.idealMax));
    const bandBot=yFor(Math.max(yMin,ref.idealMin));
    if(bandBot>bandTop){
      svg.append(make('rect',{x:padL,y:bandTop.toFixed(1),width:plotW,height:(bandBot-bandTop).toFixed(1),fill:'rgba(70,219,165,0.075)'}));
    }
    if(ref.idealMax>=yMin && ref.idealMax<=yMax){
      const oy=yFor(ref.idealMax);
      svg.append(make('line',{x1:padL,y1:oy.toFixed(1),x2:W-padR,y2:oy.toFixed(1),stroke:'#46dba5','stroke-width':'1.5','stroke-dasharray':'6 4',opacity:'0.88'}));
      const labelTxt=`最佳参考 ≤${ref.idealMax}°C`;
      svg.append(make('rect',{x:padL+6,y:(oy-16).toFixed(1),width:labelTxt.length*8+16,height:15,rx:4,fill:'rgba(10,20,18,0.88)',stroke:'rgba(70,219,165,0.45)'}));
      svg.append(make('text',{x:padL+12,y:(oy-5.5).toFixed(1),fill:'#7de9c1','font-size':'10','font-weight':'600'},labelTxt));
    }
    if(ref.warn>=yMin && ref.warn<=yMax){
      const wy=yFor(ref.warn);
      svg.append(make('line',{x1:padL,y1:wy.toFixed(1),x2:W-padR,y2:wy.toFixed(1),stroke:'#f5b952','stroke-width':'1.3','stroke-dasharray':'5 5',opacity:'0.82'}));
      const warnTxt=`预警 ${ref.warn}°C`;
      svg.append(make('rect',{x:W-padR-warnTxt.length*8-16,y:(wy-16).toFixed(1),width:warnTxt.length*8+12,height:15,rx:4,fill:'rgba(24,18,10,0.88)',stroke:'rgba(245,185,82,0.45)'}));
      svg.append(make('text',{x:W-padR-10,y:(wy-5.5).toFixed(1),'text-anchor':'end',fill:'#ffd48a','font-size':'10','font-weight':'600'},warnTxt));
    }
  }

  // X-axis time ticks
  const xIndices=n===1?[0]:n===2?[0,1]:[0,Math.floor((n-1)/2),n-1];
  for(const idx of xIndices){
    const x=xFor(idx);
    const anchor=idx===0?'start':idx===n-1&&n>1?'end':'middle';
    svg.append(make('text',{x:x.toFixed(1),y:H-8,'text-anchor':anchor,fill:'#7c8ba0','font-size':'10.5'},fmtClock(t.timestamps[idx])));
  }

  // Series curves
  for(const s of activeSensors){
    const dimmed=t.highlightId && t.highlightId!==s.id;
    const focused=t.highlightId===s.id;
    const opacity=dimmed?'0.18':'0.96';
    const sw=focused?'3':'2';
    let seg=[];
    const flush=()=>{
      if(seg.length>=2){
        svg.append(make('polyline',{fill:'none',stroke:s.color,'stroke-width':sw,'stroke-linecap':'round','stroke-linejoin':'round',opacity,points:seg.map(p=>`${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}));
      }else if(seg.length===1){
        svg.append(make('circle',{cx:seg[0][0].toFixed(1),cy:seg[0][1].toFixed(1),r:'3.5',fill:s.color,opacity}));
      }
      seg=[];
    };
    let lastPt=null;
    for(let i=0;i<n;i++){
      const v=s.values[i];
      if(Number.isFinite(v)){const pt=[xFor(i),yFor(v)];seg.push(pt);lastPt=pt;}
      else flush();
    }
    flush();
    if(lastPt && !dimmed){
      svg.append(make('circle',{cx:lastPt[0].toFixed(1),cy:lastPt[1].toFixed(1),r:focused?'4.2':'3',fill:s.color,stroke:'#070b11','stroke-width':'1.2'}));
    }
  }

  // Hover hairline & snap dots
  if(t.hoverIdx!==null && t.hoverIdx>=0 && t.hoverIdx<n){
    const hx=xFor(t.hoverIdx);
    svg.append(make('line',{x1:hx.toFixed(1),y1:padT,x2:hx.toFixed(1),y2:H-padB,stroke:'rgba(255,255,255,0.28)','stroke-dasharray':'3 3'}));
    for(const s of activeSensors){
      const v=s.values[t.hoverIdx];
      if(Number.isFinite(v)){
        svg.append(make('circle',{cx:hx.toFixed(1),cy:yFor(v).toFixed(1),r:'4',fill:s.color,stroke:'#fff','stroke-width':'1.5'}));
      }
    }
  }
}
function renderThermalView(){
  const t=M.thermal;
  const ref=thermalRefProfile();
  if($('#thermalRefSubtitle')){
    $('#thermalRefSubtitle').textContent=ref?`最佳参考线 · ${ref.name} (理想 ${ref.idealMin}–${ref.idealMax}°C / 预警 ${ref.warn}°C)`:'最佳参考线 · 已隐藏';
  }
  $$('[data-thermal-ref]').forEach(btn=>btn.classList.toggle('active',btn.dataset.thermalRef===t.refMode));
  if($('#thermalPauseButton'))$('#thermalPauseButton').textContent=t.paused?'▶ 恢复采样':'⏸ 暂停采样';
  if($('#thermalYScaleButton'))$('#thermalYScaleButton').textContent=t.fixedY?'量程：固定 20–95°C':'量程：自适应';
  if($('#thermalTotalBadge'))$('#thermalTotalBadge').textContent=`${t.order.length} 个通道`;

  const n=t.timestamps.length;
  if($('#thermalSessionMeta')){
    if(!n)$('#thermalSessionMeta').textContent='等待首次采样…';
    else{
      const sec=Math.max(0,Math.round((t.timestamps[n-1]-t.startedAt)/1000));
      const span=sec>=60?`${Math.floor(sec/60)}分${sec%60}秒`:`${sec}秒`;
      $('#thermalSessionMeta').textContent=`已记录 ${n} 帧 · 跨度 ${span}`+(t.paused?' · 已暂停':'');
    }
  }
  const active=t.order.map(id=>t.sensors[id]).filter(s=>s&&t.selected.has(s.id)&&Number.isFinite(s.last));
  if(active.length){
    const hottest=active.reduce((a,b)=>b.last>a.last?b:a);
    const avg=active.reduce((sum,s)=>sum+s.last,0)/active.length;
    const idealOk=active.filter(s=>s.last<=(THERMAL_REFS[s.category]||THERMAL_REFS.all).idealMax).length;
    if($('#thermalPeakVal'))$('#thermalPeakVal').textContent=hottest.last.toFixed(1)+' °C';
    if($('#thermalPeakName'))$('#thermalPeakName').textContent=hottest.label;
    if($('#thermalAvgVal'))$('#thermalAvgVal').textContent=avg.toFixed(1)+' °C';
    if($('#thermalAvgSub'))$('#thermalAvgSub').textContent=`基于 ${active.length} 个已勾选通道`;
    if($('#thermalOptimalCount'))$('#thermalOptimalCount').textContent=`${idealOk} / ${active.length}`;
    if($('#thermalOptimalSub'))$('#thermalOptimalSub').textContent=idealOk===active.length?'全部处于推荐温度区间':`${active.length-idealOk} 个高于最佳参考上限`;
  }else{
    if($('#thermalPeakVal'))$('#thermalPeakVal').textContent='—';
    if($('#thermalPeakName'))$('#thermalPeakName').textContent=t.order.length?'未勾选监控通道':'等待传感器读数';
    if($('#thermalAvgVal'))$('#thermalAvgVal').textContent='—';
    if($('#thermalOptimalCount'))$('#thermalOptimalCount').textContent='—';
  }
  if($('#thermalChannelCount'))$('#thermalChannelCount').textContent=`${t.selected.size} / ${t.order.length}`;
  renderThermalSensors();
  renderThermalChart();
}
function applyThermalFilter(mode){
  const t=M.thermal;
  t.filter=mode;
  $$('[data-thermal-filter]').forEach(b=>b.classList.toggle('active',b.dataset.thermalFilter===mode));
  if(mode==='none'){t.selected.clear();}
  else if(mode==='all'){t.order.forEach(id=>t.selected.add(id));}
  else{
    t.selected.clear();
    for(const id of t.order){
      const cat=t.sensors[id]?.category||'other';
      const match=mode==='storage_mem'?(cat==='storage'||cat==='memory'):cat===mode;
      if(match)t.selected.add(id);
    }
  }
  renderThermalView();
}

function renderSystem(data){
  recordThermalSnapshot(data);
  if(M.tab==='thermal')renderThermalView();
  setGauge('cpu',data.cpu.percent,`${data.cpu.count||'—'} 线程 · ${data.cpu.frequency_ghz??'—'} GHz`);
  setGauge('mem',data.memory.percent,`${fmtSize(data.memory.used)} / ${fmtSize(data.memory.total)}`);
  setGauge('disk',data.disk?.percent,`${fmtSize(data.disk?.used)} / ${fmtSize(data.disk?.total)}`);
  const temps=data.temperatures||[];
  const candidate=temps.find(x=>x.source==='k10temp'&&/Tctl|Tdie/i.test(x.name))||temps.find(x=>x.category==='core'&&/Tctl|Tdie|Package|CPU|Core/i.test(x.name))||temps[0];
  setGauge('temp',candidate?.celsius, candidate?.label||candidate?.name||'内核暂未提供温度传感器');
  const gpu=data.gpu||{devices:[],percent:null};
  setGauge('gpu',gpu.percent,gpu.devices?.length?`${gpu.devices.length} 个设备 · ${gpu.devices[0].driver||'驱动未知'}`:'DRM 未检测到 GPU（可能已直通）');
  const net=data.network||{};
  const rx=(net.rx_bytes_per_second??0)/1048576;
  const tx=(net.tx_bytes_per_second??0)/1048576;
  setGauge('net',net.percent,net.rx_bytes_per_second===null||net.rx_bytes_per_second===undefined?'正在采样 · 物理 NIC':`↓ ${rx.toFixed(2)} / ↑ ${tx.toFixed(2)} MiB/s`);
  const items=[['设备型号',data.dmi?.product_name],['主板',data.dmi?.board_name],
    ['BIOS 版本',data.dmi?.bios_version],['处理器',data.cpu.model],
    ['Linux 内核',data.kernel],['主机名',data.host],
    ['内存总量',fmtSize(data.memory.total)],['运行时间',`${Math.floor(data.uptime_seconds/86400)} 天 ${Math.floor(data.uptime_seconds%86400/3600)} 小时`],
    ['平均负载',data.cpu.load.join(' / ')],
    ['GPU 设备',data.gpu?.devices?.map(x=>x.device+': '+(x.driver||'无驱动')).join(' / ')||'Linux 未识别 / 已直通'],
    ['物理网卡',data.network?.interfaces?.map(x=>x.interface).join(' / ')||'无']];
  const inf=$('#systemInfo');inf.replaceChildren();
  for(const [label,value] of items){const box=document.createElement('div');box.className='info-item';const small=document.createElement('small');small.textContent=label;const strong=document.createElement('strong');strong.textContent=value||'—';strong.title=value||'';box.append(small,strong);inf.append(box);}

  const sensors=$('#sensorList');sensors.replaceChildren();
  const temperatureItems=(data.temperatures||[]).map(x=>({
    label:x.label||x.name||'硬件温度',
    detail:x.detail||x.source||x.name||'Linux hwmon',
    origin:`原始传感器：${x.source||'hwmon'} / ${x.name||'未知'} (${x.sensor_key||'未提供'})`,
    category:x.category||'other',
    celsius:x.celsius,
    value:Number.isFinite(x.celsius)?`${x.celsius.toFixed(1)} °C`:'—',
  }));
  const fanItems=(data.fans||[]).map(x=>({
    label:'其他风扇转速',detail:`Linux hwmon · ${x.source||x.name||'未知'}`,
    origin:`原始传感器：${x.name||'未知'}`,category:'other',
    celsius:null,
    value:Number.isFinite(x.rpm)?`${x.rpm} RPM`:'—',
  }));
  const sensorGroups=[
    {title:'核心与平台',items:temperatureItems.filter(x=>x.category==='core')},
    {title:'内存、硬盘与网络设备',items:[...temperatureItems.filter(x=>x.category!=='core'),...fanItems]},
  ];
  for(const group of sensorGroups){
    if(!group.items.length)continue;
    const section=document.createElement('section');section.className='sensor-group';
    const heading=document.createElement('h4');heading.className='sensor-group-title';heading.textContent=group.title;
    const grid=document.createElement('div');grid.className='sensor-group-grid';
    for(const sensor of group.items.slice(0,24)){
      const el=document.createElement('div');el.className='sensor';
      if(Number.isFinite(sensor.celsius))el.dataset.tempTier=tempTier(sensor.celsius);
      el.title=`${sensor.detail}\n${sensor.origin}\n物理位置以设备硬件布局为准`;
      const small=document.createElement('small');small.className='sensor-label';small.textContent=sensor.label;
      const strong=document.createElement('strong');strong.textContent=sensor.value;
      const bar=document.createElement('div');bar.className='sensor-bar';
      const fill=document.createElement('i');
      fill.style.width=Number.isFinite(sensor.celsius)?`${Math.max(4,Math.min(100,sensor.celsius))}%`:'0%';
      bar.append(fill);
      const detail=document.createElement('span');detail.className='sensor-detail';detail.textContent=sensor.detail;
      el.append(small,strong,bar,detail);grid.append(el);
    }
    section.append(heading,grid);sensors.append(section);
  }
  if(!sensors.childNodes.length)sensors.textContent='Linux 尚未提供可识别的硬件温度传感器。';
  const host=$('#dashboardHostInfo');host.replaceChildren();
  const fields=[['主机名称',data.host],['设备型号',data.dmi?.product_name],['主板',data.dmi?.board_name],['BIOS',data.dmi?.bios_version],['Linux 内核',data.kernel],['CPU',data.cpu?.model]];
  for(const [name,value] of fields){const row=document.createElement('div');row.className='dashboard-host-row';const key=document.createElement('span');key.textContent=name;const val=document.createElement('b');val.textContent=value||'—';val.title=value||'暂无数据';row.append(key,val);host.append(row);}
  for(const [key,val] of [['Cpu',data.cpu?.percent],['Mem',data.memory?.percent],['Disk',data.disk?.percent]]){
    const dial=$('#dash'+key+'Dial');
    if(dial){
      dial.style.setProperty('--usage',Number.isFinite(val)?String(Math.min(100,Math.max(0,val))):'0');
      dial.style.setProperty('--dial-color',dialColorFor(val));
    }
  }
}
let systemLoading=false;
async function loadSystem(){
  if(systemLoading||!M.token||$('#loginDialog').open)return;
  systemLoading=true;
  try{renderSystem(await api('/api/system'));}
  catch(e){
    if($('#dashboardHostInfo'))$('#dashboardHostInfo').textContent='宿主机指标暂不可用';
    if($('#systemInfo'))$('#systemInfo').textContent='无法读取宿主机信息';
    if($('#sensorList'))$('#sensorList').textContent='暂未获取到温度传感器数据';
    console.warn(e.message);
  }finally{systemLoading=false;}
}
const fanSamples={main:[],small:[]}; // 30 samples * 2s = last minute
function fanTrend(polyId,areaId,values){
  const poly=$(polyId), area=$(areaId);
  if(!poly)return;
  if(values.length<2){
    poly.setAttribute('points','');
    if(area)area.setAttribute('points','');
    return;
  }
  const min=Math.min(...values),max=Math.max(...values),range=Math.max(250,max-min);
  const coords=values.map((v,i)=>`${(i*239/29).toFixed(2)},${(51-(v-min)/range*46).toFixed(2)}`);
  poly.setAttribute('points',coords.join(' '));
  if(area){
    const lastX=((values.length-1)*239/29).toFixed(2);
    area.setAttribute('points',`0,54 ${coords.join(' ')} ${lastX},54`);
  }
}
function renderFans(data){
  const present=Boolean(data&&data.available);
  $('#mainFanRpm').textContent=present?String(data.main_rpm):'--';
  $('#smallFanRpm').textContent=present?String(data.small_rpm):'--';
  $('#dashMainFan').textContent=present?data.main_rpm.toLocaleString('zh-CN'):'—';
  $('#dashSmallFan').textContent=present?data.small_rpm.toLocaleString('zh-CN'):'—';
  $('#dashFanSummary').textContent=present?`${data.main_rpm.toLocaleString('zh-CN')} / ${data.small_rpm.toLocaleString('zh-CN')}`:'暂无读数';
  if(present){
    for(const [k,v] of [['main',data.main_rpm],['small',data.small_rpm]]){
      if(Number.isFinite(v)){
        fanSamples[k].push(v);
        if(fanSamples[k].length>30)fanSamples[k].shift();
        fanTrend(k==='main'?'#mainFanSpark':'#smallFanSpark',k==='main'?'#mainFanArea':'#smallFanArea',fanSamples[k]);
        fanTrend(k==='main'?'#dashMainFanSpark':'#dashSmallFanSpark',k==='main'?'#dashMainFanArea':'#dashSmallFanArea',fanSamples[k]);
        const lo=Math.min(...fanSamples[k]), hi=Math.max(...fanSamples[k]);
        const txt=fanSamples[k].length>1?`${lo}–${hi}`:`${v}`;
        if(k==='main'){
          if($('#dashMainFanRange'))$('#dashMainFanRange').textContent=txt;
          if($('#mainFanRangeBadge'))$('#mainFanRangeBadge').textContent=`区间 ${txt} RPM`;
        }else{
          if($('#dashSmallFanRange'))$('#dashSmallFanRange').textContent=txt;
          if($('#smallFanRangeBadge'))$('#smallFanRangeBadge').textContent=`区间 ${txt} RPM`;
        }
      }
    }
  }
  const source={metacube_oem_0x14:'原厂 WMI 0x14 · 已验证双风扇读数',
                bitland_0x0d_fallback:'通用 WMI 0x0D 回退 · 风扇通道未确认',
                demo:'演示读数 · 不来自真实硬件',unavailable:'暂时无法读取风扇转速'}[data?.source]||'风扇读数来源未知';
  const note=$('#fanSourceNote');
  note.textContent=source+'；主风扇与小风扇是原厂通道名称，不代表确定的物理安装位置。';
  note.title=data?.note||source;
}
let fanReading=false;
async function loadFans(){
  if(!['system','dashboard'].includes(M.tab)||fanReading||!M.token||$('#loginDialog').open)return;
  fanReading=true;
  try{renderFans(await api('/api/fans'));}
  catch(e){renderFans({available:false,source:'unavailable',note:e.message});}
  finally{fanReading=false;}
}
const TURBO_PROMPT_KEY='metacube-turbo-never-tips';
function turboPromptSuppressed(){
  try{
    const local=localStorage.getItem(TURBO_PROMPT_KEY);
    if(local==='1')return true;
    if(local==='0')return false;
  }catch(_){}
  return Boolean(M.settings?.settings?.turbo_never_tips);
}
function setTurboPromptSuppressed(suppressed, syncServer=true){
  const flag=Boolean(suppressed);
  try{
    if(flag)localStorage.setItem(TURBO_PROMPT_KEY,'1');
    else localStorage.removeItem(TURBO_PROMPT_KEY);
  }catch(_){}
  if($('#turboSkipConfirm'))$('#turboSkipConfirm').checked=flag;
  if($('#cfgTurboNeverTips'))$('#cfgTurboNeverTips').checked=flag;
  if(M.settings?.settings)M.settings.settings.turbo_never_tips=flag;
  if(syncServer&&M.token&&M.settings){
    api('/api/settings','POST',{turbo_never_tips:flag}).then(renderSettings).catch(()=>{});
  }
  if(profileStatus)renderProfileStatus(profileStatus);
}
function confirmTurboMode(){
  if(turboPromptSuppressed())return Promise.resolve(true);
  const dialog=$('#turboConfirmDialog');
  const never=$('#turboDialogNeverTips');
  never.checked=false;
  return new Promise(resolve=>{
    let settled=false;
    const finish=accepted=>{
      if(settled)return;
      settled=true;
      dialog.removeEventListener('cancel',onCancel);
      dialog.removeEventListener('close',onClosed);
      $('#turboConfirmAccept').removeEventListener('click',onAccept);
      $('#turboConfirmCancel').removeEventListener('click',onDecline);
      if(accepted&&never.checked)setTurboPromptSuppressed(true);
      if(dialog.open)dialog.close();
      resolve(accepted);
    };
    const onCancel=event=>{event.preventDefault();finish(false);};
    const onClosed=()=>finish(false);
    const onAccept=()=>finish(true);
    const onDecline=()=>finish(false);
    dialog.addEventListener('cancel',onCancel);
    dialog.addEventListener('close',onClosed);
    $('#turboConfirmAccept').addEventListener('click',onAccept);
    $('#turboConfirmCancel').addEventListener('click',onDecline);
    dialog.showModal();
  });
}
let profileStatus=null;
function renderProfileStatus(data){
  profileStatus=data;
  const ac=data.power?.ac_online;
  const acLabel=ac===true?'交流电源在线 · Turbo 可选':ac===false?'未检测到在线 AC · Turbo 不可选':'交流电源状态未知 · Turbo 不可选';
  $('#acPowerStatus').textContent=acLabel;
  $('#acPowerStatus').classList.toggle('offline',ac!==true);
  $('#dashAcState').textContent=ac===true?'已接入 AC':ac===false?'AC 未在线':'状态未知';
  const p=data.profile;
  $('#profileCurrent').textContent=p&&!p.unsupported
    ?'当前性能档位：'+({0:'狂暴',1:'均衡',2:'静音'}[p.value]||`未知 ${p.value}`)
    :'当前档位：原厂 WMI 未返回有效结果';
  const modeName=p&&!p.unsupported?({0:'狂暴',1:'均衡',2:'静音'}[p.value]||`状态 ${p.value}`):'读取失败';
  $('#dashPerf').textContent=modeName;
  $('#dashProfileInfo').textContent=data.write_enabled?`当前：${modeName} · 可切换`:M.demo?`当前：${modeName} · 演示只读模式`:`当前：${modeName} · 固件处于只读模式`;
  if($('#platformBadge')){
    $('#platformBadge').textContent=data.write_enabled?'控制可用':M.demo?'演示只读':'固件只读';
    $('#platformBadge').classList.toggle('unlocked',Boolean(data.write_enabled));
  }
  $$('[data-profile]').forEach(btn=>{
    const id=Number(btn.dataset.profile);
    btn.disabled=!data.write_enabled||!p||p.unsupported||(id===0&&ac!==true);
    btn.classList.toggle('active',Boolean(p&&!p.unsupported&&p.value===id));
    if(id===0)btn.title=ac!==true?'原厂要求交流电源在线':turboPromptSuppressed()?'Turbo：本浏览器不再提示':'Turbo：切换前确认';
  });
}
async function loadProfileStatus(){
  try{renderProfileStatus(await api('/api/profile'));}
  catch(e){
    profileStatus=null;
    $('#acPowerStatus').textContent='交流电源检测失败 · Turbo 已阻止';
    $('#profileCurrent').textContent='性能模式查询失败';$('#dashPerf').textContent='读取失败';$('#dashProfileInfo').textContent='OEM 性能查询失败';$('#dashAcState').textContent='状态未知';
    $$('[data-profile]').forEach(btn=>btn.disabled=true);
    console.warn('OEM profile status: '+e.message);
  }
}
function renderOem(data){
  M.oem=data;
  const perf=data.system_mode, btn=data.button_brightness;
  if(perf&&!perf.unsupported){$$('[data-profile]').forEach(x=>x.classList.toggle('active',Number(x.dataset.profile)===perf.value));$('#dashPerf').textContent='当前 '+({0:'狂暴',1:'均衡',2:'静音'}[perf.value]||`状态 ${perf.value}`);}
  if(btn&&!btn.unsupported){$$('[data-button-level]').forEach(x=>{x.disabled=!M.live?.platform_writable;x.classList.toggle('active',Number(x.dataset.buttonLevel)===btn.value);});$('#buttonValue').textContent=`第 ${btn.value} 级`;}else{$$('[data-button-level]').forEach(x=>x.disabled=true);$('#buttonValue').textContent='不支持 / 未读取';}
}
async function loadOemBasic(){
  try{renderOem((await api('/api/oem-basic')).functions);}catch(e){console.warn('OEM basic read: '+e.message);}
}
async function probeOem(){
  const button=$('#probeOemButton');button.disabled=true;button.textContent='正在检测...';
  try{
    const items=(await api('/api/oem')).functions;renderOem(items);
    const container=$('#oemList');container.replaceChildren();
    let okCount=0, offCount=0;
    for(const [key,v] of Object.entries(items)){
      const row=document.createElement('div');row.className='diag-item';
      const left=document.createElement('div');left.className='diag-item-key';
      const dot=document.createElement('i');dot.className='diag-dot'+(v.unsupported?' off':'');
      const n=document.createElement('span');n.textContent=oemNames[key]||key;
      left.append(dot,n);
      if(oemCmds[key]){const cmd=document.createElement('code');cmd.className='diag-cmd';cmd.textContent=oemCmds[key];left.append(cmd);}
      const val=document.createElement('strong');
      if(v.unsupported){offCount++;val.textContent='不可用';val.className='unsupported';val.title=v.reason||'ACPI/固件未实现';}
      else{okCount++;if(key==='fans_rpm')val.textContent=`CPU ${v.cpu} / GPU ${v.gpu} RPM`;else val.textContent=`${v.label||v.value} (${v.value})`;}
      row.append(left,val);container.append(row);
    }
    const bar=$('#diagSummaryBar');
    if(bar){
      bar.hidden=false;
      bar.innerHTML=`<span>已探测通道：<strong>${okCount+offCount} 项</strong></span><span>可用：<strong>${okCount} 项</strong></span><span>不可用 / 未实现：<strong>${offCount} 项</strong></span><span>WMI 状态：<strong>${M.online?'已连接':'未连接'}</strong></span>`;
    }
    if($('#copyDiagButton'))$('#copyDiagButton').hidden=false;
    toast('原厂 WMI 只读检测完成');
  }catch(e){toast(e.message,true);}finally{button.disabled=false;button.textContent='重新检测 ↗';}
}
async function setPlatform(control,value){
  const title=control==='system_mode'?'系统性能档位':'按键灯亮度';
  if(control==='system_mode'){
    if(!profileStatus?.write_enabled){toast('固件写入已关闭；请在系统配置页开启允许写入固件',true);return;}
    if(value===0){
      if(profileStatus.power?.ac_online!==true){toast('原厂限制：必须检测到交流电源在线，才能使用狂暴模式',true);return;}
      if(!(await confirmTurboMode()))return;
    }
  }
  try{
    await api('/api/platform','POST',{control,value});
    toast(title+'已设置 · WMI 回读一致');
    loadOemBasic();
    if(control==='system_mode'){logActivity(`切换性能模式：${{0:'狂暴',1:'均衡',2:'静音'}[value]||value}`);loadProfileStatus();}else{logActivity(`设置按键灯亮度：${value}`);}
  }catch(e){toast(e.message,true);}
}
function renderSettings(payload){
  if(!payload)return;
  M.settings=payload;
  const s=payload.settings||{}, rt=payload.runtime||{}, boot=payload.boot_config||{};
  if($('#cfgFirmwareWrites'))$('#cfgFirmwareWrites').checked=Boolean(s.firmware_writes);
  if($('#cfgLockSpeed'))$('#cfgLockSpeed').checked=Boolean(s.lock_speed_to_safe);
  if($('#cfgExperimentalOem'))$('#cfgExperimentalOem').checked=Boolean(s.experimental_oem_reads);
  if($('#cfgBootIncludeButton'))$('#cfgBootIncludeButton').checked=Boolean(s.boot_restore_include_button);
  const suppressed=turboPromptSuppressed();
  if($('#cfgTurboNeverTips'))$('#cfgTurboNeverTips').checked=suppressed;
  if($('#turboSkipConfirm'))$('#turboSkipConfirm').checked=suppressed;
  if($('#cfgWebHost'))$('#cfgWebHost').value=s.web_host||'0.0.0.0';
  if($('#cfgWebPort'))$('#cfgWebPort').value=String(s.web_port||8765);
  if($('#cfgActiveBind'))$('#cfgActiveBind').textContent=`${rt.active_host||'0.0.0.0'}:${rt.active_port||8765}`+(rt.demo?' (DEMO)':'');
  if($('#cfgRestartBadge')){
    $('#cfgRestartBadge').textContent=rt.restart_required?'已修改 · 重启服务后生效':'与当前运行一致';
    $('#cfgRestartBadge').classList.toggle('pending',Boolean(rt.restart_required));
  }
  if($('#cfgRestartCmdBox'))$('#cfgRestartCmdBox').classList.toggle('highlight',Boolean(rt.restart_required));
  const kBadge=$('#cfgKernelStatus');
  if(kBadge){
    if(rt.demo){kBadge.textContent='演示模式';kBadge.classList.add('unlocked');}
    else if(rt.kernel_writable&&s.firmware_writes){kBadge.textContent='读写已开启';kBadge.classList.add('unlocked');}
    else if(!rt.kernel_writable){kBadge.textContent='内核只读 (allow_writes=N)';kBadge.classList.remove('unlocked');}
    else{kBadge.textContent='配置已锁定只读';kBadge.classList.remove('unlocked');}
  }
  const bStatus=$('#cfgBootStatus'), bSum=$('#bootConfigSummary');
  if(bStatus&&bSum){
    bSum.replaceChildren();
    if(boot.exists&&boot.lighting){
      const l=boot.lighting;
      bStatus.textContent='已保存';
      const ring=document.createElement('i');ring.className='system-template-ring';
      ring.style.setProperty('--template-palette',ringGradientFor(l.colors,Boolean(l.transition)));
      const content=document.createElement('div');content.className='boot-summary-content';
      const head=document.createElement('div');head.className='boot-summary-line';
      const btnText=boot.button_brightness!==null&&boot.button_brightness!==undefined?` · 按键灯 ${boot.button_brightness} 级`:'';
      head.textContent=`${labels[l.mode]||l.mode} · 亮度 ${l.brightness}/255 · 速度 ${l.speed}${btnText}`;
      const swatches=document.createElement('div');swatches.className='history-swatches';
      for(const hex of (l.colors||[])){
        const sw=document.createElement('span');sw.style.background='#'+hex;sw.title='#'+hex;swatches.append(sw);
      }
      content.append(head,swatches);
      if(boot.path){
        const p=document.createElement('small');p.textContent=boot.path;content.append(p);
      }
      bSum.append(ring,content);
      if($('#applyBootConfigButton'))$('#applyBootConfigButton').disabled=!M.live?.writable;
    }else{
      bStatus.textContent='未保存';
      bSum.textContent='尚未保存开机恢复配置；可点击下方按钮保存当前设备灯光与按键灯。';
      if($('#applyBootConfigButton'))$('#applyBootConfigButton').disabled=true;
    }
  }
}
async function loadSettings(){
  try{renderSettings(await api('/api/settings'));}
  catch(e){console.warn('Settings load:',e.message);}
}
async function updateSetting(patch){
  try{
    const res=await api('/api/settings','POST',patch);
    renderSettings(res);
    await loadStatus();
    if(['dashboard','system'].includes(M.tab))loadProfileStatus();
    logActivity('更新系统配置');
    toast('系统配置已保存');
  }catch(e){
    toast('保存配置失败：'+e.message,true);
    loadSettings();
  }
}
async function saveWebConfig(){
  const host=($('#cfgWebHost')?.value||'').trim();
  const port=Number($('#cfgWebPort')?.value);
  if(!host){toast('请输入有效的 IPv4 地址或 localhost',true);return;}
  if(!Number.isInteger(port)||port<1||port>65535){toast('端口必须是 1–65535 的整数',true);return;}
  try{
    const res=await api('/api/settings','POST',{web_host:host,web_port:port});
    renderSettings(res);
    logActivity(`更新 Web 监听配置：${host}:${port}`);
    toast(res.runtime?.restart_required?'监听配置已保存，重启 Web 服务后生效':'监听配置已保存');
  }catch(e){toast('保存失败：'+e.message,true);}
}
async function resetSettings(){
  if(!confirm('将所有系统配置恢复为默认值？'))return;
  try{
    const res=await api('/api/settings','POST',{reset:true});
    try{localStorage.removeItem(TURBO_PROMPT_KEY);}catch(_){}
    renderSettings(res);
    await loadStatus();
    if(['dashboard','system'].includes(M.tab))loadProfileStatus();
    logActivity('恢复默认系统配置');
    toast('已恢复默认系统配置');
  }catch(e){toast('恢复失败：'+e.message,true);}
}
async function saveBootConfig(){
  try{
    const res=await api('/api/boot-config/save','POST',{});
    if(M.settings)M.settings.boot_config=res.boot_config;
    renderSettings(M.settings);
    logActivity('保存当前灯光为开机配置');
    toast('已保存开机恢复配置（未写入硬件）');
  }catch(e){toast('保存开机配置失败：'+e.message,true);}
}
async function applyBootConfig(){
  if(!confirm('立即应用已保存的开机配置到设备？'))return;
  try{
    const res=await api('/api/boot-config/apply','POST',{});
    M.dirty=false;M.undoAvailable=Boolean(res.undo_available);
    displayStatus(res.lighting);
    loadOemBasic();loadHistory();
    logActivity('应用已保存的开机配置');
    toast('已应用开机恢复配置 · 固件回读通过');
  }catch(e){toast('应用开机配置失败：'+e.message,true);}
}
function renderHistory(entries){
  M.history=entries||[];
  const root=$('#rgbHistoryList');if(!root)return;
  root.replaceChildren();
  if(!M.history.length){
    const empty=document.createElement('div');empty.className='empty-diag';empty.textContent='暂无写入前自动备份记录';
    root.append(empty);return;
  }
  for(const item of M.history){
    const l=item.lighting||{};
    const row=document.createElement('div');row.className='history-row';
    const main=document.createElement('div');main.className='history-row-main';
    const ring=document.createElement('i');ring.className='system-template-ring mini';
    ring.style.setProperty('--template-palette',ringGradientFor(l.colors||[],Boolean(l.transition)));
    const meta=document.createElement('div');meta.className='history-meta';
    const title=document.createElement('strong');
    const dt=item.created_at?new Date(item.created_at).toLocaleString('zh-CN',{hour12:false}):'未知时间';
    title.textContent=`#${item.index} · ${labels[l.mode]||l.mode} · 亮度 ${l.brightness}/255 · 速度 ${l.speed}`;
    const sub=document.createElement('small');sub.textContent=dt;
    const swatches=document.createElement('div');swatches.className='history-swatches';
    for(const hex of (l.colors||[])){
      const s=document.createElement('span');s.style.background='#'+hex;s.title='#'+hex;swatches.append(s);
    }
    meta.append(title,sub,swatches);
    main.append(ring,meta);
    const actions=document.createElement('div');actions.className='history-row-actions';
    const previewBtn=document.createElement('button');previewBtn.type='button';previewBtn.className='outline-button small';previewBtn.textContent='载入草稿';
    previewBtn.addEventListener('click',()=>{
      M.draft=editingDraft(l);M.dirty=M.live? !lightingMatches(M.draft,M.live):true;
      createColorEditor();refreshDraft();selectTab('lighting');
      toast(`已将备份 #${item.index} 载入编辑器草稿，暂未写入硬件`);
    });
    const btn=document.createElement('button');btn.type='button';btn.className='outline-button small';btn.textContent='恢复';
    btn.disabled=!M.live?.writable||M.busy;
    btn.addEventListener('click',()=>restoreHistory(item.index));
    actions.append(previewBtn,btn);
    row.append(main,actions);root.append(row);
  }
}
async function loadHistory(){
  try{const data=await api('/api/history');renderHistory(data.entries);}
  catch(e){console.warn('History load:',e.message);}
}
async function restoreHistory(index){
  if(!confirm(`恢复备份记录 #${index} 到主板固件？`))return;
  try{
    const res=await api('/api/history/restore','POST',{index});
    M.dirty=false;M.undoAvailable=Boolean(res.undo_available);
    displayStatus(res.lighting);loadHistory();
    logActivity(`恢复 RGB 备份 #${index}`);
    toast(`已恢复备份 #${index} · 固件回读通过`);
  }catch(e){toast('恢复失败：'+e.message,true);}
}
function bind(){
  if($('#todayText'))$('#todayText').textContent=new Date().toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'});
  $$('[data-quick-color]').forEach(el=>el.style.setProperty('--swatch','#'+el.dataset.quickColor));
  $$('[data-view]').forEach(el=>el.addEventListener('click',()=>selectTab(el.dataset.view)));
  $$('[data-go]').forEach(el=>el.addEventListener('click',()=>selectTab(el.dataset.go)));
  $('#refreshButton').addEventListener('click',()=>{loadStatus();loadPresets();loadSystemTemplates();loadSystem();loadProfileStatus();loadFans();if(M.tab==='settings'){loadSettings();loadHistory();}toast('已请求刷新');});
  $('#loginForm').addEventListener('submit',async evt=>{
    evt.preventDefault();const value=$('#tokenInput').value.trim();
    if(value.length<32){$('#loginError').textContent='令牌长度不正确';return;}
    M.token=value;
    try{const data=await api('/api/status');sessionStorage.setItem('metacube-token',value);hideLogin();M.demo=Boolean(data.demo);M.undoAvailable=Boolean(data.undo_available);displayStatus(data.lighting);loadPresets();loadSystemTemplates();loadSystem();loadProfileStatus();loadFans();loadSettings();toast('成功连接至 MetaCube');}
    catch(e){$('#loginError').textContent=e.message;}
  });
  $$('.mode-tile').forEach(el=>el.addEventListener('click',()=>{if(!M.draft)return;M.draft.mode=el.dataset.mode;M.dirty=true;refreshDraft();}));
  $$('[data-direction]').forEach(el=>el.addEventListener('click',()=>{if(!M.draft)return;M.draft.direction=Number(el.dataset.direction);M.dirty=true;refreshDraft();}));
  $('#dashBrightnessInput').addEventListener('input',event=>{
    if(!M.draft)return;
    M.draft.brightness=Math.min(255,Math.max(0,Math.round(Number(event.target.value))*26));
    M.dirty=true;refreshDraft();
  });
  $('#dashTransitionInput').addEventListener('change',event=>{
    if(!M.draft)return;M.draft.transition=event.target.checked?1:0;M.dirty=true;refreshDraft();
  });
  $('#dashCycleNextButton')?.addEventListener('click',()=>{if(!M.draft)return;M.draft.cycle=(M.draft.cycle+1)%12;M.dirty=true;refreshDraft();});
  $('#dashboardDiscardButton')?.addEventListener('click',()=>{discardDraft();toast('已还原为当前固件配置');});
  $('#dashboardApplyButton').addEventListener('click',applyLighting);
  $$('[data-dashboard-presets]').forEach(button=>button.addEventListener('click',()=>{
    M.presetView=button.dataset.dashboardPresets;renderDashboardPresets();
  }));
  $('#brightnessInput').addEventListener('input',event=>{
    if(!M.draft)return;
    const level=Number(event.target.value);
    M.draft.brightness=Math.min(255,Math.max(0,Math.round(level)*26));
    M.dirty=true;refreshDraft();
  });
  for(const key of ['speed','cycle'])$('#'+key+'Input').addEventListener('input',event=>{if(!M.draft)return;M.draft[key]=Number(event.target.value);M.dirty=true;refreshDraft();});
  $('#transitionInput').addEventListener('change',e=>{if(!M.draft)return;M.draft.transition=e.target.checked?1:0;M.dirty=true;refreshDraft();});
  $('#addColorButton').addEventListener('click',()=>{if(!M.draft||M.draft.colors.length>=6)return;M.draft.colors.push('FFFFFF');M.dirty=true;createColorEditor();refreshDraft();});
  $('#reverseColorsButton')?.addEventListener('click',()=>{if(!M.draft||M.draft.colors.length<2)return;M.draft.colors.reverse();M.dirty=true;createColorEditor();refreshDraft();});
  $$('[data-quick-color]').forEach(el=>el.addEventListener('click',()=>{if(!M.draft)return;M.draft.colors[0]=el.dataset.quickColor;M.dirty=true;createColorEditor();refreshDraft();}));
  $('#applyLightingButton').addEventListener('click',applyLighting);
  $('#discardDraftButton').addEventListener('click',()=>{if(M.dirty&&confirm('放弃尚未应用的 RGB 编辑内容？'))discardDraft();});
  $('#undoLightingButton').addEventListener('click',undoLighting);
  $('#inspectPacketButton').addEventListener('click',inspectPacket);
  $('#closePacketButton').addEventListener('click',()=>{$('#packetCard').hidden=true;});
  $('#nextCycleButton').addEventListener('click',()=>{if(!M.draft)return;M.draft.cycle=(M.draft.cycle+1)%12;M.dirty=true;refreshDraft();});
  document.addEventListener('keydown',evt=>{if(evt.key==='Escape'&&$('#packetCard')&&!$('#packetCard').hidden)$('#packetCard').hidden=true;});
  $$('[data-lighting-presets]').forEach(button=>button.addEventListener('click',()=>{
    const tab=button.dataset.lightingPresets;
    $$('[data-lighting-presets]').forEach(el=>{
      const selected=el.dataset.lightingPresets===tab;
      el.classList.toggle('active',selected);
      el.setAttribute('aria-selected',String(selected));
      el.tabIndex=selected?0:-1;
    });
    $('#lighting-preset-system').hidden=tab!=='system';
    $('#lighting-preset-user').hidden=tab!=='user';
  }));
  $('#exportPresetsButton').addEventListener('click',exportPresets);
  $('#importPresetsButton').addEventListener('click',()=>$('#importPresetsFile').click());
  $('#importPresetsFile').addEventListener('change',async e=>{await importPresets(e.target.files?.[0]);e.target.value='';});
  $('#turboSkipConfirm').checked=turboPromptSuppressed();
  $('#turboSkipConfirm').addEventListener('change',event=>setTurboPromptSuppressed(event.target.checked));
  $('#cfgFirmwareWrites')?.addEventListener('change',e=>updateSetting({firmware_writes:e.target.checked}));
  $('#cfgLockSpeed')?.addEventListener('change',e=>updateSetting({lock_speed_to_safe:e.target.checked}));
  $('#cfgExperimentalOem')?.addEventListener('change',e=>updateSetting({experimental_oem_reads:e.target.checked}));
  $('#cfgBootIncludeButton')?.addEventListener('change',e=>updateSetting({boot_restore_include_button:e.target.checked}));
  $('#cfgTurboNeverTips')?.addEventListener('change',e=>setTurboPromptSuppressed(e.target.checked));
  $('#saveWebConfigButton')?.addEventListener('click',saveWebConfig);
  $('#resetSettingsButton')?.addEventListener('click',resetSettings);
  $('#copyRestartCmdButton')?.addEventListener('click',()=>copyText('sudo systemctl restart metacube-rgb-web','已复制重启命令'));
  $('#saveBootConfigButton')?.addEventListener('click',saveBootConfig);
  $('#applyBootConfigButton')?.addEventListener('click',applyBootConfig);
  $('#refreshHistoryButton')?.addEventListener('click',loadHistory);
  $('#probeOemButton').addEventListener('click',probeOem);
  $('#copyDiagButton')?.addEventListener('click',()=>{if(M.oem)copyText(JSON.stringify(M.oem,null,2),'已复制 WMI 诊断 JSON');});
  $$('[data-thermal-ref]').forEach(btn=>btn.addEventListener('click',()=>{M.thermal.refMode=btn.dataset.thermalRef;renderThermalView();}));
  $$('[data-thermal-filter]').forEach(btn=>btn.addEventListener('click',()=>applyThermalFilter(btn.dataset.thermalFilter)));
  $('#thermalYScaleButton')?.addEventListener('click',()=>{M.thermal.fixedY=!M.thermal.fixedY;renderThermalView();});
  $('#thermalPauseButton')?.addEventListener('click',()=>{M.thermal.paused=!M.thermal.paused;renderThermalView();});
  $('#thermalClearButton')?.addEventListener('click',()=>{
    const t=M.thermal;t.timestamps=[];t.startedAt=null;t.hoverIdx=null;
    for(const id of t.order){if(t.sensors[id])t.sensors[id].values=[];}
    renderThermalView();toast('已清空内存温度曲线');
  });
  const chartSvg=$('#thermalChartSvg');
  if(chartSvg){
    chartSvg.addEventListener('pointermove',evt=>{
      const geom=chartSvg._chartGeom;
      if(!geom||!M.thermal.timestamps.length)return;
      const rect=chartSvg.getBoundingClientRect();
      const px=evt.clientX-rect.left, py=evt.clientY-rect.top;
      const idx=geom.n===1?0:Math.max(0,Math.min(geom.n-1,Math.round(((px-geom.padL)/geom.plotW)*(geom.n-1))));
      if(M.thermal.hoverIdx!==idx){M.thermal.hoverIdx=idx;renderThermalChart();}
      updateThermalTooltip(idx,px,py,rect.width,rect.height);
    });
    chartSvg.addEventListener('pointerleave',()=>{
      M.thermal.hoverIdx=null;hideThermalTooltip();renderThermalChart();
    });
  }
  if(typeof ResizeObserver!=='undefined'&&$('#thermalChartStage')){
    let resizeRaf=0;
    new ResizeObserver(()=>{
      if(M.tab!=='thermal'||resizeRaf)return;
      resizeRaf=requestAnimationFrame(()=>{resizeRaf=0;renderThermalChart();});
    }).observe($('#thermalChartStage'));
  }else{
    window.addEventListener('resize',()=>{if(M.tab==='thermal')renderThermalChart();});
  }
  $$('[data-profile]').forEach(el=>el.addEventListener('click',()=>setPlatform('system_mode',Number(el.dataset.profile))));
  $$('[data-button-level]').forEach(el=>el.addEventListener('click',()=>setPlatform('button_brightness',Number(el.dataset.buttonLevel))));
  $$('[data-profile],[data-button-level]').forEach(el=>el.disabled=true);
  $('#applyLightingButton').disabled=true;
  $('#undoLightingButton').disabled=true;
  $('#addColorButton').disabled=true;
  updateAllRangeFills();
  renderPresets();
  renderSystemTemplates();
}
async function initial(){
  bind();
  if(!M.token){showLogin();return;}
  await loadStatus();
  if(M.live){loadPresets();loadSystemTemplates();loadSystem();loadProfileStatus();loadFans();loadSettings();}
}
initial();
setInterval(()=>{if(M.token&&!$('#loginDialog').open){loadStatus();loadSystem();}},5000);
setInterval(()=>{if(M.token&&!$('#loginDialog').open&&M.tab==='thermal'&&!M.thermal.paused)loadSystem();},2000);
setInterval(loadFans,2000); // OEM performance/dashboard read-only fan refresh; no WMI writes
setInterval(()=>{if(M.token&&!$('#loginDialog').open&&['dashboard','system'].includes(M.tab))loadProfileStatus();},30000);
