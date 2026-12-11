import{createHash}from"node:crypto";
const TERMINAL_STATES=new Set(["metricool_published","buffer_accepted"]);
const INTENT_STATES=new Set(["metricool_pending","metricool_rejected_before_send","reconciliation_required","fallback_needs_consent","fallback_ready","buffer_submission_claimed","buffer_rejected_before_send",...TERMINAL_STATES]);
const CONSENT_PREFIX="PUBLICAR NO BUFFER";
const RECONCILE_PREFIX="CONCILIAR INTENÇÃO";
export class BufferFallbackIntentError extends Error{constructor(code,message){super(message);
this.name="BufferFallbackIntentError";
this.code=code;
}}
function fail(code,message){throw new BufferFallbackIntentError(code,message);
}
function isRecord(value){return value!==null&&typeof value==="object"&&!Array.isArray(value);
}
function canonical(value){if(Array.isArray(value))return`[${value.map(canonical).join(",")}]`;
if(isRecord(value)){return`{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}
if(value===null||typeof value==="string"||typeof value==="boolean"||(typeof value==="number"&&Number.isFinite(value)))return JSON.stringify(value);
fail("invalid_payload","O conteúdo da intenção não é JSON válido.");
}
function digest(value){return createHash("sha256").update(canonical(value),"utf8").digest("hex");
}
function normalizePayload(raw){if(!isRecord(raw))fail("invalid_payload","Payload Buffer inválido.");
const allowed=new Set(["organizationId","channelId","text","mode","dueAt","schedulingType","asset"]);
if(Object.keys(raw).some(key=>!allowed.has(key)))fail("invalid_payload","Payload Buffer contém campos não permitidos.");
const id=value=>typeof value==="string"&&value.trim().length>0&&value.length<=256;
if(!id(raw.organizationId)||!id(raw.channelId)||typeof raw.text!=="string"||!raw.text.trim()||raw.text.length>10_000||!["addToQueue","customScheduled"].includes(raw.mode)||!["automatic","notification"].includes(raw.schedulingType)){fail("invalid_payload","Payload Buffer incompleto ou inválido.");
}
const payload={organizationId:raw.organizationId.trim(),channelId:raw.channelId.trim(),text:raw.text,mode:raw.mode,schedulingType:raw.schedulingType};
if(raw.mode==="addToQueue"){if(Object.hasOwn(raw,"dueAt"))fail("invalid_payload","Fila automática não aceita dueAt.");
}else{if(typeof raw.dueAt!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw.dueAt)||!Number.isFinite(Date.parse(raw.dueAt))||new Date(Date.parse(raw.dueAt)).toISOString().slice(0,19)!==raw.dueAt.slice(0,19)){fail("invalid_payload","Horário programado inválido.");
}
payload.dueAt=raw.dueAt;
}
if(Object.hasOwn(raw,"asset")){const asset=raw.asset;
if(!isRecord(asset)||Object.keys(asset).some(key=>!["id","kind"].includes(key))||typeof asset.id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(asset.id)||!["image","video"].includes(asset.kind)){fail("invalid_payload","Identidade da mídia Buffer inválida.");
}
payload.asset={id:asset.id,kind:asset.kind};
}
return payload;
}
function validReference(value){return typeof value==="string"&&value.trim().length>=1&&value.trim().length<=500;
}
function validLocalId(value){return typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(value);
}
function validateStoredIntent(intent,key){if(!isRecord(intent)||intent.version!==1||intent.intentId!==key||!validLocalId(key)||!validReference(intent.sourceId)||!INTENT_STATES.has(intent.state)||typeof intent.payloadHash!=="string"||!/^[a-f0-9]{64}$/.test(intent.payloadHash)||!isRecord(intent.bufferPayload)||digest(intent.bufferPayload)!==intent.payloadHash||!Array.isArray(intent.history)||typeof intent.createdAt!=="string"||typeof intent.updatedAt!=="string"){fail("corrupt_intent","Registro de intenção inválido; bloqueado por segurança.");
}
return intent;
}
function snapshot(intent){return structuredClone(intent);
}
export function createMetricoolBufferIntentService({store,clock=()=>new Date()}={}){if(!store||typeof store.update!=="function"||typeof store.read!=="function")throw new TypeError("Um store durável com read() e update(mutator) transacional é obrigatório.");
const now=()=>{const value=clock();
const date=value instanceof Date?value:new Date(value);
if(!Number.isFinite(date.getTime()))fail("clock_invalid","Relógio inválido.");
return date.toISOString();
};
const withIntent=async(intentId,mutate)=>{if(!validLocalId(intentId))fail("invalid_identity","Identidade estável da intenção inválida.");
let result;
await store.update(async state=>{if(!isRecord(state.intents))fail("corrupt_store","Mapa de intenções inválido; bloqueado por segurança.");const intent=state.intents[intentId];if(!intent)fail("not_found","Intenção de fallback inexistente.");validateStoredIntent(intent,intentId);result=mutate(intent);intent.updatedAt=now();result=result===undefined?intent:result;});
return snapshot(result);
};
const record=(intent,type,details={})=>{intent.history.push({at:now(),type,...details});
};
const challenge=intent=>`${CONSENT_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)}`;
return Object.freeze({async create({intentId,sourceId,bufferPayload}={}){if(!validLocalId(intentId)||!validReference(sourceId)){fail("invalid_identity","Identidade estável da intenção e origem são obrigatórias.");}
sourceId=sourceId.trim();const immutablePayload=normalizePayload(bufferPayload);const payloadHash=digest(immutablePayload);let result;await store.update(async state=>{if(!isRecord(state.intents))fail("corrupt_store","Mapa de intenções inválido; bloqueado por segurança.");const existing=Object.hasOwn(state.intents,intentId)?state.intents[intentId]:null;if(existing){validateStoredIntent(existing,intentId);if(existing.sourceId!==sourceId||existing.payloadHash!==payloadHash){fail("idempotency_conflict","A identidade já existe com origem ou conteúdo diferente.");}
result=existing;return;}
const timestamp=now();const intent={version:1,intentId,sourceId:sourceId.trim(),state:"metricool_pending",bufferPayload:immutablePayload,payloadHash,fallbackConsent:null,fallbackAttempt:null,createdAt:timestamp,updatedAt:timestamp,history:[{at:timestamp,type:"created",payloadHash}]};state.intents[intentId]=intent;result=intent;});return snapshot(result);},async get(intentId){if(!validLocalId(intentId))fail("invalid_identity","Identidade estável da intenção inválida.");const state=await store.read();if(!isRecord(state.intents))fail("corrupt_store","Mapa de intenções inválido; bloqueado por segurança.");const intent=Object.hasOwn(state.intents,intentId)?state.intents[intentId]:null;if(!intent)return null;validateStoredIntent(intent,intentId);return snapshot(intent);},async recordMetricoolOutcome({intentId,outcome,evidenceRef}={}){return withIntent(intentId,intent=>{if(intent.state!=="metricool_pending")fail("invalid_transition","Resultado Metricool já registrado ou intenção não está aguardando.");if(outcome==="published"){intent.state="metricool_published";record(intent,"metricool_published");}else if(outcome==="rejected_before_send"){if(!validReference(evidenceRef))fail("evidence_required","A referência da rejeição anterior ao envio é obrigatória.");intent.state="metricool_rejected_before_send";intent.metricoolEvidenceRef=evidenceRef.trim();record(intent,"metricool_rejected_before_send",{evidenceRef:evidenceRef.trim()});}else if(outcome==="timeout"||outcome==="network_error"||outcome==="ambiguous"){intent.state="reconciliation_required";intent.pause={provider:"metricool",outcome,at:now()};record(intent,"metricool_ambiguous",{outcome});}else{fail("invalid_outcome","Resultado Metricool não reconhecido; trate-o como ambíguo.");}});},async getFallbackConsentChallenge(intentId){if(!validLocalId(intentId))fail("invalid_identity","Identidade estável da intenção inválida.");const state=await store.read();const intent=Object.hasOwn(state.intents||{},intentId)?state.intents[intentId]:null;if(!intent)fail("not_found","Intenção de fallback inexistente.");validateStoredIntent(intent,intentId);if(!["metricool_rejected_before_send","fallback_needs_consent"].includes(intent.state)){fail("fallback_not_eligible","Fallback exige rejeição Metricool anterior ao envio ou conciliação humana concluída.");}
return challenge(intent);},async authorizeFallback({intentId,typedConfirmation}={}){return withIntent(intentId,intent=>{if(!["metricool_rejected_before_send","fallback_needs_consent"].includes(intent.state)){fail("fallback_not_eligible","Fallback bloqueado até rejeição definitiva ou conciliação humana.");}
if(typedConfirmation!==challenge(intent))fail("consent_required","Confirmação explícita não corresponde a esta intenção e conteúdo.");intent.fallbackConsent={at:now(),payloadHash:intent.payloadHash,method:"typed_challenge"};intent.state="fallback_ready";record(intent,"fallback_consent_granted",{payloadHash:intent.payloadHash});});},async claimFallback({intentId,attemptId}={}){if(!validLocalId(attemptId)){fail("invalid_attempt","Identidade estável da tentativa é obrigatória.");}
return withIntent(intentId,intent=>{if(intent.state==="buffer_submission_claimed"&&intent.fallbackAttempt?.attemptId===attemptId){return{intentId,state:intent.state,attemptId,payloadHash:intent.payloadHash,alreadyClaimed:true};}
if(intent.state!=="fallback_ready"||!intent.fallbackConsent||intent.fallbackConsent.payloadHash!==intent.payloadHash){fail("fallback_not_authorized","Envio Buffer bloqueado: falta consentimento vigente para este conteúdo.");}
if(intent.history.some(event=>event.type==="buffer_attempt_claimed"&&event.attemptId===attemptId)){fail("attempt_reused","Identidade de tentativa já utilizada; gere uma nova identidade.");}
const previousSequence=intent.history.reduce((maximum,event)=>event.type==="buffer_attempt_claimed"&&Number.isSafeInteger(event.sequence)&&event.sequence>maximum?event.sequence:maximum,Number.isSafeInteger(intent.fallbackAttempt?.sequence)?intent.fallbackAttempt.sequence:0);const sequence=previousSequence+1;intent.fallbackAttempt={attemptId,sequence,claimedAt:now(),payloadHash:intent.payloadHash};intent.state="buffer_submission_claimed";record(intent,"buffer_attempt_claimed",{attemptId,sequence,payloadHash:intent.payloadHash});return{intentId,state:intent.state,attemptId,payloadHash:intent.payloadHash,alreadyClaimed:false};});},async recordBufferOutcome({intentId,attemptId,outcome,providerPostId,evidenceRef}={}){return withIntent(intentId,intent=>{if(intent.state!=="buffer_submission_claimed"||intent.fallbackAttempt?.attemptId!==attemptId){fail("attempt_mismatch","Tentativa Buffer não corresponde à reivindicação persistida.");}
if(outcome==="accepted"){if(!validReference(providerPostId))fail("provider_reference_required","ID retornado pelo Buffer é obrigatório para registrar aceitação.");intent.state="buffer_accepted";intent.bufferPostId=providerPostId.trim();record(intent,"buffer_accepted",{attemptId,providerPostId:providerPostId.trim()});}else if(outcome==="rejected_before_send"){if(!validReference(evidenceRef))fail("evidence_required","A referência da rejeição anterior ao envio é obrigatória.");intent.state="buffer_rejected_before_send";intent.bufferEvidenceRef=evidenceRef.trim();record(intent,"buffer_rejected_before_send",{attemptId,evidenceRef:evidenceRef.trim()});}else if(outcome==="timeout"||outcome==="network_error"||outcome==="ambiguous"){intent.state="reconciliation_required";intent.pause={provider:"buffer",outcome,attemptId,at:now()};record(intent,"buffer_ambiguous",{attemptId,outcome});}else{fail("invalid_outcome","Resultado Buffer não reconhecido; trate-o como ambíguo.");}});},async getReconciliationChallenge(intentId,resolution){if(!validLocalId(intentId))fail("invalid_identity","Identidade estável da intenção inválida.");const state=await store.read();const intent=Object.hasOwn(state.intents||{},intentId)?state.intents[intentId]:null;if(!intent)fail("not_found","Intenção de fallback inexistente.");validateStoredIntent(intent,intentId);if(!["reconciliation_required","buffer_rejected_before_send"].includes(intent.state)||!["metricool_published","buffer_accepted","no_publication_verified"].includes(resolution)){fail("invalid_reconciliation","Conciliação ou resolução não permitida.");}
return`${RECONCILE_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)} ${resolution}`;},async reconcile({intentId,resolution,typedConfirmation,evidenceRef}={}){return withIntent(intentId,intent=>{const expected=`${RECONCILE_PREFIX} ${intent.intentId} ${intent.payloadHash.slice(0, 12)} ${resolution}`;if(!["reconciliation_required","buffer_rejected_before_send"].includes(intent.state)||!["metricool_published","buffer_accepted","no_publication_verified"].includes(resolution)||typedConfirmation!==expected||!validReference(evidenceRef)){fail("invalid_reconciliation","Conciliação exige estado elegível, confirmação explícita e referência da verificação humana.");}
intent.reconciliation={at:now(),resolution,evidenceRef:evidenceRef.trim(),payloadHash:intent.payloadHash};if(resolution==="metricool_published")intent.state="metricool_published";else if(resolution==="buffer_accepted")intent.state="buffer_accepted";else{intent.state="fallback_needs_consent";intent.fallbackConsent=null;intent.pause=null;}
record(intent,"human_reconciliation",{resolution,evidenceRef:evidenceRef.trim()});});}});
}
