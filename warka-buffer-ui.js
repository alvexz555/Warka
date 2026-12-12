let bufferConnectionState='unknown';
let bufferConfigured=null;
let bufferStatusLoading=false;
let bufferConnectLoading=false;
let bufferPostsLoading=false;
let bufferStatusRequestId=0;
function updateBufferControls(){
  const busy=bufferStatusLoading||bufferConnectLoading;
  for(const id of ['buffer-overview-connect','buffer-integration-connect']){
    const button=document.getElementById(id);if(button){
      button.disabled=busy||bufferConfigured===false||bufferConnectionState==='unknown';
      if(bufferConnectionState==='reauthorization-required')button.textContent='Reconectar Buffer';
      else if(bufferConnectionState!=='loading')button.textContent='Conectar Buffer';
    }
  }
  for(const id of ['buffer-overview-load','buffer-integration-load']){
    const button=document.getElementById(id);if(button)button.disabled=bufferConnectionState!=='connected'||bufferStatusLoading||bufferPostsLoading;
  }
}
function setBufferState(state,message){
  bufferConnectionState=state;
  if(typeof window!=='undefined'&&window.warkaOverview)window.warkaOverview.note('buffer',state);
  const details={
    loading:['Verificando…','Consultando o estado do Buffer…'],
    'not-configured':['Não configurado','Buffer não configurado no servidor Warka. A integração precisa ser configurada no servidor antes da conexão.'],
    disconnected:['Desconectado','Buffer está configurado, mas não conectado. Conecte para consultar as publicações agendadas.'],
    'reauthorization-required':['Reconexão necessária','A renovação do Buffer ficou incerta e o token de acesso não pode mais ser usado. Reconecte para retomar as consultas.'],
    connected:['Autorização salva','Autorização armazenada. Consulte os agendamentos para confirmar se o acesso ao Buffer funciona.'],
    error:['Erro','Não foi possível verificar o estado do Buffer. Confira a URL e a autenticação administrativa e tente novamente.'],
    unknown:['Não verificado','Informe o token em Integrações para verificar o Buffer.']
  };
  const [label,defaultMessage]=details[state]||details.error;
  for(const [badgeId,noteId] of [['buffer-overview-badge','buffer-overview-note'],['buffer-integration-badge','buffer-integration-note'],['buffer-connectors-status-badge',null]]){
    const badge=document.getElementById(badgeId);if(badge){badge.textContent=label;badge.className=state==='connected'?'tag good':state==='error'?'tag warn':state==='loading'?'tag':'tag warn';}
    const note=noteId&&document.getElementById(noteId);if(note)note.textContent=message||defaultMessage;
  }
  updateBufferControls();
}
function bufferErrorMessage(error,action){
  const status=Number(error?.status);
  const code=typeof error?.message==='string'?error.message:'';
  if(code==='buffer_rate_limited'||status===429)return `O Buffer limitou temporariamente as consultas (comum logo após uma transferência grande). Aguarde alguns instantes e clique em “Consultar agendamentos” de novo — os posts agendados não foram afetados.`;
  if(code==='buffer_unavailable')return `O Buffer não respondeu à consulta agora (instabilidade temporária do serviço). Tente “Consultar agendamentos” novamente em instantes; os posts agendados não foram afetados.`;
  if(code==='buffer_query_failed'||code==='buffer_response_invalid'||code==='buffer_pagination_invalid')return `O Buffer respondeu, mas a Warka não conseguiu interpretar a lista de agendamentos. Tente novamente; se persistir, avise o warko com este código: ${code}.`;
  if(code==='authorization_required'||code==='reauthorization_required')return `A autorização do Buffer precisa ser refeita. Clique em “Conectar Buffer” para reconectar e depois consulte os agendamentos.`;
  return status?`Não foi possível ${action} no Buffer (HTTP ${status}). Verifique a configuração do servidor e tente novamente.`:`Não foi possível ${action} no Buffer. Verifique a URL do backend e a autenticação administrativa.`;
}
async function refreshBufferStatus(){
  const requestId=++bufferStatusRequestId;
  bufferConfigured=null;bufferStatusLoading=true;
  setBufferState('loading');
  bufferSetListMessage('buffer-overview-list','Verificando a conexão do Buffer…');
  bufferSetListMessage('buffer-integration-list','Verificando a conexão do Buffer…');
  try{
    const data=await bufferRequest('/api/buffer/status');
    if(requestId!==bufferStatusRequestId)return {ok:false,stale:true};
    if(typeof data?.connected!=='boolean'||typeof data?.configured!=='boolean'||(data.connected&&!data.configured)||
       (data.reauthorizationRequired!==undefined&&typeof data.reauthorizationRequired!=='boolean')||
       (data.reauthorizationRequired===true&&(data.connected||!data.configured))){
      bufferConfigured=null;setBufferState('error','A resposta do Buffer não contém um estado de conexão reconhecível.');
      bufferSetListMessage('buffer-overview-list','Estado do Buffer inválido; consulte novamente antes de carregar publicações.');
      bufferSetListMessage('buffer-integration-list','Estado do Buffer inválido; consulte novamente antes de carregar publicações.');
      return {ok:false,error:'invalid status'};
    }
    bufferConfigured=data.configured;
    const state=!data.configured?'not-configured':data.reauthorizationRequired===true?'reauthorization-required':data.connected?'connected':'disconnected';
    setBufferState(state);
    const prompt=state==='connected'?'Clique em “Consultar agendamentos” para carregar os dados atuais do Buffer.':
      state==='reauthorization-required'?'Reconexão necessária: reconecte o Buffer para voltar a consultar publicações agendadas.':
      state==='disconnected'?'Conecte o Buffer para consultar publicações agendadas.':'Configure o Buffer no servidor Warka para habilitar a conexão.';
    bufferSetListMessage('buffer-overview-list',prompt);
    bufferSetListMessage('buffer-integration-list',prompt);
    return {ok:true,state};
  }catch(error){
    if(requestId!==bufferStatusRequestId)return {ok:false,stale:true};
    bufferConfigured=null;setBufferState('error',bufferErrorMessage(error,'verificar o estado'));
    bufferSetListMessage('buffer-overview-list',bufferErrorMessage(error,'verificar o estado'));
    bufferSetListMessage('buffer-integration-list',bufferErrorMessage(error,'verificar o estado'));
    return {ok:false,error:'status request failed'};
  }finally{
    if(requestId===bufferStatusRequestId){bufferStatusLoading=false;updateBufferControls();}
  }
}
async function connectBuffer(){
  if(bufferConfigured===false||bufferStatusLoading||bufferConnectLoading)return;
  bufferConnectLoading=true;setBufferState('loading','Iniciando a conexão segura com o Buffer…');
  try{
    const data=await bufferRequest('/api/buffer/connect',{method:'POST'});
    if(typeof data?.url!=='string'||!data.url.trim())throw new Error('missing authorization url');
    const target=new URL(data.url);
    if(target.protocol!=='https:')throw new Error('unsafe authorization url');
    window.location.assign(target.href);
  }catch(error){
    bufferConfigured=null;setBufferState('error',bufferErrorMessage(error,'iniciar a conexão'));
    bufferSetListMessage('buffer-overview-list','A conexão do Buffer não foi iniciada. Verifique a configuração e tente novamente.');
    bufferSetListMessage('buffer-integration-list','A conexão do Buffer não foi iniciada. Verifique a configuração e tente novamente.');
  }finally{bufferConnectLoading=false;updateBufferControls();}
}
async function loadBufferScheduled(){
  if(bufferConnectionState!=='connected'||bufferPostsLoading||bufferStatusLoading)return {ok:false,error:'Buffer not connected'};
  bufferPostsLoading=true;updateBufferControls();
  bufferSetListMessage('buffer-overview-list','Carregando publicações agendadas do Buffer…');
  bufferSetListMessage('buffer-integration-list','Carregando publicações agendadas do Buffer…');
  for(const id of ['buffer-overview-note','buffer-integration-note']){const note=document.getElementById(id);if(note)note.textContent='Carregando publicações agendadas do Buffer…';}
  try{
    const data=await bufferRequest('/api/buffer/scheduled');
    const result=renderBufferScheduledPosts(data);
    if(!result.ok){
      for(const id of ['buffer-overview-note','buffer-integration-note']){const note=document.getElementById(id);if(note)note.textContent='A resposta da consulta do Buffer não pôde ser validada.';}
    }else{
      const count=result.posts.length;
      const note=result.truncated?`Lista parcial · ${count} publicação(ões) exibida(s); há mais resultados no Buffer.`:count===0?'Consulta concluída · lista vazia.':`Consulta concluída · ${count} publicação(ões) agendada(s).`;
      for(const id of ['buffer-overview-note','buffer-integration-note']){const element=document.getElementById(id);if(element)element.textContent=note;}
    }
    return result;
  }catch(error){
    const message=bufferErrorMessage(error,'carregar as publicações agendadas');
    bufferSetListMessage('buffer-overview-list',message);
    bufferSetListMessage('buffer-integration-list',message);
    for(const id of ['buffer-overview-note','buffer-integration-note']){const note=document.getElementById(id);if(note)note.textContent=message;}
    return {ok:false,error:'schedule request failed'};
  }finally{bufferPostsLoading=false;updateBufferControls();}
}
if(adminTokenInput.value||sessionStorage.getItem('warka-admin-token'))refreshBufferStatus();
else setBufferState('unknown');
adminTokenInput.addEventListener('change',()=>{if(adminTokenInput.value.trim())refreshBufferStatus();});
apiBaseInput.addEventListener('change',()=>{if(adminTokenInput.value||sessionStorage.getItem('warka-admin-token'))refreshBufferStatus();});
