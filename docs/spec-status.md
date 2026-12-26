# What is built, compared with the design spec

Checked against the code of version 0.1.0. The [design spec](design-spec.md) describes the
goal, which is much larger than this first version.

## Built

| Spec | In Orcasm |
|---|---|
| Graphs in code (`defineGraph`, `AgentNode`, `HumanGateNode`, `MemoryBudget`) | As specified |
| Agents limited by macOS (`sandbox-exec`) | As specified, plus protection of `.git` and of Orcasm itself |
| Human gates | In the browser, with changes, command and consequences. In the terminal with `approveInTerminal` |
| Priorities, pausing after any token, protection from starvation | As specified |
| Contexts moved to disk and back when memory is short | As specified, in full precision |
| macOS memory pressure through a small Swift program | As specified |
| Unix sockets with NDJSON, backpressure, `0600` permissions | Built and tested, but `serve` and `dev` do not use them: they need HTTP |
| Neural Engine as an engine | Text models converted by ANEMLL. The spec only plans embedding and ranking models there |
| Several models in one team | Yes. The GPU and the Neural Engine work at the same time |
| Running a team from your own code (`SiliconRuntime`) | Yes, with other names than the spec: `run(graph, { prompt })` instead of `schedule(agent, …)` |
| `orcasm doctor`, `orcasm dev` | Yes. `doctor` checks everything that is built, and with a file also a team, with a warning above 80 % of the memory |
| UI components | Five of six, as Web Components in `orcasm/ui` instead of React components |
| Recording and stepping through a run, private by default | As specified |
| `os` and `cpu` limits, no runtime dependencies | As specified |

`orcasm setup` installs an isolated Python, the packages and a model.

Not in the spec, but built: `orcasm serve` (an OpenAI-compatible API), agents that compute
together in one batch, chats with a history, tools of macOS and your own, and agents that
take in images, recordings and videos.

## Partly built

| Spec | Missing |
|---|---|
| `doctor` | Full Disk Access and Accessibility, which nothing in Orcasm uses |
| `orcasm init` | Creates one of four small programs, or a practice project. It does not set up a whole project |
| Visualizer | Permissions are shown for each agent, not on each cable; no badge for "no network" |
| Replay | Shows a recorded run. It cannot feed the inputs into a new run |
| UI components | No syntax highlighting in the conversation. The chip monitor shows what the team uses, not the load of the whole chip |

## Not built

| Spec | Notes |
|---|---|
| Efficiency cores as an engine | Agents that ask for them are refused with a clear message |
| Embedding and ranking models (`coreml-bge-…`) | Only models that write text are supported |
| 4-bit contexts for paused agents | |
| One shared copy of equal instructions | |
| Darwin QoS classes | |
| Live microphone, camera and screen | Agents open files. macOS asks the user for the rest |
| `orcasm package` (Tauri apps) | |
| Finding and downloading models, choosing one by hardware (`tier:`) | `hf download` does the download |
| `PersonalContext` (indexing personal files) | Needs an embedding model |
| `KnowledgeGraph` component | Needs `PersonalContext` |
| Keychain, isolated browser profiles | |
| Shared memory for images and audio | Images travel as text (base64) between the processes |
