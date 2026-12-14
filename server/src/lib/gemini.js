const { GoogleGenAI } = require('@google/genai');

const MODEL = 'gemini-2.5-flash';
const BUSY_MESSAGE = 'AI is busy, please try again in a minute';
const RETRY_DELAY_MS = 1500;
const TOTAL_TIMEOUT_MS = 25000;

class AiBusyError extends Error {
  constructor(retryAfter) {
    super(BUSY_MESSAGE);
    this.name = 'AiBusyError';
    this.retryAfter = retryAfter;
  }
}

let client;
const isOverloaded = (err) => err?.status === 503 || err?.status === 429;

// The SDK exposes no response headers; Gemini puts RetryInfo.retryDelay ("30s") in the error body.
const retryAfterSeconds = (err) => {
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(err?.message || '');
  return match ? Math.ceil(Number(match[1])) : undefined;
};

// Calls Gemini for a JSON answer. Retries once on 503/429, and caps both attempts with one deadline.
// Throws AiBusyError when Gemini stays overloaded or the deadline passes; other errors pass through.
async function generateJson({ contents, config = {} }) {
  client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const abortSignal = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  const call = () => client.models.generateContent({
    model: MODEL,
    contents,
    config: { ...config, responseMimeType: 'application/json', abortSignal },
  });

  let response;
  try {
    try {
      response = await call();
    } catch (err) {
      if (!isOverloaded(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      response = await call();
    }
  } catch (err) {
    if (isOverloaded(err) || abortSignal.aborted) throw new AiBusyError(retryAfterSeconds(err));
    throw err;
  }
  return JSON.parse(response.text);
}

module.exports = { generateJson, AiBusyError, BUSY_MESSAGE };
