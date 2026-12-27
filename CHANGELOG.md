# Changelog

## 0.1.0 (not published yet)

First version.

- Describe teams of agents and human gates with `defineGraph`
- `orcasm dev` and `orcasm replay`: run, watch and approve a team in the browser
- `orcasm serve`: an OpenAI-compatible API for local MLX models
- Agents on the Neural Engine, at the same time as others on the GPU
- Several models in one team
- `SiliconRuntime`: run a team from your own program
- `runtime.chat()`: single-turn and multi-turn chats with an agent or a team, streaming, and a
  `ChatHistory` that can be saved
- `modalities`: agents that take in images, recordings and videos, without other permissions
- `defineTool` for your own tools, and `apple` with tools that use macOS
- `orcasm setup`: installs everything besides Node.js with one command, also Python and a
  model
- `orcasm init`: small programs to start from
- `orcasm/ui`: the scene, approval card, conversation, chip monitor and permission table as
  Web Components for your own app
- [A website](https://no-one-knows-gourav.github.io/Orcasm/) with a guide, a reference and a live demo
- The scene can be zoomed with two fingers, and `Fit` shows everything again
- An agent in the browser shows the chip, with its share of the GPU or Neural Engine and its memory
- `orcasm doctor`: checks whether this Mac is ready, and whether a team can run on it
