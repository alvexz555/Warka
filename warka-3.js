
function renderScheduledPosts(items,start,end,timezone){
  const count=document.getElementById('scheduled-overview-count'),period=document.getElementById('scheduled-overview-period');
  if(count)count.textContent=String(items.length);
  if(period)period.textContent=`${start} a ${end} · ${timezone}`;
  const roots=['scheduled-list','scheduled-overview-list'].map(id=>document.getElementById(id)).filter(Boolean);
  roots.forEach(root=>{
    root.replaceChildren();
    if(!items.length){const empty=document.createElement('p');empty.className='empty-note';empty.textContent='Nenhuma publicação agendada encontrada neste período.';root.appendChild(empty);return;}
    items.forEach(({post,date})=>{
      const card=document.createElement('article');card.style.cssText='padding:12px 0;border-bottom:1px solid #f0f0f1';
      const title=document.createElement('b');title.textContent=safePostText(post);title.style.cssText='display:block;font-size:12px;overflow-wrap:anywhere';card.appendChild(title);
      const channels=safePostChannels(post),meta=document.createElement('small');meta.textContent=date+(channels?' · '+channels:'');meta.style.cssText='display:block;color:#888;font-size:11px;margin-top:4px';card.appendChild(meta);root.appendChild(card);
    });
  });
}
let scheduledRequestId=0;
async function loadScheduledPosts(){
  const requestId=++scheduledRequestId;
  resetScheduledCount('Consultando agendamentos…');
  try{
    const brandId=document.getElementById('scheduled-brand').value,timezone=document.getElementById('scheduled-timezone').value.trim();
    const start=document.getElementById('scheduled-start').value,end=document.getElementById('scheduled-end').value;
    if(!brandId)throw new Error('Selecione uma marca da conta Metricool.');
    if(!isValidTimeZone(timezone))throw new Error('Selecione um fuso horário IANA válido para esta marca.');
    if(!isValidCalendarDate(start)||!isValidCalendarDate(end)||start>end)throw new Error('Informe um período válido: a data inicial deve ser anterior ou igual à final.');
    updateScheduledPeriod();setScheduledNote('Consultando somente publicações já agendadas…','loading');
    const params=new URLSearchParams({blog_id:brandId,start,end,timezone,extendedRange:String(document.getElementById('scheduled-extended').checked)});
    const data=await metricoolRequest('/api/metricool/scheduled-posts?'+params.toString());
    const parsed=parseScheduledPosts(data?.result,start,end,timezone);
    if(!parsed.ok)throw new Error(parsed.error);
    if(requestId!==scheduledRequestId)return;
    renderScheduledPosts(parsed.posts,start,end,timezone);
    setScheduledNote(`Consulta concluída: ${parsed.posts.length} publicação(ões) agendada(s) entre ${start} e ${end} (${timezone}).`,'ready');
  }catch(error){
    if(requestId!==scheduledRequestId)return;
    resetScheduledCount(error.message||'Não foi possível consultar os agendamentos.');
    setScheduledNote(error.message||'Não foi possível consultar os agendamentos.','error');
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
  const payload=extractMetricoolPayload(result);
  const found=findMetricoolBrands(payload),recognized=Array.isArray(found);
  metricoolBrands=recognized?found.filter(item=>item&&typeof item==='object'):[];
  const usableBrands=metricoolBrands.filter(item=>{const id=getBrandBlogId(item);return id!==null&&id!==undefined&&String(id)!=='';});
  const brandSelect=document.getElementById('scheduled-brand'),previousBrand=brandSelect?.value||'';
  const previousStillAvailable=previousBrand&&usableBrands.some(item=>String(getBrandBlogId(item))===previousBrand);
  if(brandSelect){
    brandSelect.replaceChildren();const prompt=document.createElement('option');prompt.value='';prompt.textContent=usableBrands.length?'Selecione uma marca':'Nenhuma marca disponível';brandSelect.appendChild(prompt);
    metricoolBrands.forEach((brand,index)=>{
      const id=getBrandBlogId(brand);if(id===null||id===undefined||String(id)==='')return;
      const option=document.createElement('option');option.value=String(id);
      const name=brand.name||brand.brandName||brand.blogName||brand.label||('Marca '+(index+1));
      const timezone=getBrandTimezone(brand);option.textContent=String(name)+(timezone?' · '+timezone:'');brandSelect.appendChild(option);
    });
    if(previousStillAvailable)brandSelect.value=previousBrand;
  }
  if(previousBrand&&!previousStillAvailable){
    const timezoneInput=document.getElementById('scheduled-timezone'),startInput=document.getElementById('scheduled-start'),endInput=document.getElementById('scheduled-end');
    if(timezoneInput)timezoneInput.value='';if(startInput)startInput.value='';if(endInput)endInput.value='';
    if(typeof updateScheduledPeriod==='function')updateScheduledPeriod();if(typeof resetScheduledCount==='function')resetScheduledCount('A marca anterior não está disponível; escolha uma marca para consultar.');
  }
  if(root){
    root.replaceChildren();const heading=document.createElement('b');heading.textContent='Marcas da conta';heading.style.fontSize='12px';root.appendChild(heading);
    const account=document.createElement('p');account.textContent='Conta autorizada: Metricool · O MCP não disponibiliza o e-mail Google/Metricool do titular.';account.style.cssText='color:#777;font-size:11px;margin:6px 0 10px';root.appendChild(account);
    if(!recognized||!usableBrands.length){
      const empty=document.createElement('p');empty.textContent=!recognized?'A resposta do Metricool não contém uma lista de marcas reconhecível.':'A conta Metricool não retornou marcas selecionáveis.';empty.style.cssText='color:#999;font-size:11px;margin:0';root.appendChild(empty);
    }else{
      usableBrands.forEach((brand,index)=>{
        const card=document.createElement('div');card.style.cssText='padding:10px;border:1px solid #ececef;border-radius:8px;margin-top:7px';
        const name=document.createElement('b');name.textContent=String(brand.name||brand.brandName||brand.blogName||brand.label||('Marca '+(index+1)));name.style.fontSize='12px';card.appendChild(name);
        const id=getBrandBlogId(brand);const meta=document.createElement('small');meta.textContent='ID: '+String(id);meta.style.cssText='display:block;color:#999;font-size:10px;margin-top:3px';card.appendChild(meta);
        const timezone=getBrandTimezone(brand),zone=document.createElement('small');zone.textContent='Fuso horário: '+(timezone||'não informado pela marca');zone.style.cssText='display:block;color:#999;font-size:10px;margin-top:3px';card.appendChild(zone);root.appendChild(card);
      });
    }
  }
  if(usableBrands.length){
    // Consulta automática: mantém a marca escolhida ou usa a primeira,
    // preenche fuso/período e já carrega o número real na Visão geral.
    const chosenId=previousStillAvailable?previousBrand:String(getBrandBlogId(usableBrands[0]));
    if(brandSelect)brandSelect.value=chosenId;
    selectScheduledBrand(chosenId);
    const timezone=document.getElementById('scheduled-timezone')?.value.trim();
    if(timezone&&typeof loadScheduledPosts==='function'){
      setScheduledNote('Marca selecionada automaticamente. Carregando agendamentos do período…','loading');
      loadScheduledPosts();
    }else{
      setScheduledNote('Marca carregada, mas sem fuso horário informado. Selecione um fuso IANA em Conteúdo para consultar.','brandsReady');
    }
    return {ok:true,count:usableBrands.length};
  }
  if(recognized){setScheduledNote('Consulta concluída: a conta não retornou marcas selecionáveis.','brandsEmpty');return {ok:true,count:0};}
  setScheduledNote('A resposta do Metricool não permitiu identificar marcas. Tente carregar novamente.','brandsError');
  return {ok:false,count:0};
}
