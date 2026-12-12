const geminiCheckButton = document.getElementById('gemini-status-check');
const geminiGenerateButton = document.getElementById('gemini-generate');
const geminiPromptInput = document.getElementById('gemini-prompt');
const geminiOutput = document.getElementById('gemini-output');
const geminiBadge = document.getElementById('gemini-integration-badge');
const geminiNote = document.getElementById('gemini-integration-note');
const geminiBufferTransferButton = document.getElementById('gemini-buffer-transfer');
const geminiBufferTransferStatus = document.getElementById('gemini-buffer-transfer-status');

if (geminiCheckButton && geminiGenerateButton && geminiPromptInput && geminiOutput && geminiBadge && geminiNote && geminiBufferTransferButton && geminiBufferTransferStatus) {
  let geminiReady = false;
  let geminiBusy = false;
  let geminiGeneratedText = null;

  function setGeminiState(label, message, ready = false) {
    geminiReady = ready;
    geminiBadge.textContent = label;
    geminiBadge.className = 'tag ' + (ready ? 'good' : 'warn');
    geminiNote.textContent = message;
    geminiGenerateButton.disabled = !ready || geminiBusy;
    geminiBufferTransferButton.disabled = !geminiGeneratedText || geminiBusy;
    // Visão geral só afirma "Conectado" depois desta verificação real.
    const overviewValue = document.getElementById('overview-gemini-value');
    if (overviewValue) overviewValue.textContent = ready ? 'Conectado' : label;
    const overviewDetail = document.getElementById('overview-gemini-detail');
    if (overviewDetail) overviewDetail.textContent = message;
    const activityDetail = document.getElementById('overview-gemini-activity-detail');
    if (activityDetail) activityDetail.textContent = message;
    for (const id of ['overview-gemini-activity-badge', 'overview-gemini-connector-badge']) {
      const badge = document.getElementById(id);
      if (badge) { badge.textContent = ready ? 'Conectado' : label; badge.className = 'tag ' + (ready ? 'good' : 'warn'); }
    }
    if (typeof window !== 'undefined' && window.warkaOverview) {
      window.warkaOverview.note('gemini', ready ? 'connected'
        : label === 'Verificando…' ? 'checking'
        : label === 'Não verificado' ? 'unknown'
        : label === 'Não configurado' ? 'not-configured' : 'error');
    }
  }

  function geminiHasAdminToken() {
    try {
      const input = document.getElementById('warka-admin-token');
      return Boolean((input && input.value.trim()) ||
        (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('warka-admin-token')));
    } catch { return false; }
  }

  function transferGeminiTextToBuffer() {
    const text = geminiGeneratedText;
    const composer = document.getElementById('buffer-compose-text');
    if (typeof text !== 'string' || !text.trim()) {
      geminiBufferTransferStatus.textContent = 'Gere um texto antes de transferir.';
      return;
    }
    if (!composer) {
      geminiBufferTransferStatus.textContent = 'Compositor Buffer indisponível. Abra a seção Conteúdo e tente novamente.';
      return;
    }
    if (composer.value.length > 0) {
      geminiBufferTransferStatus.textContent = 'O campo do Buffer já contém texto; ele foi preservado. Esvazie-o manualmente se quiser usar este rascunho.';
      return;
    }
    if (composer.disabled) {
      geminiBufferTransferStatus.textContent = 'O compositor está bloqueado no momento. Conecte o Buffer e tente novamente.';
      return;
    }
    if (text.length > 10000) {
      geminiBufferTransferStatus.textContent = 'O texto excede o limite de 10.000 caracteres do compositor Buffer.';
      return;
    }

    composer.value = text;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    composer.dispatchEvent(new Event('change', { bubbles: true }));
    geminiBufferTransferStatus.textContent = 'Rascunho colocado no compositor Buffer. Confira o canal e as opções; nada foi agendado ou enviado. A confirmação explícita do Buffer continua necessária.';
    if (typeof navigate === 'function') navigate('content');
    composer.focus();
  }

  async function checkGeminiStatus() {
    geminiCheckButton.disabled = true;
    setGeminiState('Verificando…', 'Consultando a configuração do Gemini no backend.');
    try {
      const data = await metricoolRequest('/api/gemini/status');
      if (data.configured !== true) {
        setGeminiState('Não configurado', 'GEMINI_API_KEY não está configurada no backend. Adicione-a às variáveis secretas do servidor e tente novamente.');
        return;
      }
      const model = typeof data.model === 'string' && data.model ? data.model : 'modelo informado pelo backend';
      if (data.verified !== true) {
        // Chave presente não é conexão: só afirma "Conectado" após o backend
        // confirmar a chave e o modelo na API do Gemini.
        setGeminiState('Não validado', (typeof data.error === 'string' && data.error ? data.error + ' ' : '') +
          'Chave presente no backend · modelo ' + model + ', mas a conexão não foi confirmada.');
        return;
      }
      setGeminiState('Conectado', 'Conexão verificada na API do Gemini · modelo ' + model + '.', true);
    } catch (error) {
      setGeminiState('Indisponível', error?.message || 'Não foi possível verificar o Gemini.');
    } finally {
      geminiCheckButton.disabled = false;
    }
  }

  async function generateGeminiText() {
    geminiGeneratedText = null;
    geminiBufferTransferButton.disabled = true;
    geminiBufferTransferStatus.textContent = 'Gere um texto válido para habilitar a transferência.';
    const prompt = geminiPromptInput.value.trim();
    if (!prompt) {
      geminiOutput.textContent = 'Escreva uma solicitação antes de gerar.';
      geminiPromptInput.focus();
      return;
    }
    if (prompt.length > 12000) {
      geminiOutput.textContent = 'A solicitação excede o limite de 12.000 caracteres.';
      return;
    }

    geminiBusy = true;
    geminiGeneratedText = null;
    geminiBufferTransferButton.disabled = true;
    geminiBufferTransferStatus.textContent = 'Aguardando o resultado da geração…';
    geminiGenerateButton.disabled = true;
    geminiCheckButton.disabled = true;
    geminiOutput.textContent = 'Gerando texto…';
    geminiOutput.setAttribute('aria-busy', 'true');
    try {
      const data = await metricoolRequest('/api/gemini/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt })
      });
      if (typeof data.text !== 'string' || !data.text.trim()) {
        throw new Error('O Gemini não retornou texto utilizável.');
      }
      geminiGeneratedText = data.text;
      geminiOutput.textContent = data.text;
      geminiBufferTransferStatus.textContent = 'Texto pronto. Confira a resposta; se for um rascunho de publicação, você pode mover para o compositor Buffer.';
      const model = typeof data.model === 'string' ? data.model : '';
      setGeminiState('Pronto', 'Texto gerado' + (model ? ' com ' + model : '') + '. Nada foi enviado ao Metricool ou ao Buffer.', true);
    } catch (error) {
      geminiGeneratedText = null;
      geminiOutput.textContent = error?.message || 'Não foi possível gerar texto com o Gemini.';
      geminiBufferTransferStatus.textContent = 'Geração não concluída; nenhum texto está pronto para transferir.';
    } finally {
      geminiBusy = false;
      geminiCheckButton.disabled = false;
      geminiGenerateButton.disabled = !geminiReady;
      geminiBufferTransferButton.disabled = !geminiGeneratedText;
      geminiOutput.setAttribute('aria-busy', 'false');
    }
  }

  // Verificação automática ao abrir, como Metricool e Buffer já fazem:
  // com token, confere de verdade; sem token, nada é afirmado.
  if (geminiHasAdminToken()) {
    checkGeminiStatus();
  } else {
    setGeminiState('Não verificado', 'Informe o token em Integrações para verificar o Gemini.');
  }
  const geminiTokenInput = document.getElementById('warka-admin-token');
  if (geminiTokenInput) geminiTokenInput.addEventListener('change', () => {
    if (geminiHasAdminToken()) checkGeminiStatus();
  });

  geminiCheckButton.addEventListener('click', checkGeminiStatus);
  geminiGenerateButton.addEventListener('click', generateGeminiText);
  geminiBufferTransferButton.addEventListener('click', transferGeminiTextToBuffer);
}
