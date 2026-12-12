// Visão geral: nenhum selo afirma conexão sem verificação real.
// Metricool, Buffer e Gemini reportam o estado verificado aqui; o topo e a
// atividade só dizem "Operação real" quando os três foram confirmados.
(function () {
  const states = { metricool: 'unknown', buffer: 'unknown', gemini: 'unknown' };
  const labels = { metricool: 'Metricool', buffer: 'Buffer', gemini: 'Gemini' };

  function hasAdminToken() {
    try {
      const input = document.getElementById('warka-admin-token');
      return Boolean((input && input.value.trim()) || sessionStorage.getItem('warka-admin-token'));
    } catch { return false; }
  }

  function render() {
    const values = Object.values(states);
    const problems = Object.keys(states).filter(key => ['disconnected', 'error', 'not-configured', 'reauthorization-required', 'unavailable'].includes(states[key]));
    const checking = values.includes('checking') || values.includes('loading');
    const allConnected = values.every(value => value === 'connected');
    const top = document.getElementById('overview-operation-status');
    const title = document.getElementById('overview-operation-title');
    const detail = document.getElementById('overview-operation-detail');
    const badge = document.getElementById('overview-operation-badge');
    let topText, titleText, detailText, badgeText, badgeClass;
    if (allConnected) {
      topText = 'Operação real · métricas em validação';
      titleText = 'Operação verificada';
      detailText = 'Metricool, Buffer e Gemini confirmados nesta sessão.';
      badgeText = 'Conectado'; badgeClass = 'tag good';
    } else if (problems.length) {
      const names = problems.map(key => labels[key]).join(', ');
      topText = 'Atenção: ' + names + ' · métricas em validação';
      titleText = 'Estado da operação';
      detailText = 'Verificação encontrou problema em: ' + names + '. Veja o detalhe em Integrações.';
      badgeText = 'Atenção'; badgeClass = 'tag warn';
    } else if (checking) {
      topText = 'Verificando conexões · métricas em validação';
      titleText = 'Estado da operação';
      detailText = 'Consultando Metricool, Buffer e Gemini…';
      badgeText = 'Verificando…'; badgeClass = 'tag';
    } else if (!hasAdminToken()) {
      topText = 'Não verificado · métricas em validação';
      titleText = 'Estado da operação';
      detailText = 'Informe o token em Integrações para verificar Metricool, Buffer e Gemini.';
      badgeText = 'Não verificado'; badgeClass = 'tag warn';
    } else {
      topText = 'Verificação pendente · métricas em validação';
      titleText = 'Estado da operação';
      detailText = 'Token presente; aguardando o resultado das verificações.';
      badgeText = 'Não verificado'; badgeClass = 'tag warn';
    }
    if (top) top.innerHTML = '<i class="dot"></i> ' + topText;
    if (title) title.textContent = titleText;
    if (detail) detail.textContent = detailText;
    if (badge) { badge.textContent = badgeText; badge.className = badgeClass; }
  }

  function note(service, state) {
    if (!Object.hasOwn(states, service)) return;
    states[service] = state;
    render();
  }

  // Card "Publicações agendadas": sem token, diz o passo que falta; com
  // token, as marcas carregam sozinhas e a consulta roda automaticamente
  // (ver renderMetricoolBrands), então aqui só sinalizamos o carregamento.
  let scheduledWatchdog = null;
  function renderScheduledCardHint() {
    const count = document.getElementById('scheduled-overview-count');
    const period = document.getElementById('scheduled-overview-period');
    if (!count || count.textContent.trim() !== '—') return;
    if (hasAdminToken()) {
      if (period) period.textContent = 'Carregando agendamentos da marca…';
      // Nunca deixar o card em "Carregando…" sem saída: se a consulta não
      // voltar, a tela diz o que conferir em vez de fingir progresso.
      if (scheduledWatchdog && typeof clearTimeout === 'function') clearTimeout(scheduledWatchdog);
      if (typeof setTimeout !== 'function') return;
      scheduledWatchdog = setTimeout(() => {
        const currentCount = document.getElementById('scheduled-overview-count');
        const currentPeriod = document.getElementById('scheduled-overview-period');
        if (!currentCount || currentCount.textContent.trim() !== '—') return;
        if (currentPeriod && /Carregando|Consultando/.test(currentPeriod.textContent)) {
          currentPeriod.textContent = 'A consulta está demorando. Confira o token e a conexão do Metricool em Integrações; se não carregar, recarregue a página.';
          if (typeof setScheduledListMessage === 'function') {
            setScheduledListMessage('scheduled-overview-list', 'Agendamentos ainda não carregados. Veja o estado do Metricool em Integrações e tente consultar em Conteúdo.');
          }
        }
      }, 25000);
    } else if (period) {
      period.textContent = 'Informe o token em Integrações para carregar';
      if (typeof setScheduledListMessage === 'function') {
        setScheduledListMessage('scheduled-overview-list', 'Informe o token administrativo em Integrações: as marcas e os agendamentos carregam sozinhos depois disso.');
      }
    }
  }

  window.warkaOverview = { note, render, hasAdminToken };
  render();
  renderScheduledCardHint();
  const tokenInput = document.getElementById('warka-admin-token');
  if (tokenInput) tokenInput.addEventListener('change', () => { render(); renderScheduledCardHint(); });
})();
