import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPcm16Mono16kWav(bytes: Buffer): boolean {
	if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') return false;
	const riffEnd = bytes.readUInt32LE(4) + 8;
	if (riffEnd > bytes.length || riffEnd < 12) return false;
	let formatValid = false;
	let dataLength = -1;
	for (let offset = 12; offset + 8 <= riffEnd;) {
		const id = bytes.toString('ascii', offset, offset + 4);
		const size = bytes.readUInt32LE(offset + 4);
		const dataStart = offset + 8;
		const dataEnd = dataStart + size;
		if (dataEnd > riffEnd) return false;
		if (id === 'fmt ' && size >= 16) {
			formatValid = bytes.readUInt16LE(dataStart) === 1 &&
				bytes.readUInt16LE(dataStart + 2) === 1 &&
				bytes.readUInt32LE(dataStart + 4) === 16000 &&
				bytes.readUInt16LE(dataStart + 12) === 2 &&
				bytes.readUInt16LE(dataStart + 14) === 16;
		}
		if (id === 'data') dataLength = size;
		offset = dataEnd + (size & 1);
	}
	return formatValid && dataLength >= 16000 && dataLength % 2 === 0;
}

export async function submitTranscription(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData> {
	const reject = (message: string): never => { throw new NodeOperationError(this.getNode(), message, { itemIndex }); };
	const mode = this.getNodeParameter('transcriptionMode', itemIndex) as string;
	const fieldName = this.getNodeParameter('binaryProperty', itemIndex) as string;
	const language = this.getNodeParameter('language', itemIndex, '') as string;
	const clientRequestId = this.getNodeParameter('clientRequestId', itemIndex, '') as string;
	if (!['batch', 'fast'].includes(mode)) reject('Choose Batch or Fast transcription.');
	if (typeof fieldName !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(fieldName)) reject('Enter a valid input binary field name.');
	if (typeof language !== 'string' || language.length > 64) reject('Language hint must be 64 characters or fewer.');
	if (clientRequestId && !UUID.test(clientRequestId)) reject('client_request_id must be a UUID.');
	const input = this.getInputData()[itemIndex];
	if (!input.binary?.[fieldName]) reject(`Input item has no binary field named ${fieldName}.`);
	const wav = await this.helpers.getBinaryDataBuffer(itemIndex, fieldName);
	if (!isPcm16Mono16kWav(wav)) reject('STT requires a valid PCM16 mono 16000 Hz WAV with at least 0.5 seconds of audio.');
	const qs: IDataObject = { mode };
	if (language.trim()) qs.language = language.trim();
	if (clientRequestId) qs.client_request_id = clientRequestId;
	const response = await this.helpers.httpRequestWithAuthentication.call(this, 'giggyApi', {
		method: 'POST',
		url: 'https://api.giggy.ai/v1/audio/transcriptions',
		qs,
		headers: { 'Content-Type': 'audio/wav' },
		body: wav,
		returnFullResponse: true,
		json: false,
	}) as { statusCode?: number; body?: unknown };
	if (response.statusCode !== 202) {
		return reject(`Giggy transcription admission returned HTTP ${response.statusCode ?? 'unknown'}; do not resubmit an ambiguous request.`);
	}
	let responseBody: unknown = response.body;
	if (Buffer.isBuffer(responseBody)) responseBody = responseBody.toString('utf8');
	if (typeof responseBody === 'string') {
		try { responseBody = JSON.parse(responseBody); } catch { return reject('Giggy returned invalid JSON for transcription admission.'); }
	}
	if (!responseBody || typeof responseBody !== 'object') return reject('Giggy returned an invalid transcription admission response.');
	const envelope = responseBody as { generation?: { generation_uuid?: string; status?: string } };
	const generation = envelope.generation;
	if (!generation || typeof generation.generation_uuid !== 'string' || !UUID.test(generation.generation_uuid) || typeof generation.status !== 'string') {
		return reject('Giggy returned an invalid transcription admission response.');
	}
	return {
		json: { ...input.json, generation_uuid: generation.generation_uuid, status: generation.status },
		pairedItem: { item: itemIndex },
	};
}
