import { ORGANIZATIONS_QUERY, oauthError } from './buffer-internals.js';
import { inspectMediaBytes } from './approval-binding.js';

const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;

// Media never comes from a user-supplied URL. Buffer validates the full file too.
export function validateBufferMedia({ organizationId, filename, kind, bytes }) {
  const invalid = () => oauthError('BufferInvalidInputError', 'Arquivo de mídia inválido ou excede o limite.');
  if (typeof organizationId !== 'string' || !organizationId.trim() || organizationId.length > 256 ||
      typeof filename !== 'string' || filename.length > 128 || !/^[A-Za-z0-9._-]+$/.test(filename) ||
      !Buffer.isBuffer(bytes) || !bytes.length) throw invalid();
  const lower = filename.toLowerCase();
  if (kind === 'image') {
    const jpg = /\.jpe?g$/.test(lower) && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = /\.png$/.test(lower) && bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if (bytes.length > IMAGE_LIMIT || !(jpg || png)) throw invalid();
  } else if (kind === 'video') {
    if (bytes.length > VIDEO_LIMIT || !/\.mp4$/.test(lower) || bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw invalid();
  } else throw invalid();
  const integrity = inspectMediaBytes({ filename, kind, bytes });
  return { organizationId: organizationId.trim(), filename, kind, bytes, ...integrity };
}

export async function uploadBufferMedia(raw, { graphQL, accessToken, fetchImpl = globalThis.fetch }) {
  const validated = validateBufferMedia(raw);
  // Pin one byte sequence across async work; the digest below is of the exact body sent.
  const input = { ...validated, bytes: Buffer.from(validated.bytes) };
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
  let asset;
  try { asset = await response.json(); } catch { throw oauthError('BufferSchemaError', 'Resposta de mídia inválida.'); }
  if (!asset || typeof asset.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(asset.id) ||
      asset.type !== input.kind || asset.status !== 'ready') {
    throw oauthError('BufferSchemaError', 'O Buffer não confirmou uma mídia pronta.');
  }
  return { asset: { id: asset.id, kind: input.kind }, integrity: { sha256: input.sha256, mimeType: input.mimeType, byteLength: input.byteLength } };
}
