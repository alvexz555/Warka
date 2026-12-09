
async function testMetricool(){
  const status=document.getElementById('metricool-status'),out=document.getElementById('metricool-output'),select=document.getElementById('metricool-tool-select');
  setMetricoolState('checking');
  status.textContent='Verificando autenticação e ferramentas MCP…';
  try{
    const data=await metricoolRequest('/api/metricool/status');
    status.textContent='Conectado · '+data.toolCount+' ferramentas MCP.';
    setMetricoolState('connected','Conexão MCP validada · '+data.toolCount+' ferramentas disponíveis.');
    select.replaceChildren();
    data.tools.forEach(tool=>{
      const option=document.createElement('option');
      option.value=tool.name;
      option.textContent=tool.name+' · '+tool.description;
      option.dataset.schema=JSON.stringify(tool.inputSchema||{type:'object',properties:{}});
      select.appendChild(option);
    });
    out.textContent=data.tools.map(t=>t.name+' · '+t.description).join('\n');
    showSelectedToolSchema();
    await loadMetricoolBrands();
  }catch(error){
    status.textContent=(error.connected?'MCP conectado, mas houve falha na consulta: ':'Falha na verificação: ')+error.message;
    setMetricoolState(error.connected?'connected':'disconnected',error.message);
    out.textContent=error.diagnostic
      ? error.message+'\n\nDiagnóstico técnico:\n'+JSON.stringify(error.diagnostic,null,2)
      : error.message;
  }
}
function exampleValueForSchema(schema){
  if(!schema||typeof schema!=='object')return '';
  if(schema.enum?.length)return schema.enum[0];
  switch(schema.type){
    case 'string':return '';
    case 'integer':case 'number':return 0;
    case 'boolean':return false;
    case 'array':return [];
    case 'object':return {};
    default:return '';
  }
}
function showSelectedToolSchema(){
  const select=document.getElementById('metricool-tool-select');
  const option=select.selectedOptions?.[0];
  if(!option?.dataset.schema)return;
  let schema={};
  try{schema=JSON.parse(option.dataset.schema);}catch{}
  const required=Array.isArray(schema.required)?schema.required:[];
  const properties=schema.properties||{};
  const args={};
  required.forEach(key=>{args[key]=exampleValueForSchema(properties[key]);});
  document.getElementById('metricool-tool-args').value=JSON.stringify(args,null,2);
  document.getElementById('metricool-output').textContent=
    'Ferramenta: '+option.value+'\nDescrição: '+option.textContent+'\n\nSchema de argumentos:\n'+JSON.stringify(schema,null,2)+
    (required.length?'\n\nCampos obrigatórios preenchidos com valores-exemplo. Revise antes de executar.':'\n\nNenhum argumento obrigatório declarado.');
}
document.getElementById('metricool-tool-select').addEventListener('change',showSelectedToolSchema);
document.getElementById('scheduled-brand').addEventListener('change',event=>selectScheduledBrand(event.target.value));
document.getElementById('scheduled-timezone').addEventListener('input',updateScheduledPeriod);
document.getElementById('scheduled-start').addEventListener('change',updateScheduledPeriod);
document.getElementById('scheduled-end').addEventListener('change',updateScheduledPeriod);
document.getElementById('scheduled-extended').addEventListener('change',updateScheduledPeriod);


async function callMetricoolTool(){
  const out=document.getElementById('metricool-output'),name=document.getElementById('metricool-tool-select').value;
  try{
    if(!name)throw new Error('Selecione uma ferramenta MCP.');
    const args=JSON.parse(document.getElementById('metricool-tool-args').value||'{}');
    const data=await metricoolRequest('/api/metricool/call',{method:'POST',body:JSON.stringify({name,arguments:args})});
    out.textContent='Marcas atualizadas. Selecione uma marca na tela Conteúdo para consultar agendamentos.';
  }catch(error){
    out.textContent=error.details
      ? error.message+'\n\nDetalhes da ferramenta:\n'+JSON.stringify(error.details,null,2)
      : error.message;
  }
}
async function loadMetricoolBrands(){
  const out=document.getElementById('metricool-output'),button=document.getElementById('scheduled-brands-load');
  const previousLabel=button?.textContent;
  if(button){button.disabled=true;button.textContent='Carregando marcas…';}
  setScheduledNote('Carregando marcas e fusos horários da conta Metricool…','brandsLoading');
  if(out)out.textContent='Carregando marcas…';
  try{
    const data=await metricoolRequest('/api/metricool/brands');
    const result=renderMetricoolBrands(data.result);
    if(out)out.textContent=result.ok
      ? result.count+' marca(s) carregada(s). Selecione uma em Conteúdo para usar os dados do fuso horário.'
      : 'A resposta do Metricool não contém uma lista de marcas reconhecível.';
    return result;
  }catch(error){
    if(!metricoolBrands.length){
      const select=document.getElementById('scheduled-brand');
      if(select){select.replaceChildren();const option=document.createElement('option');option.value='';option.textContent='Falha ao carregar marcas';select.appendChild(option);}
      const root=document.getElementById('metricool-brands');if(root)root.textContent='Não foi possível carregar as marcas: '+error.message;
    }
    setScheduledNote('Não foi possível carregar marcas. Verifique a conexão e tente novamente.','brandsError');
    if(out)out.textContent=error.details
      ? error.message+'\n\nSchema e campos exigidos:\n'+JSON.stringify(error.details,null,2)
      : error.diagnostic
        ? error.message+'\n\nDiagnóstico técnico:\n'+JSON.stringify(error.diagnostic,null,2)
        : error.message;
    return {ok:false,error:error.message};
  }finally{
    if(button){button.disabled=false;button.textContent=previousLabel||'Carregar marcas e fusos';}
  }
}

async function disconnectMetricool(){
  const status=document.getElementById('metricool-status'),out=document.getElementById('metricool-output');
  try{const data=await metricoolRequest('/api/metricool/oauth/disconnect',{method:'POST'});status.textContent='Desconectado';out.textContent=data.message; }
  catch(error){out.textContent=error.message;}
}
apiBaseInput.addEventListener('change',()=>localStorage.setItem('warka-api-base',apiBaseInput.value.trim()));
adminTokenInput.addEventListener('change',()=>sessionStorage.setItem('warka-admin-token',adminTokenInput.value.trim()));

const oauthResult=new URLSearchParams(window.location.search).get('metricool');
if(oauthResult){
  const status=document.getElementById('metricool-status');
  status.textContent=oauthResult==='connected'?'Autorização concluída. Validando MCP…':'A autorização não foi concluída.';
  const cleanUrl=new URL(window.location.href);cleanUrl.searchParams.delete('metricool');window.history.replaceState({},'',cleanUrl);
  if(oauthResult==='connected'){
    if(adminTokenInput.value||sessionStorage.getItem('warka-admin-token'))testMetricool();
    else{setMetricoolState('unknown','OAuth concluído; informe o token administrativo para validar o MCP.');status.textContent='OAuth concluído · falta validar o backend.';}
  }else{setMetricoolState('disconnected','A autorização não foi concluída.');}
}else if(adminTokenInput.value||sessionStorage.getItem('warka-admin-token')){
  testMetricool();
}else{
  setMetricoolState('unknown','Informe o token administrativo e clique em Testar conexão.');
}
