const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Giggy } = require('../dist/nodes/Giggy/Giggy.node.js');
const { GiggyApi } = require('../dist/credentials/GiggyApi.credentials.js');
const { searchVoices } = require('../dist/nodes/Giggy/voiceCatalog.js');

const voiceId = '6a328359-271d-4c40-b861-b5d608fc7c68';
const audio = Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0]);
const node = new Giggy();
function context(parameters = {}, responses = []) {
  const calls = []; const unauthenticatedCalls = [];
  const defaults = { resource: 'speech', operation: 'generate', text: 'Hello from Giggy.',
    voiceId, mode: 'batch', transcriptionMode: 'batch', binaryProperty: 'data', language: '', clientRequestId: '', generationUuid: '11111111-1111-4111-8111-111111111111', options: {}, voiceSource: 'public', returnAll: false, limit: 50, filters: {}, simplify: true };
  const inputItems = parameters.inputItems || [{ json: { source: 'workflow' }, binary: parameters.inputBinary || {} }];
  return { calls, unauthenticatedCalls, getInputData: () => inputItems,
    getNode: () => ({ id: 'giggy-node', name: 'Giggy', type: 'n8n-nodes-giggy.giggy', typeVersion: 1, position: [0, 0] }),
    getExecutionId: () => '42', getNodeParameter: (name) => ({ ...defaults, ...parameters })[name],
    continueOnFail: () => false, helpers: {
      httpRequestWithAuthentication: async function (credential, request) {
        assert.equal(credential, 'giggyApi'); calls.push(request);
        const response = responses.length ? responses.shift() : { body: audio,
          headers: { 'content-type': 'audio/mpeg', 'request-id': 'trace-1', 'character-cost': '0' }, statusCode: 200 };
        if (response instanceof Error) throw response;
        return response;
      },
      httpRequest: async function (request) {
        unauthenticatedCalls.push(request);
        if (parameters.download instanceof Error) throw parameters.download;
        if (parameters.download) return parameters.download;
        if (parameters.artifactError) throw parameters.artifactError;
        return parameters.artifact || { text: 'recognized words', language: 'en', audio_duration_ms: 1200 };
      },
      getBinaryDataBuffer: async function (itemIndex, fieldName) {
        assert.ok(Number.isInteger(itemIndex) && itemIndex >= 0);
        assert.equal(fieldName, 'data');
        const value = (inputItems[itemIndex]?.binary || parameters.inputBinary)?.[fieldName]?.data;
        return Buffer.isBuffer(value) ? value : Buffer.from(value || []);
      },
      prepareBinaryData: async (bytes, fileName, mimeType) => ({ data: bytes.toString('base64'), fileName, mimeType }),
    } };
}
function validWav(dataBytes = 16000) {
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(dataBytes, 40);
  return wav;
}

test('credentials are masked and authenticate only against the public API', () => {
  const credential = new GiggyApi();
  assert.equal(credential.properties[0].typeOptions.password, true);
  assert.equal(credential.authenticate.properties.headers['xi-api-key'], '={{$credentials.apiKey}}');
  assert.equal(credential.test.request.baseURL, 'https://api.giggy.ai/v1');
});
test('Batch returns an MP3 binary, input JSON, trace metadata, and item pairing', async () => {
  const ctx = context(); const [result] = await node.execute.call(ctx);
  assert.deepEqual(ctx.calls[0].body, { text: 'Hello from Giggy.', voice_id: voiceId,
    model_id: 'giggyspeech', mode: 'batch', output_format: 'mp3_24000_160', voice_settings: { speed: 1 } });
  assert.equal(result[0].binary.data.data, audio.toString('base64'));
  assert.equal(result[0].binary.data.mimeType, 'audio/mpeg');
  assert.equal(result[0].json.source, 'workflow'); assert.equal(result[0].json.requestId, 'trace-1');
  assert.deepEqual(result[0].pairedItem, { item: 0 });
  assert.equal(ctx.calls[0].headers['Idempotency-Key'], 'n8n:42:giggy-node:0');
});
test('Fast preserves the requested speed, binary field, timeout, and retry identity', async () => {
  const ctx = context({ mode: 'fast', options: { speed: 1.25, timeout: 45, binaryProperty: 'voiceover', idempotencyKey: 'customer:17' } });
  const [result] = await node.execute.call(ctx);
  assert.equal(ctx.calls[0].body.mode, 'fast'); assert.equal(ctx.calls[0].body.voice_settings.speed, 1.25);
  assert.equal(ctx.calls[0].timeout, 45000); assert.equal(ctx.calls[0].headers['Idempotency-Key'], 'customer:17');
  assert.ok(result[0].binary.voiceover);
});
test('Unicode code points, rather than UTF-16 units, determine the Batch limit', async () => {
  const ctx = context({ text: '𐐀'.repeat(20000) }); await node.execute.call(ctx); assert.equal(ctx.calls.length, 1);
});
for (const [label, input] of [
  ['blank text', { text: ' ' }], ['Batch text limit', { text: 'a'.repeat(20001) }],
  ['Fast text limit', { mode: 'fast', text: 'a'.repeat(20001) }], ['invalid voice', { voiceId: 'bad' }],
  ['invalid mode', { mode: 'streaming' }], ['invalid speed', { options: { speed: 0 } }],
  ['invalid timeout', { options: { timeout: 601 } }], ['unsafe output field', { options: { binaryProperty: '__proto__' } }],
  ['invalid idempotency', { options: { idempotencyKey: 'secret key' } }], ['invalid operation', { operation: 'delete' }],
]) test(`Reject ${label} before sending an API request`, async () => {
  const ctx = context(input); await assert.rejects(node.execute.call(ctx)); assert.equal(ctx.calls.length, 0);
});
for (const response of [
  { statusCode: 200, body: Buffer.from('{"error":"failed"}'), headers: { 'content-type': 'application/json' } },
  { statusCode: 200, body: Buffer.alloc(0), headers: { 'content-type': 'audio/mpeg' } },
  { statusCode: 202, body: audio, headers: { 'content-type': 'audio/mpeg' } },
]) test(`Do not turn an invalid response into audio (${response.statusCode}, ${response.headers['content-type']}, ${response.body.length} bytes)`, async () => {
  await assert.rejects(node.execute.call(context({}, [response])));
});
const signedUrl = 'https://storage.example/audio.mp3?X-Amz-Signature=secret';
const redirect = (location) => ({ statusCode: 303, body: Buffer.alloc(0),
  headers: { ...(location === undefined ? {} : { location }), 'request-id': 'trace-303', 'character-cost': '17' } });
for (const mode of ['batch', 'fast']) test(`${mode} downloads redirected audio without the API key and keeps the first response's metadata`, async () => {
  const ctx = context({ mode, download: { statusCode: 200, body: audio, headers: { 'content-type': 'audio/mpeg' } } }, [redirect(signedUrl)]);
  const [result] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 1); assert.equal(ctx.calls[0].disableFollowRedirect, true);
  assert.equal(ctx.unauthenticatedCalls.length, 1);
  const download = ctx.unauthenticatedCalls[0];
  assert.equal(download.url, signedUrl); assert.equal(download.method, 'GET');
  assert.equal(download.headers, undefined); assert.equal(download.body, undefined); assert.equal(download.disableFollowRedirect, true);
  assert.equal(result[0].binary.data.data, audio.toString('base64'));
  assert.equal(result[0].json.requestId, 'trace-303'); assert.equal(result[0].json.characterCost, '17');
});
test('Direct audio needs no second request', async () => {
  const ctx = context(); const [result] = await node.execute.call(ctx);
  assert.equal(ctx.unauthenticatedCalls.length, 0); assert.equal(result[0].json.requestId, 'trace-1'); assert.equal(result[0].json.characterCost, '0');
});
for (const status of [302, 307, 401, 402, 429, 503]) test(`HTTP ${status} stays an API error and nothing is downloaded`, async () => {
  const ctx = context({}, [{ ...redirect(signedUrl), statusCode: status }]);
  await assert.rejects(node.execute.call(ctx), (error) => error.name === 'NodeApiError' && error.httpCode === String(status));
  assert.equal(ctx.calls.length, 1); assert.equal(ctx.calls[0].ignoreHttpStatusErrors, true); assert.equal(ctx.unauthenticatedCalls.length, 0);
});
for (const location of ['http://storage.example/a', '//storage.example/a', '/a', 'file:///a', 'https://', 'https://user:pass@storage.example/a', '', undefined]) test(`Refuse the unsafe audio URL ${location} without requesting it`, async () => {
  const ctx = context({}, [redirect(location)]);
  await assert.rejects(node.execute.call(ctx), /invalid audio URL \(request trace-303\)/);
  assert.equal(ctx.calls.length, 1); assert.equal(ctx.unauthenticatedCalls.length, 0);
});
test('A failed download is not retried and does not expose the signed URL', async () => {
  const failure = Object.assign(new Error(`GET ${signedUrl} failed`), { config: { url: signedUrl } });
  const ctx = context({ download: failure }, [redirect(signedUrl)]);
  await assert.rejects(node.execute.call(ctx), (error) => {
    assert.match(error.message, /download failed \(request trace-303\)/);
    assert.doesNotMatch(require('node:util').inspect(error, { depth: 8 }), /secret|storage\.example/);
    return true;
  });
  assert.equal(ctx.calls.length, 1); assert.equal(ctx.unauthenticatedCalls.length, 1);
});
test('Downloaded content must be a non-empty MP3', async () => {
  for (const download of [{ statusCode: 200, body: Buffer.from('<xml/>'), headers: { 'content-type': 'application/xml' } }, { statusCode: 200, body: Buffer.alloc(0), headers: { 'content-type': 'audio/mpeg' } }])
    await assert.rejects(node.execute.call(context({ download }, [redirect(signedUrl)])), /completed MP3/);
});
test('API failure does not retry, switch modes, or emit an audio file', async () => {
  const ctx = context({}, [new Error('Request failed with status code 429')]);
  await assert.rejects(node.execute.call(ctx)); assert.equal(ctx.calls.length, 1);
});
test('Continue On Fail emits one explicit error item instead of audio', async () => {
  const ctx = context({ voiceId: 'invalid' }); ctx.continueOnFail = () => true;
  const [result] = await node.execute.call(ctx); assert.equal(result.length, 1);
  assert.ok(result[0].json.error); assert.equal(result[0].binary, undefined);
});
test('Catalog pagination honors total limit and preserves paired items', async () => {
  const makeVoices = count => Array.from({ length: count }, (_, i) => ({ voice_id: voiceId, name: `Voice ${i}`, extra: 'raw' }));
  const ctx = context({ resource: 'voice', operation: 'getMany', limit: 25 }, [{ voices: makeVoices(20) }, { voices: makeVoices(5) }]);
  const [result] = await node.execute.call(ctx); assert.equal(result.length, 25);
  assert.deepEqual(ctx.calls.map(call => call.qs), [{ offset: 0, limit: 20 }, { offset: 20, limit: 5 }]);
  assert.equal(result[0].json.extra, undefined); assert.deepEqual(result[24].pairedItem, { item: 0 });
});
test('A later catalog failure emits no partial successful page', async () => {
  const page = Array.from({ length: 20 }, () => ({ voice_id: voiceId, name: 'Voice' }));
  const ctx = context({ resource: 'voice', operation: 'getMany', limit: 25 }, [{ voices: page }, new Error('Rate limited')]);
  ctx.continueOnFail = () => true; const [result] = await node.execute.call(ctx);
  assert.equal(result.length, 1); assert.ok(result[0].json.error);
});
test('Custom voice search uses the owned-voice endpoint and supports nullable names', async () => {
  const ctx = context({ voiceSource: 'custom' }, [{ voices: [{ voice_id: voiceId, name: null }] }]);
  const result = await searchVoices.call(ctx); assert.equal(ctx.calls[0].url, 'https://api.giggy.ai/v1/my-voices');
  assert.deepEqual(result.results, [{ name: voiceId, value: voiceId }]);
});
test('Full catalog output preserves fields when Simplify is disabled', async () => {
  const ctx = context({ resource: 'voice', operation: 'getMany', simplify: false }, [{ voices: [{ voice_id: voiceId, name: 'Voice', extra: 'raw' }] }]);
  const [result] = await node.execute.call(ctx); assert.equal(result[0].json.extra, 'raw');
});

for (const mode of ['batch', 'fast']) test(`${mode} transcription submits WAV once and pairs the admitted generation`, async () => {
  const wav = validWav(); const generationUuid = '11111111-1111-4111-8111-111111111111';
  const ctx = context({ resource: 'transcription', operation: 'submit', transcriptionMode: mode,
    inputBinary: { data: { data: wav } }, clientRequestId: generationUuid },
    [{ statusCode: 202, body: { generation: { generation_uuid: generationUuid, status: 'queued' } } }]);
  const [result] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 1); assert.equal(ctx.calls[0].url, 'https://api.giggy.ai/v1/audio/transcriptions');
  assert.equal(ctx.calls[0].qs.mode, mode); assert.equal(ctx.calls[0].qs.client_request_id, generationUuid);
  assert.equal(ctx.calls[0].headers['Content-Type'], 'audio/wav'); assert.deepEqual(ctx.calls[0].body, wav);
  assert.equal(ctx.calls[0].returnFullResponse, true); assert.equal(ctx.calls[0].json, false);
  assert.equal(result[0].json.status, 'queued'); assert.deepEqual(result[0].pairedItem, { item: 0 });
});

for (const [label, inputBinary, clientRequestId] of [
  ['missing binary', {}, ''],
  ['invalid WAV', { data: { data: Buffer.from('not wav') } }, ''],
  ['short WAV', { data: { data: validWav(15998) } }, ''],
  ['invalid client UUID', { data: { data: validWav() } }, 'not-a-uuid'],
]) test(`Transcription ${label} is rejected before admission`, async () => {
  const ctx = context({ resource: 'transcription', operation: 'submit', inputBinary, clientRequestId });
  await assert.rejects(node.execute.call(ctx)); assert.equal(ctx.calls.length, 0);
});

test('ambiguous transcription admission failure is not retried', async () => {
  const ctx = context({ resource: 'transcription', operation: 'submit', inputBinary: { data: { data: validWav() } } }, [new Error('connection lost after request')]);
  await assert.rejects(node.execute.call(ctx)); assert.equal(ctx.calls.length, 1);
});

test('multiple transcription inputs preserve each input pairing', async () => {
  const generationUuid = '11111111-1111-4111-8111-111111111111';
  const wav = validWav();
  const ctx = context({ resource: 'transcription', operation: 'submit', inputItems: [
    { json: { input: 1 }, binary: { data: { data: wav } } },
    { json: { input: 2 }, binary: { data: { data: wav } } },
  ] }, [
    { statusCode: 202, body: { generation: { generation_uuid: generationUuid, status: 'queued' } } },
    { statusCode: 202, body: { generation: { generation_uuid: generationUuid, status: 'queued' } } },
  ]);
  const [result] = await node.execute.call(ctx);
  assert.deepEqual(result.map(item => item.pairedItem), [{ item: 0 }, { item: 1 }]);
  assert.equal(ctx.calls.length, 2);
});

for (const status of ['queued', 'processing', 'failed', 'cancelled']) test(`Get reports ${status} without fetching a transcript artifact`, async () => {
  const generationUuid = '11111111-1111-4111-8111-111111111111';
  const ctx = context({ resource: 'transcription', operation: 'get', generationUuid },
    [{ generation: { generation_uuid: generationUuid, status } }]);
  const [result] = await node.execute.call(ctx);
  assert.equal(result[0].json.status, status); assert.equal(result[0].json.text, undefined);
  assert.equal(ctx.calls.length, 1); assert.equal(ctx.unauthenticatedCalls.length, 0);
  assert.deepEqual(result[0].pairedItem, { item: 0 });
});

test('Get retrieves completed transcript without forwarding Giggy authentication', async () => {
  const generationUuid = '11111111-1111-4111-8111-111111111111';
  const ctx = context({ resource: 'transcription', operation: 'get', generationUuid },
    [{ generation: { generation_uuid: generationUuid, status: 'completed', result: { url: 'https://signed.example/result?sig=secret' } } }]);
  const [result] = await node.execute.call(ctx);
  assert.equal(result[0].json.text, 'recognized words'); assert.equal(result[0].json.language, 'en');
  assert.equal(ctx.calls.length, 1); assert.equal(ctx.unauthenticatedCalls.length, 1);
  assert.equal(ctx.unauthenticatedCalls[0].url, 'https://signed.example/result?sig=secret');
  assert.equal(ctx.unauthenticatedCalls[0].headers, undefined);
});
