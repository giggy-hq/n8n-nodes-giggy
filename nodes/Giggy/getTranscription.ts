import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getTranscription(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData> {
	const reject = (message: string): never => { throw new NodeOperationError(this.getNode(), message, { itemIndex }); };
	const generationUuid = this.getNodeParameter('generationUuid', itemIndex) as string;
	if (!UUID.test(generationUuid)) reject('generation_uuid must be a UUID.');
	const response = await this.helpers.httpRequestWithAuthentication.call(this, 'giggyApi', {
		method: 'GET',
		url: `https://api.giggy.ai/v1/generations/${encodeURIComponent(generationUuid)}`,
		json: true,
		timeout: 30000,
	}) as { generation?: { generation_uuid?: string; status?: string; result?: { url?: string }; error?: string } };
	const generation = response.generation;
	if (!generation || generation.generation_uuid !== generationUuid || typeof generation.status !== 'string') {
		return reject('Giggy returned an invalid generation status.');
	}
	const result: IDataObject = {
		...this.getInputData()[itemIndex].json,
		generation_uuid: generationUuid,
		status: generation.status,
	};
	if (generation.status === 'completed') {
		const signedUrl = generation.result?.url;
		let parsedUrl: URL;
		try { parsedUrl = new URL(signedUrl ?? ''); } catch { return reject('Completed generation did not include a valid signed transcript URL.'); }
		if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) return reject('Signed transcript URL must use HTTPS without URL credentials.');
		const transcript = await this.helpers.httpRequest({ method: 'GET', url: parsedUrl.toString(), json: true, timeout: 30000 }) as { text?: unknown; language?: unknown; audio_duration_ms?: unknown };
		if (typeof transcript.text !== 'string') return reject('Giggy returned no canonical transcript text for the completed generation.');
		result.text = transcript.text;
		if (typeof transcript.language === 'string') result.language = transcript.language;
		if (typeof transcript.audio_duration_ms === 'number') result.audio_duration_ms = transcript.audio_duration_ms;
	} else if (['failed', 'cancelled', 'admission_failed'].includes(generation.status)) {
		result.error = generation.error || `Transcription ${generation.status}.`;
	}
	return { json: result, pairedItem: { item: itemIndex } };
}
