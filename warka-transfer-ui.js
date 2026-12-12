// Painel "Transferência Metricool → Buffer" (Integrações).
// Chama POST /api/transfer/metricool-buffer pelo helper autenticado
// metricoolRequest (token admin do campo da UI, header Bearer). Dry-run é o
// padrão e não escreve nada; executar exige dry-run prévio com itens
// transferíveis + confirmação explícita na tela. Sem retry automático.
const transferBrandInput = document.getElementById('transfer-brand-id');
const transferStartInput = document.getElementById('transfer-start');
const transferEndInput = document.getElementById('transfer-end');
const transferTimezoneInput = document.getElementById('transfer-timezone');
const transferForceInput = document.getElementById('transfer-force');
const transferDryRunButton = document.getElementById('transfer-dry-run');
const transferConfirmInput = document.getElementById('transfer-confirm');
const transferConfirmLabel = document.getElementById('transfer-confirm-label');
const transferExecuteButton = document.getElementById('transfer-execute');
const transferStatus = document.getElementById('transfer-status');
const transferSummary = document.getElementById('transfer-summary');
const transferDetails = document.getElementById('transfer-details');

if (transferBrandInput && transferStartInput && transferEndInput && transferTimezoneInput &&
    transferForceInput && transferDryRunButton && transferConfirmInput && transferConfirmLabel &&
    transferExecuteButton && transferStatus && transferSummary && transferDetails) {
  const TRANSFER_TIMEZONE = 'America/Sao_Paulo';
  let transferBusy = false;
  let transferPlan = null; // { payload, transferable, triggered } do último dry-run

  const reasonLabels = {
    channel_flow_unsupported: 'rede sem fluxo de agendamento no Buffer (ex.: TikTok, YouTube, Facebook, Pinterest)',
    channel_mapping_required: 'nenhum canal Buffer correspondente encontrado',
    channel_mapping_ambiguous: 'mais de um canal Buffer da rede; mapeamento ambíguo',
    mapped_channel_unavailable: 'canal mapeado indisponível no Buffer',
    buffer_channels_unavailable: 'não foi possível listar os canais do Buffer',
    instagram_requires_media: 'Instagram exige mídia e o post não tem',
    instagram_channel_type_unsupported: 'tipo de conta Instagram não suportado no Buffer',
    notification_requires_active_device: 'Instagram via Buffer é notificação e exige dispositivo ativo',
    media_not_supported_for_channel: 'canal de texto não aceita mídia neste fluxo',
    multiple_media_unsupported: 'post com mais de uma mídia',
    media_format_unsupported: 'formato de mídia fora de JPG/PNG/MP4',
    media_bytes_unavailable: 'mídia indisponível para transferência',
    media_host_not_allowed: 'mídia fora do domínio permitido do Metricool',
    media_redirect_not_allowed: 'mídia redirecionou para fora do domínio permitido',
    media_too_many_redirects: 'mídia com redirecionamentos demais',
    media_too_large: 'mídia acima do limite de tamanho',
    media_content_type_invalid: 'tipo de arquivo da mídia inválido',
    media_magic_bytes_invalid: 'conteúdo da mídia não confere com o formato',
    media_timeout: 'download da mídia expirou',
    media_download_failed: 'download da mídia falhou',
    source_post_unrecognized: 'post do Metricool não reconhecido',
    draft: 'rascunho no Metricool',
    already_in_buffer_queue: 'já está na fila do Buffer (não duplica)',
    buffer_queue_unavailable: 'não foi possível ler a fila atual do Buffer',
    already_published: 'já publicado',
    provider_not_transferable: 'provedor não transferível',
    fallback_not_triggered: 'fallback não disparado (sem bloqueio detectado e sem forçar)',
    batch_stopped_after_indeterminate: 'lote parado após resultado indeterminado',
    write_result_indeterminate: 'resultado da escrita indeterminado; reconciliar no Buffer antes de repetir'
  };
  const statusLabels = {
    would_transfer: 'transferíveis',
    transferred: 'transferidos',
    pending_manual: 'pendentes manuais',
    skipped: 'ignorados',
    indeterminate: 'indeterminados',
    failed: 'falhas'
  };

  function transferDateInTimezone(offsetDays) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: TRANSFER_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const value = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
    const date = new Date(Date.UTC(value.year, value.month - 1, value.day + offsetDays));
    return date.toISOString().slice(0, 10);
  }

  if (!transferStartInput.value) transferStartInput.value = transferDateInTimezone(0);
  if (!transferEndInput.value) transferEndInput.value = transferDateInTimezone(21);
  if (!transferTimezoneInput.value) transferTimezoneInput.value = TRANSFER_TIMEZONE;

  function transferPayload(mode) {
    const blogId = transferBrandInput.value.trim();
    if (!/^\d+$/.test(blogId)) throw new Error('Informe o brandId numérico da marca no Metricool.');
    const start = transferStartInput.value.trim();
    const end = transferEndInput.value.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) {
      throw new Error('Confira a janela de datas: início e fim válidos, fim depois do início.');
    }
    const timezone = transferTimezoneInput.value.trim() || TRANSFER_TIMEZONE;
    const payload = { blog_id: blogId, start, end, timezone, mode, force: transferForceInput.checked === true };
    if (mode === 'execute') payload.confirmed = true;
    return payload;
  }

  function summarizeTransfer(data) {
    const items = Array.isArray(data?.items) ? data.items : [];
    const counts = {};
    const reasons = {};
    for (const item of items) {
      const status = typeof item?.status === 'string' ? item.status : 'failed';
      counts[status] = (counts[status] || 0) + 1;
      if (item?.reason) reasons[item.reason] = (reasons[item.reason] || 0) + 1;
    }
    return { items, counts, reasons, total: items.length };
  }

  function renderTransferResult(data, mode) {
    const { items, counts, reasons, total } = summarizeTransfer(data);
    const parts = Object.entries(counts).map(([status, count]) => count + ' ' + (statusLabels[status] || status));
    const lines = [
      (mode === 'execute' ? 'Execução concluída' : 'Simulação concluída') + ' · ' + total + ' item(ns) na janela' +
        (parts.length ? ': ' + parts.join(', ') + '.' : '.')
    ];
    if (data?.fallback) {
      lines.push(data.fallback.triggered
        ? 'Fallback disparado' + (data.fallback.forced ? ' (forçado pelo operador)' : ' (bloqueio/limite detectado no Metricool)') + '.'
        : 'Fallback NÃO disparado: nenhum bloqueio/limite detectado na janela. Sem marcar "forçar", executar não escreve nada.');
    }
    const reasonLines = Object.entries(reasons)
      .sort((a, b) => b[1] - a[1])
      .map(([reason, count]) => '• ' + count + '× ' + (reasonLabels[reason] || reason));
    if (reasonLines.length) lines.push('Motivos:\n' + reasonLines.join('\n'));
    if (counts.indeterminate) {
      lines.push('Atenção: há item indeterminado. Confira no Buffer antes de qualquer nova execução; nada é repetido automaticamente.');
    }
    transferSummary.textContent = lines.join('\n');
    const mediaLabels = { video: 'vídeo', image: 'imagem' };
    const detailLines = items.slice(0, 100).map(item => {
      let when = item.dueAt || '';
      const parsed = Date.parse(item.dueAt || '');
      if (Number.isFinite(parsed)) {
        try {
          when = new Intl.DateTimeFormat('pt-BR', {
            timeZone: transferTimezoneInput.value.trim() || TRANSFER_TIMEZONE,
            day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
          }).format(new Date(parsed)).replace(',', '');
        } catch { /* mantém ISO */ }
      }
      const media = item.mediaKind ? (mediaLabels[item.mediaKind] || item.mediaKind) +
        (item.mediaCount > 1 ? ' ×' + item.mediaCount : '') : 'sem mídia';
      const caption = typeof item.textPreview === 'string' && item.textPreview.trim()
        ? '“' + item.textPreview.trim() + '”' : 'sem legenda exibida';
      return [item.network || 'rede?', when, media, caption,
        statusLabels[item.status] || item.status,
        item.reason ? '(' + (reasonLabels[item.reason] || item.reason) + ')' : ''].filter(Boolean).join(' · ');
    });
    if (items.length > 100) detailLines.push('… e mais ' + (items.length - 100) + ' item(ns).');
    transferDetails.textContent = detailLines.join('\n') || 'Nenhum item na janela.';
    return { counts, total };
  }

  function updateTransferControls() {
    transferDryRunButton.disabled = transferBusy;
    const canExecute = !transferBusy && transferPlan && transferPlan.transferable > 0 &&
      transferConfirmInput.checked === true &&
      (transferPlan.triggered || transferForceInput.checked === true);
    transferExecuteButton.disabled = !canExecute;
  }

  function resetTransferPlan(message) {
    transferPlan = null;
    transferConfirmInput.checked = false;
    transferConfirmLabel.textContent = 'Confirmo a transferência dos itens transferíveis da simulação para o Buffer.';
    if (message) transferStatus.textContent = message;
    updateTransferControls();
  }

  async function runTransferDryRun() {
    if (transferBusy) return;
    let payload;
    try { payload = transferPayload('dry-run'); }
    catch (error) { transferStatus.textContent = error.message; return; }
    transferBusy = true;
    resetTransferPlan('Simulando transferência… nada é escrito no Buffer nesta etapa.');
    transferBusy = true;
    updateTransferControls();
    try {
      const data = await metricoolRequest('/api/transfer/metricool-buffer', {
        method: 'POST', body: JSON.stringify(payload)
      });
      const { counts } = renderTransferResult(data, 'dry-run');
      const transferable = counts.would_transfer || 0;
      transferPlan = { payload, transferable, triggered: data?.fallback?.triggered === true };
      transferConfirmLabel.textContent = 'Confirmo transferir ' + transferable +
        ' item(ns) do Metricool para o Buffer (agendamento/notificação conforme a rede).';
      transferStatus.textContent = transferable > 0
        ? 'Simulação pronta. Confira o resumo, marque a confirmação e execute quando quiser.'
        : 'Simulação pronta: nenhum item transferível nesta janela. Veja os motivos abaixo.';
    } catch (error) {
      transferPlan = null;
      transferStatus.textContent = 'Não foi possível simular: ' + (error?.message || 'erro desconhecido') +
        ' Confira token administrativo, conexões do Metricool e do Buffer e tente de novo.';
      transferSummary.textContent = 'Nenhuma simulação concluída ainda.';
      transferDetails.textContent = '';
    } finally {
      transferBusy = false;
      updateTransferControls();
    }
  }

  async function runTransferExecute() {
    if (transferBusy || !transferPlan || transferPlan.transferable < 1) return;
    if (transferConfirmInput.checked !== true) {
      transferStatus.textContent = 'Marque a confirmação explícita antes de executar.';
      return;
    }
    if (!transferPlan.triggered && transferForceInput.checked !== true) {
      transferStatus.textContent = 'Sem bloqueio detectado, marque "forçar" para executar mesmo assim, ou aguarde o fallback disparar.';
      return;
    }
    // Executa exatamente o plano simulado (mesma janela/marca), só trocando
    // o modo e a confirmação; se o operador mudou os campos depois da
    // simulação, o plano foi invalidado pelos listeners abaixo.
    const payload = { ...transferPlan.payload, mode: 'execute', force: transferForceInput.checked === true, confirmed: true };
    transferBusy = true;
    transferStatus.textContent = 'Transferindo para o Buffer… não feche a página. Sem repetição automática em caso de falha.';
    updateTransferControls();
    try {
      const data = await metricoolRequest('/api/transfer/metricool-buffer', {
        method: 'POST', body: JSON.stringify(payload)
      });
      renderTransferResult(data, 'execute');
      transferStatus.textContent = 'Execução finalizada. Confira o resumo e a fila no Buffer. Para transferir de novo, rode uma nova simulação.';
    } catch (error) {
      transferStatus.textContent = 'A execução falhou ou ficou incerta: ' + (error?.message || 'erro desconhecido') +
        ' Confira a fila no Buffer antes de repetir; nada foi tentado de novo automaticamente.';
    } finally {
      transferBusy = false;
      transferPlan = null;
      transferConfirmInput.checked = false;
      updateTransferControls();
    }
  }

  for (const input of [transferBrandInput, transferStartInput, transferEndInput, transferTimezoneInput]) {
    input.addEventListener('input', () => {
      if (transferPlan) resetTransferPlan('Campos alterados: rode uma nova simulação antes de executar.');
    });
    input.addEventListener('change', () => {
      if (transferPlan) resetTransferPlan('Campos alterados: rode uma nova simulação antes de executar.');
    });
  }
  transferForceInput.addEventListener('change', updateTransferControls);
  transferConfirmInput.addEventListener('change', updateTransferControls);
  transferDryRunButton.addEventListener('click', runTransferDryRun);
  transferExecuteButton.addEventListener('click', runTransferExecute);
  updateTransferControls();
}
