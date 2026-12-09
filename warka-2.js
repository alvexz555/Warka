
function setScheduledNote(message,state='info'){
  const note=document.getElementById('metricool-content-note');if(note)note.textContent=message;
  const labels={loading:'Consultando…',error:'Falha',ready:'Agendamentos carregados',brandsLoading:'Carregando marcas…',brandsReady:'Marcas carregadas',brandsEmpty:'Sem marcas',brandsError:'Falha ao carregar marcas'};
  const badge=document.getElementById('metricool-content-badge');
  if(badge){badge.textContent=labels[state]||'Aguardando';badge.className='tag '+(['ready','brandsReady'].includes(state)?'good':['error','brandsError','brandsEmpty'].includes(state)?'warn':'');}
}
function setScheduledListMessage(rootId,message){
  const root=document.getElementById(rootId);if(!root)return;
  root.replaceChildren();const note=document.createElement('p');note.className='empty-note';note.textContent=message;root.appendChild(note);
}
function defaultMonthRange(timezone){
  const now=new Date();
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  const y=Number(parts.year),m=Number(parts.month);
  return {start:`${parts.year}-${parts.month}-01`,end:`${parts.year}-${parts.month}-${String(new Date(Date.UTC(y,m,0)).getUTCDate()).padStart(2,'0')}`};
}
function updateScheduledPeriod(){
  const start=document.getElementById('scheduled-start')?.value||'—',end=document.getElementById('scheduled-end')?.value||'—',tz=document.getElementById('scheduled-timezone')?.value.trim()||'fuso não definido',extended=document.getElementById('scheduled-extended')?.checked||false;
  const period=document.getElementById('scheduled-period');if(period)period.textContent=`Período: ${start} a ${end} · ${tz} · estendido: ${extended?'sim':'não'}`;
}
function selectScheduledBrand(brandId){
  const brand=metricoolBrands.find(item=>String(getBrandBlogId(item))===String(brandId));
  const tzInput=document.getElementById('scheduled-timezone');if(!brand||!tzInput)return;
  const zone=getBrandTimezone(brand);tzInput.value=zone;
  if(zone){const range=defaultMonthRange(zone);document.getElementById('scheduled-start').value=range.start;document.getElementById('scheduled-end').value=range.end;}
  else{document.getElementById('scheduled-start').value='';document.getElementById('scheduled-end').value='';}
  if(typeof scheduledRequestId==='number')scheduledRequestId++;
  setScheduledNote(zone?'Fuso horário carregado dos dados desta marca. Revise o período e consulte os agendamentos.':'Esta marca não informou fuso horário. Datas não foram sugeridas; selecione um fuso IANA antes de consultar.');
  updateScheduledPeriod();resetScheduledCount('Consulte os agendamentos desta marca para ver a lista.');
}
function resetScheduledCount(message='Aguardando consulta do período'){
  const count=document.getElementById('scheduled-overview-count');if(count)count.textContent='—';
  const period=document.getElementById('scheduled-overview-period');if(period)period.textContent=message;
  setScheduledListMessage('scheduled-list',message);
  setScheduledListMessage('scheduled-overview-list',message);
}
function extractScheduledPosts(payload){
  if(payload&&typeof payload==='object'&&payload.isError===true)return {ok:false,error:'O Metricool MCP informou falha na consulta.'};
  let value=payload;
  if(value?.structuredContent)value=value.structuredContent;
  else if(Array.isArray(value?.content)){
    const text=value.content.find(part=>part?.type==='text'&&typeof part.text==='string')?.text;
    if(!text)return {ok:false,error:'A resposta do Metricool não contém dados estruturados reconhecíveis.'};
    try{value=JSON.parse(text);}catch{return {ok:false,error:'A resposta do Metricool não está em um formato JSON reconhecido.'};}
  }
  if(Array.isArray(value))return {ok:true,posts:value};
  function findKnown(node,depth=0){
    if(depth>5||!node||typeof node!=='object')return null;
    if(Array.isArray(node))return node;
    for(const key of ['scheduledPosts','scheduled_posts','posts','items'])if(Array.isArray(node[key]))return node[key];
    for(const key of ['data','result']){const found=findKnown(node[key],depth+1);if(found)return found;}
    return null;
  }
  const posts=findKnown(value);
  return posts?{ok:true,posts}:{ok:false,error:'A consulta respondeu, mas o formato das publicações ainda não é reconhecido. Nenhuma contagem foi estimada.'};
}
function isValidCalendarDate(value){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00.000Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
}
function scheduledPostDate(post,timezone){
  const keys=['scheduledAt','scheduled_at','publishAt','publish_at','publishDate','publish_date','dateTime','datetime','date'];
  const publication=post?.publicationDate;
  if(publication&&typeof publication==='object'&&typeof publication.dateTime==='string'){
    const local=publication.dateTime.trim();
    const date=local.slice(0,10);
    if(publication.timezone===timezone&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(local)&&isValidCalendarDate(date))return date;
    if(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(local)){const d=new Date(local);if(Number.isFinite(d.getTime())){const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}}
    return null;
  }
  let raw=null;for(const key of keys){if(typeof post?.[key]==='string'&&post[key].trim()){raw=post[key].trim();break;}}
  if(!raw)return null;
  const dateOnly=raw.match(/^(\d{4}-\d{2}-\d{2})$/);if(dateOnly)return isValidCalendarDate(dateOnly[1])?dateOnly[1]:null;
  const iso=raw.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i);
  if(!iso||!isValidCalendarDate(raw.slice(0,10)))return null;
  const date=new Date(raw);if(!Number.isFinite(date.getTime()))return null;
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function parseScheduledPosts(payload,start,end,timezone){
  const extracted=extractScheduledPosts(payload);if(!extracted.ok)return extracted;
  const dates=[];
  for(const post of extracted.posts){
    if(!post||typeof post!=='object'||Array.isArray(post))return {ok:false,error:'O formato de uma publicação retornada não foi reconhecido; a contagem não será exibida.'};
    const date=scheduledPostDate(post,timezone);if(!date)return {ok:false,error:'Uma publicação retornada não tem data agendada reconhecível; a contagem não será exibida.'};
    dates.push({post,date});
  }
  return {ok:true,posts:dates.filter(item=>item.date>=start&&item.date<=end)};
}
function safePostText(post){
  for(const key of ['title','caption','text','message','content'])if(typeof post?.[key]==='string'&&post[key].trim())return post[key].trim().slice(0,400);
  return 'Publicação agendada';
}
function safePostChannels(post){
  const value=post?.providers??post?.networks??post?.channels??post?.socialNetworks??post?.social_networks;
  if(!Array.isArray(value))return '';
  return value.map(item=>typeof item==='string'?item:(item?.name||item?.network||item?.platform||'')).filter(x=>typeof x==='string'&&x).join(' · ').slice(0,120);
}