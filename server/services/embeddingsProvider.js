import { createHash } from 'node:crypto';
import redisClient from '../redis.js';

const DEFAULT_MODEL = 'text-embedding-3-small';
const CACHE_TTL_SECONDS = 60 * 60 * 24 * 14;
const BATCH_SIZE = 128;

function getModel() {
  return process.env.OPENAI_EMBEDDING_MODEL || DEFAULT_MODEL;
}

function cacheKeyFor(text, model) {
  const hash = createHash('sha256').update(model + '\n' + text).digest('hex');
  return 'collaborator-embedding:' + hash;
}

async function writeCache(key, vector) {
  try {
    if (redisClient.isOpen) {
      await redisClient.setEx(key, CACHE_TTL_SECONDS, JSON.stringify(vector));
    }
  } catch {
    // Redis is optional; a failed cache write must not interrupt recommendations.
  }
}

export async function getEmbeddings(rawTexts) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (process.env.COLLABORATOR_AI_ENABLED !== 'true' || !apiKey) {
    return { embeddings: new Map(), enabled: false };
  }

  const model = getModel();
  const texts = [...new Set(rawTexts.map(text => String(text || '').trim().slice(0, 6000)).filter(Boolean))];
  const embeddings = new Map();
  const cacheKeys = texts.map(text => cacheKeyFor(text, model));
  let cachedValues = [];
  try {
    if (redisClient.isOpen && texts.length) cachedValues = await redisClient.mGet(cacheKeys);
  } catch {
    cachedValues = [];
  }
  const missing = [];
  for (let index = 0; index < texts.length; index += 1) {
    const value = cachedValues[index];
    let vector = null;
    try {
      vector = value ? JSON.parse(value) : null;
    } catch {
      vector = null;
    }
    if (Array.isArray(vector) && vector.length && vector.every(Number.isFinite)) {
      embeddings.set(texts[index], vector);
    } else {
      missing.push({ text: texts[index], cacheKey: cacheKeys[index] });
    }
  }
  for (let offset = 0; offset < missing.length; offset += BATCH_SIZE) {
    const batch = missing.slice(offset, offset + BATCH_SIZE);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let response;
    try {
      response = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model, input: batch.map(item => item.text), encoding_format: 'float' }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error?.message || 'Embedding provider request failed');
    }
    if (!Array.isArray(payload.data) || payload.data.length !== batch.length) {
      throw new Error('Embedding provider returned an incomplete response');
    }

    const ordered = [...payload.data].sort((a, b) => a.index - b.index);
    for (let index = 0; index < ordered.length; index += 1) {
      const vector = ordered[index].embedding;
      if (!Array.isArray(vector) || !vector.length || !vector.every(Number.isFinite)) {
        throw new Error('Embedding provider returned an invalid vector');
      }
      const item = batch[index];
      embeddings.set(item.text, vector);
    }
  }

  await Promise.all(missing.map((item, index) => {
    const vector = embeddings.get(item.text);
    return vector ? writeCache(item.cacheKey, vector) : Promise.resolve();
  }));
  return { embeddings, enabled: true };
}
