# Conciliação fail-closed — limites e garantias

A aplicação não possui um verificador autenticado do Metricool/Buffer conectado. Sem `verifyProviderOutcome`, `published`, `rejected_before_send`, `accepted` e resoluções positivas de conciliação falham com `provider_verification_unavailable`. IDs e referências recebidos do chamador são texto, nunca prova do provedor. Timeout/rede permanece em `reconciliation_required` e não autoriza fallback. Nenhum adaptador real ou publicação externa está incluído/ativado.

## CAS e ABA

A verificação só é permitida com instâncias server-side exatas de `EncryptedBufferFileStore` ou `EncryptedBufferPostgresStore`. A função privada de capacidade em `buffer-store.js` registra as instâncias criadas pelos construtores; um objeto customizado, mesmo que exponha `atomicUpdate`, ou uma subclasse não recebe essa capacidade e é recusado antes de chamar o verificador. Essa é uma confiança explícita no store selecionado/configurado pelo servidor, não em marcas, flags ou campos de request. Um adaptador de armazenamento diferente permanece bloqueado até receber implementação/capacidade própria revisada e testes equivalentes.

Cada commit do método normal `update` — inclusive alterações antigas que não usam `atomicUpdate` — avança a geração monotônica guardada no envelope cifrado do store, fora do objeto de intenção. `atomicUpdate` compara a geração esperada sob o lock de arquivo ou `SELECT ... FOR UPDATE` do Postgres, antes de executar o mutator. Assim remoção e recriação da intenção com conteúdo/revisão idênticos durante a verificação ainda alteram a geração e invalidam a prova. A comparação adicional do snapshot da intenção é defesa em profundidade. Envelopes antigos sem geração são lidos como geração zero; a verificação fica bloqueada nessa geração. Um primeiro commit pela versão atual persiste a geração.

## Limites operacionais

- Não executar simultaneamente versões antigas do processo que escrevam o mesmo arquivo/linha: escritores de versões anteriores não preservam a geração no envelope e uma implantação mista não tem garantia CAS. Faça atualização coordenada/sem escritores antigos antes de habilitar o servidor atualizado. Se o envelope perder/invalidar geração, geração esgotar, lock/transaction falhar ou o store não puder comprovar CAS, a operação falha fechada.
- A garantia pressupõe exclusividade do arquivo de store e as semânticas de lock/rename do filesystem usado, ou transações/row locks corretos no Postgres. Edição direta do arquivo/linha, armazenamento adulterado e falhas de hardware/fsync não são cobertos como um banco à prova de adulteração.
- `verifyProviderOutcome` segue sendo uma dependência confiável configurada no servidor: deve consultar autenticadamente o provedor para a intenção/tentativa exatas; não passe evidência do request nem um verificador permissivo. O CAS evita aceitar uma prova após mudança concorrente, não valida a implementação do adaptador.
- Esta etapa é experimental; os testes de corrida usam stores/verifycedores locais e não fazem chamadas de rede/provedor. Eventos terminais antigos continuam legíveis e não são reescritos/migrados.
