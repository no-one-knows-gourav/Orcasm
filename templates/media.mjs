// Asks a question about images, recordings or videos.
// Run it with: node media.mjs photo.jpg "What is in this picture?"
import { SiliconRuntime } from 'orcasm';

const files = process.argv.slice(2, -1);
const question = process.argv.at(-1);
if (files.length === 0) {
  console.log('Usage: node media.mjs photo.jpg "What is in this picture?"');
  process.exit(1);
}

const runtime = new SiliconRuntime({ onLoading: ({ model }) => console.log(`Loading ${model} ...`) });
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen3-VL-2B-Instruct-4bit',
    modalities: ['image', 'audio', 'video'], // this is all it needs, no permissions
  });
  console.log(await chat.send(question, { attachments: files }));
  // It still sees the files, so you could go on:
  // console.log(await chat.send('Are you sure?'));
} finally {
  await runtime.close();
}
