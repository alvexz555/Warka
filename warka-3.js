
function renderScheduledPosts(items,start,end,timezone){
  const root=document.getElementById('scheduled-list');root.replaceChildren();
  const count=document.getElementById('scheduled-overview-count'),period=document.getElementById('scheduled-overview-period');
  count.textContent=String(items.length);period.textContent=`${start} a ${end} · ${timezone}`;
  if(!items.length){const empty=document.createElement('p');empty.className='empty-note';empty.textContent='Nenhuma publicação agendada encontrada neste período.';root.appendChild(empty);return;}
  items.forEach(({post,date})=>{
    const card=document.createElement('article');card.style.cssText='padding:12px 0;border-bottom:1px solid #f0f0f1';
    const title=document.createElement('b');title.textContent=safePostText(post);title.style.cssText='display:block;font-size:12px;overflow-wrap:anywhere';card.appendChild(title);
    const meta=document.createElement('small');meta.textContent=date+(safePostChannels(post)?' · '+safePostChannels(post):'');meta.style.cssText='display:block;color:#888;font-size:11px;margin-top:4px';card.appendChild(meta);root.appendChild(card);
  });
}
async function loadScheduledPosts(){
  const root=document.getElementById('scheduled-list');root.replaceChildren();resetScheduledCount();
  try{
    const brandId=document.getElementById('scheduled-brand').value,timezone=document.getElementById('scheduled-timezone').value.trim();
    const start=document.getElementById('scheduled-start').value,end=document.getElementById('scheduled-end').value;
    if(!brandId)throw new Error('Selecione uma marca da conta Metricool.');
    if(!isValidTimeZone(timezone))throw new Error('Selecione um fuso horário IANA válido para esta marca.');
    if(!start||!end||start>end)throw new Error('Informe um período válido: a data inicial deve ser anterior ou igual à final.');
    updateScheduledPeriod();setScheduledNote('Carregando publicações agendadas…','loading');
    const params=new URLSearchParams({blog_id:brandId,start,end,timezone,extendedRange:String(document.getElementById('scheduled-extended').checked)});
    const data=await metricoolRequest('/api/metricool/scheduled-posts?'+params.toString());
    const parsed=parseScheduledPosts(data?.result,start,end,timezone);
    if(!parsed.ok)throw new Error(parsed.error);
    renderScheduledPosts(parsed.posts,start,end,timezone);
    setScheduledNote(`Consulta concluída: ${parsed.posts.length} publicação(ões) agendada(s) entre ${start} e ${end} (${timezone}).`,'ready');
  }catch(error){
    root.replaceChildren();setScheduledNote(error.message||'Não foi possível consultar os agendamentos.','error');
    const count=document.getElementById('scheduled-overview-count');count.textContent='—';document.getElementById('scheduled-overview-period').textContent='Consulta não concluída';
  }
}

function findMetricoolBrands(value,depth=0){
  if(depth>6||value==null)return null;
  if(Array.isArray(value))return value;
  if(typeof value!=='object')return null;
  for(const key of ['brands','data','items']){
    if(Array.isArray(value[key]))return value[key];
  }
  for(const child of Object.values(value)){
    const found=findMetricoolBrands(child,depth+1);
    if(found)return found;
  }
  return null;
}
function renderMetricoolBrands(result){
  const root=document.getElementById('metricool-brands');
  if(!root)return;
  const payload=extractMetricoolPayload(result);
  const brands=findMetricoolBrands(payload);
  metricoolBrands=Array.isArray(brands)?brands.filter(item=>item&&typeof item==='object'):[];
  const usableBrands=metricoolBrands.filter(item=>{const id=getBrandBlogId(item);return id!==null&&id!==undefined&&String(id)!=='';});
  const contentNote=document.getElementById('metricool-content-note');if(contentNote)contentNote.textContent=usableBrands.length?'Marcas carregadas. Escolha uma marca, confirme o período e atualize para consultar.':'Não foi possível identificar marcas selecionáveis na resposta do Metricool.';
  const brandSelect=document.getElementById('scheduled-brand');
  if(brandSelect){brandSelect.replaceChildren();const prompt=document.createElement('option');prompt.value='';prompt.textContent=metricoolBrands.length?'Selecione uma marca':'Nenhuma marca identificada';brandSelect.appendChild(prompt);metricoolBrands.forEach((brand,index)=>{const id=getBrandBlogId(brand);if(id===null||id===undefined||String(id)==='')return;const option=document.createElement('option');option.value=String(id);option.textContent=brand.name||brand.brandName||brand.blogName||brand.label||('Marca '+(index+1));brandSelect.appendChild(option);});}
  root.replaceChildren();
  const heading=document.createElement('b');heading.textContent='Marcas da conta';heading.style.fontSize='12px';root.appendChild(heading);
  const account=document.createElement('p');account.textContent='Conta autorizada: Metricool · O MCP não disponibiliza o e-mail Google/Metricool do titular.';account.style.cssText='color:#777;font-size:11px;margin:6px 0 10px';root.appendChild(account);
  if(!brands||!brands.length){
    const empty=document.createElement('p');empty.textContent='A consulta respondeu, mas não foi possível identificar uma lista de marcas. Veja o retorno técnico abaixo.';empty.style.cssText='color:#999;font-size:11px;margin:0';root.appendChild(empty);return;
  }
  brands.forEach((brand,index)=>{
    const card=document.createElement('div');card.style.cssText='padding:10px;border:1px solid #ececef;border-radius:8px;margin-top:7px';
    const name=document.createElement('b');name.textContent=brand.name||brand.brandName||brand.blogName||brand.label||('Marca '+(index+1));name.style.fontSize='12px';card.appendChild(name);
    const id=brand.blogId??brand.blog_id??brand.id;
    if(id!==undefined&&id!==null){const meta=document.createElement('small');meta.textContent='ID: '+id;meta.style.cssText='display:block;color:#999;font-size:10px;margin-top:3px';card.appendChild(meta);}
    const timezone=getBrandTimezone(brand);if(timezone){const zone=document.createElement('small');zone.textContent='Fuso: '+timezone;zone.style.cssText='display:block;color:#999;font-size:10px;margin-top:3px';card.appendChild(zone);}
    root.appendChild(card);
  });
}