// Local design review only. Each phone owns a separate sample inbox.
const projects = ['Ambio','Harbor','Field Notes']
const agents = {claude:'Claude Code',codex:'Codex'}
const models = {claude:['Opus','Sonnet','Haiku'],codex:['GPT-5.4','GPT-5.3 Codex']}
const base = [
  ['Restore relay sessions',0,'claude','allow','now','Run the reconnection tests?','Keep my session open when I switch from Wi-Fi to cellular.','The phone now keeps its place when it reconnects. I’d like to test what happens if a reply arrives during the switch.'],
  ['Map the indexing pipeline',0,'codex','busy','2m','Tracing parser calls','Group the indexer files by responsibility.','I found the parser entry points. I’m tracing the calls into the map store now.'],
  ['Tidy the settings screen',1,'claude','busy','6m','Updating navigation','Put the account controls in one place.','I’m moving the sign-out action into Account and keeping the profile at the top.'],
  ['Fix search results',0,'claude','done','18m','All 12 tests passed','Clearing search should bring back every file.','Filtering was replacing the original file list. I changed it to return a new list and added a test for clearing the search. All 12 tests passed.'],
  ['Add offline drafts',2,'codex','done','1h','Drafts are stored locally','Save unfinished notes on this device.','Drafts now survive a restart and clear when you publish the note.'],
  ['Simplify project switching',0,'codex','done','2h','Updated the project picker','Keep the last project selected.','Your last choice is restored when you open Sessions.'],
  ['Update the release notes',1,'claude','done','3h','Release notes ready','Summarize the latest changes.','I grouped the changes under navigation, fixes and accessibility.'],
  ['Review parser coverage',0,'claude','done','Yesterday','Found two missing cases','Check for untested parsers.','The YAML and Ruby parsers are missing tests for empty files.']
]
const command='npm test -- reconnect'
const escapeText = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const button=(action,content,style='',label='')=>`<button data-do="${action}" class="${style}" ${label?'aria-label="'+label+'"':''}>${content}</button>`
const round=(action,glyph,label,style='')=>button(action,icon(glyph,22,glyph==='back'?2.65:1.95),'round '+style,label)
const logo=(agent,size=22)=>`<img class="logo ${agent}" width="${size}" height="${size}" src="assets/${agent}.svg" alt="${agents[agent]}">`
const timed=t=>`<time>${t}</time>`
const stateGlyph = item=> item.type==='busy'?'<i class="spin"></i>':item.type==='allow'?icon('shield',16,2):icon('check',16,2.2)
const details = [
  ['Inbox','All projects together'],
  ['Workspace','One project at a time'],
  ['Activity','Decisions first']
]
const terrain = '<div class="mountains" aria-hidden="true"></div>'
const gallery=document.querySelector('#gallery')
const switcher=document.querySelector('#switcher')
const chosen=new URLSearchParams(location.search).has('chosen')
let focused=chosen?1:null, narrowChoice=chosen?1:0
const phones=details.map(([name,caption],i)=>{
  const holder=document.createElement('section')
  holder.innerHTML=`<div class="cap"><button title="Focus ${name}"><b>${'ABC'[i]}</b>${name}${icon('expand',15)}</button><small>${caption}</small></div>
    <div class="frame"><div class="rim"><article class="phone ${['inbox','workspace','activity'][i]}" aria-label="${name} prototype"></article></div></div>`
  holder.querySelector('.cap button').onclick=()=>{focused=focused===i?null:i;sizeGallery()}
  gallery.append(holder)
  const choice=document.createElement('button')
  choice.textContent='ABC'[i]+'  '+name
  choice.onclick=()=>{narrowChoice=i;sizeGallery()}
  switcher.append(choice)
  return {i,holder,el:holder.querySelector('.phone')}
})
function sizeGallery(){
  const w=innerWidth,h=innerHeight,small=w<=950
  const count=small||focused!==null?1:3
  const s=!small&&focused!==null&&!chosen?1.08:Math.min(1.07, (w-(w<461?10:38)-(count-1)*Math.min(.05*w,82))/(417*count),Math.max(small?.77:.60,(h-(small?199:208))/876))
  phones.forEach(({i,holder})=>{
    holder.hidden=small?i!==narrowChoice:focused!==null&&focused!==i
    switcher.children[i].setAttribute('aria-pressed',i===narrowChoice)
    const cap=holder.querySelector('.cap')
    cap.querySelector('small').textContent=focused===i?'':details[i][1]
    cap.querySelector('button').innerHTML=focused===i?icon('back',19)+'Compare all':`<b>${'ABC'[i]}</b>${details[i][0]}${icon('expand',15)}`
    cap.querySelector('button').title=focused===i?'Compare all':'Focus '+details[i][0]
    const frame=holder.querySelector('.frame')
    frame.style.width=417*s+'px'
    frame.style.height=876*s+'px'
    frame.firstElementChild.style.transform='scale('+s+')'
  })
}
function reset(p){
  clearTimeout(p.timer)
  Object.assign(p,{
    items:base.map(([title,project,agent,type,time,preview,ask,reply],id)=>({title,project,agent,type,time,preview,ask,reply,id,extra:[],draft:'',access:'Ask me',model:models[agent][0],effort:'High'})),
    page:'home',project:p.i===1?0:-1,tab:0,stack:[],sheet:'',id:0,offline:false,query:'',file:0
  })
}
const projectName=p=>projects[p.project]||'All projects'
const itemOf=p=>p.id===-1?p.draft:p.items.find(x=>x.id===p.id)
const selected=p=>p.items.filter(x=>p.project<0||p.project===x.project)
const chooseProject=p=>button('projects',icon('folder',18)+projectName(p)+icon('down',13,2.7),'choose')
const computer=p=>button('machine',`<span class="online ${p.offline?'off':''}">${icon('monitor',22)}</span>Max’s PC`,'computer','Paired computer')
const badge=(x,size=26)=>`<span class="badge">${logo(x.agent,size)}</span>`
const fab=()=>round('new','compose','New conversation','fab')
function row(p,x){
  let sub= (p.project<0?projects[x.project]+' / ':'')+(x.type==='done'?agents[x.agent]:x.preview)
  if(p.i===1 && x.type==='done' && p.project!==-1) sub=''
  return button('chat:'+x.id,`${badge(x,p.i===1?22:26)}
    <span class="meta"><span class="rowtitle">${escapeText(x.title)}</span>
    ${sub?`<small class="${x.type}">${['done','stopped'].includes(x.type)?'':stateGlyph(x)}${escapeText(sub)}</small>`:''}</span>
    ${timed(x.time)}${icon('next',14,2.6)}`,'row')
}
function group(p,label,items){
  return items.length?`<section class="group"><h2>${label}</h2><div class="rows">${items.map(x=>row(p,x)).join('')}</div></section>`:''
}
const askActions=p=>p.offline?button('machine','Reconnect to answer','wide'):`<div class="answers">${button('deny','Deny','deny')}${button('allow',icon('check',17,2.6)+'Allow once','primary')}</div>`
function question(p,x,inside=false){
  return `<div class="question">
    ${inside?'':button('chat:'+x.id,logo(x.agent,22)+`<strong>${agents[x.agent]}</strong>${timed(x.time)}${icon('next',14,2.6)}`,'attribution')}
    <h3>Run the reconnection tests?</h3>
    <code>${icon('terminal',16)}${command}</code>${askActions(p)}
  </div>`
}
const warning=p=>p.offline?button('machine','Computer offline. Reconnect'+icon('next',14),'warning'):''
function home(p){
  const all=selected(p),wait=all.filter(x=>x.type==='allow'),busy=all.filter(x=>x.type==='busy'),past=all.filter(x=>!['busy','allow'].includes(x.type))
  if(p.i===1)return `<div class="scroll scenic">
    <div class="vista">${terrain}<div class="bar">${computer(p)}${round('search','search','Search sessions')}</div>
    ${button('projects','<span>'+escapeText(projectName(p))+'</span>'+icon('down',22,2.6),'projectTitle')}
    <div class="vistaSub">${all.length} sessions</div></div>
    <div class="page paper">${warning(p)}
    ${p.project===-1?group(p,"Needs you",wait):wait.length?`<div class="lead">${button('chat:0',logo('claude',23)+`<span>Claude Code needs you</span>`+icon('next',15,2.5),'attribution')}<h3>Run the reconnection tests?</h3><code>${icon('terminal',16)}${command}</code>${askActions(p)}</div>`:''}
    ${group(p,'In progress',busy)}${group(p,'Recent',past)}</div></div>
    <div class="dock center">${button('new',icon('compose',20)+'New conversation','primary create')}</div>`
  if(p.i===2 && p.tab===0) return `<div class="scroll page topgap">
    <div class="bar">${computer(p)}${round('search','search','Search sessions')}</div>
    <h1>Activity</h1>${chooseProject(p)}${warning(p)}
    ${wait.length?`<section class="attention"><div class="need"><i></i>Needs permission <span>${projects[0]}</span></div>${question(p,wait[0])}</section>`:''}
    ${rail(p,'Working',busy)}${rail(p,'Finished',past)}
    </div>${activityDock(p)}`
  return `<div class="scroll page topgap"><div class="bar">${computer(p)}${p.i===0?round('new','compose','New conversation'):round('search','search','Search sessions')}</div>
    <h1>Sessions</h1>${chooseProject(p)}${warning(p)}
    ${group(p,'Needs you',wait)}${group(p,'Working',busy)}${group(p,'Recent',past)}
    </div>${p.i===2?activityDock(p):`<div class="dock">${button('search',icon('search',21)+'Search sessions','searchbar')}</div>`}`
}
function rail(p,name,items){
  return items.length?`<section class="rail"><h2>${name}</h2>${items.map(x=>button('chat:'+x.id,`<span class="node ${x.type}">${stateGlyph(x)}</span>
    <span class="meta"><span class="byline">${logo(x.agent,17)}${agents[x.agent]} <span>${projects[x.project]}</span>${timed(x.time)}</span>
    <strong>${escapeText(x.title)}</strong><small>${escapeText(x.preview)}</small></span>`,'event')).join('')}</section>`:''
}
function activityDock(p){
  return `<div class="dock"><div class="tabs">${button('now',icon('wave',23)+'Activity',p.tab===0?'on':'')}${button('list',icon('chat',22)+'Sessions',p.tab===1?'on':'')}</div>${fab()}</div>`
}

const nav=(title,sub='',action='')=>`<div class="nav">${round('back','back','Back')}<div>${escapeText(title)}${sub?`<small>${escapeText(sub)}</small>`:''}</div>${action||'<span></span>'}</div>`
const changes = x=>x.id===3?
  [['filter.ts','const matches = files.splice(0).filter(match)','const matches = files.filter(match)'],['filter.test.ts','','expect(clearSearch()).toEqual(files)']]:
  x.id===0?[['connection.ts','session.connect(host)','session.resume(host, lastEvent)'],['reconnect.test.ts','','expect(events).toHaveLength(1)']]:
  [[['index.ts','routes.ts','parser.ts','settings.ts','notes.ts','projects.ts','release.md','parser.test.ts'][x.id]||'index.ts','const current = load()','const current = await load()']]
const changeLink=x=>button('review',icon('file',19)+`<strong>${changes(x).length} ${changes(x).length===1?'file':'files'} changed</strong><span class="plus">+${changes(x).length}</span><span class="minus">−1</span>`+icon('next',14,2.5),'changes')
function setup(x){
  const pick=(a,name,val)=>button(a,`<span>${name}</span><strong>${val}</strong>`+icon('next',15,2.5),'setting')
  return `<div class="setup">
    <h2>Start a session</h2>
    <div class="rows">
    ${pick('target','Project',projects[x.project])}
    ${pick('agent','Agent',logo(x.agent,20)+agents[x.agent])}
    ${pick('agent','Model',x.model+' / '+x.effort)}
    ${pick('access','Access',x.access||'Choose')}
    </div>
    ${button('options',icon('settings',18)+(x.plan?'Plan first':'Start immediately')+' / '+(x.tree?'New worktree':'Current checkout')+icon('next',13,2.5),'trace')}
  </div>`
}

function chat(p){
  const x=itemOf(p),fresh=p.id===-1
  return nav(fresh?(p.i===2?'Max’s PC':'New conversation'):x.title,fresh?'':projects[x.project],round('options','more','Conversation options'))+warning(p)+`<div class="scroll thread">
    ${fresh&&p.i===2?setup(x):fresh?`<div class="newchat">
      ${p.i===1?`<div class="cutout">${terrain}</div>`:`<img src="assets/ambio.svg" width="54" alt="Ambio">`}
      <h2>What’s next?</h2>
      ${button('target',icon('folder',19)+projects[x.project]+icon('down',15,2.2),'target')}
      </div>`:`<div class="stamp">Today, 9:${x.id===0?'38':'12'} AM</div>
      <p class="bubble">${escapeText(x.ask)}</p>
      <div class="say">${logo(x.agent)}${agents[x.agent]}</div>
      ${button('steps',icon('terminal',16)+(x.details?'Hide activity':'View activity')+icon(x.details?'down':'next',13,2.5),'trace')}
      ${x.details?`<div class="traceList">Read ${changes(x)[0][0]}<br>${x.type==='busy'?'Checking dependencies':'Updated '+changes(x)[0][0]}</div>`:''}
      <p class="reply">${escapeText(x.reply)}</p>
      ${x.type==='allow'?question(p,x,true):(x.type==='done'||x.type==='stopped')&&!x.custom?changeLink(x):''}
      ${x.extra.map(([who,msg])=>who==='me'?`<p class="bubble">${escapeText(msg)}</p>`:`<p class="notice">${escapeText(msg)}</p>`).join('')}
      ${x.type==='busy'?`<p class="doing"><i class="spin"></i>${escapeText(x.preview)}</p>`:''}`}
    </div>
    <div class="composer ${p.i===0&&!fresh?'compact':''} ${p.i===2&&fresh?'minimal':''}">
    <textarea rows="1" placeholder="Message ${agents[x.agent]}" aria-label="Message ${agents[x.agent]}" ${p.offline?'disabled':''}>${escapeText(x.draft)}</textarea>
    <div>${button('agent',logo(x.agent,18)+x.model+icon('down',12,2.7),'model','Agent and model')}
    ${button('access',icon('shield',16)+(x.access||'Access'),'access','Access level')}
    ${round('options','settings','Plan and worktree',x.plan||x.tree?'active':'')}
    ${x.type==='busy'&&!x.draft?button('stop','<i></i>','round primary send','Stop agent'):round('send','send','Send message','primary send')}
    </div></div>`
}

function review(p){
  const x=itemOf(p),files=changes(x)
  if(p.page==='file'){
    const [name,del,add]=files[p.file]
    return nav(name,'Changes')+`<div class="scroll diff"><div>@@ -21,2 +21,${del?2:3} @@</div>${del?`<del>− ${escapeText(del)}</del>`:''}<ins>+ ${escapeText(add)}</ins></div>`
  }
  return nav('Changes',projects[x.project])+`<div class="scroll page review"><h2>${escapeText(x.title)}</h2><p>${escapeText(x.reply)}</p>
    <div class="say">${logo(x.agent,18)}${agents[x.agent]}</div>
    <section class="group"><h2>Files</h2><div class="rows">${files.map(([name,del],i)=>button('file:'+i,icon('file',19)+`<span>${name}</span><span class="plus">+1</span>${del?'<span class="minus">−1</span>':''}`+icon('next',15),'setting')).join('')}</div></section></div>`
}
const setting=(title,value)=>`<div class="setting"><span>${title}</span>${value}</div>`
function machine(p){
  return nav('Computer')+`<div class="scroll page machine">
    <div class="machineTop">${icon('monitor',62,1.2)}<h2>Max’s PC</h2><span class="${p.offline?'':'busy'}">${p.offline?'Offline':'Connected via relay'}</span></div>
    <h3>Paired projects</h3><div class="rows">${projects.map((name,i)=>button('scope:'+i,icon('folder',20)+'<span>'+name+'</span>'+icon('next',15,2.5),'setting')).join('')}</div>
    <h3>Access from this iPhone</h3><div class="rows">${setting('Start and stop agents','Yes')}${setting('Answer requests','Yes')}${setting('Commit and push','No')}</div>
    <p>Manage permissions in Ambio on your computer.</p>
    ${button('toggle',p.offline?'Reconnect':'Simulate disconnection','wide')}${button('pair',icon('scan',18)+'Pair another computer','wide')}
    </div>`
}
function pairing(p){
  return nav('Pair computer')+`<div class="scroll page pairing">
    <h1>Scan the code</h1><p>On your computer, open Ambio’s Settings, choose Devices, then select Pair a phone.</p>
    <div class="scanner">${icon('scan',241,.6)}<div class="pattern">${Array.from({length:169},(_,i)=>'<i style="opacity:'+((Math.sin(i*379.6)>0)?1:0)+'"></i>').join('')}</div></div>
    ${button('connect','Simulate scan','wide primary')}<small>No camera or real connection is used.</small>
    </div>`
}
function search(p){
  return nav('Search')+`<div class="page search"><label>${icon('search',21)}<input type="search" placeholder="Search sessions" aria-label="Search sessions" value="${escapeText(p.query)}"></label></div>
    <div class="scroll page" data-result>${results(p)}</div>`
}
const results=p=>group(p,projectName(p),selected(p).filter(x=>[x.title,projects[x.project],agents[x.agent],x.preview].join(' ').toLowerCase().includes(p.query.toLowerCase().trim())))||'<div class="empty">No matching sessions</div>'
function sheet(p){
  if(!p.sheet)return ''
  const x=itemOf(p)
  const opt=(a,text,on=false,detail='')=>button(a,`<span>${text}${detail?'<small>'+detail+'</small>':''}</span>${on?icon('check',21,2.6):''}`,'option'+(on?' chosen':''))
  const toggle=(a,text,on)=>button(a,`${text}<span class="toggle ${on?'yes':''}"></span>`,'option')
  let title,content
  switch(p.sheet){
    case 'projects': case 'target':
      title='Project'
      content=(p.sheet==='target'?[]:[-1]).concat([0,1,2]).map(i=>opt('project:'+i,(projects[i]||'All projects'),(p.sheet==='target'?x.project:p.project)===i)).join('')
      break
    case 'agent':
      title='Agent and model'
      content=(p.id===-1?`<div class="seg">${Object.entries(agents).map(([key,name])=>button('agentkey:'+key,logo(key,20)+name,x.agent===key?'chosen':'')).join('')}</div>`:`<div class="say">${logo(x.agent,21)}${agents[x.agent]}</div>`)
        +models[x.agent].map(m=>opt('model:'+m,m,m===x.model)).join('')+'<h3>Effort</h3><div class="seg">'+['Low','Medium','High'].map(v=>button('effort:'+v,v,x.effort===v?'chosen':'')).join('')+'</div>'
      break
    case 'access':
      title='Access'
      content=opt('level:Ask me','Ask me',x.access==='Ask me',x.agent==='codex'?'Ask before leaving the project sandbox.':'Ask before editing files or running commands.')
        +(x.agent==='claude'?opt('level:Allow edits','Allow edits',x.access==='Allow edits','Ask before running commands.'):'' )
        +opt('level:Auto','Auto',x.access==='Auto','Let the agent review routine actions.')
      break
    case 'options':
      title='Conversation'
      content=(p.id===-1?opt('target',projects[x.project],false,'Project')+toggle('tree','Use a new worktree',x.tree):x.custom?'':button('review',icon('file',20)+'View changes'+icon('next',15),'option'))
        +toggle('plan','Plan first',x.plan)+button('agent',logo(x.agent,20)+x.model+' / '+x.effort+icon('next',15),'option')+button('access',icon('shield',20)+(x.access||'Choose access')+icon('next',15),'option')
      break
    case 'stop':
      title='Stop this agent?'
      content=button('confirmstop','Stop agent','wide deny')+button('close','Keep working','wide')
      break
    case 'paired':
      title='Max’s PC'
      content='<p>Allow this iPhone to follow sessions, send messages and answer requests for Ambio, Harbor and Field Notes?</p>'+button('finish','Pair computer','wide primary')
      break
  }
  return `<div class="shade" data-do="close"></div><section role="dialog" aria-label="${title}" class="sheet"><div class="grab"></div><div class="sheetTitle">${title}${round('close','x','Close')}</div>${content}</section>`
}

function paint(p,motion=''){
  const el=p.el
  const scroll=el.querySelector('.scroll')?.scrollTop||0
  const sameSheet=el.querySelector('.sheet')?.ariaLabel
  const view=({home,chat,new:chat,machine,search,review,file:review,pair:pairing})[p.page](p)
  el.classList.toggle('scenery',p.i===1&&p.page==='home')
  if(chosen&&p.i===1){
    el.classList.toggle('workspace',p.page!=='chat')
    el.classList.toggle('inbox',p.page==='chat')
    el.classList.toggle('all',p.page==='home'&&p.project===-1)
  }
  el.innerHTML=statusBar+`<div class="screen ${motion}" ${p.sheet?'inert':''}>${view}</div>`+sheet(p)+'<div class="handle"></div>'
  const scroller=el.querySelector('.scroll')
  if(!motion)scroller.scrollTop=scroll
  if(motion==='return')scroller.scrollTop=p.restore||0
  if(motion==='bottom'||(p.page==='chat'&&motion==='push'))scroller.scrollTop=scroller.scrollHeight
  if(p.page==='search'&&!p.sheet)el.querySelector('input').focus({preventScroll:true})
  if(p.sheet){
    const modal=el.querySelector('.sheet')
    if(modal.ariaLabel===sameSheet)modal.style.animation='none'
    modal.querySelector('button').focus({preventScroll:true})
  }
  updateSend(p)
  mark()
}
function updateSend(p){
  const area=p.el.querySelector('textarea')
  if(!area)return
  const x=itemOf(p)
  area.closest('.composer').classList.toggle('written',!!x.draft)
  const btn=p.el.querySelector('.send')
  const stop=x.type==='busy'&&!x.draft.trim()
  btn.dataset.do=stop?'stop':'send'
  btn.ariaLabel=stop?'Stop agent':'Send message'
  btn.innerHTML=stop?'<i></i>':icon('send',21,2.5)
  btn.disabled=p.offline||(!stop&&!x.draft.trim())
  area.style.height='auto'
  area.style.height=Math.min(area.scrollHeight+3,102)+'px'
}
function go(p,page){
  p.stack.push({page:p.page,scroll:p.el.querySelector('.scroll')?.scrollTop||0,id:p.id})
  p.sheet=''
  p.page=page
  paint(p,'push')
}
function start(p){
  p.draft={id:-1,project:Math.max(0,p.project),agent:'claude',model:'Opus',effort:'High',draft:'',extra:[],type:'draft',custom:true}
  p.id=-1
}
function send(p){
  const x=itemOf(p)
  if(!x.draft.trim()||p.offline)return
  if(!x.access){p.sheet='access';p.pending=true;paint(p);return}
  if(p.page==='new'){
    x.ask=x.draft.trim()
    x.title=x.ask.slice(0,45)
    x.id=p.id=p.items.length
    x.reply=x.plan?'I’ll outline a plan before making changes.':'I’ll take a look at the project first.'
    p.items.unshift(x)
    p.page='chat'
    if(p.project!==-1)p.project=x.project
  }else x.extra.push(['me',x.draft])
  x.preview=x.plan?'Planning':'Reading project files'
  x.type='busy';x.draft='';x.time='now'
  p.sheet=''
  paint(p,'bottom')
}
function act(p,action){
  const [a,v]=action.split(':')
  const x=itemOf(p)
  if(['projects','agent','options','target','access','stop'].includes(a)){p.sheet=a;paint(p);return}
  if(['search','machine','pair','review','new','chat','file'].includes(a)){
    if(a==='search')p.query=''
    if(a==='new')start(p)
    if(a==='chat')p.id=+v
    if(a==='file')p.file=+v
    go(p,a)
    if(a==='new')p.el.querySelector('textarea').focus({preventScroll:true})
    return
  }
  let motion=''
  switch(a){
    case 'back':{
      const prev=p.stack.pop()||{page:'home',id:0}
      p.page=prev.page;p.restore=prev.scroll;p.id=prev.id;p.sheet=''
      motion='return';break
    }
    case 'close':p.sheet='';p.pending=false;break
    case 'scope':p.stack=[];p.page='home';p.project=+v;motion='return';p.restore=0;break
    case 'project':
      if(p.sheet==='target')x.project=+v
      else {p.project=+v;motion='change'}
      p.sheet='';break
    case 'agentkey':x.agent=v;x.model=models[v][0];x.access=undefined;break
    case 'model':x.model=v;break
    case 'effort':x.effort=v;break
    case 'plan':case 'tree':x[a]=!x[a];break
    case 'level':x.access=v;p.sheet='';if(p.pending){p.pending=false;send(p);return}break
    case 'steps':x.details=!x.details;break
    case 'now':case 'list':p.tab=a==='now'?0:1;motion='change';break
    case 'send':send(p);return
    case 'confirmstop':x.type='stopped';x.preview='Stopped';x.extra.push(['system','You stopped this agent.']);p.sheet='';break
    case 'allow':case 'deny':{
      const item=p.items.find(z=>z.id===0)
      const allow=a==='allow'
      item.type=allow?'busy':'stopped'
      item.preview=allow?'Running reconnection tests':'Permission denied'
      item.extra.push(['system',allow?'You allowed the test run.':'You denied the test run.'])
      if(p.page==='chat')motion='bottom'
      if(allow)p.timer=setTimeout(()=>{
        if(item.type!=='busy'||item.preview!=='Running reconnection tests')return
        item.preview='All 8 tests passed';item.type='done';item.extra.push(['system',item.preview])
        if(p.el.querySelector(':focus:is(textarea,input)')||p.sheet)return
        if(p.page==='home'||p.page==='chat'&&p.id===0)paint(p,p.page==='chat'?'bottom':'')
      },4800)
      break
    }
    case 'toggle':p.offline=!p.offline;break
    case 'connect':p.sheet='paired';break
    case 'finish':p.offline=false;p.page='home';p.id=0;p.sheet='';p.stack=[];motion='change';break
  }
  paint(p,motion)
}
function mark(){
  document.querySelectorAll('[data-jump]').forEach(b=>b.setAttribute('aria-pressed',phones.every(p=>p.page===b.dataset.jump)))
}
function jump(page){
  for(const p of phones){
    p.id=page==='review'?3:0
    if(page==='new')start(p)
    p.query='';p.sheet='';p.pending=false
    p.page=page;p.stack=page==='home'?[]:[{page:'home',id:0}]
    if(page==='home')p.tab=0
    if(page==='review')p.stack.push({page:'chat',id:3})
    paint(p,'push')
  }
}
function theme(){
  const choice=document.querySelector('#theme').value
  phones.forEach(p=>p.el.classList.toggle('dark',choice==='dark'||choice==='default'&&p.i===2))
}

function restore(){
  phones.forEach(p=>{reset(p);paint(p,'change')})
  theme()
}
for(const p of phones){
  p.el.addEventListener('focusin',e=>{
    if(e.target.tagName==='TEXTAREA')e.target.closest('.composer').classList.add('editing')
  })
  p.el.addEventListener('focusout',e=>{
    const box=e.target.closest('.composer')
    if(box&&!box.contains(e.relatedTarget))box.classList.remove('editing')
  })
  p.el.addEventListener('scroll',e=>{
    if(e.target.matches('.scenic'))p.el.querySelector('.status').classList.toggle('pinned',e.target.scrollTop>15)
  },true)
  p.el.addEventListener('click',e=>{
    const action=e.target.closest('[data-do]')?.dataset.do
    if(action)act(p,action)
  })
  p.el.addEventListener('input',e=>{
    if(e.target.tagName==='TEXTAREA'){
      itemOf(p).draft=e.target.value
      updateSend(p)
    }else if(e.target.type==='search'){
      p.query=e.target.value
      p.el.querySelector('[data-result]').innerHTML=results(p)
    }
  })
  p.el.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&e.target.tagName==='TEXTAREA'&&!e.shiftKey&&!e.isComposing){
      e.preventDefault();send(p)
    }
    if(e.key==='Escape'){
      e.preventDefault()
      if(p.sheet||p.page!=='home')act(p,p.sheet?'close':'back')
    }
  })
}
document.querySelectorAll('[data-jump]').forEach(b=>b.onclick=()=>jump(b.dataset.jump))
document.querySelector('#theme').onchange=theme
document.querySelector('#reset').innerHTML=icon('reset',20)
document.querySelector('#reset').onclick=restore
window.addEventListener('resize',sizeGallery)
sizeGallery();restore()

// Gesture equivalents of Close and Back for touch previews.
for(const p of phones){
  let drag
  p.el.addEventListener('pointerdown',e=>{
    if(e.target.matches('.grab,.sheetTitle') && p.sheet) {
      const el=e.target.closest('.sheet')
      drag={el,from:e.clientY,kind:'sheet',distance:0}
    }else if(!p.sheet && p.page!=='home' && e.clientX-p.el.getBoundingClientRect().left<22){
      drag={el:p.el.querySelector('.screen'),from:e.clientX,kind:'edge',distance:0}
    }else return
    e.target.setPointerCapture(e.pointerId)
  })
  p.el.addEventListener('pointermove',e=>{
    if(!drag)return
    const axis=drag.kind==='sheet'?'Y':'X'
    drag.distance=Math.max(0,e['client'+axis]-drag.from)
    drag.el.style.transform='translate'+axis+'('+drag.distance+'px)'
  })
  function endDrag(e){
    if(!drag)return
    drag.el.style.transform=''
    if(e.type==='pointerup'&&drag.distance>58)act(p,drag.kind==='sheet'?'close':'back')
    drag=null
  }
  p.el.addEventListener('pointerup',endDrag)
  p.el.addEventListener('pointercancel',endDrag)
}
