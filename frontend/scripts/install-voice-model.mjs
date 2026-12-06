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
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_MODELS_DIR = path.resolve(__dirname, '..', 'public', 'models');

const MODEL_FILES = {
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

const modelId = process.argv[2] ?? 'Workmind/moonshine-streaming-small-ONNX';
const files = MODEL_FILES[modelId];

if (!files) {
  console.error(`Unsupported voice model "${modelId}". Choose one of:\n  ${Object.keys(MODEL_FILES).join('\n  ')}`);
  process.exit(1);
}

const targetRoot = path.join(PUBLIC_MODELS_DIR, modelId);
console.log(`Installing local open-source voice model ${modelId} into ${targetRoot}`);

let totalBytes = 0;
for (const relPath of files) {
  const dest = path.join(targetRoot, relPath);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const url = `https://huggingface.co/${modelId}/resolve/main/${relPath}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(dest, buf);
  totalBytes += buf.byteLength;
  console.log(`  saved ${relPath} (${(buf.byteLength / (1024 * 1024)).toFixed(2)} MB)`);
}

await fs.writeFile(
  path.join(targetRoot, 'installed.json'),
  JSON.stringify({ modelId, installedAt: new Date().toISOString(), bytes: totalBytes }, null, 2),
);
console.log(`Installed ${modelId} (${(totalBytes / (1024 * 1024)).toFixed(1)} MB total).`);
