const geminiCheckButton = document.getElementById('gemini-status-check');
const geminiGenerateButton = document.getElementById('gemini-generate');
const geminiPromptInput = document.getElementById('gemini-prompt');
const geminiOutput = document.getElementById('gemini-output');
const geminiBadge = document.getElementById('gemini-integration-badge');
const geminiNote = document.getElementById('gemini-integration-note');

if (geminiCheckButton && geminiGenerateButton && geminiPromptInput && geminiOutput && geminiBadge && geminiNote) {
  let geminiReady = false;
  let geminiBusy = false;

  function setGeminiState(label, message, ready = false) {
    geminiReady = ready;
    geminiBadge.textContent = label;
    geminiBadge.className = 'tag ' + (ready ? 'good' : 'warn');
    geminiNote.textContent = message;
    geminiGenerateButton.disabled = !ready || geminiBusy;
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
      setGeminiState('Configurado', 'Chave presente no backend · modelo ' + model + '. A conexão será validada ao gerar texto.', true);
    } catch (error) {
      setGeminiState('Indisponível', error?.message || 'Não foi possível verificar o Gemini.');
    } finally {
      geminiCheckButton.disabled = false;
    }
  }

  async function generateGeminiText() {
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
      geminiOutput.textContent = data.text;
      const model = typeof data.model === 'string' ? data.model : '';
      setGeminiState('Pronto', 'Texto gerado' + (model ? ' com ' + model : '') + '. Nada foi enviado ao Metricool ou ao Buffer.', true);
    } catch (error) {
      geminiOutput.textContent = error?.message || 'Não foi possível gerar texto com o Gemini.';
      if (error?.status === 503) {
        setGeminiState('Não configurado', 'Gemini indisponível: confira GEMINI_API_KEY e GEMINI_MODEL nas variáveis do backend.');
      }
    } finally {
      geminiBusy = false;
      geminiCheckButton.disabled = false;
      geminiGenerateButton.disabled = !geminiReady;
      geminiOutput.setAttribute('aria-busy', 'false');
    }
  }

  geminiCheckButton.addEventListener('click', checkGeminiStatus);
  geminiGenerateButton.addEventListener('click', generateGeminiText);
}
