(() => {
  if (window.__warkaPublicIntroInstalled) return;
  window.__warkaPublicIntroInstalled = true;

  const style = document.createElement('style');
  style.textContent = `
    .brand{position:relative}
    .warka-speech{position:fixed;left:0;bottom:132px;z-index:1001;padding:8px 11px;border:2px solid #e65b78;border-radius:12px;background:#fff;color:#25252a;font-size:11px;font-weight:700;line-height:1.35;max-width:min(260px,calc(100vw - 16px));box-sizing:border-box;box-shadow:0 4px 12px rgba(230,91,120,.16);cursor:pointer;transition:background .2s,opacity .25s;will-change:transform;white-space:nowrap;opacity:0;pointer-events:none}
    .warka-speech:hover{background:#fff6f8}
    .warka-speech:before{content:"";position:absolute;bottom:-7px;left:var(--tail-left,50%);width:10px;height:10px;margin-left:-5px;background:#fff;border-right:2px solid #e65b78;border-bottom:2px solid #e65b78;transform:rotate(45deg)}
    .warka-speech:focus-visible{outline:2px solid #e65b78;outline-offset:3px}
    .brand.warka-intro-trigger{cursor:pointer;border:0;background:transparent;text-align:left;width:100%;border-radius:10px;padding:8px 12px;margin:-8px -12px;transition:background .2s}
    .brand.warka-intro-trigger:hover{background:#fff5f5}
    .brand.warka-intro-trigger:focus-visible{outline:2px solid #e32636;outline-offset:4px}
    .warka-intro-backdrop{position:fixed;inset:0;z-index:1000;background:rgba(12,12,15,.62);backdrop-filter:blur(5px);display:grid;place-items:center;padding:24px;opacity:0;visibility:hidden;transition:opacity .25s,visibility .25s}
    .warka-intro-backdrop.open{opacity:1;visibility:visible}
    .warka-intro-dialog{width:min(880px,90vw);max-height:86vh;overflow:auto;background:#fff;border:1px solid #eee;border-radius:20px;box-shadow:0 28px 90px #0005;padding:clamp(22px,4vw,42px);transform:translateY(16px) scale(.98);transition:transform .28s}
    .warka-intro-backdrop.open .warka-intro-dialog{transform:translateY(0) scale(1)}
    .warka-intro-head{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;margin-bottom:24px}
    .warka-intro-kicker{font-size:10px;letter-spacing:2px;font-weight:800;color:#e32636}
    .warka-intro-title{font-size:clamp(25px,4vw,36px);letter-spacing:-1.2px;margin:5px 0}
    .warka-intro-subtitle{color:#777;margin:0;font-size:13px}
    .warka-intro-close{border:1px solid #ececef;background:#fff;border-radius:10px;width:38px;height:38px;font-size:20px;color:#555;flex:0 0 auto}
    .warka-intro-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
    .warka-intro-topic{border:1px solid #ececef;background:#fff;border-radius:13px;padding:17px;text-align:left;min-height:90px;transition:border .2s,background .2s}
    .warka-intro-topic:hover{border-color:#e32636;background:#fff8f8}
    .warka-intro-topic b{display:block;font-size:14px;margin-bottom:5px;color:#222}
    .warka-intro-topic span{font-size:11px;color:#888}
    .warka-intro-copy{font-size:14px;line-height:1.8;color:#555;max-width:720px;white-space:pre-line}
    .warka-intro-footer{display:flex;justify-content:space-between;gap:12px;align-items:center;margin-top:26px;padding-top:18px;border-top:1px solid #eee;flex-wrap:wrap}
    .warka-intro-back,.warka-intro-home{border:1px solid #e8e8eb;background:#fff;border-radius:9px;padding:10px 14px;color:#444;font-weight:700}
    .warka-intro-back[hidden]{display:none}
    @media(max-width:600px){.warka-intro-backdrop{padding:10px}.warka-intro-dialog{width:100%;max-height:92vh;border-radius:16px;padding:22px 17px}.warka-intro-grid{grid-template-columns:1fr}.warka-intro-topic{min-height:72px}.warka-intro-footer{align-items:stretch}.warka-intro-back,.warka-intro-home{flex:1}}
    @media(prefers-reduced-motion:reduce){.warka-intro-backdrop,.warka-intro-dialog,.warka-intro-topic{transition:none}}
  `;
  document.head.appendChild(style);

  const topics = [
    ['who','Quem é a Warka?','Minha identidade e meu propósito.','Eu sou a Warka, a central de operações da A.RISE. Meu papel é organizar ferramentas, conectar serviços e apoiar a execução das tarefas digitais. Não sou a mascote Warko: somos partes diferentes do mesmo universo.'],
    ['work','O que eu faço?','Como apoio a operação.','Ajudo a organizar conteúdos, preparar publicações, consultar informações e coordenar tarefas entre as ferramentas conectadas. As ações são executadas dentro das permissões disponíveis e com confirmações quando necessário.'],
    ['how','Como eu funciono?','O caminho entre pedido e execução.','Recebo uma solicitação, identifico a tarefa, utilizo os serviços disponíveis e apresento o resultado. Quando uma ação exige confirmação, ela não deve avançar sem essa autorização.'],
    ['tools','Minhas ferramentas','Os serviços que fazem parte da operação.','Trabalho com Gemini para inteligência e geração de texto, Buffer para organização e distribuição de conteúdo e Metricool para planejamento e acompanhamento. As integrações disponíveis podem evoluir com o projeto.'],
    ['security','Segurança e acesso','Limites e proteção da operação.','Esta apresentação é pública e informativa. Ela não concede acesso ao painel administrativo, não revela chaves, tokens ou credenciais e não substitui as permissões exigidas para executar ações.'],
    ['future','Minha evolução','O que pode vir pela frente.','Minha evolução acontece por etapas: mais organização, fluxos mais confiáveis, melhor acompanhamento e novas capacidades quando forem implementadas e validadas. Não apresento recursos futuros como se já estivessem ativos.']
  ];

  const backdrop = document.createElement('div');
  backdrop.className = 'warka-intro-backdrop';
  backdrop.innerHTML = `
    <section class="warka-intro-dialog" role="dialog" aria-modal="true" aria-labelledby="warka-intro-title">
      <div class="warka-intro-head">
        <div><div class="warka-intro-kicker">A.RISE · APRESENTAÇÃO</div><h2 class="warka-intro-title" id="warka-intro-title">Conheça a Warka</h2><p class="warka-intro-subtitle" id="warka-intro-subtitle">Uma visão rápida sobre quem eu sou e como trabalho.</p></div>
        <button class="warka-intro-close" type="button" aria-label="Fechar apresentação">×</button>
      </div>
      <div class="warka-intro-grid" id="warka-intro-grid"></div>
      <div id="warka-intro-detail" hidden><div class="warka-intro-copy" id="warka-intro-copy"></div></div>
      <div class="warka-intro-footer"><button class="warka-intro-back" type="button" hidden>← Voltar aos assuntos</button><button class="warka-intro-home" type="button">Voltar à página principal</button></div>
    </section>`;
  document.body.appendChild(backdrop);

  const brand = document.querySelector('.brand');
  if (brand) {
    brand.classList.add('warka-intro-trigger');
    brand.setAttribute('role','button');
    brand.setAttribute('tabindex','0');
    brand.setAttribute('aria-haspopup','dialog');
    brand.setAttribute('aria-label','Abrir apresentação da Warka');
  }
  // Balão de fala da personagem: acompanha a Warka andando pelo rodapé,
  // igual ao warko no site da A.RISE. Clicar nela cicla as falas;
  // clicar no balão abre a apresentação.
  const speech = document.createElement('button');
  speech.className = 'warka-speech';
  speech.type = 'button';
  speech.textContent = 'Sim eu sou a namorada do warko.';
  speech.setAttribute('aria-label','Abrir apresentação da Warka');
  document.body.appendChild(speech);
  const lines = [
    'Sim eu sou a namorada do warko.',
    'Quer me conhecer?',
    'Clica no balão'
  ];
  let lineIndex = 0;
  const walker = document.querySelector('.warka-walker');
  if (walker) {
    walker.setAttribute('aria-label','Warka, mascote da A.RISE. Clique para ouvir a próxima fala');
    walker.addEventListener('click', () => {
      lineIndex = (lineIndex + 1) % lines.length;
      speech.textContent = lines[lineIndex];
    });
    const walkerCanvas = walker.querySelector('canvas');
    const followWalker = () => {
      const rect = walker.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const x = Math.min(
        Math.max(center - speech.offsetWidth / 2, 8),
        window.innerWidth - speech.offsetWidth - 8
      );
      speech.style.transform = 'translateX(' + x + 'px)';
      // Rabicho sempre apontando pro centro da personagem, mesmo com o
      // balão encostado na borda da tela (nada de balão torto).
      const tail = Math.min(Math.max(center - x, 14), speech.offsetWidth - 14);
      speech.style.setProperty('--tail-left', tail + 'px');
      // Balão só surge depois que a Warka já apareceu por completo:
      // enquanto a chama azul tá lá (canvas ainda transparente), some.
      const canvasOpacity = walkerCanvas ? parseFloat(walkerCanvas.style.opacity || '1') : 1;
      const visible = canvasOpacity >= 0.99;
      speech.style.opacity = visible ? '1' : '0';
      speech.style.pointerEvents = visible ? 'auto' : 'none';
      requestAnimationFrame(followWalker);
    };
    requestAnimationFrame(followWalker);
  }
  const grid = backdrop.querySelector('#warka-intro-grid');
  const detail = backdrop.querySelector('#warka-intro-detail');
  const copy = backdrop.querySelector('#warka-intro-copy');
  const title = backdrop.querySelector('#warka-intro-title');
  const subtitle = backdrop.querySelector('#warka-intro-subtitle');
  const back = backdrop.querySelector('.warka-intro-back');
  const home = backdrop.querySelector('.warka-intro-home');
  const close = backdrop.querySelector('.warka-intro-close');
  topics.forEach(([id,name,desc]) => {
    const button = document.createElement('button');
    button.className = 'warka-intro-topic';
    button.type = 'button';
    button.innerHTML = '<b></b><span></span>';
    button.querySelector('b').textContent = name;
    button.querySelector('span').textContent = desc;
    button.addEventListener('click', () => {
      const topic = topics.find(item => item[0] === id);
      title.textContent = topic[1];
      subtitle.textContent = topic[2];
      copy.textContent = topic[3];
      grid.hidden = true;
      detail.hidden = false;
      back.hidden = false;
    });
    grid.appendChild(button);
  });
  function showMenu(){
    title.textContent = 'Conheça a Warka';
    subtitle.textContent = 'Uma visão rápida sobre quem eu sou e como trabalho.';
    detail.hidden = true;
    grid.hidden = false;
    back.hidden = true;
  }
  function open(){
    showMenu();
    backdrop.classList.add('open');
    document.body.style.overflow = 'hidden';
    close.focus();
  }
  function dismiss(){
    backdrop.classList.remove('open');
    document.body.style.overflow = '';
    if (brand) brand.focus();
  }
  speech.addEventListener('click',open);
  brand?.addEventListener('click',open);
  brand?.addEventListener('keydown',event => { if(event.key === 'Enter' || event.key === ' '){event.preventDefault();open();} });
  back.addEventListener('click',showMenu);
  home.addEventListener('click',dismiss);
  close.addEventListener('click',dismiss);
  backdrop.addEventListener('click',event => { if(event.target === backdrop) dismiss(); });
  document.addEventListener('keydown',event => { if(event.key === 'Escape' && backdrop.classList.contains('open')) dismiss(); });
})();