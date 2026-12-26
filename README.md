# Orcasm

Multi-agent inference and orchestration for Apple Silicon.

> Early development: only `orcasm doctor` works so far.
> See the [design spec](docs/design-spec.md) for where this is going.

Requires an Apple Silicon Mac with macOS 15, Node.js 22 and Python 3.11, or newer.

## Development

```bash
npm install      # install development tools
npm run build    # compile src/ to dist/
npm test         # build, then run the tests
node dist/cli/index.js doctor
```
