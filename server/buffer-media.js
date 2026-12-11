import { ORGANIZATIONS_QUERY, oauthError } from './buffer-internals.js';
import { inspectMediaBytes } from './approval-binding.js';

const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;
const MAX_ASSET_RESPONSE_BYTES = 8 * 1024;
const ASSET_RESPONSE_READ_TIMEOUT_MS = 5_000;

// Cancellation is best-effort: stream sources are allowed to leave cancel() pending.
function cancelNonBlocking(target) {
  try {
    const cancellation = target?.cancel?.();
    if (cancellation && typeof cancellation.then === 'function') {
      Promise.resolve(cancellation).catch(() => {});
    }
  } catch {}
}

// Accept bounded in-memory uploads; signature checks are not full media decoding.
export function validateBufferMedia(raw) {
  const invalid = () => oauthError('BufferInvalidInputError', 'Arquivo de mídia inválido ou excede o limite.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const { organizationId, filename, kind, bytes } = raw;
  if (typeof organizationId !== 'string' || !organizationId.trim() || organizationId.length > 256 ||
      typeof filename !== 'string' || filename.length > 128 || !/^[A-Za-z0-9._-]+$/.test(filename) ||
      !Buffer.isBuffer(bytes) || !bytes.length) throw invalid();
  const limit = kind === 'image' ? IMAGE_LIMIT : kind === 'video' ? VIDEO_LIMIT : 0;
  if (!limit || bytes.length > limit ||
      (typeof SharedArrayBuffer === 'function' && bytes.buffer instanceof SharedArrayBuffer)) throw invalid();
  // Pin before inspecting or awaiting: digest and upload must refer to this same owned byte sequence.
  const pinnedBytes = Buffer.from(bytes);
  const lower = filename.toLowerCase();
  if (kind === 'image') {
    const jpg = /\.jpe?g$/.test(lower) && pinnedBytes.length >= 3 && pinnedBytes[0] === 0xff && pinnedBytes[1] === 0xd8 && pinnedBytes[2] === 0xff;
    const png = /\.png$/.test(lower) && pinnedBytes.length >= 8 && pinnedBytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if (!(jpg || png)) throw invalid();
  } else if (kind === 'video') {
    if (!/\.mp4$/.test(lower) || pinnedBytes.length < 12 || pinnedBytes.toString('ascii', 4, 8) !== 'ftyp') throw invalid();
  } else throw invalid();
  const integrity = inspectMediaBytes({ filename, kind, bytes: pinnedBytes });
  return { organizationId: organizationId.trim(), filename, kind, bytes: pinnedBytes, ...integrity };
}

async function readAssetResponse(response) {
  let reader;
  try {
    const declaredLength = response.headers?.get?.('content-length');
    if (typeof declaredLength === 'string' && /^\d+$/.test(declaredLength) && Number(declaredLength) > MAX_ASSET_RESPONSE_BYTES) throw new Error('Response too large');
    if (!response.body || typeof response.body.getReader !== 'function') throw new Error('Response body unavailable');
    reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    let timeoutId;
    let timeoutPromise;
    try {
      timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Response body read timed out')), ASSET_RESPONSE_READ_TIMEOUT_MS);
      });
      while (true) {
        // The deadline covers the entire body read, including reads after headers arrive.
        const { done, value } = await Promise.race([reader.read(), timeoutPromise]);
        if (done) break;
        if (!(value instanceof Uint8Array)) throw new Error('Invalid response chunk');
        total += value.byteLength;
        if (total > MAX_ASSET_RESPONSE_BYTES) throw new Error('Response too large');
        chunks.push(Buffer.from(value));
      }
    } finally {
      clearTimeout(timeoutId);
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total));
    const asset = JSON.parse(text);
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) throw new Error('Invalid asset payload');
    return asset;
  } catch {
    // Never wait for cancellation: an upstream stream may never settle its cancel promise.
    cancelNonBlocking(reader ?? response.body);
    throw oauthError('BufferSchemaError', 'Resposta de mídia inválida.');
  } finally {
    try { reader?.releaseLock(); } catch {}
  }
}

export async function uploadBufferMedia(raw, { graphQL, accessToken, fetchImpl = globalThis.fetch }) {
  const input = validateBufferMedia(raw);
  const orgData = await graphQL(ORGANIZATIONS_QUERY);
  const orgs = orgData?.account?.organizations;
  if (!Array.isArray(orgs) || !orgs.some(org => org?.id === input.organizationId)) {
    throw oauthError('BufferChannelNotFoundError', 'Organização Buffer indisponível.');
  }
  const token = await accessToken();
  const metadata = `filename ${Buffer.from(input.filename).toString('base64')},organizationId ${Buffer.from(input.organizationId).toString('base64')}`;
  let response;
  try {
    response = await fetchImpl('https://uploads.buffer.com/uploads', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(180_000),
      headers: { Authorization: `Bearer ${token}`, 'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream', 'Upload-Length': String(input.bytes.length), 'Upload-Metadata': metadata },
      body: input.bytes
    });
  } catch { throw oauthError('BufferUpstreamError', 'Não foi possível confirmar o envio da mídia.'); }
  if (response.status === 403) throw oauthError('BufferScopeError', 'A autorização do Buffer não permite enviar mídia.');
  if (response.status !== 201) throw oauthError('BufferUpstreamError', 'O Buffer não aceitou a mídia.');
  const asset = await readAssetResponse(response);
  if (!asset || typeof asset.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(asset.id) ||
      asset.type !== input.kind || asset.status !== 'ready') {
    throw oauthError('BufferSchemaError', 'O Buffer não confirmou uma mídia pronta.');
  }
  // This digest describes the locally pinned request body only; Buffer returns no verifiable remote checksum here.
  return { asset: { id: asset.id, kind: input.kind }, integrity: { sha256: input.sha256, mimeType: input.mimeType, byteLength: input.byteLength } };
}
