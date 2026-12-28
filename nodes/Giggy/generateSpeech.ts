import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

type AudioResponse = { body: Buffer; headers: Record<string, string>; statusCode: number };

export async function generateSpeech(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData> {
	const text = this.getNodeParameter('text', itemIndex) as string;
	const voiceId = this.getNodeParameter('voiceId', itemIndex, '', { extractValue: true }) as string;
	const mode = this.getNodeParameter('mode', itemIndex) as string;
	const options = this.getNodeParameter('options', itemIndex) as IDataObject;
	const speed = options.speed ?? 1;
	const timeout = options.timeout ?? 600;
	const binaryProperty = options.binaryProperty ?? 'data';
	const idempotencyKey =
		options.idempotencyKey || `n8n:${this.getExecutionId()}:${this.getNode().id}:${itemIndex}`;
	const reject = (message: string): never => {
		throw new NodeOperationError(this.getNode(), message, { itemIndex });
	};
	if (!['batch', 'fast'].includes(mode)) reject('Choose Batch or Fast generation');
	if (!text.trim() || [...text].length > 20000)
		reject('Enter between 1 and 20000 characters of speech text');
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(voiceId))
		reject('Choose a voice or enter a valid voice UUID from Giggy');
	if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.25 || speed > 4)
		reject('Set Speed between 0.25 and 4');
	if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 600)
		reject('Set Timeout between 1 and 600 seconds');
	if (
		typeof binaryProperty !== 'string' ||
		!/^[A-Za-z][A-Za-z0-9_]*$/.test(binaryProperty) ||
		['constructor', 'prototype', '__proto__'].includes(binaryProperty)
	)
		reject(
			'Use a binary field name beginning with a letter and containing only letters, numbers, and underscores',
		);
	if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(idempotencyKey))
		reject(
			'Use an idempotency key of 1–100 letters, numbers, dots, underscores, colons, or hyphens',
		);
	const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'giggyApi', {
		method: 'POST',
		url: 'https://api.giggy.ai/v1/text-to-speech',
		body: {
			text,
			voice_id: voiceId,
			model_id: 'giggyspeech',
			mode,
			output_format: 'mp3_24000_160',
			voice_settings: { speed },
		},
		headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
		encoding: 'arraybuffer',
		returnFullResponse: true,
		disableFollowRedirect: true,
		ignoreHttpStatusErrors: true,
		timeout: (timeout as number) * 1000,
	})) as AudioResponse;
	// n8n treats an unfollowed 303 as an error, so status errors are raised here instead.
	if (response.statusCode >= 300 && response.statusCode !== 303)
		throw new NodeApiError(
			this.getNode(),
			{
				message: `Request failed with status code ${response.statusCode}`,
				httpCode: String(response.statusCode),
			},
			{ itemIndex },
		);
	const requestId = response.headers['request-id'] ?? '';
	let audio = response;
	if (response.statusCode === 303) {
		// The signed storage URL must not receive the API key, so download it without credentials.
		const audioUrl = response.headers.location ?? '';
		if (!/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(audioUrl))
			reject(`Giggy returned an invalid audio URL (request ${requestId || 'unknown'}).`);
		try {
			audio = (await this.helpers.httpRequest({
				method: 'GET',
				url: audioUrl,
				encoding: 'arraybuffer',
				returnFullResponse: true,
				disableFollowRedirect: true,
				timeout: (timeout as number) * 1000,
			})) as AudioResponse;
		} catch {
			// The original error contains the signed URL, which grants access to the audio.
			return reject(
				`Giggy generated the audio, but the download failed (request ${requestId || 'unknown'}).`,
			);
		}
	}
	if (
		audio.statusCode !== 200 ||
		!audio.headers['content-type']?.toLowerCase().startsWith('audio/mpeg') ||
		!Buffer.isBuffer(audio.body) ||
		!audio.body.length
	) {
		reject(
			'Giggy did not return a completed MP3. Inspect the API response; do not retry with a different generation key.',
		);
	}
	const binary = await this.helpers.prepareBinaryData(audio.body, 'speech.mp3', 'audio/mpeg');
	return {
		json: {
			...this.getInputData()[itemIndex].json,
			mode,
			voiceId,
			idempotencyKey,
			requestId,
			characterCost: response.headers['character-cost'] ?? '',
		},
		binary: { ...this.getInputData()[itemIndex].binary, [binaryProperty as string]: binary },
		pairedItem: { item: itemIndex },
	};
}
