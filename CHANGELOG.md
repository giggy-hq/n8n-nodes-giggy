# Changelog

## 0.1.5

- Stop sending the Giggy API key to the storage host that serves Batch and Fast audio. The node now downloads the audio in a separate request without credentials.
- Fill the request ID and character cost outputs again. They were empty for redirected audio.
- Refuse audio URLs that are not HTTPS.

## 0.1.4

- Point project links to github.com/giggy-hq. No behavior changes.

## 0.1.3

- Batch accepts up to 20,000 characters, the same as Fast (was 1,250).
- Batch is no longer labelled free; it consumes credits.

## 0.1.2

- Add recorded transcription Submit and Get operations.

## 0.1.1

- Use api.giggy.ai as the default API origin; preserve legacy API compatibility.

## 0.1.0

- Initial Giggy Speech Generate and Voice Get Many operations.
- Batch/Fast MP3 output, secure API-key credentials, searchable public/custom voices, and explicit retry identities.
