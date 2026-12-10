// Buffer integration uses the existing Warka administrative auth and read-only API.
function bufferRequest(path, options={}){
  return metricoolRequest(path, options);
}
function parseBufferScheduledPosts(payload){
  if(!payload||typeof payload!=='object'||!Array.isArray(payload.posts)){
    return {ok:false,error:'A resposta do Buffer não trouxe uma lista de publicações reconhecível.'};
  }
  const posts=[];
  for(const item of payload.posts){
    if(!item||typeof item!=='object'||Array.isArray(item)||typeof item.text!=='string'||
       !(typeof item.id==='string'||typeof item.id==='number')||!item.channel||typeof item.channel!=='object'||Array.isArray(item.channel)||
       typeof item.channel.name!=='string'||typeof item.channel.service!=='string'){
      return {ok:false,error:'Uma publicação retornada pelo Buffer tem formato incompleto; a lista não será exibida como vazia.'};
    }
    const dueAt=typeof item.dueAt==='string'?item.dueAt.trim():'';
    const match=dueAt.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/i);
    if(!match){return {ok:false,error:'Uma publicação retornada contém data inválida; a lista não será exibida como vazia.'};}
    const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]);
    const leap=year%4===0&&(year%100!==0||year%400===0);
    const monthDays=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
    const offset=match[7]&&match[7]!=='Z'?match[7].match(/^([+-])(\d{2}):(\d{2})$/):null;
    const invalidOffset=offset&&(Number(offset[2])>14||(Number(offset[2])===14&&Number(offset[3])!==0)||Number(offset[3])>59);
    if(month<1||month>12||day<1||day>monthDays[month-1]||invalidOffset||
       (match[4]!==undefined&&(Number(match[4])>23||Number(match[5])>59||Number(match[6]||0)>59))){
      return {ok:false,error:'Uma publicação retornada contém data inválida; a lista não será exibida como vazia.'};
    }
    const date=new Date(dueAt);
    if(!Number.isFinite(date.getTime()))return {ok:false,error:'Uma publicação retornada contém data inválida; a lista não será exibida como vazia.'};
    let when;
    try{when=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:match[4]!==undefined?'short':undefined}).format(date);}
    catch{return {ok:false,error:'Não foi possível interpretar uma data retornada pelo Buffer.'};}
    posts.push({text:item.text,channelName:item.channel.name,service:item.channel.service,when});
  }
  return {ok:true,posts,truncated:payload.truncated===true};
}
function bufferSetListMessage(rootId,message){
  const root=document.getElementById(rootId);if(!root)return;
  const note=document.createElement('p');note.className='empty-note';note.textContent=message;root.replaceChildren(note);
}
function appendBufferPost(root,post){
  const card=document.createElement('article');
  card.style.cssText='padding:10px 0;border-top:1px solid #ececef';
  const channel=document.createElement('b');channel.textContent=[post.channelName,post.service].filter(Boolean).join(' · ')||'Canal Buffer';
  channel.style.cssText='display:block;font-size:12px';card.appendChild(channel);
  const text=document.createElement('p');text.textContent=post.text||'Publicação sem texto';text.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;color:#555;font-size:12px;margin:5px 0';card.appendChild(text);
  const due=document.createElement('small');due.textContent='Agendada para '+post.when;due.style.cssText='color:#888;font-size:11px';card.appendChild(due);
  root.appendChild(card);
}
function renderBufferScheduledPosts(payload){
  const parsed=parseBufferScheduledPosts(payload);
  if(!parsed.ok){
    bufferSetListMessage('buffer-overview-list',parsed.error);
    bufferSetListMessage('buffer-integration-list',parsed.error);
    return parsed;
  }
  if(!parsed.posts.length){
    const message='Nenhuma publicação agendada encontrada no Buffer.';
    bufferSetListMessage('buffer-overview-list',message);
    bufferSetListMessage('buffer-integration-list',message);
    return parsed;
  }
  for(const id of ['buffer-overview-list','buffer-integration-list']){
    const root=document.getElementById(id);if(!root)continue;
    root.replaceChildren();
    parsed.posts.forEach(post=>appendBufferPost(root,post));
  }
  return parsed;
}
