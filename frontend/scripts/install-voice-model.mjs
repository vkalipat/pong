#!/usr/bin/env node
/**
 * Downloads the open-source ONNX voice model directly into frontend/public/models/
 * so local speech-to-text is bundled as part of the user's installation of Pong
 * with zero runtime audio egress to third-party voice APIs.
 *
 * Usage:
 *   npm run install:voice-model
 *   npm run install:voice-model -- onnx-community/whisper-tiny.en
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_MODELS_DIR = path.resolve(__dirname, '..', 'public', 'models');

const MODEL_FILES = {
  'melser/cohere-transcribe-2.0-nano-onnx': [
    'manifest.json',
    'frontend.f32',
    'tokenizer.json',
    'cache_init/model.onnx',
    'cache_init/model.onnx.data',
    'decoder/model.onnx',
    'decoder/model.onnx.data',
    'encoder/model.onnx',
    'encoder/model.onnx.data',
  ],
  'Workmind/moonshine-streaming-small-ONNX': [
    'config.json',
    'generation_config.json',
    'preprocessor_config.json',
    'processor_config.json',
    'special_tokens_map.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
  ],
  'onnx-community/moonshine-tiny-ONNX': [
    'config.json',
    'generation_config.json',
    'preprocessor_config.json',
    'special_tokens_map.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
  ],
  'onnx-community/moonshine-base-ONNX': [
    'config.json',
    'generation_config.json',
    'preprocessor_config.json',
    'special_tokens_map.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
  ],
  'onnx-community/whisper-tiny.en': [
    'added_tokens.json',
    'config.json',
    'generation_config.json',
    'normalizer.json',
    'preprocessor_config.json',
    'special_tokens_map.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'vocab.json',
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
  ],
  'onnx-community/whisper-base.en': [
    'added_tokens.json',
    'config.json',
    'generation_config.json',
    'normalizer.json',
    'preprocessor_config.json',
    'special_tokens_map.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'vocab.json',
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
  ],
};

const COHERE_PIN = JSON.parse(
  await fs.readFile(new URL('../src/lib/cohereTranscribePin.json', import.meta.url), 'utf8'),
);

const modelId = process.argv[2] ?? COHERE_PIN.modelId;
const files = MODEL_FILES[modelId];

if (!files) {
  console.error(`Unsupported voice model "${modelId}". Choose one of:\n  ${Object.keys(MODEL_FILES).join('\n  ')}`);
  process.exit(1);
}

const isPinnedCohere = modelId === COHERE_PIN.modelId;
const revision = isPinnedCohere ? COHERE_PIN.revision : 'main';
const targetRoot = path.join(PUBLIC_MODELS_DIR, modelId);
const markerPath = path.join(targetRoot, 'installed.json');
console.log(`Installing local open-source voice model ${modelId}@${revision} into ${targetRoot}`);

// Remove any stale installed marker before overwriting weights so a failed reinstall never looks valid
await fs.rm(markerPath, { force: true });

let totalBytes = 0;
for (const relPath of files) {
  const dest = path.join(targetRoot, relPath);
  const tmpDest = `${dest}.tmp-${process.pid}`;
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const pinned = isPinnedCohere ? COHERE_PIN.files[relPath] : null;
  if (isPinnedCohere && (!pinned || !pinned.sha256 || !pinned.bytes)) {
    throw new Error(`Missing pinned integrity metadata for ${relPath} in cohereTranscribePin.json`);
  }

  const url = `https://huggingface.co/${modelId}/resolve/${revision}/${relPath}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (pinned) {
    if (buf.byteLength !== pinned.bytes) {
      throw new Error(`Size mismatch for ${relPath}: expected ${pinned.bytes} bytes, got ${buf.byteLength}`);
    }
    const actual = crypto.createHash('sha256').update(buf).digest('hex');
    if (actual !== pinned.sha256) {
      throw new Error(`SHA-256 mismatch for ${relPath}: expected ${pinned.sha256}, got ${actual}`);
    }
  }
  await fs.writeFile(tmpDest, buf);
  await fs.rename(tmpDest, dest);
  totalBytes += buf.byteLength;
  console.log(`  saved ${relPath} (${(buf.byteLength / (1024 * 1024)).toFixed(2)} MB)`);
}

await fs.writeFile(
  markerPath,
  JSON.stringify({ modelId, revision, installedAt: new Date().toISOString(), bytes: totalBytes }, null, 2),
);
console.log(`Installed ${modelId} (${(totalBytes / (1024 * 1024)).toFixed(1)} MB total).`);
