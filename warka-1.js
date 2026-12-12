
const labels={overview:'Visão geral',content:'Conteúdo',studio:'Estúdio de edição',automations:'Automações',analytics:'Analytics',integrations:'Integrações',settings:'Configurações'};
function navigate(id){document.querySelectorAll('.page').forEach(p=>p.classList.toggle('active',p.id===id));document.querySelectorAll('.nav button').forEach(b=>b.classList.toggle('active',b.dataset.page===id));document.getElementById('crumb').textContent=labels[id]||'Warka';document.getElementById('sidebar').classList.remove('open');window.scrollTo({top:0,behavior:'smooth'});}
document.querySelectorAll('.nav button').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.page)));
document.getElementById('menu').addEventListener('click',()=>document.getElementById('sidebar').classList.toggle('open'));

const apiBaseInput=document.getElementById('warka-api-base');
const adminTokenInput=document.getElementById('warka-admin-token');
const savedApiBase=localStorage.getItem('warka-api-base')||sessionStorage.getItem('warka-api-base');
apiBaseInput.value=savedApiBase||'https://warka-3zu8.onrender.com';
if(savedApiBase)localStorage.setItem('warka-api-base',savedApiBase);
adminTokenInput.value=sessionStorage.getItem('warka-admin-token')||'';

function backendBase(){
  const base=(apiBaseInput.value.trim()||localStorage.getItem('warka-api-base')||'').replace(/\/$/,'');
  if(!base)throw new Error('Informe o endereço HTTPS do backend Warka.');
  if(!/^https:\/\//i.test(base))throw new Error('O backend precisa usar HTTPS.');
  localStorage.setItem('warka-api-base',base);
  return base;
}
function adminHeaders(){
  const token=adminTokenInput.value.trim()||sessionStorage.getItem('warka-admin-token')||'';
  if(!token)throw new Error('Informe o token administrativo Warka.');
  sessionStorage.setItem('warka-admin-token',token);
  return {'Authorization':'Bearer '+token,'Content-Type':'application/json'};
}
async function metricoolRequest(path,options={}){
  let response;
  try{
    // Timeout explícito: sem ele, uma consulta travada deixava a tela em
    // "Carregando…" para sempre. 60s cobre o cold start do Render free.
    const signal=options.signal||(typeof AbortSignal!=='undefined'&&AbortSignal.timeout?AbortSignal.timeout(60000):undefined);
    response=await fetch(backendBase()+path,{...options,signal,headers:{...adminHeaders(),...(options.headers||{})}});
  }catch(error){
    if(error?.name==='TimeoutError'||error?.name==='AbortError')throw new Error('A consulta ao backend demorou demais e foi interrompida. Tente novamente; se persistir, confira o serviço Warka no Render.');
    throw new Error('Não foi possível alcançar o backend. Verifique a URL e a variável WARKA_ALLOWED_ORIGIN no Render (CORS).');
  }
  const data=await response.json().catch(()=>({}));
  if(!response.ok){
    const error=new Error(data.error||'Falha na solicitação (HTTP '+response.status+').');
    error.status=response.status;error.code=typeof data.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(data.code)?data.code:null;error.details=data.details||null;error.connected=data.connected===true;error.diagnostic=data.diagnostic||null;
    throw error;
  }
  return data;
}
async function diagnoseMetricoolOAuth(){
  const status=document.getElementById('metricool-status'),out=document.getElementById('metricool-output');
  status.textContent='Lendo diagnóstico seguro do OAuth…';
  try{
    const data=await metricoolRequest('/api/metricool/oauth/fitness');
    status.textContent='Diagnóstico OAuth concluído · '+data.summary.passed+'/'+data.summary.total+' verificações aprovadas.';
    out.textContent=JSON.stringify(data,null,2);
  }catch(error){
    status.textContent='Não foi possível executar o diagnóstico OAuth.';
    out.textContent=error.message;
  }
}
async function testBackendConnection(){
  const status=document.getElementById('metricool-status'),out=document.getElementById('metricool-output');
  status.textContent='Testando backend e autenticação…';
  try{
    const data=await metricoolRequest('/api/admin/status');
    status.textContent='Backend conectado · token válido.';
    out.textContent='Conexão com o backend confirmada.\nServiço: '+data.service+'\nAutenticação administrativa: válida.\n\nAgora você pode clicar em “Conectar Metricool” para autorizar sua conta.';
  }catch(error){
    status.textContent='Backend não conectado';
    out.textContent=error.message;
  }
}
async function connectMetricool(){
  const status=document.getElementById('metricool-status'),out=document.getElementById('metricool-output');
  status.textContent='Iniciando autorização segura…';out.textContent='Aguardando resposta do backend.';
  try{
    const data=await metricoolRequest('/api/metricool/oauth/start',{method:'POST'});
    if(data.authorizationUrl){out.textContent='Redirecionando para o login oficial do Metricool…';window.location.assign(data.authorizationUrl);return;}
    if(data.connected){status.textContent='Autorização ativa. Verificando ferramentas e marcas…';await testMetricool();return;}
    throw new Error('O backend não retornou uma URL de autorização.');
  }catch(error){
    const detail=error?.message||String(error)||'Erro desconhecido ao iniciar o OAuth.';
    status.textContent='Falha ao iniciar Metricool: '+detail;
    out.textContent='A solicitação de autorização falhou.\n\nDetalhe técnico: '+detail+'\n\nConfira os logs do serviço Warka no Render no mesmo horário. Não compartilhe tokens ou chaves.';
  }
}
function setMetricoolState(state, detail=''){
  if(typeof window!=='undefined'&&window.warkaOverview)window.warkaOverview.note('metricool',state);
  const items=[
    ['metricool-overview-badge',state==='connected'?'Conectado':state==='checking'?'Verificando…':state==='unknown'?'Não verificado':'Desconectado'],
    ['metricool-activity-badge',state==='connected'?'Online':state==='checking'?'Verificando…':state==='unknown'?'Não verificado':'Offline'],
    ['metricool-content-badge',state==='connected'?'Conectado':state==='checking'?'Verificando…':state==='unknown'?'Não verificado':'Desconectado']
  ];
  items.forEach(([id,label])=>{
    const el=document.getElementById(id);
    if(el){el.textContent=label;el.className='tag '+(state==='connected'?'good':'warn');}
  });
  const activity=document.getElementById('metricool-activity-detail');
  if(activity)activity.textContent=detail||(state==='connected'?'Conexão MCP validada com o Metricool.':state==='checking'?'Consultando o servidor Metricool…':state==='unknown'?'Aguardando token administrativo para verificar.':'Não foi possível validar a conexão.');
  const note=document.getElementById('metricool-content-note');
  if(note&&state!=='connected')note.textContent='A conexão Metricool ainda não foi validada. Verifique o estado na área Integrações.';
}
function extractMetricoolPayload(result){
  if(result?.structuredContent)return result.structuredContent;
  if(Array.isArray(result?.content)){
    for(const part of result.content){
      if(part.type==='text'&&typeof part.text==='string'){
        try{return JSON.parse(part.text);}catch{}
      }
    }
  }
  return result;
}
let metricoolBrands=[];
function isValidTimeZone(value){
  if(typeof value!=='string'||!value.trim())return false;
  try{new Intl.DateTimeFormat('en-US',{timeZone:value.trim()});return true;}catch{return false;}
}
function getBrandTimezone(brand){
  for(const key of ['timezone','timeZone','timezoneId','time_zone','timeZoneId']){
    const value=brand?.[key];if(isValidTimeZone(value))return value.trim();
  }
  return '';
}
function getBrandBlogId(brand){return brand?.blogId??brand?.blog_id??brand?.id??null;}